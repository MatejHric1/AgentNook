// A pop-up over the chat for things you only want to glance at (usage, setup), so they
// don't end up as cards in the middle of the conversation. One pop-up at a time.

import { appEl } from "./dom";
import { t } from "./i18n";

let backdrop: HTMLElement | null = null;

/** Opens a pop-up with a title and returns its (empty) body to fill in. */
export function openPopup(title: string): HTMLElement {
  closePopup();
  backdrop = document.createElement("div");
  backdrop.className = "popup-backdrop";
  const box = document.createElement("div");
  box.className = "popup";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", title);

  const head = document.createElement("div");
  head.className = "popup-head";
  const name = document.createElement("span");
  name.textContent = title;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "hide";
  close.textContent = "✕";
  close.title = t("Close (Esc)");
  close.setAttribute("aria-label", t("Close"));
  close.addEventListener("click", closePopup);
  head.append(name, close);

  const body = document.createElement("div");
  body.className = "popup-body";
  box.append(head, body);
  backdrop.append(box);
  // A click beside the pop-up closes it.
  backdrop.addEventListener("mousedown", (event) => {
    if (event.target === backdrop) closePopup();
  });
  appEl.append(backdrop);
  close.focus();
  return body;
}

/** Shows a picture large (a click on a thumbnail). */
export function openPicture(url: string) {
  const body = openPopup(t("Image"));
  body.parentElement!.classList.add("picture");
  const img = document.createElement("img");
  img.src = url;
  img.alt = t("Attached image");
  img.title = t("Click: real size / fit the window");
  img.addEventListener("click", () => body.parentElement!.classList.toggle("full"));
  body.append(img);
}

/** Closes the pop-up. Returns true if there was one (so Esc knows it has done its job). */
export function closePopup(): boolean {
  if (!backdrop) return false;
  backdrop.remove();
  backdrop = null;
  return true;
}
