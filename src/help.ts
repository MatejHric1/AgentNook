// The "?" menu: an overview of keyboard shortcuts.

import { helpBtn, menuEl } from "./dom";
import { t } from "./i18n";
import { closeMenu } from "./menu";

// A shortcut and what it does. New shortcut = a new row here, so people can find out about it.
const SHORTCUTS: [keys: string, what: string][] = [
  ["Ctrl+Alt+A", t("show / hide the window (from anywhere)")],
  ["Ctrl+O", t("open a folder as a new project")],
  ["Ctrl+Shift+N", t("create a new project (a new folder)")],
  ["Ctrl+T", t("recent projects")],
  ["Ctrl+N", t("new chat")],
  ["Ctrl+D", t("delete the chat (asks first)")],
  ["Ctrl+Shift+S", t("save the chat as a file")],
  ["Ctrl+J", t("terminal in the project folder")],
  ["Ctrl+L", t("send the selected code to the agent")],
  ["F9 / F10", t("F9 – breakpoint, F10 – step over, F5 – continue (while debugging)")],
  ["F2", t("in the editor: rename in all files (needs the language server)")],
  ["Ctrl+.", t("in the editor, on a problem: hand it to the agent")],
  ["Ctrl+K", t("in the editor: tell the agent what to change right there")],
  ["@", t("mention a file of the project in the message")],
  ["Ctrl+E", t("project files and the code editor / back to the chat")],
  [t("Ctrl+wheel"), t("in the editor and in the PDF editor: bigger or smaller")],
  ["Ctrl+Shift+E", t("the conversation beside the files / files alone")],
  ["Ctrl+S", t("save the file open in the editor")],
  ["F5", t("build and start the project (in Files)")],
  ["Ctrl+P", t("go to a file of the project by name")],
  ["Ctrl+Shift+F", t("search the text of all files in the project")],
  ["F12", t("go to the definition of the name under the cursor (C#; also Ctrl+click)")],
  ["Shift+F12", t("list where the name under the cursor is used (C#)")],
  ["Delete", t("delete the selected control (form designer)")],
  ["Ctrl+click", t("select several controls (form designer; or draw a frame with the mouse)")],
  ["Ctrl+C / X / V", t("copy, cut and paste controls (form designer; Ctrl+drag leaves a copy)")],
  ["Enter", t("send the message")],
  ["Ctrl+V", t("paste a picture from the clipboard into the message")],
  ["Shift+Enter", t("new line in the message")],
  ["/", t("command menu (/usage, /model, /setup…)")],
  ["Ctrl + / −", t("bigger / smaller text")],
  ["Ctrl+0", t("default text size")],
  ["F11", t("full-screen window / back")],
  ["F1", t("this overview")],
  ["Esc", t("close the menu, otherwise hide the window")],
];

export function openHelp() {
  if (!menuEl.hidden) return closeMenu();
  menuEl.replaceChildren();
  menuEl.hidden = false;
  const title = document.createElement("div");
  title.className = "menu-title";
  title.textContent = t("Keyboard shortcuts");
  menuEl.append(title);
  for (const [keys, what] of SHORTCUTS) {
    const row = document.createElement("div");
    row.className = "shortcut";
    const kbd = document.createElement("kbd");
    kbd.textContent = keys;
    const text = document.createElement("span");
    text.textContent = what;
    row.append(kbd, text);
    menuEl.append(row);
  }
}

helpBtn.addEventListener("click", openHelp);
window.addEventListener("keydown", (event) => {
  if (event.key !== "F1") return;
  event.preventDefault();
  openHelp();
});
