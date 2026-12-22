// From the conversation into the editor: a click on a tool row's file ("Edit src/a.cs"), on a
// file name the agent wrote in `code`, or on a link to a file opens it in the Files view.

import { invoke } from "@tauri-apps/api/core";
import { editPdf, showFile } from "./files";
import { fileRef, isPicturePath, relativeTo, resolveFile } from "./format";
import { openDocument, openPicture } from "./popup";
import { active } from "./state";

const lists = new Map<string, { at: number; files: Promise<string[]> }>();
/** Every file of a project (asked from Rust at most once in 15 seconds). */
export function projectFiles(root: string): Promise<string[]> {
  const known = lists.get(root);
  if (known && Date.now() - known.at < 15_000) return known.files;
  const files = invoke<string[]>("list_files", { root }).catch(() => []);
  lists.set(root, { at: Date.now(), files });
  return files;
}

/** The project file a piece of text names ("Form1.cs", "src/a.cs:12", a full path), if there is one. */
async function find(root: string, text: string): Promise<{ path: string; line?: number } | null> {
  const ref = fileRef(text.trim());
  if (!ref) return null;
  const inside = relativeTo(root, ref.path) ?? ref.path;
  const path = resolveFile(await projectFiles(root), inside);
  return path ? { path, line: ref.line } : null;
}

// Files that are not text: showing them in File Explorer is all we do (opening could start a program).
const NOT_TEXT = /\.(zip|7z|rar|exe|msi|dll|xlsx?|docx?|pptx?|ods|odt|mp[34]|wav|mov|avi|bin|iso)$/i;

/** Shows a file of the project the way that suits it: a picture large, a page in the preview, a PDF in a pop-up, text in the editor. */
async function view(root: string, path: string, line?: number) {
  const whole = `${root}\\${path.replace(/\//g, "\\")}`;
  if (isPicturePath(path)) {
    const bytes = await invoke<ArrayBuffer>("read_picture", { path: whole });
    return openPicture(URL.createObjectURL(new Blob([bytes])));
  }
  if (/\.pdf$/i.test(path)) {
    // The project's own little server hands the file to the built-in PDF viewer.
    const port = await invoke<number>("preview_serve", { root });
    return openDocument(path.split("/").pop()!, `http://127.0.0.1:${port}/${path.split("/").map(encodeURIComponent).join("/")}`, () => void invoke("reveal_file", { path: whole }), () => void editPdf(root, path));
  }
  if (NOT_TEXT.test(path)) return void invoke("reveal_file", { path: whole });
  await showFile(path, line);
  // A page is shown as a page, next to its code.
  if (/\.html?$/i.test(path)) window.dispatchEvent(new CustomEvent("nook-page", { detail: path }));
}

async function open(text: string, line?: number) {
  const tab = active;
  if (!tab) return;
  const named = text.trim().replace(/^file:\/\/\/?/i, "");
  try {
    const found = await find(tab.cwd, named);
    if (tab !== active) return;
    if (found) return await view(tab.cwd, found.path, line ?? found.line);
    // Not among the project's listed files: a folder the list skips (bin, outputs…), or a file elsewhere on the computer.
    const ref = fileRef(named);
    const where = await invoke<{ inside: string | null; full: string } | null>("locate", { root: tab.cwd, path: ref?.path ?? named });
    if (!where || tab !== active) return;
    if (where.inside) await view(tab.cwd, where.inside, line ?? ref?.line);
    else await invoke("reveal_file", { path: where.full });
  } catch {
    // A link that leads nowhere does nothing.
  }
}

// Capture phase: the tool row's own click (fold / unfold) must not also happen.
document.addEventListener(
  "click",
  (event) => {
    const target = event.target as Element | null;
    const where = target?.closest?.(".tool[data-path] > .tool-head > span");
    if (where) {
      const row = where.closest<HTMLElement>(".tool")!;
      event.stopPropagation();
      return void open(row.dataset.path!, Number(row.dataset.line) || undefined);
    }
    const code = target?.closest?.(".msg.agent code.file-ref");
    if (code) return void open(code.textContent ?? "");
    const link = target?.closest?.(".msg.agent a[href]");
    const address = link?.getAttribute("href") ?? "";
    if (link && (!/^[a-z][a-z0-9+.-]*:\/\//i.test(address) || /^file:\/\//i.test(address))) {
      event.preventDefault();
      void open(decodeURIComponent(address));
    }
  },
  true,
);

// Whether `some.text` in an answer is a file is known only once we look: the first time the
// mouse comes over it. A real file then gets the look of a link.
const looked = new WeakSet<Element>();
document.addEventListener("mouseover", (event) => {
  const code = (event.target as Element | null)?.closest?.(".msg.agent code");
  if (!code || looked.has(code) || code.closest("pre") || !active) return;
  looked.add(code);
  void find(active.cwd, code.textContent ?? "").then((found) => found && code.classList.add("file-ref"));
});
