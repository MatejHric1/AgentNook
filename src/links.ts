// From the conversation into the editor: a click on a tool row's file ("Edit src/a.cs"), on a
// file name the agent wrote in `code`, or on a link to a file opens it in the Files view.

import { invoke } from "@tauri-apps/api/core";
import { showFile } from "./files";
import { fileRef, relativeTo, resolveFile } from "./format";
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

async function open(text: string, line?: number) {
  const tab = active;
  if (!tab) return;
  const found = await find(tab.cwd, text);
  if (found && tab === active) void showFile(found.path, line ?? found.line);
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
    if (link && !/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) {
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
