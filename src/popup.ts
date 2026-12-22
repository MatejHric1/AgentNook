// A pop-up over the chat for things you only want to glance at (usage, setup), so they
// don't end up as cards in the middle of the conversation. One pop-up at a time.

import { appEl } from "./dom";
import { t } from "./i18n";

let backdrop: HTMLElement | null = null;

// The window's card never scrolls as a whole. A browser still scrolls a "hidden" box when
// something inside it takes the keyboard (a field at the edge of a tall pop-up), and the top
// of the window – the tabs – would slide out of sight with no way to get it back.
window.addEventListener("scroll", () => {
  if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
});
appEl.addEventListener("scroll", () => {
  if (appEl.scrollTop || appEl.scrollLeft) appEl.scrollTo(0, 0);
});
// Asked before the pop-up closes; false keeps it open (the PDF editor with unsaved changes).
let guard: (() => boolean) | null = null;

/** Lets the open pop-up have a say in its closing: `ask` returns false to stay open. */
export function guardPopup(ask: () => boolean) {
  guard = ask;
}

/** Opens a pop-up with a title and returns its (empty) body to fill in. */
export function openPopup(title: string): HTMLElement {
  guard = null; // another pop-up takes the place: nothing may hold the old one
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
  close.focus({ preventScroll: true });
  return body;
}

/** Shows a picture large (a click on a thumbnail). */
/** Shows a document (a PDF) in a large pop-up; `reveal` shows its file in File Explorer. */
export function openDocument(title: string, url: string, reveal: () => void, edit?: () => void) {
  const body = openPopup(title);
  const box = body.parentElement!;
  box.classList.add("document");
  const where = document.createElement("button");
  where.type = "button";
  where.className = "icon";
  where.textContent = t("Show in File Explorer");
  where.addEventListener("click", reveal);
  box.querySelector(".popup-head")!.lastElementChild!.before(where);
  if (edit) {
    const change = document.createElement("button");
    change.type = "button";
    change.className = "icon";
    change.textContent = t("Edit");
    change.title = t("Add text, pictures and pages, and save");
    change.addEventListener("click", edit);
    where.before(change);
  }
  const frame = document.createElement("iframe");
  frame.src = url;
  frame.title = title;
  body.append(frame);
}

/** A picture to show: its address, or a way to get it when its turn comes (a file read on demand). */
export type PictureSource = string | (() => Promise<string>);

/**
 * Shows a picture large (a click on a thumbnail). With `all` (the pictures it came with)
 * the arrows in the title and the ← → keys move between them; `url` is the one to start at.
 */
export function openPicture(url: PictureSource, all: PictureSource[] = [url]) {
  const body = openPopup(t("Image"));
  const box = body.parentElement!;
  box.classList.add("picture");
  const img = document.createElement("img");
  let at = Math.max(0, all.indexOf(url));
  const mine = backdrop; // to notice that the pop-up was closed while a picture was loading
  const count = document.createElement("span");
  count.className = "picture-count";
  async function show(index: number) {
    at = (index + all.length) % all.length;
    count.textContent = `${at + 1} / ${all.length}`;
    box.classList.remove("full");
    const source = all[at];
    const address = typeof source === "string" ? source : await source().catch(() => "");
    if (backdrop === mine && address) img.src = address;
  }
  if (all.length > 1) {
    const nav = document.createElement("span");
    nav.className = "picture-nav";
    const step = (by: number, sign: string, title: string) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "icon";
      button.textContent = sign;
      button.title = title;
      button.addEventListener("click", () => void show(at + by));
      return button;
    };
    nav.append(step(-1, "‹", t("Previous picture (←)")), count, step(1, "›", t("Next picture (→)")));
    box.querySelector(".popup-head")!.lastElementChild!.before(nav);
    mine!.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      void show(at + (event.key === "ArrowLeft" ? -1 : 1));
    });
  }
  void show(at);
  img.alt = t("Attached image");
  img.title = t("Click: real size / fit the window");
  img.addEventListener("click", () => body.parentElement!.classList.toggle("full"));
  body.append(img);
}

/** Closes the pop-up. Returns true if there was one (so Esc knows it has done its job). */
export function closePopup(): boolean {
  if (!backdrop) return false;
  if (guard && !guard()) return true; // it stays, and Esc has been dealt with
  guard = null;
  backdrop.remove();
  backdrop = null;
  return true;
}
