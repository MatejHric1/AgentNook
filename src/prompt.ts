// Sending a message to the agent, the end of a turn, and stopping.

import { invoke } from "@tauri-apps/api/core";
import { markSeen, setMascot } from "./mascot";
import { showPictures, takePictures } from "./attachments";
import { checkpoint, refreshChanges } from "./changes";
import { autoGrow, petSay, renderChrome, setStatus } from "./chrome";
import { renderSlash, runLocalCommand } from "./commands";
import { input } from "./dom";
import { t } from "./i18n";
import { addMessage, append, hideWorking, showError, showWorking } from "./messages";
import { active, tabs } from "./state";
import { rememberChat } from "./tabs";
import { Picture, Tab } from "./types";

/** Sends what is in the input box – or, if the agent is still working, puts it in the queue. */
export async function sendPrompt() {
  const tab = active;
  const text = input.value.trim();
  if (!tab || !tab.sessionId || (!text && !tab.pictures.length)) return;

  input.value = "";
  autoGrow();
  renderSlash();
  if (tab.busy && isLookOnly(text)) return void runLocalCommand(tab, text);
  const pictures = takePictures(tab);
  if (tab.busy) queuePrompt(tab, text, pictures);
  else await runPrompt(tab, text, pictures);
  if (tab === active) renderChrome();
}

/** Sends a ready-made message (not from the input box) and waits for the turn to end. False = not possible now. */
export async function sendText(tab: Tab, text: string): Promise<boolean> {
  if (!tab.sessionId || tab.busy) return false;
  await runPrompt(tab, text, []);
  if (tab === active) renderChrome();
  return true;
}

/** Sends a ready-made message now, or puts it in the queue while the agent works. */
export function submitText(tab: Tab, text: string) {
  if (!tab.sessionId) return;
  if (tab.busy) queuePrompt(tab, text, []);
  else void runPrompt(tab, text, []).then(() => tab === active && renderChrome());
}

/** Commands that only show something (/usage, /model without a name…) run at once, even mid-turn. */
function isLookOnly(text: string): boolean {
  return /^\/(usage|model|update|setup)\s*$/i.test(text);
}

/**
 * A message written while the agent works waits in the transcript, dimmed, and is sent as
 * soon as the current turn ends. A click on it takes it back out of the queue.
 */
function queuePrompt(tab: Tab, text: string, pictures: Picture[]) {
  const el = addMessage(tab, "user queued", text);
  showPictures(el, pictures);
  el.title = t("Waiting for the agent to finish – click to cancel");
  el.addEventListener("click", () => {
    const index = tab.queue.findIndex((item) => item.el === el);
    if (index < 0) return; // already sent
    tab.queue.splice(index, 1);
    el.remove();
  });
  tab.queue.push({ text, el, pictures });
  tab.pane.scrollTop = tab.pane.scrollHeight;
}

/** Empties the queue and puts the unsent texts back into the input box, so nothing is lost. */
function returnQueue(tab: Tab) {
  if (!tab.queue.length) return;
  const texts = tab.queue.map((item) => item.text);
  tab.pictures = [...tab.queue.flatMap((item) => item.pictures), ...tab.pictures];
  for (const item of tab.queue) item.el.remove();
  tab.queue = [];
  if (tab === active) {
    input.value = [...texts, input.value].filter(Boolean).join("\n");
    autoGrow();
  } else {
    tab.draft = [...texts, tab.draft].filter(Boolean).join("\n");
  }
}

async function runPrompt(tab: Tab, text: string, pictures: Picture[], queued?: HTMLElement) {
  if (text.startsWith("/") && !pictures.length && runLocalCommand(tab, text)) {
    queued?.remove();
    return nextQueued(tab);
  }

  // In a plain chat the pictures are also kept as files of the chat (drop.ts does it).
  if (pictures.length) window.dispatchEvent(new CustomEvent("nook-pictures", { detail: { tab, pictures } }));
  tab.streaming = null;
  let bubble = queued;
  if (queued) {
    // The waiting bubble becomes a normal message at the end of the transcript.
    queued.className = "msg user";
    queued.removeAttribute("title");
    append(tab, queued);
  } else {
    bubble = addMessage(tab, "user", text);
    showPictures(bubble, pictures);
  }
  tab.pane.scrollTop = tab.pane.scrollHeight;
  tab.busy = true;
  showWorking(tab);
  setStatus(tab, "busy", t("Working…"));
  rememberChat(tab, tab.sessionId); // from now on the chat has content, so it's worth remembering
  setMascot("fetch"); // the mascot carries the message to the computer

  let delivered = false;
  try {
    // A snapshot of the project first: so we can show what this turn changed, and take it back.
    await checkpoint(tab, bubble!);
    const result = await invoke<{ stopReason?: string }>("send_prompt", {
      tab: tab.id,
      text,
      // Pictures go to the agent as ACP "image" content blocks.
      images: pictures.map(({ data, mimeType }) => ({ type: "image", data, mimeType })),
    });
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
    hideWorking(tab);
    tab.streaming = null;
    tab.busy = false;
    void refreshChanges(tab);
    if (!tabs.includes(tab)) return;
    // After a stop or an error the queue is not sent blindly; the texts go back to the input box.
    if (!delivered) returnQueue(tab);
    if (delivered && tab.queue.length) nextQueued(tab);
    else finishTurn(tab, delivered);
  }
}

function nextQueued(tab: Tab) {
  const next = tab.queue.shift();
  if (next) void runPrompt(tab, next.text, next.pictures, next.el);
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
