// The pop-up menu under the title bar (chats, projects, themes).

import { menuEl } from "./dom";
import { t } from "./i18n";

// --- Older chats ---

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
 * An item with a trash can on the right. The trash can doesn't delete right away: the row first
 * turns into the question "Delete permanently?" and only "Delete" calls `remove`. The menu stays open.
 */
export function menuItemWithTrash(
  label: string,
  detail: string,
  action: () => void,
  remove: () => Promise<void>,
  extra: HTMLElement[] = [], // extra buttons before the trash can (e.g. pin)
) {
  const row = document.createElement("div");
  row.className = "menu-row";
  const item = menuItem(label, detail, action);

  const trash = document.createElement("button");
  trash.type = "button";
  trash.className = "trash";
  trash.title = t("Delete chat");
  trash.setAttribute("aria-label", t("Delete chat {0}", label));
  trash.innerHTML = TRASH_ICON;

  trash.addEventListener("click", () => {
    const question = document.createElement("span");
    question.textContent = t("Delete permanently?");
    const keep = document.createElement("button");
    keep.type = "button";
    keep.textContent = t("Keep");
    keep.addEventListener("click", () => {
      row.classList.remove("asking");
      row.replaceChildren(item, ...extra, trash);
    });
    const yes = document.createElement("button");
    yes.type = "button";
    yes.className = "danger";
    yes.textContent = t("Delete");
    yes.addEventListener("click", async () => {
      yes.disabled = keep.disabled = true;
      try {
        await remove();
        row.remove();
      } catch (error) {
        question.textContent = t("Failed: {0}", t(String(error)));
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

/** A search box at the top of the menu. `onType` gets the typed text, `onEnter` is called on Enter. */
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
