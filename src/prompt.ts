// Sending a message to the agent, the end of a turn, and stopping.

import { invoke } from "@tauri-apps/api/core";
import { markSeen, setMascot } from "./mascot";
import { autoGrow, petSay, setStatus } from "./chrome";
import { renderSlash, runLocalCommand } from "./commands";
import { input } from "./dom";
import { t } from "./i18n";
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
  setStatus(tab, "busy", t("Working…"));
  rememberChat(tab, tab.sessionId); // from now on the chat has content, so it's worth remembering
  setMascot("fetch"); // the mascot carries the message to the computer

  let delivered = false;
  try {
    const result = await invoke<{ stopReason?: string }>("send_prompt", { tab: tab.id, text });
    if (result.stopReason === "cancelled") {
      addMessage(tab, "note", t("Stopped"));
    } else {
      if (result.stopReason && result.stopReason !== "end_turn") {
        addMessage(tab, "note", t("Agent stopped: {0}", result.stopReason));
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

/** The agent's turn has ended: tab status, the "unread" dot and the mascot in the room. */
export function finishTurn(tab: Tab, delivered: boolean) {
  if (tab.sessionId) setStatus(tab, "ready", t("Ready"));
  const othersBusy = tabs.some((x) => x.busy);
  const watching = tab === active && document.hasFocus();

  if (delivered && !watching) {
    tab.unread = true;
    tab.button.setAttribute("data-unread", "");
  }
  if (othersBusy) {
    // Another tab is still working – the mascot stays at the computer and just announces it.
    if (delivered) petSay(tab, t("done!"));
  } else if (delivered) {
    setMascot("deliver"); // it brings the finished reply as a parcel
    if (watching) markSeen(); // you are watching, no need to notify
  } else {
    setMascot("idle");
  }
}

export function stopPrompt() {
  const tab = active;
  if (!tab) return;
  // Per the protocol, stopping must also cancel any unanswered permission requests.
  for (const cancel of [...tab.openPermissions]) cancel();
  invoke("cancel_prompt", { tab: tab.id }).catch((e) => showError(tab, e));
}
