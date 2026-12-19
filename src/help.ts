// Ponuka „?“: prehľad klávesových skratiek.

import { helpBtn, menuEl } from "./dom";
import { closeMenu } from "./menu";

// Skratka a čo robí. Nová skratka = riadok sem, aby sa o nej dalo dozvedieť.
const SHORTCUTS: [keys: string, what: string][] = [
  ["Ctrl+Alt+A", "ukázať / schovať okno (odkiaľkoľvek)"],
  ["Ctrl+O", "otvoriť priečinok ako nový projekt"],
  ["Ctrl+T", "nedávne projekty"],
  ["Ctrl+N", "nový rozhovor"],
  ["Ctrl+D", "zmazať rozhovor (opýta sa)"],
  ["Enter", "odoslať správu"],
  ["Shift+Enter", "nový riadok v správe"],
  ["/", "ponuka príkazov (/usage, /model, /setup…)"],
  ["Ctrl + / −", "väčšie / menšie písmo"],
  ["Ctrl+0", "pôvodná veľkosť písma"],
  ["F11", "okno na celú obrazovku / späť"],
  ["F1", "tento prehľad"],
  ["Esc", "zavrieť ponuku, inak schovať okno"],
];

export function openHelp() {
  if (!menuEl.hidden) return closeMenu();
  menuEl.replaceChildren();
  menuEl.hidden = false;
  const title = document.createElement("div");
  title.className = "menu-title";
  title.textContent = "Klávesové skratky";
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
