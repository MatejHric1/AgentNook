// Vyskakovacia ponuka pod lištou (rozhovory, projekty, motívy).

import { menuEl } from "./dom";

// --- Staršie rozhovory ---

export function closeMenu() {
  menuEl.hidden = true;
  menuEl.replaceChildren();
}

export function menuItem(label: string, detail: string, action: () => void): HTMLButtonElement {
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
  return item;
}

const TRASH_ICON = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.6 8.5h6.8l.6-8.5M6.7 7v4M9.3 7v4"/></svg>`;

/**
 * Položka s košom vpravo. Kôš nemaže hneď: riadok sa najprv zmení na otázku
 * „Zmazať natrvalo?“ a až „Zmazať“ zavolá `remove`. Ponuka pri tom ostáva otvorená.
 */
export function menuItemWithTrash(
  label: string,
  detail: string,
  action: () => void,
  remove: () => Promise<void>,
  extra: HTMLElement[] = [], // ďalšie tlačidlá pred košom (napr. pripnutie)
) {
  const row = document.createElement("div");
  row.className = "menu-row";
  const item = menuItem(label, detail, action);

  const trash = document.createElement("button");
  trash.type = "button";
  trash.className = "trash";
  trash.title = "Zmazať rozhovor";
  trash.setAttribute("aria-label", `Zmazať rozhovor ${label}`);
  trash.innerHTML = TRASH_ICON;

  trash.addEventListener("click", () => {
    const question = document.createElement("span");
    question.textContent = "Zmazať natrvalo?";
    const keep = document.createElement("button");
    keep.type = "button";
    keep.textContent = "Nechať";
    keep.addEventListener("click", () => {
      row.classList.remove("asking");
      row.replaceChildren(item, ...extra, trash);
    });
    const yes = document.createElement("button");
    yes.type = "button";
    yes.className = "danger";
    yes.textContent = "Zmazať";
    yes.addEventListener("click", async () => {
      yes.disabled = keep.disabled = true;
      try {
        await remove();
        row.remove();
      } catch (error) {
        question.textContent = `Nepodarilo sa: ${String(error)}`;
        keep.disabled = false;
      }
    });
    row.replaceChildren(question, keep, yes);
    row.classList.add("asking");
    keep.focus();
  });

  row.append(item, ...extra, trash);
  menuEl.append(row);
  return row;
}

/** Pole na hľadanie navrchu ponuky. `onType` dostane napísaný text, `onEnter` sa volá po Enteri. */
export function menuSearch(placeholder: string, onType: (query: string) => void, onEnter: () => void) {
  const box = document.createElement("input");
  box.type = "search";
  box.className = "menu-search";
  box.placeholder = placeholder;
  box.setAttribute("aria-label", placeholder);
  box.addEventListener("input", () => onType(box.value));
  box.addEventListener("keydown", (event) => {
    if (event.key === "Enter") onEnter();
  });
  menuEl.prepend(box);
  return box;
}
