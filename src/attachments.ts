// Pictures attached to the next message: paste one with Ctrl+V or pick a file with the
// paperclip. They wait as thumbnails above the input box until the message is sent.

import { composer, input } from "./dom";
import { t } from "./i18n";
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
  const box = document.createElement("div");
  box.className = "thumbs";
  for (const picture of pictures) {
    const img = document.createElement("img");
    img.src = picture.url;
    img.alt = t("Attached image");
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

// The paperclip opens a file picker.
const picker = document.createElement("input");
picker.type = "file";
picker.accept = "image/*";
picker.multiple = true;
picker.hidden = true;
composer.append(picker);
document.querySelector("#attach")!.addEventListener("click", () => picker.click());
picker.addEventListener("change", () => {
  if (active && picker.files) void addPictures(active, [...picker.files]).then(() => input.dispatchEvent(new Event("input")));
  picker.value = "";
});
