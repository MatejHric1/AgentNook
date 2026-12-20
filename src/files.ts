// The Files view: the active tab's project as a tree of folders, and a code editor next to it.
// It takes the place of the conversation (the input box stays, so you can keep talking to the agent).

import { invoke } from "@tauri-apps/api/core";
import { mountDesigner } from "./designer";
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
const designBtn = document.querySelector<HTMLButtonElement>("#design-btn")!;
const designHost = document.querySelector<HTMLElement>("#design-host")!;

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

// --- The form designer: a WinForms *.Designer.cs can be shown as a picture of the form ---

const isFormFile = (path: string) => /\.designer\.cs$/i.test(path);
let designer: { refresh(): Promise<void> } | null = null;
let refreshTimer = 0;

/** Switches the open file between its code and the designer. */
function showDesign(on: boolean) {
  const file = current;
  const design = on && !!file && isFormFile(file.path);
  designHost.hidden = !design;
  host.hidden = design;
  designBtn.setAttribute("aria-pressed", String(design));
  designer = null;
  if (!design || !file) return;
  const model = file.model;
  // The designer works on the editor's text: its changes are ordinary edits there (Ctrl+Z undoes them).
  designer = mountDesigner(designHost, {
    text: () => model.getValue(),
    line: (index) => model.getLineContent(index + 1),
    apply(edits) {
      // From the bottom up, so adding a line does not shift the lines still to be changed.
      const ops = [...edits]
        .sort((a, b) => b.line - a.line)
        .map((edit) => {
          const row = edit.line + 1;
          const end = model.getLineMaxColumn(row);
          return edit.insert
            ? { range: new lib!.monaco.Range(row, end, row, end), text: `\n${edit.text}` }
            : { range: new lib!.monaco.Range(row, 1, row, end), text: edit.text };
        });
      model.pushStackElement();
      model.pushEditOperations([], ops, () => null);
      model.pushStackElement();
    },
  });
  void designer.refresh();
}

function showNote(text: string) {
  designBtn.hidden = true;
  nameEl.textContent = text;
  saveBtn.disabled = true;
  nameEl.removeAttribute("data-dirty");
}

function renderHead() {
  designBtn.hidden = !current || !isFormFile(current.path);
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
  editor.onDidChangeModelContent(() => {
    renderHead();
    // Typing in the code (or an undo) while the designer is open: redraw it shortly after.
    clearTimeout(refreshTimer);
    if (designer) refreshTimer = window.setTimeout(() => void designer?.refresh(), 250);
  });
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
    showDesign(false);
    showNote(t(String(error)));
    return;
  }
  const reopened = current === file;
  current = file;
  shown.set(root, path);
  editor!.setModel(file.model);
  renderHead();
  // A form opens in the designer straight away; "Design" switches to its code and back.
  if (reopened && designer) void designer.refresh();
  else showDesign(isFormFile(path));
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
    showDesign(false);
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
designBtn.addEventListener("click", () => showDesign(designHost.hidden === true));
// Ctrl+S also while the designer has the keyboard (inside the code editor Monaco handles it).
designHost.addEventListener("keydown", (event) => {
  if (event.ctrlKey && event.key.toLowerCase() === "s") {
    event.preventDefault();
    void save();
  }
  if (event.ctrlKey && event.key.toLowerCase() === "z" && current) {
    event.preventDefault();
    if (event.shiftKey) (current.model as unknown as { redo(): void }).redo();
    else (current.model as unknown as { undo(): void }).undo();
  }
  const passes = event.key === "F11" || (event.ctrlKey && event.key.toLowerCase() === "e");
  if (!passes) event.stopPropagation();
});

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
