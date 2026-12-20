// The Files view: the active tab's project as a tree of folders, and a code editor next to it.
// It takes the place of the conversation (the input box stays, so you can keep talking to the agent).

import { invoke } from "@tauri-apps/api/core";
import { appEl } from "./dom";
import { t } from "./i18n";
import { active } from "./state";
import { remember } from "./store";

type Entry = { name: string; dir: boolean };
type Monaco = typeof import("./monaco");
type Model = import("monaco-editor").editor.ITextModel;
/** An open file: its text in the editor and the version that is on disk (to know about unsaved edits). */
type OpenFile = { root: string; path: string; model: Model; savedVersion: number };

const view = document.querySelector<HTMLElement>("#files")!;
const tree = document.querySelector<HTMLElement>("#tree")!;
const host = document.querySelector<HTMLElement>("#code-host")!;
const nameEl = document.querySelector<HTMLElement>("#file-name")!;
const saveBtn = document.querySelector<HTMLButtonElement>("#file-save")!;
const filesBtn = document.querySelector<HTMLButtonElement>("#files-btn")!;

let editor: import("monaco-editor").editor.IStandaloneCodeEditor | null = null;
let lib: Monaco | null = null;
const files = new Map<string, OpenFile>(); // by "root|path"
const shown = new Map<string, string>(); // which file each project last showed
let current: OpenFile | null = null;
let root = ""; // the project the tree is showing

// The whole editor can be switched off in the "Theme" menu, for those who only want the chat.
const EDITOR_KEY = "agentnook.editor";
export const isEditorOn = () => localStorage.getItem(EDITOR_KEY) !== "0";
export function setEditorOn(on: boolean) {
  remember(EDITOR_KEY, on ? "1" : "0");
  if (!on) toggleFiles(false);
  filesBtn.hidden = !on;
}

const isOpen = () => !view.hidden;
const isDirty = (file: OpenFile) => file.model.getAlternativeVersionId() !== file.savedVersion;

function showNote(text: string) {
  nameEl.textContent = text;
  saveBtn.disabled = true;
  nameEl.removeAttribute("data-dirty");
}

function renderHead() {
  if (!current) return showNote(t("Pick a file on the left."));
  nameEl.textContent = current.path;
  nameEl.toggleAttribute("data-dirty", isDirty(current));
  saveBtn.disabled = !isDirty(current);
}

/** Loads the editor on first use (it is a few MB, so the chat does not wait for it at start). */
async function ensureEditor() {
  if (editor) return;
  lib = await import("./monaco");
  editor = lib.createEditor(host);
  editor.onDidChangeModelContent(renderHead);
  // Ctrl+S saves; without this the key would do nothing inside the editor.
  editor.addCommand(lib.monaco.KeyMod.CtrlCmd | lib.monaco.KeyCode.KeyS, () => void save());
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => lib?.applyEditorTheme());
}

async function openFile(path: string) {
  const key = `${root}|${path}`;
  let file = files.get(key);
  try {
    await ensureEditor();
    const text = await invoke<string>("read_text_file", { root, path });
    if (!file) {
      // The address tells Monaco the language (by the file's extension).
      const uri = lib!.monaco.Uri.file(`${root}/${path}`);
      const model = lib!.monaco.editor.getModel(uri) ?? lib!.monaco.editor.createModel(text, undefined, uri);
      file = { root, path, model, savedVersion: model.getAlternativeVersionId() };
      files.set(key, file);
    } else if (!isDirty(file) && file.model.getValue() !== text) {
      // The agent (or another program) changed the file meanwhile and we have no edits of our own.
      file.model.setValue(text);
      file.savedVersion = file.model.getAlternativeVersionId();
    }
  } catch (error) {
    current = null;
    editor?.setModel(null);
    showNote(t(String(error)));
    return;
  }
  current = file;
  shown.set(root, path);
  editor!.setModel(file.model);
  renderHead();
  for (const row of tree.querySelectorAll<HTMLElement>("[data-path]")) row.toggleAttribute("data-current", row.dataset.path === path);
}

async function save() {
  const file = current;
  if (!file || !isDirty(file)) return;
  try {
    await invoke("write_text_file", { root: file.root, path: file.path, text: file.model.getValue() });
    file.savedVersion = file.model.getAlternativeVersionId();
    renderHead();
  } catch (error) {
    showNote(t(String(error)));
  }
}

/** Fills `list` with the contents of one folder. Folders open on a click and load only then. */
async function fillFolder(list: HTMLElement, path: string, depth: number) {
  let entries: Entry[];
  try {
    entries = await invoke<Entry[]>("list_dir", { root, path });
  } catch (error) {
    list.textContent = t(String(error));
    return;
  }
  list.replaceChildren();
  for (const entry of entries) {
    const full = path ? `${path}/${entry.name}` : entry.name;
    const row = document.createElement("button");
    row.type = "button";
    row.className = "tree-row";
    row.style.paddingLeft = `${8 + depth * 12}px`;
    row.textContent = entry.name;
    row.title = full;
    list.append(row);
    if (!entry.dir) {
      row.dataset.path = full;
      row.toggleAttribute("data-current", current?.root === root && current.path === full);
      row.addEventListener("click", () => void openFile(full));
      continue;
    }
    row.dataset.dir = "closed";
    const children = document.createElement("div");
    children.hidden = true;
    list.append(children);
    row.addEventListener("click", () => {
      const opening = children.hidden;
      children.hidden = !opening;
      row.dataset.dir = opening ? "open" : "closed";
      if (opening) void fillFolder(children, full, depth + 1); // also refreshes on every reopen
    });
  }
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "tree-empty";
    empty.style.paddingLeft = `${8 + depth * 12}px`;
    empty.textContent = t("empty");
    list.append(empty);
  }
}

/** Shows the active tab's project. Called when the view opens and when the tab changes. */
export function refreshFiles() {
  filesBtn.disabled = !active;
  if (!active && isOpen()) return toggleFiles(false);
  if (!isOpen() || !active) return;
  if (root !== active.cwd) {
    root = active.cwd;
    current = null;
    editor?.setModel(null);
  }
  void fillFolder(tree, "", 0);
  const last = shown.get(root);
  if (last) void openFile(last);
  else renderHead();
}

export function toggleFiles(open = !isOpen()) {
  if (open && (!active || !isEditorOn())) return;
  view.hidden = !open;
  appEl.toggleAttribute("data-files", open);
  filesBtn.setAttribute("aria-pressed", String(open));
  if (open) refreshFiles();
}

filesBtn.hidden = !isEditorOn();
filesBtn.addEventListener("click", () => toggleFiles());
saveBtn.addEventListener("click", () => void save());

// Ctrl+E switches between the conversation and the files.
document.addEventListener("keydown", (event) => {
  if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === "e") {
    event.preventDefault();
    toggleFiles();
  }
});
// Keys pressed inside the editor belong to the editor: Ctrl+D, Ctrl+N or Esc must not delete
// a chat or hide the window while you are typing code. (Ctrl+E and F11 still get through.)
host.addEventListener("keydown", (event) => {
  const passes = event.key === "F11" || (event.ctrlKey && event.key.toLowerCase() === "e");
  if (!passes) event.stopPropagation();
});
// Coming back to the window: the agent may have changed the open file meanwhile.
window.addEventListener("focus", () => {
  if (isOpen() && current && !isDirty(current)) void openFile(current.path);
});
