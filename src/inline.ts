// Editing in place (Ctrl+K in the editor): select some code, say what to do with it, and the
// agent changes the file. When it is done, the comparison of that file opens by itself, where
// the change can be accepted or put back (changes.ts).
//
// It is an ordinary message to the agent of the active tab – only written for you, with the
// file, the lines and the selected code attached.

import { lookAt, refreshChanges } from "./changes";
import { saveProject } from "./files";
import { quoteCode } from "./format";
import { t } from "./i18n";
import { sendText } from "./prompt";
import { active } from "./state";

type Ask = { path: string; from: number; to: number; code: string; top: number };

const box = document.querySelector<HTMLElement>("#inline")!;
const where = document.querySelector<HTMLElement>("#inline-where")!;
const field = document.querySelector<HTMLInputElement>("#inline-input")!;
const hint = document.querySelector<HTMLElement>("#inline-hint")!;
let ask: Ask | null = null;

const close = () => {
  box.hidden = true;
  ask = null;
};

// The editor (files.ts) says where the cursor or the selection is.
window.addEventListener("nook-inline", (event) => {
  ask = (event as CustomEvent<Ask>).detail;
  where.textContent = `${ask.path.split("/").pop()}:${ask.from}${ask.to > ask.from ? `–${ask.to}` : ""}`;
  hint.textContent = t("Enter sends it to the agent · Esc closes");
  field.value = "";
  box.style.top = `${ask.top}px`;
  box.hidden = false;
  field.focus();
});

async function send() {
  const tab = active;
  const wish = field.value.trim();
  if (!tab || !ask || !wish) return;
  if (!tab.sessionId) return void (hint.textContent = t("The agent is not connected yet."));
  if (tab.busy) return void (hint.textContent = t("The agent is working – wait until it finishes."));
  const { path, from, to, code } = ask;
  close();
  await saveProject(); // the agent reads the file from disk
  // The message is for the agent, so it is in English whatever the app's language is.
  const place = code.trim() ? quoteCode(path, from, to, code) : `${path}, line ${from}\n`;
  const text = `Edit this file in place: ${wish}\n\nChange the file directly, only what this asks for, and keep the rest as it is. Answer with one short sentence.\n\n${place}`;
  if (!(await sendText(tab, text))) return;
  await refreshChanges(tab);
  if (tab === active) lookAt(tab, path);
}

field.placeholder = t("What should change here?");
field.addEventListener("keydown", (event) => {
  event.stopPropagation(); // Esc must not hide the whole window
  if (event.key === "Escape") close();
  if (event.key === "Enter") {
    event.preventDefault();
    void send();
  }
});
field.addEventListener("blur", () => window.setTimeout(() => document.activeElement !== field && close(), 150));
