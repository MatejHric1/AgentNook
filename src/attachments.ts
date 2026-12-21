// Pictures attached to the next message: paste one with Ctrl+V, pick it with the paperclip
// or drop it onto the window (drop.ts). They wait as thumbnails above the input box until the message is sent.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { readImage } from "@tauri-apps/plugin-clipboard-manager";
import { composer, input, snipBtn } from "./dom";
import { t } from "./i18n";
import { openPicture } from "./popup";
import { active } from "./state";
import { Picture, Tab } from "./types";

const MAX_SIDE = 1568; // larger pictures are scaled down; agents don't read more detail anyway
const MAX_PICTURES = 6;

const row = document.createElement("div");
row.className = "attachments";
row.hidden = true;
composer.insertBefore(row, input);

/** Reads an image file, shrinks it if needed and returns it ready to send (base64). */
async function toPicture(file: Blob): Promise<Picture> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  // PNG keeps screenshots sharp; if that comes out too heavy, JPEG is good enough.
  let url = canvas.toDataURL(file.type === "image/jpeg" ? "image/jpeg" : "image/png", 0.9);
  if (url.length > 4_000_000) url = canvas.toDataURL("image/jpeg", 0.85);
  const mimeType = url.slice(5, url.indexOf(";"));
  return { url, mimeType, data: url.slice(url.indexOf(",") + 1) };
}

export async function addPictures(tab: Tab, files: Blob[]) {
  for (const file of files) {
    if (tab.pictures.length >= MAX_PICTURES) break;
    try {
      tab.pictures.push(await toPicture(file));
    } catch {
      // Not an image the browser can read – skip it.
    }
  }
  if (tab === active) renderAttachments();
}

/** A click on a thumbnail shows the picture large. */
function zoomable(img: HTMLImageElement, picture: Picture) {
  img.title = t("Click to enlarge");
  img.addEventListener("click", (event) => {
    event.stopPropagation(); // a queued message would otherwise take the click as "cancel"
    // The pictures of the same message (or waiting in the same row) can be paged through.
    const group = img.closest(".thumbs") ?? img.closest(".attachment")?.parentElement;
    const all = [...(group?.querySelectorAll("img") ?? [])].map((other) => other.src);
    openPicture(picture.url, all.includes(picture.url) ? all : [picture.url]);
  });
}

/** Hands over the waiting pictures (for sending) and clears the row. */
export function takePictures(tab: Tab): Picture[] {
  const pictures = tab.pictures;
  tab.pictures = [];
  if (tab === active) renderAttachments();
  return pictures;
}

/** Thumbnails inside a message bubble. */
export function showPictures(el: HTMLElement, pictures: Picture[]) {
  if (!pictures.length) return;
  // One row per message: pictures that come one by one (a replayed chat) join the same row.
  const box = el.querySelector<HTMLElement>(":scope > .thumbs") ?? document.createElement("div");
  box.className = "thumbs";
  for (const picture of pictures) {
    const img = document.createElement("img");
    img.src = picture.url;
    img.alt = t("Attached image");
    zoomable(img, picture);
    box.append(img);
  }
  el.append(box);
}

/** Redraws the row of waiting pictures for the active tab. */
export function renderAttachments() {
  const tab = active;
  row.replaceChildren();
  row.hidden = !tab?.pictures.length;
  if (!tab) return;
  for (const picture of tab.pictures) {
    const item = document.createElement("div");
    item.className = "attachment";
    const img = document.createElement("img");
    img.src = picture.url;
    img.alt = t("Attached image");
    zoomable(img, picture);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.title = t("Remove image");
    remove.setAttribute("aria-label", t("Remove image"));
    remove.addEventListener("click", () => {
      tab.pictures = tab.pictures.filter((p) => p !== picture);
      renderAttachments();
      input.dispatchEvent(new Event("input")); // the send button may need to change
    });
    item.append(img, remove);
    row.append(item);
  }
}

// Ctrl+V with a picture in the clipboard (a screenshot, a copied image) attaches it.
input.addEventListener("paste", (event) => {
  const files = [...(event.clipboardData?.items ?? [])]
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => !!file);
  if (!files.length || !active) return;
  event.preventDefault();
  void addPictures(active, files).then(() => input.dispatchEvent(new Event("input")));
});

// (The paperclip and files dropped onto the window are in drop.ts.)

// The snip button starts the Windows screen snip (like Win+Shift+S). Windows puts the
// cut-out into the clipboard, so we wait until the clipboard changes and attach what is there.
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let snipping = false;

/** The picture in the clipboard as a PNG. Rust reads it (the browser may only do so while
 *  its window is in front) and hands over raw pixels, which a canvas turns into a file. */
async function clipboardPicture(): Promise<Blob | null> {
  const image = await readImage();
  const { width, height } = await image.size();
  const pixels = new Uint8ClampedArray(await image.rgba());
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.putImageData(new ImageData(pixels, width, height), 0, 0);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

snipBtn.addEventListener("click", async () => {
  const tab = active;
  if (!tab || snipping) return;
  snipping = true;
  try {
    const before = await invoke<number>("clipboard_seq");
    await invoke("screen_clip");
    // Up to two minutes to choose the area; Esc in the snip leaves the clipboard alone.
    for (let i = 0; i < 600; i++) {
      await pause(200);
      if ((await invoke<number>("clipboard_seq")) !== before) break;
      if (i === 599) return;
    }
    await pause(300); // Windows writes the picture in several steps
    const blob = await clipboardPicture();
    if (blob) await addPictures(tab, [blob]);
    input.dispatchEvent(new Event("input"));
    // Back to the window so the message can be typed straight away.
    await getCurrentWindow().setFocus().catch(() => {});
    input.focus();
  } catch {
    // No picture in the clipboard (something else was copied meanwhile) or reading failed.
    input.placeholder = t("The snip is in the clipboard – paste it with Ctrl+V");
  } finally {
    snipping = false;
  }
});
