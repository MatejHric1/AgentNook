// Vyskakovacia ponuka pod lištou (rozhovory, projekty, motívy).

import { menuEl } from "./dom";

// --- Staršie rozhovory ---

export function closeMenu() {
  menuEl.hidden = true;
  menuEl.replaceChildren();
}

export function menuItem(label: string, detail: string, action: () => void) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "menu-item";
  const name = document.createElement("span");
  name.textContent = label;
  const when = document.createElement("small");
  when.textContent = detail;
  item.append(name, when);
  item.addEventListener("click", () => {
    closeMenu();
    action();
  });
  menuEl.append(item);
}
