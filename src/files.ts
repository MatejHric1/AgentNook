// The Files view: the active tab's project as a tree of folders, and a code editor next to it.
// It takes the place of the conversation (the input box stays, so you can keep talking to the agent).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mountDesigner } from "./designer";
import { findHandler, handlerMethod, renamed } from "./designer-model";
import { splitter } from "./splitter";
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
const tabsEl = document.querySelector<HTMLElement>("#file-tabs")!;
const railTree = document.querySelector<HTMLButtonElement>("#rail-tree")!;
const railTools = document.querySelector<HTMLButtonElement>("#rail-tools")!;
const railProps = document.querySelector<HTMLButtonElement>("#rail-props")!;
const railRight = document.querySelector<HTMLElement>("#rail-right")!;
const treeEdge = document.querySelector<HTMLElement>("#tree-edge")!;

let editor: import("monaco-editor").editor.IStandaloneCodeEditor | null = null;
let lib: Monaco | null = null;
const files = new Map<string, OpenFile>(); // by "root|path"
const shown = new Map<string, string>(); // which file each project last showed
const openTabs = new Map<string, string[]>(); // the files open in each project, in the order of their tabs
let askingClose = ""; // the unsaved file whose × was clicked once ("root|path")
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
/** True when some file of the shown project has edits that are not on disk yet. */
const anyDirty = () => [...files.values()].some((file) => file.root === root && isDirty(file));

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
  // The toolbox and the properties belong to the designer: their icons show only with it.
  railTools.hidden = railRight.hidden = !design;
  designer = null;
  if (!design || !file) return;
  const model = file.model;
  // The designer works on the editor's text: its changes are ordinary edits there (Ctrl+Z undoes them).
  const Range = lib!.monaco.Range;
  designer = mountDesigner(designHost, {
    text: () => model.getValue(),
    line: (index) => model.getLineContent(index + 1),
    name: file.path.split("/").pop()!.replace(/\.designer\.cs$/i, ""),
    openHandler: (handler, args) => void openHandler(file.path.replace(/\.designer\.cs$/i, ".cs"), handler, args),
    showCode(line) {
      showDesign(false);
      reveal(line);
    },
    rename: (from, to) => void renameControl(file, from, to),
    apply(edits) {
      // All edits are given against the text as it is now; the editor applies them in one go.
      const ops = edits.map((edit) => {
        const row = edit.line + 1;
        const end = model.getLineMaxColumn(row);
        if (edit.removeTo !== undefined) {
          // Delete whole lines, or put other text in their place.
          return edit.text ? { range: new Range(row, 1, edit.removeTo + 1, model.getLineMaxColumn(edit.removeTo + 1)), text: edit.text } : { range: new Range(row, 1, edit.removeTo + 2, 1), text: "" };
        }
        return edit.insert ? { range: new Range(row, end, row, end), text: `\n${edit.text}` } : { range: new Range(row, 1, row, end), text: edit.text };
      });
      model.pushStackElement();
      model.pushEditOperations([], ops, () => null);
      model.pushStackElement();
    },
  }, { tools: railTools, props: railProps });
  void designer.refresh();
}

/** The row of tabs above the editor: one for every open file of the shown project. */
function renderTabs() {
  tabsEl.replaceChildren();
  for (const path of openTabs.get(root) ?? []) {
    const file = files.get(`${root}|${path}`);
    if (!file) continue;
    const key = `${root}|${path}`;
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "file-tab";
    tab.title = path;
    tab.toggleAttribute("data-current", file === current);
    tab.toggleAttribute("data-dirty", isDirty(file));
    const label = document.createElement("span");
    label.textContent = path.split("/").pop()!;
    const close = document.createElement("span");
    close.className = "file-close";
    // An unsaved file asks once more before its edits are thrown away.
    const asking = askingClose === key;
    close.textContent = asking ? "?" : "×";
    close.title = asking ? t("Unsaved changes – click again to close without saving") : t("Close");
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      closeFile(path);
    });
    tab.append(label, close);
    tab.addEventListener("click", () => void openFile(path));
    // The middle button closes a tab, as in a browser.
    tab.addEventListener("auxclick", (event) => event.button === 1 && closeFile(path));
    tabsEl.append(tab);
  }
  tabsEl.querySelector("[data-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function closeFile(path: string) {
  const key = `${root}|${path}`;
  const file = files.get(key);
  if (!file) return;
  if (isDirty(file) && askingClose !== key) {
    askingClose = key;
    return renderTabs();
  }
  askingClose = "";
  const list = openTabs.get(root) ?? [];
  const index = list.indexOf(path);
  list.splice(index, 1);
  files.delete(key);
  if (file !== current) {
    file.model.dispose();
    return renderHead();
  }
  // The shown file goes: show its neighbour, or nothing when it was the last one.
  current = null;
  shown.delete(root);
  const next = list[Math.min(index, list.length - 1)];
  if (next) void openFile(next).then(() => file.model.dispose());
  else {
    editor?.setModel(null);
    file.model.dispose();
    showDesign(false);
    renderHead();
    for (const row of tree.querySelectorAll<HTMLElement>("[data-current]")) row.removeAttribute("data-current");
  }
}

/** Puts the cursor on a line of the code editor (counted from 0) and scrolls to it. */
function reveal(line: number, column = 1) {
  editor?.setPosition({ lineNumber: line + 1, column });
  editor?.revealLineInCenter(line + 1);
  editor?.focus();
}

/** Opens the form's code file at a handler; writes an empty method first when it is missing. */
async function openHandler(path: string, handler: string, args: string) {
  await openFile(path);
  const file = current;
  if (!file || file.path !== path) return; // the form has no code file next to it
  let line = findHandler(file.model.getValue(), handler);
  if (line < 0) {
    const method = handlerMethod(file.model.getValue(), handler, args);
    if (!method) return;
    const at = new lib!.monaco.Range(method.line + 1, 1, method.line + 1, 1);
    file.model.pushStackElement();
    file.model.pushEditOperations([], [{ range: at, text: `${method.text}\n` }], () => null);
    file.model.pushStackElement();
    line = findHandler(file.model.getValue(), handler);
  }
  // Two lines below the method's first line is its empty body: that is where you type.
  const body = Math.min(line + 2, file.model.getLineCount() - 1);
  reveal(body, file.model.getLineMaxColumn(body + 1));
}

/** Renames a control in the designer file and in the form's code (its handlers are renamed too). */
async function renameControl(file: OpenFile, from: string, to: string) {
  const rewrite = (model: Model) => {
    const next = renamed(model.getValue(), from, to);
    if (next === model.getValue()) return;
    model.pushStackElement();
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: next }], () => null);
    model.pushStackElement();
  };
  rewrite(file.model);
  try {
    rewrite((await load(file.path.replace(/\.designer\.cs$/i, ".cs"))).model);
  } catch {
    // The form has no code file next to it: only the designer file is changed.
  }
  renderHead();
}

function showNote(text: string) {
  designBtn.hidden = true;
  nameEl.textContent = text;
  saveBtn.disabled = !anyDirty();
  nameEl.removeAttribute("data-dirty");
}

function renderHead() {
  renderTabs();
  designBtn.hidden = !current || !isFormFile(current.path);
  if (!current) return showNote(t("Pick a file on the left."));
  nameEl.textContent = ""; // the tabs say which file is shown; this place is for notes and errors
  // Save writes every edited file of the project (the designer also edits the form's code file).
  saveBtn.disabled = !anyDirty();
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

/** Reads a file of the shown project into the editor's memory, without showing it. */
async function load(path: string): Promise<OpenFile> {
  const key = `${root}|${path}`;
  let file = files.get(key);
  await ensureEditor();
  const text = await invoke<string>("read_text_file", { root, path });
  if (!file) {
    // The address tells Monaco the language (by the file's extension).
    const uri = lib!.monaco.Uri.file(`${root}/${path}`);
    const model = lib!.monaco.editor.getModel(uri) ?? lib!.monaco.editor.createModel(text, undefined, uri);
    file = { root, path, model, savedVersion: model.getAlternativeVersionId() };
    files.set(key, file);
    // Every file in memory has a tab, also one the designer opened only to edit (so its dot is seen).
    const list = openTabs.get(root) ?? [];
    if (!list.includes(path)) list.push(path);
    openTabs.set(root, list);
  } else if (!isDirty(file) && file.model.getValue() !== text) {
    // The agent (or another program) changed the file meanwhile and we have no edits of our own.
    file.model.setValue(text);
    file.savedVersion = file.model.getAlternativeVersionId();
  }
  return file;
}

async function openFile(path: string) {
  let file: OpenFile;
  try {
    file = await load(path);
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

async function saveFile(file: OpenFile) {
  if (!isDirty(file)) return;
  await invoke("write_text_file", { root: file.root, path: file.path, text: file.model.getValue() });
  file.savedVersion = file.model.getAlternativeVersionId();
}

async function save() {
  try {
    for (const file of files.values()) if (file.root === root) await saveFile(file);
    renderHead();
  } catch (error) {
    showNote(t(String(error)));
  }
}

// --- Run: build and start the project, and show what it prints ---

type Run = { lines: string[]; running: boolean; stopped: boolean; status: string };
const runs = new Map<string, Run>(); // by project folder
const MAX_LINES = 2000;
const runBtn = document.querySelector<HTMLButtonElement>("#run-btn")!;
const runOut = document.querySelector<HTMLElement>("#run-out")!;
const runLog = document.querySelector<HTMLElement>("#run-log")!;
const runStatus = document.querySelector<HTMLElement>("#run-status")!;

function renderRun(scroll = true) {
  const run = runs.get(root);
  runBtn.textContent = run?.running ? t("■ Stop") : t("▶ Run");
  runBtn.toggleAttribute("data-running", !!run?.running);
  if (!run) {
    runOut.hidden = true;
    return;
  }
  runStatus.textContent = run.status;
  runLog.textContent = run.lines.join("\n");
  if (scroll) runLog.scrollTop = runLog.scrollHeight;
}

/** The Run button: starts the project, or stops it when it is running. */
async function runProject() {
  const where = root;
  if (!where) return;
  const running = runs.get(where);
  if (running?.running) {
    running.stopped = true;
    await invoke("stop_project", { root: where });
    return;
  }
  const run: Run = { lines: [], running: true, stopped: false, status: t("Building…") };
  runs.set(where, run);
  runOut.hidden = false;
  renderRun();
  try {
    // The build reads the files from disk, so everything edited in this project is saved first.
    for (const file of files.values()) if (file.root === where) await saveFile(file);
    renderHead();
    const project = await invoke<string>("run_project", { root: where });
    if (run.running) run.status = t("Running {0}", project);
  } catch (error) {
    run.running = false;
    run.status = t(String(error));
  }
  if (root === where) renderRun();
}

void listen<{ root: string; line: string }>("run-output", ({ payload }) => {
  const run = runs.get(payload.root);
  if (!run) return;
  run.lines.push(payload.line);
  if (run.lines.length > MAX_LINES) run.lines.splice(0, run.lines.length - MAX_LINES);
  if (payload.root === root && !runOut.hidden) renderRun();
});
void listen<{ root: string; code: number | null }>("run-exit", ({ payload }) => {
  const run = runs.get(payload.root);
  if (!run) return;
  run.running = false;
  run.status = run.stopped ? t("Stopped.") : payload.code === 0 ? t("Finished.") : t("Ended with an error (code {0}).", String(payload.code ?? "?"));
  if (payload.root === root) renderRun();
});
runBtn.addEventListener("click", () => void runProject());
splitter(document.querySelector<HTMLElement>("#run-edge")!, runOut, "agentnook.run.height", { edge: "top", min: 60, max: 600, initial: 150 });
splitter(treeEdge, tree, "agentnook.tree.width", { edge: "right", min: 110, max: 520, initial: 190 });

// The folder icon on the left edge shows or hides the tree of files.
const TREE_KEY = "agentnook.tree.hidden";
function showTree(on: boolean) {
  tree.hidden = treeEdge.hidden = !on;
  railTree.setAttribute("aria-pressed", String(on));
}
showTree(localStorage.getItem(TREE_KEY) !== "1");
railTree.addEventListener("click", () => {
  const on = !!tree.hidden;
  showTree(on);
  remember(TREE_KEY, on ? "0" : "1");
});
document.querySelector("#run-close")!.addEventListener("click", () => (runOut.hidden = true));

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
    runOut.hidden = !runs.get(root)?.running;
    renderRun();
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
  const passes = event.key === "F11" || event.key === "F5" || (event.ctrlKey && event.key.toLowerCase() === "e");
  if (!passes) event.stopPropagation();
});

// Ctrl+E switches between the conversation and the files.
document.addEventListener("keydown", (event) => {
  // F5 starts the project, as in Visual Studio (and must not reload our own window).
  if (event.key === "F5" && isOpen()) {
    event.preventDefault();
    void runProject();
  }
  if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === "e") {
    event.preventDefault();
    toggleFiles();
  }
});
// Keys pressed inside the editor belong to the editor: Ctrl+D, Ctrl+N or Esc must not delete
// a chat or hide the window while you are typing code. (Ctrl+E and F11 still get through.)
host.addEventListener("keydown", (event) => {
  const passes = event.key === "F11" || event.key === "F5" || (event.ctrlKey && event.key.toLowerCase() === "e");
  if (!passes) event.stopPropagation();
});
// Coming back to the window: the agent may have changed the open file meanwhile.
window.addEventListener("focus", () => {
  if (isOpen() && current && !isDirty(current)) void openFile(current.path);
});
