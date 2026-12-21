// Files brought into the window: dropped from File Explorer or picked with the paperclip.
//
// - A picture becomes an attachment of the next message (as with Ctrl+V).
// - Any other file is named in the message so the agent can work with it. In a chat without
//   a project it is first copied into the chat's own folder – that is where such a chat keeps
//   its files, and the Files view shows them. In a project the file stays where it is
//   (the agent gets its full path), unless it is dropped onto the file tree: then it is
//   copied into the project, into the folder it was dropped on.
//
// The page's own drag-and-drop does not work in a Tauri window; Tauri reports dropped files
// itself (with their real paths, which a web page would never learn).

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { addPictures } from "./attachments";
import { appEl, input } from "./dom";
import { refreshFiles } from "./files";
import { isChatFolder, isPicturePath, mentionPath } from "./format";
import { t } from "./i18n";
import { active } from "./state";
import { Picture, Tab } from "./types";

const isChat = (tab: Tab) => isChatFolder(tab.cwd);

const MIME: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" };

/** `folder` = the folder of the project the files were dropped on in the tree; null = not on the tree. */
async function takeFiles(tab: Tab, paths: string[], folder: string | null) {
  if (!paths.length) return;
  const pictures = folder === null ? paths.filter(isPicturePath) : [];
  const others = paths.filter((path) => !pictures.includes(path));
  try {
    const blobs: Blob[] = [];
    for (const path of pictures) {
      const bytes = await invoke<ArrayBuffer>("read_picture", { path });
      blobs.push(new Blob([bytes], { type: MIME[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "image/png" }));
    }
    if (blobs.length) await addPictures(tab, blobs);

    let named = others;
    if (others.length && (folder !== null || isChat(tab))) {
      named = await invoke<string[]>("import_files", { root: tab.cwd, folder: folder ?? "", sources: others });
      refreshFiles(); // the tree shows the newcomers
    }
    // Dropped onto the tree = "put it into the project"; the message is left alone.
    if (named.length && folder === null && tab === active) {
      const gap = input.value && !/\s$/.test(input.value) ? " " : "";
      input.value += gap + named.map(mentionPath).join(" ") + " ";
    }
  } catch (error) {
    input.placeholder = t(String(error));
  }
  if (tab === active) {
    input.dispatchEvent(new Event("input")); // the box grows and the send button wakes up
    input.focus();
  }
}

void getCurrentWebview().onDragDropEvent(({ payload }) => {
  if (payload.type === "leave") return appEl.removeAttribute("data-dropping");
  if (payload.type !== "drop") return appEl.toggleAttribute("data-dropping", !!active);
  appEl.removeAttribute("data-dropping");
  if (!active) return;
  // Tauri gives the place in real screen points, the page counts in its own (scaled) ones.
  const under = document.elementFromPoint(payload.position.x / devicePixelRatio, payload.position.y / devicePixelRatio);
  let folder: string | null = null;
  if (under?.closest("#tree")) {
    const row = under.closest<HTMLElement>(".tree-row");
    const file = row?.dataset.path;
    folder = row?.dataset.folder ?? (file?.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
  }
  void takeFiles(active, payload.paths, folder);
});

// The paperclip: pick any files.
document.querySelector("#attach")!.addEventListener("click", async () => {
  const tab = active;
  if (!tab) return;
  const picked = await open({ multiple: true }).catch(() => null);
  if (picked) await takeFiles(tab, Array.isArray(picked) ? picked : [picked], null);
});

// A chat without a project keeps what it was shown: pictures sent in a message are saved
// into the chat's folder ("Pictures"), so they can be found and looked at in the Files view.
let looking = 0;
const two = (n: number) => String(n).padStart(2, "0");
// One after another: two pictures saved at the same moment would pick the same free name.
let saving: Promise<unknown> = Promise.resolve();
window.addEventListener("nook-pictures", (event) => {
  const detail = (event as CustomEvent<{ tab: Tab; pictures: Picture[]; replayed?: boolean }>).detail;
  saving = saving.then(() => keepPictures(detail.tab, detail.pictures, detail.replayed)).catch(() => {});
});

async function keepPictures(tab: Tab, pictures: Picture[], replayed?: boolean) {
  if (!isChat(tab)) return;
  const now = new Date();
  const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}`;
  for (const picture of pictures) {
    const ending = picture.mimeType === "image/png" ? "png" : picture.mimeType === "image/webp" ? "webp" : picture.mimeType === "image/gif" ? "gif" : "jpg";
    // The picture travels as base64 text; the file needs its bytes.
    const bytes = Array.from(atob(picture.data), (c) => c.charCodeAt(0));
    // A replayed chat sends its pictures on every load: `once` skips the ones already there.
    await invoke("save_picture", { root: tab.cwd, folder: t("Pictures"), name: `${stamp}.${ending}`, bytes, once: !!replayed }).catch(() => {});
  }
  if (tab !== active) return;
  // Pictures of a replayed chat come one by one: one look at the folder for all of them.
  clearTimeout(looking);
  looking = window.setTimeout(refreshFiles, replayed ? 400 : 0);
}
