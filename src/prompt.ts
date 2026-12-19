// Odoslanie správy agentovi, koniec ťahu a zastavenie.

import { invoke } from "@tauri-apps/api/core";
import { markSeen, setMascot } from "./mascot";
import { autoGrow, petSay, setStatus } from "./chrome";
import { renderSlash, runLocalCommand } from "./commands";
import { input } from "./dom";
import { addMessage, showError } from "./messages";
import { active, tabs } from "./state";
import { rememberChat } from "./tabs";
import { Tab } from "./types";

export async function sendPrompt() {
  const tab = active;
  const text = input.value.trim();
  if (!tab || !text || tab.busy || !tab.sessionId) return;

  if (text.startsWith("/") && runLocalCommand(tab, text)) {
    input.value = "";
    autoGrow();
    renderSlash();
    return;
  }

  input.value = "";
  autoGrow();
  tab.streaming = null;
  addMessage(tab, "user", text);
  tab.pane.scrollTop = tab.pane.scrollHeight;
  tab.busy = true;
  setStatus(tab, "busy", "Pracuje…");
  rememberChat(tab, tab.sessionId); // odteraz má rozhovor obsah, oplatí sa ho pamätať
  setMascot("fetch"); // postavička odnesie správu k počítaču

  let delivered = false;
  try {
    const result = await invoke<{ stopReason?: string }>("send_prompt", { tab: tab.id, text });
    if (result.stopReason === "cancelled") {
      addMessage(tab, "note", "Zastavené");
    } else {
      if (result.stopReason && result.stopReason !== "end_turn") {
        addMessage(tab, "note", `Agent skončil: ${result.stopReason}`);
      }
      delivered = true;
    }
  } catch (error) {
    showError(tab, error);
  } finally {
    tab.streaming = null;
    tab.busy = false;
    if (tabs.includes(tab)) finishTurn(tab, delivered);
  }
}

/** Ťah agenta skončil: stav karty, bodka „neprečítané“ a postavička v izbe. */
export function finishTurn(tab: Tab, delivered: boolean) {
  if (tab.sessionId) setStatus(tab, "ready", "Pripravený");
  const othersBusy = tabs.some((t) => t.busy);
  const watching = tab === active && document.hasFocus();

  if (delivered && !watching) {
    tab.unread = true;
    tab.button.setAttribute("data-unread", "");
  }
  if (othersBusy) {
    // Iná karta ešte pracuje – postavička ostáva pri počítači a len to oznámi.
    if (delivered) petSay(tab, "hotovo!");
  } else if (delivered) {
    setMascot("deliver"); // hotovú odpoveď donesie ako balíček
    if (watching) markSeen(); // pozeráš sa, netreba upozorňovať
  } else {
    setMascot("idle");
  }
}

export function stopPrompt() {
  const tab = active;
  if (!tab) return;
  // Podľa protokolu treba pri zastavení zrušiť aj nezodpovedané žiadosti o povolenie.
  for (const cancel of [...tab.openPermissions]) cancel();
  invoke("cancel_prompt", { tab: tab.id }).catch((e) => showError(tab, e));
}
