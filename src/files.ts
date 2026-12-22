// The Files view: the active tab's project as a tree of folders, and a code editor next to it.
// It takes the place of the conversation (the input box stays, so you can keep talking to the agent).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mountDesigner } from "./designer";
import { mountProject, mountSettings } from "./project-view";
import { projectProp, safeNamespace, settingsCode, withSettingsItems, writeSettings } from "./project-model";
import { findHandler, formTemplate, handlerMethod, namespaceOf, renamed } from "./designer-model";
import { openDocument, openPicture } from "./popup";
import { buildTrouble, isChatFolder, isPicturePath, localUrl, nestedFiles, parseBuildLine, quoteCode, relativeTo } from "./format";
import { registerCSharp } from "./csharp";
import { iconKind, iconUrl } from "./file-icons";
import { saveChat } from "./export";
import { installLsp, lspKindOf, lspState, setupLsp, startLsp, type LspKind } from "./lsp";
import { setUnsavedCounter } from "./unsaved";
import { splitter } from "./splitter";
import { syncTerminal } from "./terminal";
import { appEl, input } from "./dom";
import { t } from "./i18n";
import { active } from "./state";
import { remember } from "./store";
import { open as pickFile } from "@tauri-apps/plugin-dialog";

type Entry = { name: string; dir: boolean };
type Monaco = typeof import("./monaco");
type Model = import("monaco-editor").editor.ITextModel;
/** An open file: its text in the editor and the version that is on disk (to know about unsaved edits). */
type OpenFile = {
  root: string;
  path: string;
  model: Model;
  savedVersion: number;
  /** The text as it was on disk when we last read or wrote it – to notice changes made elsewhere. */
  disk: string;
  /** Set when the file changed on disk while it has edits here: the text that is on disk now. */
  conflict?: string;
};

const view = document.querySelector<HTMLElement>("#files")!;
const tree = document.querySelector<HTMLElement>("#tree")!;
const host = document.querySelector<HTMLElement>("#code-host")!;
const nameEl = document.querySelector<HTMLElement>("#file-name")!;
const saveBtn = document.querySelector<HTMLButtonElement>("#file-save")!;
const formatBtn = document.querySelector<HTMLButtonElement>("#format-btn")!;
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

// Autosave: edits are written to disk a moment after you stop typing (and when you leave the window).
const AUTOSAVE_KEY = "agentnook.autosave";
export const isAutosaveOn = () => localStorage.getItem(AUTOSAVE_KEY) !== "0";
export function setAutosave(on: boolean) {
  remember(AUTOSAVE_KEY, on ? "1" : "0");
  if (on) void save();
}
let autosaveTimer = 0;
function autosaveSoon() {
  clearTimeout(autosaveTimer);
  if (isAutosaveOn()) autosaveTimer = window.setTimeout(() => void save(), 1000);
}
// Leaving the window (to try the program, to look something up): save at once.
window.addEventListener("blur", () => isAutosaveOn() && editor && anyDirty() && void save());

const isOpen = () => !view.hidden;
const isDirty = (file: OpenFile) => file.model.getAlternativeVersionId() !== file.savedVersion;
/** True when some file of the shown project has edits that are not on disk yet. */
const anyDirty = () => [...files.values()].some((file) => file.root === root && isDirty(file));
// Closing a tab or quitting the app asks before unsaved edits are lost (tabs.ts, window.ts).
setUnsavedCounter((where) => [...files.values()].filter((file) => (!where || file.root === where) && isDirty(file)).length);
export const currentRoot = () => root;
/** The path of the file shown in the editor (inside the project), or null. */
export const currentFile = () => (current && current.root === root ? current.path : null);
// Other panels (the page preview) follow what happens here: another project, another file, a save.
type FilesEvent = "project" | "file" | "saved" | "targets";
const watchers: ((what: FilesEvent) => void)[] = [];
export const onFilesChange = (watcher: (what: FilesEvent) => void) => void watchers.push(watcher);
const tell = (what: FilesEvent) => watchers.forEach((watcher) => watcher(what));
export const filesOpen = () => isOpen();
const under = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

// --- The form designer: a WinForms *.Designer.cs can be shown as a picture of the form ---

// Settings.Designer.cs and Resources.Designer.cs are generated classes, not forms.
const isFormFile = (path: string) => /\.designer\.cs$/i.test(path) && !/(^|\/)(settings|resources)\.designer\.cs$/i.test(path);
/** Files shown as a page instead of their text: a form, a project's properties, application settings. */
const pageKind = (path: string) => (isFormFile(path) ? "form" : /\.csproj$/i.test(path) ? "project" : /\.settings$/i.test(path) ? "settings" : null);

/** Puts new text into a file as one edit (Ctrl+Z takes it back). */
function replaceText(model: Model, next: string) {
  if (next === model.getValue()) return;
  model.pushStackElement();
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text: next }], () => null);
  model.pushStackElement();
}

/** Opens the application settings of the project file `project`; makes them when there are none. */
async function openSettings(project: OpenFile) {
  const folder = project.path.includes("/") ? `${project.path.slice(0, project.path.lastIndexOf("/"))}/` : "";
  const path = `${folder}Properties/Settings.settings`;
  try {
    await invoke<string>("read_text_file", { root, path });
  } catch {
    // None yet: the settings file, its class and the lines Visual Studio keeps in the project.
    const name = project.path.split("/").pop()!.replace(/\.csproj$/i, "");
    const file = { namespace: `${projectProp(project.model.getValue(), "RootNamespace") || safeNamespace(name)}.Properties`, className: "Settings", items: [] };
    try {
      await invoke("create_dir", { root, path: `${folder}Properties` }).catch(() => {}); // may be there already
      await invoke("create_file", { root, path, text: writeSettings(file) });
      await invoke("create_file", { root, path: `${folder}Properties/Settings.Designer.cs`, text: settingsCode(file) }).catch(() => {});
    } catch (error) {
      return showNote(t(String(error)));
    }
    replaceText(project.model, withSettingsItems(project.model.getValue()));
    refreshFiles();
  }
  await openFile(path);
}
let designer: { refresh(): Promise<void> } | null = null;
let refreshTimer = 0;

/** Switches the open file between its code and the designer. */
function showDesign(on: boolean) {
  hideDiff(); // whatever is shown next takes the comparison's place
  const file = current;
  const kind = on && file ? pageKind(file.path) : null;
  const design = kind === "form";
  designHost.hidden = !kind;
  host.hidden = !!kind;
  designBtn.setAttribute("aria-pressed", String(!!kind));
  // The toolbox and the properties belong to the designer: their icons show only with it.
  railTools.hidden = railRight.hidden = !design;
  designer = null;
  if (!kind || !file) return;
  const model = file.model;
  if (kind !== "form") {
    // A project's properties or its settings: a page of fields over the file's text.
    const mount = kind === "project" ? mountProject : mountSettings;
    designer = mount(designHost, {
      text: () => model.getValue(),
      replace: (next) => replaceText(model, next),
      name: file.path.split("/").pop()!.replace(/\.[^.]+$/, ""),
      openSettings: () => void openSettings(file),
      async writeClass(code) {
        const path = file.path.replace(/\.settings$/i, ".Designer.cs");
        try {
          replaceText((await load(path)).model, code);
        } catch {
          await invoke("create_file", { root, path, text: code }).catch(() => {});
          refreshFiles();
        }
        renderHead();
      },
    });
    return;
  }
  // The designer works on the editor's text: its changes are ordinary edits there (Ctrl+Z undoes them).
  const Range = lib!.monaco.Range;
  designer = mountDesigner(designHost, {
    text: () => model.getValue(),
    line: (index) => model.getLineContent(index + 1),
    name: file.path.split("/").pop()!.replace(/\.designer\.cs$/i, ""),
    references: async (text) => (await invoke<unknown[]>("search_text", { root, query: text, matchCase: true, ext: "csproj" })).length > 0,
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

// Which files each project had open, and whether the Files view was open: kept across restarts.
const STATE_KEY = "agentnook.files.state";
type KeptSide = { path: string; width?: number; size?: number };
type Kept = { open?: boolean; projects?: Record<string, { tabs: string[]; shown?: string; sides?: KeptSide[] }> };
function kept(): Kept {
  try {
    return JSON.parse(localStorage.getItem(STATE_KEY) ?? "{}") as Kept;
  } catch {
    return {};
  }
}
let keptText = localStorage.getItem(STATE_KEY) ?? "";
function keep() {
  const state = kept();
  state.open = isOpen();
  state.projects ??= {};
  if (root && openTabs.has(root)) state.projects[root] = { tabs: (openTabs.get(root) ?? []).slice(0, 30), shown: shown.get(root), sides: sides.filter((side) => side.root === root).map(({ path, width, size }) => ({ path, width, size })) };
  const text = JSON.stringify(state);
  if (text !== keptText) remember(STATE_KEY, (keptText = text));
}

/** Opens again the files a project had open last time (the ones that still exist). */
async function reopen(where: string, saved: { tabs: string[]; shown?: string; sides?: KeptSide[] }) {
  for (const path of saved.tabs) {
    if (root !== where) return;
    await load(path).catch(() => {});
  }
  if (root !== where) return;
  const last = saved.shown && files.has(`${where}|${saved.shown}`) ? saved.shown : openTabs.get(where)?.[0];
  if (last) await openFile(last);
  else renderHead();
  // The files that stood beside the main one stand there again.
  for (const side of saved.sides ?? []) {
    if (root !== where) return;
    if (files.has(`${where}|${side.path}`)) await openSide(side.path, side);
  }
}

/** At startup: the Files view opens again if it was open when the app was closed. */
export function restoreFilesView() {
  if (kept().open && active && isEditorOn() && !isOpen()) toggleFiles(true);
}

/** The row of tabs above the editor: one for every open file of the shown project. */
function renderTabs() {
  keep();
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
    tab.toggleAttribute("data-side", sides.some((side) => side.root === root && side.path === path));
    tab.addEventListener("click", () => (tabDragged ? (tabDragged = false) : void openFile(path)));
    tab.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const others = (openTabs.get(root) ?? []).filter((other) => other !== path).slice(0, 8);
      showTreeMenu(event, [
        [t("Open to the side"), () => void openSide(path)],
        ...others.map((other): [string, () => void] => [t("Compare with {0}", other.split("/").pop()!), () => void compareFiles(other, path)]),
        [t("Compare with a file from elsewhere…"), () => void compareOutside(path)],
        [t("Close"), () => closeFile(path)],
      ]);
    });
    // Dragged onto the right half of the editor, a tab opens there, beside the file that is shown.
    tab.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || (event.target as HTMLElement).closest(".file-close")) return;
      const [x, y] = [event.clientX, event.clientY];
      let far = false;
      const over = (e: PointerEvent) => {
        const frame = codeRow.getBoundingClientRect();
        return far && e.clientY > frame.top && e.clientY < frame.bottom && e.clientX > frame.left + frame.width / 2 && e.clientX < frame.right;
      };
      const move = (e: PointerEvent) => {
        if (Math.hypot(e.clientX - x, e.clientY - y) > 12) far = true;
        codeRow.toggleAttribute("data-drop", over(e));
      };
      const up = (e: PointerEvent) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        codeRow.removeAttribute("data-drop");
        if (!over(e)) return;
        tabDragged = true; // the click that follows must not also show the file in the main editor
        window.setTimeout(() => (tabDragged = false), 0);
        void openSide(path);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
    // The middle button closes a tab, as in a browser.
    tab.addEventListener("auxclick", (event) => event.button === 1 && closeFile(path));
    tabsEl.append(tab);
  }
  tabsEl.querySelector("[data-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function closeFile(path: string, force = false) {
  const key = `${root}|${path}`;
  const file = files.get(key);
  if (!file) return;
  if (!force && isDirty(file) && askingClose !== key) {
    askingClose = key;
    return renderTabs();
  }
  askingClose = "";
  // Its text is about to go: nothing may still be showing it.
  for (const side of sides.filter((one) => one.root === root && one.path === path)) closeSide(side);
  if (diffAgainst === file) closeDiff();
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
  formatBtn.hidden = true;
  nameEl.textContent = text;
  saveBtn.disabled = !anyDirty();
  nameEl.removeAttribute("data-dirty");
}

const conflictBar = document.querySelector<HTMLElement>("#file-conflict")!;
document.querySelector("#conflict-theirs")!.addEventListener("click", () => {
  const file = current;
  if (file?.conflict === undefined) return;
  file.model.setValue(file.conflict);
  file.disk = file.conflict;
  file.savedVersion = file.model.getAlternativeVersionId();
  file.conflict = undefined;
  renderHead();
});
document.querySelector("#conflict-mine")!.addEventListener("click", () => {
  const file = current;
  if (file?.conflict === undefined) return;
  file.disk = file.conflict; // from now on the disk version counts as seen: Save will overwrite it
  file.conflict = undefined;
  renderHead();
});

// --- the C# language server: offer, progress, failure (the bar under the tabs) ---

// "0" = the user does not want to be asked (each kind of server has its own answer)
const LSP_OFFER: Record<LspKind, string> = { csharp: "agentnook.lsp.offer", typescript: "agentnook.lsp.offer.ts" };
/** The kind of language server the shown file would use. */
const lspKind = (): LspKind | null => (current ? lspKindOf(current.path) : null);
const lspBar = document.querySelector<HTMLElement>("#lsp-bar")!;
const lspText = document.querySelector<HTMLElement>("#lsp-text")!;
const lspYes = document.querySelector<HTMLButtonElement>("#lsp-yes")!;
const lspNo = document.querySelector<HTMLButtonElement>("#lsp-no")!;
const lspDetail = new Map<string, string>(); // why it failed, by project and kind
const lspHidden = new Set<string>(); // failures the user waved away
lspYes.addEventListener("click", () => {
  const kind = lspKind();
  if (!kind) return;
  lspHidden.delete(`${root}|${kind}`);
  remember(LSP_OFFER[kind], "1");
  void installLsp(root, kind); // also the way to try again: installing is quick when it is already there
});
lspNo.addEventListener("click", () => {
  const kind = lspKind();
  if (!kind) return;
  if (lspState(root, kind) === "missing") remember(LSP_OFFER[kind], "0");
  else lspHidden.add(`${root}|${kind}`);
  renderLsp();
});
function renderLsp() {
  const kind = lspKind();
  if (!kind) return void (lspBar.hidden = true);
  const state = lspState(root, kind);
  const detail = t(lspDetail.get(`${root}|${kind}`) ?? "");
  const texts: Partial<Record<typeof state, string>> = kind === "csharp" ? {
    missing: t("Explanations, completion and errors while typing in C# need a language server (csharp-ls). It is downloaded once."),
    installing: t("Downloading the C# language server…"),
    starting: t("C#: loading the project…"),
    failed: t("The C# language server did not start: {0}", detail),
  } : {
    missing: t("Errors across files, completion and go to definition in TypeScript and JavaScript need a language server. It is downloaded once (about 30 MB)."),
    installing: t("Downloading the TypeScript language server…"),
    starting: t("TypeScript: loading the project…"),
    failed: t("The TypeScript language server did not start: {0}", detail),
  };
  const dismissed = state === "missing" ? localStorage.getItem(LSP_OFFER[kind]) === "0" : lspHidden.has(`${root}|${kind}`);
  lspBar.hidden = !texts[state] || dismissed;
  lspText.textContent = texts[state] ?? "";
  const asks = state === "missing" || state === "failed";
  lspYes.hidden = lspNo.hidden = !asks;
  lspYes.textContent = state === "failed" ? t("Try again") : t("Download");
}

function renderHead() {
  renderTabs();
  renderLsp();
  conflictBar.hidden = current?.conflict === undefined;
  const page = current ? pageKind(current.path) : null;
  designBtn.hidden = !page;
  designBtn.textContent = page === "project" ? t("Properties") : page === "settings" ? t("Table") : t("Design");
  tell("file");
  if (!current) return showNote(t("Pick a file on the left."));
  nameEl.textContent = ""; // the tabs say which file is shown; this place is for notes and errors
  formatBtn.hidden = false;
  // Save writes every edited file of the project (the designer also edits the form's code file).
  saveBtn.disabled = !anyDirty();
}

type MonacoLib = typeof import("monaco-editor");
const whenReady: ((monaco: MonacoLib) => void)[] = [];
/** Runs once the editor is loaded (at once when it already is) – for modules that add to it. */
export function onEditorReady(run: (monaco: MonacoLib) => void) {
  if (editor && lib) run(lib.monaco);
  else whenReady.push(run);
}

/**
 * What every code editor offers for the agent – the main one and those beside it. `pathOf` says
 * which file the editor shows, `place` is the element it sits in.
 */
function agentActions(ed: import("monaco-editor").editor.IStandaloneCodeEditor, pathOf: () => string | null, place: HTMLElement) {
  // Ctrl+L (also in the right-click menu): the selected code goes into the message for the agent,
  // with its file and lines. Without a selection just the place is written.
  ed.addAction({
    id: "agentnook.send",
    label: t("Send to the agent"),
    keybindings: [lib!.monaco.KeyMod.CtrlCmd | lib!.monaco.KeyCode.KeyL],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 0,
    run() {
      const model = ed.getModel();
      const path = pathOf();
      const picked = ed.getSelection();
      if (!model || !picked || !path) return;
      // A selection that ends at the very start of a line does not include that line.
      const last = picked.endColumn === 1 && picked.endLineNumber > picked.startLineNumber ? picked.endLineNumber - 1 : picked.endLineNumber;
      const quote = quoteCode(path, picked.startLineNumber, last, model.getValueInRange(picked));
      input.value += (input.value && !/\s$/.test(input.value) ? "\n" : "") + quote;
      input.dispatchEvent(new Event("input")); // the box grows, the send button wakes up
      input.focus();
    },
  });
  // Ctrl+K (also in the right-click menu): tell the agent what to change right here (inline.ts).
  ed.addAction({
    id: "agentnook.inline",
    label: t("Edit with the agent…"),
    keybindings: [lib!.monaco.KeyMod.CtrlCmd | lib!.monaco.KeyCode.KeyK],
    contextMenuGroupId: "navigation",
    contextMenuOrder: 0.1,
    run() {
      const model = ed.getModel();
      const path = pathOf();
      const picked = ed.getSelection();
      if (!model || !picked || !path) return;
      const to = picked.endColumn === 1 && picked.endLineNumber > picked.startLineNumber ? picked.endLineNumber - 1 : picked.endLineNumber;
      // The box goes just under the selection, so it does not cover the code it is about.
      const below = ed.getScrolledVisiblePosition({ lineNumber: to + 1, column: 1 });
      const top = place.getBoundingClientRect().top - place.closest(".code")!.getBoundingClientRect().top + Math.max(4, Math.min((below?.top ?? 0) + 4, place.clientHeight - 80));
      const detail = { path: path, from: picked.startLineNumber, to, code: model.getValueInRange(picked), top };
      window.dispatchEvent(new CustomEvent("nook-inline", { detail }));
    },
  });
}

/** Loads the editor on first use (it is a few MB, so the chat does not wait for it at start). */
async function ensureEditor() {
  if (editor) return;
  lib = await import("./monaco");
  editor = lib.createEditor(host);
  setupLsp(lib.monaco, (where, kind, state, detail) => {
    if (state === "failed") lspDetail.set(`${where}|${kind}`, detail ?? "");
    if (where === root) renderLsp();
  }, lib.builtInTs, async (where, path) => {
    // A rename reaches into other files: they get a tab, and everything is saved shortly after.
    if (where !== root) return;
    await load(path);
    renderTabs();
    window.setTimeout(() => (renderHead(), autosaveSoon()), 300);
  });
  for (const ready of whenReady.splice(0)) ready(lib.monaco);
  registerCSharp(lib.monaco, {
    root: () => root,
    isOpen: (path) => files.has(`${root}|${path}`),
    open: (path, line, column) => void openAt(path, line, column),
  });
  editor.onDidChangeModelContent(() => {
    renderHead();
    autosaveSoon();
    // Typing in the code (or an undo) while the designer is open: redraw it shortly after.
    clearTimeout(refreshTimer);
    if (designer) refreshTimer = window.setTimeout(() => void designer?.refresh(), 250);
  });
  agentActions(editor, () => current?.path ?? null, host);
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
    // "Go to definition" may have made the model earlier, to peek into the file; it may be stale by now.
    if (model.getValue() !== text) model.setValue(text);
    file = { root, path, model, savedVersion: model.getAlternativeVersionId(), disk: text };
    files.set(key, file);
    // Every file in memory has a tab, also one the designer opened only to edit (so its dot is seen).
    const list = openTabs.get(root) ?? [];
    if (!list.includes(path)) list.push(path);
    openTabs.set(root, list);
  } else if (text !== file.disk) {
    if (isDirty(file)) {
      // Changed on disk and edited here: nobody's work is thrown away without asking.
      file.conflict = text;
    } else {
      // The agent (or another program) changed the file meanwhile and we have no edits of our own.
      file.model.setValue(text);
      file.savedVersion = file.model.getAlternativeVersionId();
      file.disk = text;
    }
  }
  return file;
}

/** Opens a PDF of a project in the PDF editor (its code is loaded on first use). */
export async function editPdf(folder: string, path: string) {
  const editor = await import("./pdf-editor");
  await editor.openPdfEditor(folder, path);
}

async function openFile(path: string) {
  // A picture is not text: it is shown large over the window instead of in the editor.
  if (isPicturePath(path)) {
    try {
      // The other pictures of the same folder come along: the arrows page through them.
      const where = root;
      const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
      const reader = (one: string) => async () =>
        URL.createObjectURL(new Blob([await invoke<ArrayBuffer>("read_picture", { path: `${where}\\${one.replace(/\//g, "\\")}` })]));
      const beside = [...tree.querySelectorAll<HTMLElement>("[data-path]")]
        .map((row) => row.dataset.path!)
        .filter((one) => isPicturePath(one) && one.startsWith(folder) && !one.slice(folder.length).includes("/"));
      const names = beside.includes(path) ? beside : [path];
      const all = names.map(reader);
      openPicture(all[names.indexOf(path)], all);
    } catch (error) {
      showNote(t(String(error)));
    }
    return;
  }
  // A PDF is shown in a pop-up too (the project's own little server hands it to the built-in viewer).
  if (/\.pdf$/i.test(path)) {
    try {
      const whole = `${root}\\${path.replace(/\//g, "\\")}`;
      const port = await invoke<number>("preview_serve", { root });
      const where = root;
      // `?${Date.now()}`: after an edit the viewer must not show the copy it remembers.
      openDocument(path.split("/").pop()!, `http://127.0.0.1:${port}/${path.split("/").map(encodeURIComponent).join("/")}?${Date.now()}`, () => void invoke("reveal_file", { path: whole }), () => void editPdf(where, path));
    } catch (error) {
      showNote(t(String(error)));
    }
    return;
  }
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
  const server = lspKindOf(path);
  if (server) void startLsp(root, server); // the language server starts with the first file of its language
  renderHead();
  // A form opens in the designer straight away; "Design" switches to its code and back.
  if (reopened && designer) void designer.refresh();
  else showDesign(!!pageKind(path));
  for (const row of tree.querySelectorAll<HTMLElement>("[data-path]")) {
    row.toggleAttribute("data-current", row.dataset.path === path);
    if (row.dataset.path === path) row.hidden = false; // a tucked-away file shows while it is open
  }
}

async function saveFile(file: OpenFile) {
  if (!isDirty(file) || file.conflict !== undefined) return;
  // Look at the disk first: if someone changed the file since we read it, ask instead of overwriting.
  const onDisk = await invoke<string>("read_text_file", { root: file.root, path: file.path }).catch(() => file.disk);
  if (onDisk !== file.disk) {
    file.conflict = onDisk;
    return;
  }
  const text = file.model.getValue();
  await invoke("write_text_file", { root: file.root, path: file.path, text });
  file.savedVersion = file.model.getAlternativeVersionId();
  file.disk = text;
  if (file.root === root) tell("saved");
}

/** Opens a file of the active tab's project in the editor (and the Files view, when it is closed). `line` counts from 1. */
export async function showFile(path: string, line?: number) {
  if (!active || !isEditorOn()) return;
  if (!isOpen()) {
    opensItself = true;
    toggleFiles(true);
    opensItself = false;
  }
  if (line) await openAt(path, line - 1);
  else await openFile(path);
}

/** Opens a file at a place in its code (line and column counted from 0 and 1) – for errors and search hits. */
export async function openAt(path: string, line: number, column = 1) {
  await openFile(path);
  if (current?.path !== path) return;
  showDesign(false); // a form opens in the designer; a place in the code needs the code
  reveal(line, column);
}

/** Saves every edited file of the shown project (before Git or the agent reads the disk). */
export const saveProject = () => save();
async function save() {
  try {
    for (const file of files.values()) if (file.root === root) await saveFile(file);
    renderHead();
  } catch (error) {
    showNote(t(String(error)));
  }
}

// --- Comparing: what the agent changed in a file – the old text against the one in the editor ---

const diffHost = document.querySelector<HTMLElement>("#diff-host")!;
const diffBar = document.querySelector<HTMLElement>("#diff-bar")!;
let differ: import("monaco-editor").editor.IStandaloneDiffEditor | null = null;
let diffPath: string | null = null;
const spare: Model[] = []; // texts made only for the comparison
let diffAgainst: OpenFile | null = null; // two files of the project are compared: this one is on the left
// Ctrl + wheel in a comparison: the size of the letters of each side (left, right), and whether both follow.
const diffSizes = [13, 13];
const DIFF_LINK_KEY = "agentnook.diff.zoomlink";
const diffLink = document.querySelector<HTMLButtonElement>("#diff-link")!;
diffLink.setAttribute("aria-pressed", String(localStorage.getItem(DIFF_LINK_KEY) === "1"));
diffLink.addEventListener("click", () => {
  const on = diffLink.getAttribute("aria-pressed") !== "true";
  diffLink.setAttribute("aria-pressed", String(on));
  remember(DIFF_LINK_KEY, on ? "1" : "0");
});
let diffBack: string | null = null; // the file to show again when the comparison of two files closes
let diffPlain = false; // the comparison only shows (Git): nothing to accept or put back
let opensItself = false; // the view is being opened to show one file: do not reopen the last one

function hideDiff() {
  if (diffPath === null) return;
  diffPath = null;
  diffAgainst = null;
  diffHost.hidden = diffBar.hidden = true;
  differ?.setModel(null);
  for (const model of spare.splice(0)) model.dispose();
}

/** The file whose changes are being looked at, or null. */
export const shownDiff = () => (diffPlain ? null : diffPath);

/** Back from the comparison to the plain file. */
export function closeDiff() {
  if (diffPath === null) return;
  const back = diffBack;
  diffBack = null;
  showDesign(!!current && !!pageKind(current.path));
  if (back && files.has(`${root}|${back}`)) void openFile(back);
}

/**
 * Shows a file of the active tab's project next to how it was before (`original`). The right
 * side is the real file: it can be edited and saved, and single changes taken back by the arrows
 * between the two sides. A deleted file shows only what was lost.
 */
export async function showDiff(ask: { path: string; original: string; deleted: boolean; note?: string; text?: string; against?: OpenFile }) {
  if (!active || !isEditorOn()) return;
  if (!isOpen()) {
    opensItself = true;
    toggleFiles(true);
    opensItself = false;
  }
  await ensureEditor();
  const here = root;
  // With `text` both sides are given (a commit from the history): nothing of it is the live file.
  const fixed = ask.deleted || ask.text !== undefined;
  if (!fixed) {
    await openFile(ask.path);
    if (root !== here || current?.path !== ask.path) return;
  }
  showDesign(false);
  const { monaco } = lib!;
  host.hidden = true;
  diffHost.hidden = diffBar.hidden = false;
  if (!differ) {
    differ = monaco.editor.createDiffEditor(diffHost, {
      automaticLayout: true,
      fontSize: 13,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      originalEditable: false,
    });
    const both = [differ.getOriginalEditor(), differ.getModifiedEditor()];
    both.forEach((one, side) => {
      one.getContainerDomNode().addEventListener("wheel", (event) => {
        if (!event.ctrlKey) return;
        event.preventDefault();
        event.stopPropagation();
        const together = diffLink.getAttribute("aria-pressed") === "true";
        for (const which of together ? [0, 1] : [side]) {
          diffSizes[which] = Math.min(40, Math.max(8, diffSizes[which] + (event.deltaY < 0 ? 1 : -1)));
          both[which].updateOptions({ fontSize: diffSizes[which] });
        }
      }, { capture: true, passive: false });
    });
    for (const one of [differ.getModifiedEditor(), differ.getOriginalEditor()]) {
      one.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
      one.onDidChangeModelContent(() => diffAgainst && (renderHead(), autosaveSoon()));
    }
  }
  // The address tells Monaco the language; its scheme keeps the language server away from it.
  const temporary = (text: string, side: string) => {
    const uri = monaco.Uri.from({ scheme: `nook-${side}`, path: `/${ask.path}` });
    monaco.editor.getModel(uri)?.dispose();
    const model = monaco.editor.createModel(text, undefined, uri);
    spare.push(model);
    return model;
  };
  differ.setModel({ original: ask.against?.model ?? temporary(ask.original, "before"), modified: fixed ? temporary(ask.text ?? "", "after") : current!.model });
  // Two files compared: both are real, both can be edited. Otherwise the left side is only "how it was".
  differ.updateOptions({ readOnly: fixed, originalEditable: !!ask.against });
  // The options above are handed to both sides anew: each gets back the size its reader chose.
  differ.getOriginalEditor().updateOptions({ fontSize: diffSizes[0] });
  differ.getModifiedEditor().updateOptions({ fontSize: diffSizes[1] });
  diffPath = ask.path;
  diffAgainst = ask.against ?? null;
  // With a `note` the bar only says what is compared; otherwise changes.ts fills it in.
  diffPlain = ask.note !== undefined;
  for (const id of ["#diff-revert", "#diff-accept"]) diffBar.querySelector<HTMLElement>(id)!.hidden = diffPlain;
  if (diffPlain) diffBar.querySelector("#diff-text")!.textContent = ask.note!;
}

/**
 * Two files of the project next to each other with their differences marked (like Meld). Both
 * sides are the real files: they can be edited and saved, the arrows between them carry a
 * difference from the left file into the right one.
 */
export async function compareFiles(left: string, right: string, back = false) {
  if (left === right) return;
  await ensureEditor();
  const here = root;
  try {
    const against = await load(left);
    if (root !== here) return;
    // Started from two files standing side by side: closing the comparison shows the left one again, as before.
    diffBack = back ? left : null;
    const name = (path: string) => path.split("/").pop()!;
    await showDiff({ path: right, original: "", deleted: false, against, note: t("{0} ↔ {1} – both sides can be edited", name(left), name(right)) });
    renderTabs();
  } catch (error) {
    showNote(t(String(error)));
  }
}

// --- Files side by side ---
// The main editor shows one file; up to two more can stand to its right, each in a small editor
// of its own over the same text (so an edit here is the same edit there, and Save saves it).
type Side = { root: string; path: string; el: HTMLElement; compare: HTMLButtonElement; editor: import("monaco-editor").editor.IStandaloneCodeEditor; width?: number; size?: number };

/**
 * Compares a file of the project with any file of the computer (another project, a backup).
 * The outside file is only read: it is shown on the left and cannot be edited here.
 */
async function compareOutside(path: string) {
  const picked = await pickFile({ multiple: false, title: t("Compare with a file from elsewhere…") });
  if (typeof picked !== "string") return;
  try {
    const bytes = new Uint8Array(await invoke<ArrayBuffer>("read_picture", { path: picked }));
    if (bytes.length > 4_000_000 || bytes.subarray(0, 4000).includes(0)) return showNote(t("This is not a text file."));
    const name = (one: string) => one.split(/[\\/]/).pop()!;
    await showDiff({ path, original: new TextDecoder().decode(bytes), deleted: false, note: t("{0} (from elsewhere, read only) ↔ {1}", name(picked), name(path)) });
  } catch (error) {
    showNote(t(String(error)));
  }
}
const sides: Side[] = [];
let tabDragged = false;
const codeRow = document.createElement("div");
codeRow.className = "code-row";
// The main editor has a small head of its own while files stand beside it, so all of them start on one line.
const mainCol = document.createElement("div");
mainCol.className = "code-main";
const mainHead = document.createElement("div");
mainHead.className = "side-head";
mainHead.hidden = true;
const mainName = document.createElement("span");
const mainAlone = document.createElement("button");
mainAlone.type = "button";
mainAlone.className = "icon";
mainAlone.textContent = t("Only this file");
mainAlone.title = t("Close the files beside it");
mainAlone.addEventListener("click", () => {
  for (const side of sides.filter((one) => one.root === root)) closeSide(side);
  renderTabs();
});
mainHead.append(mainName, mainAlone);
host.before(codeRow);
mainCol.append(mainHead, host);
codeRow.append(mainCol);

/** The heads over the editors: shown while something stands beside the main one. */
function renderSides() {
  const mine = sides.filter((side) => side.root === root);
  mainHead.hidden = !mine.length;
  mainName.textContent = current?.path.split("/").pop() ?? "";
  mainName.title = current?.path ?? "";
  for (const side of sides) {
    side.el.hidden = side.root !== root;
    // Comparing needs two different files.
    side.compare.disabled = !current || current.path === side.path;
  }
}

function closeSide(side: Side) {
  side.editor.setModel(null);
  side.editor.dispose();
  side.el.remove();
  sides.splice(sides.indexOf(side), 1);
  renderSides();
}

async function openSide(path: string, like: { width?: number; size?: number } = {}) {
  await ensureEditor();
  const here = root;
  let file: OpenFile;
  try {
    file = await load(path);
  } catch (error) {
    return showNote(t(String(error)));
  }
  if (root !== here) return;
  const mine = sides.filter((side) => side.root === root);
  const there = mine.find((side) => side.path === path);
  if (there) return there.editor.focus();
  if (mine.length >= 2) closeSide(mine[mine.length - 1]); // three files next to each other is the most
  const el = document.createElement("div");
  el.className = "code-side";
  const head = document.createElement("div");
  head.className = "side-head";
  const label = document.createElement("span");
  label.textContent = path.split("/").pop()!;
  label.title = path;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "icon";
  close.textContent = "×";
  close.title = t("Close this side");
  const compare = document.createElement("button");
  compare.type = "button";
  compare.className = "icon";
  compare.textContent = t("Compare");
  compare.title = t("Show the differences between this file and the one on the left");
  compare.addEventListener("click", () => current && void compareFiles(current.path, path, true));
  const body = document.createElement("div");
  body.className = "side-body";
  head.append(label, compare, close);
  // The edge between it and its left neighbour: dragged, it makes this side wider or narrower.
  const edge = document.createElement("div");
  edge.className = "side-edge";
  el.append(edge, head, body);
  codeRow.append(el);
  const { monaco } = lib!;
  const side: Side = { root, path, el, compare, editor: null!, width: like.width, size: like.size };
  const fit = () => (el.style.flex = side.width ? `0 0 ${side.width}px` : "1");
  fit();
  edge.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    edge.setPointerCapture(event.pointerId);
    const [x, wide] = [event.clientX, el.offsetWidth];
    // The main editor keeps at least 160 points, whatever stands beside it.
    const most = wide + mainCol.offsetWidth - 160;
    const move = (e: PointerEvent) => {
      side.width = Math.round(Math.min(Math.max(120, most), Math.max(120, wide - (e.clientX - x))));
      fit();
    };
    const up = () => {
      edge.removeEventListener("pointermove", move);
      edge.removeEventListener("pointerup", up);
      keep();
    };
    edge.addEventListener("pointermove", move);
    edge.addEventListener("pointerup", up);
  });
  edge.addEventListener("dblclick", () => ((side.width = undefined), fit(), keep())); // back to an even share
  const made = lib!.createEditor(body, like.size ?? 13, (size) => ((side.size = size), keep()));
  side.editor = made;
  agentActions(made, () => path, body);
  made.setModel(file.model);
  made.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
  made.onDidChangeModelContent(() => (renderHead(), autosaveSoon()));
  sides.push(side);
  close.addEventListener("click", () => (closeSide(side), renderTabs()));
  // A side view needs the code editor in the main place (not a designer or a comparison) to stand beside.
  if (host.hidden) showDesign(false);
  renderTabs();
  renderSides();
  made.focus();
}
// Each project has its own side views: only those of the shown project are seen.
onFilesChange((what) => {
  if (what === "project" || what === "file") renderSides();
});

/**
 * The files on disk may have changed (the agent worked, or files were put back): open files
 * without edits of their own take the new text, files that are gone close, the tree is read again.
 */
export async function syncWithDisk() {
  if (!isOpen() || !editor) return;
  const here = root;
  for (const file of [...files.values()]) {
    if (file.root !== here || file.conflict !== undefined) continue;
    try {
      await load(file.path);
    } catch {
      if (root === here && !isDirty(file)) closeFile(file.path, true);
    }
    if (root !== here) return;
  }
  renderHead();
  if (designer) void designer.refresh();
  void refreshTree();
}

// --- Run: build and start the project, and show what it prints ---
// A project can have several things running at once (its API and its web front end): each has
// a tab in the output panel.

type Run = { root: string; id: string; label: string; lines: string[]; running: boolean; stopped: boolean; status: string; previewed?: boolean };
const runs = new Map<string, Run>(); // by "project folder|target id"
const shownRun = new Map<string, string>(); // whose output each project shows (a key of `runs`)
const runKey = (where: string, id: string) => `${where}|${id}`;
const runsOf = (where: string) => [...runs.values()].filter((run) => run.root === where);
const MAX_LINES = 2000;
const runBtn = document.querySelector<HTMLButtonElement>("#run-btn")!;
const runOut = document.querySelector<HTMLElement>("#run-out")!;
const runLog = document.querySelector<HTMLElement>("#run-log")!;
const runStatus = document.querySelector<HTMLElement>("#run-status")!;
const runTabs = document.querySelector<HTMLElement>("#run-tabs")!;
const runFix = document.querySelector<HTMLButtonElement>("#run-fix")!;

/** The run whose output the panel shows for the current project. */
function shownRunOf(where: string): Run | undefined {
  const list = runsOf(where);
  return runs.get(shownRun.get(where) ?? "") ?? list[list.length - 1];
}

function renderRun(scroll = true) {
  // The button speaks about the target it would start: running → it stops that one.
  const picked = targetOf(root);
  const pickedRuns = picked ? runs.get(runKey(root, picked.id))?.running : runsOf(root).some((run) => run.running);
  runBtn.textContent = pickedRuns ? t("■ Stop") : t("▶ Run");
  runBtn.toggleAttribute("data-running", !!pickedRuns);
  const run = shownRunOf(root);
  if (!run) {
    runOut.hidden = true;
    return;
  }
  runTabs.replaceChildren();
  for (const one of runsOf(root)) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "file-tab";
    tab.title = one.label;
    tab.toggleAttribute("data-current", one === run);
    tab.toggleAttribute("data-running", one.running);
    const label = document.createElement("span");
    label.textContent = one.label || t("Run");
    const close = document.createElement("span");
    close.className = "file-close";
    close.textContent = "×";
    close.title = one.running ? t("Stop") : t("Close");
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      if (one.running) return void stopRun(one);
      runs.delete(runKey(one.root, one.id));
      renderRun();
    });
    tab.append(label, close);
    tab.addEventListener("click", () => {
      shownRun.set(root, runKey(one.root, one.id));
      renderRun();
    });
    runTabs.append(tab);
  }
  runStatus.textContent = run.status;
  runFix.hidden = run.running || !run.lines.some((line) => parseBuildLine(line)?.kind === "error");
  runLog.replaceChildren(...run.lines.map(logLine));
  if (scroll) runLog.scrollTop = runLog.scrollHeight;
}

/** One line of the output. An error or a warning that names a file can be clicked to go there. */
function logLine(text: string): HTMLElement {
  const line = document.createElement("div");
  line.textContent = text || " ";
  const problem = parseBuildLine(text);
  // A started web server says where it listens: a click shows that address in the preview.
  const address = problem ? null : localUrl(text);
  if (address) {
    line.className = "run-problem run-link";
    line.title = t("Show in the preview");
    line.addEventListener("click", () => {
      if (!getSelection()?.toString()) window.dispatchEvent(new CustomEvent("nook-preview", { detail: address }));
    });
  }
  if (!problem) return line;
  line.className = `run-problem run-${problem.kind}`;
  line.title = t("Open in the editor");
  line.addEventListener("click", () => {
    if (getSelection()?.toString()) return; // selecting text to copy is not a click
    void openAt(relativeTo(root, problem.path) ?? problem.path.replace(/\\/g, "/"), problem.line - 1, problem.column);
  });
  return line;
}

// What can be started in a project (a .NET program, npm scripts, cargo…) and which one was picked.
type Target = { id: string; label: string };
const TARGET_KEY = "agentnook.run.target"; // JSON: project folder → id of the target picked last
const runPick = document.querySelector<HTMLButtonElement>("#run-pick")!;
const targets = new Map<string, Target[]>();
function pickedIds(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(TARGET_KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}
/** The target the Run button starts: the one picked last, or the first offered. */
const targetOf = (where: string) => targets.get(where)?.find((one) => one.id === pickedIds()[where]) ?? targets.get(where)?.[0];

// The things that ran side by side last time (an API and its front end): one click starts them all again.
const SET_KEY = "agentnook.run.set"; // JSON: project folder → ids of those targets
function runSet(where: string): Target[] {
  let ids: string[] = [];
  try {
    ids = (JSON.parse(localStorage.getItem(SET_KEY) ?? "{}") as Record<string, string[]>)[where] ?? [];
  } catch {
    // a broken note is no note
  }
  const list = (targets.get(where) ?? []).filter((one) => ids.includes(one.id));
  return list.length > 1 ? list : [];
}
function keepRunSet(where: string) {
  const together = runsOf(where).filter((run) => run.running && run.id).map((run) => run.id);
  if (together.length < 2) return;
  let all: Record<string, string[]> = {};
  try {
    all = JSON.parse(localStorage.getItem(SET_KEY) ?? "{}") as Record<string, string[]>;
  } catch {
    // start afresh
  }
  remember(SET_KEY, JSON.stringify({ ...all, [where]: together }));
}

// The build configuration of a .NET program (Debug, Release, the project's own): a small list
// beside Run. Remembered for each target of each project.
const CONFIG_KEY = "agentnook.run.config"; // JSON: "folder|target id" → name
const runConfig = document.querySelector<HTMLSelectElement>("#run-config")!;
const isDotnet = (target?: Target) => !!target && target.id.startsWith("dotnet run ");
function pickedConfigs(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(CONFIG_KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}
/** The configuration Run, Debug and Build use for a project's picked target ("" = not a .NET program). */
export function runConfigOf(where: string, target = targetOf(where)): string {
  return isDotnet(target) ? (pickedConfigs()[`${where}|${target!.id}`] ?? "Debug") : "";
}
async function loadConfigs(where: string) {
  const target = targetOf(where);
  const names = isDotnet(target) ? await invoke<string[]>("run_configs", { root: where, target: target!.id }).catch(() => []) : [];
  if (where !== root) return;
  runConfig.hidden = !names.length || isChatFolder(where);
  const picked = runConfigOf(where);
  runConfig.replaceChildren(...names.map((name) => new Option(name, name)));
  // A configuration that is gone from the project falls back to the first one.
  runConfig.value = names.includes(picked) ? picked : (names[0] ?? "");
}
runConfig.addEventListener("change", () => {
  const target = targetOf(root);
  if (target) remember(CONFIG_KEY, JSON.stringify({ ...pickedConfigs(), [`${root}|${target.id}`]: runConfig.value }));
});

/** What Run would start in a project (the debugger offers itself for .NET programs). */
export const runTargetOf = (where: string): Target | undefined => targetOf(where);

/** Asks what the project offers; with more than one thing the small arrow beside Run lets you choose. */
async function loadTargets(where: string) {
  targets.set(where, await invoke<Target[]>("run_targets", { root: where }).catch(() => []));
  if (where !== root) return;
  const list = targets.get(where) ?? [];
  // The arrow is there to choose among several things, and for a .NET program also to build or clean it.
  runPick.hidden = (list.length < 2 && !list.some(isDotnet)) || isChatFolder(where);
  void loadConfigs(where);
  const first = targetOf(where);
  runBtn.title = first ? `${first.label} (F5)` : t("Build and start the project (F5)");
  tell("targets");
  renderRun(false);
}
// The arrow beside Run: everything the project can start. A click starts that one (others keep
// running) and makes it the one F5 starts; a running one is just shown.
runPick.addEventListener("click", (event) => {
  const where = root;
  const current = targetOf(where)?.id;
  const entries: [string, () => void][] = [];
  const together = runSet(where);
  const short = (label: string) => label.split(" — ")[0];
  if (together.some((one) => !runs.get(runKey(where, one.id))?.running)) {
    entries.push([t("▶ Start together: {0}", together.map((one) => short(one.label)).join(" + ")), async () => {
      for (const one of together) if (root === where) await runProject(false, one);
    }]);
  }
  const going = runsOf(where).filter((run) => run.running);
  if (going.length > 1) entries.push([t("■ Stop everything ({0})", String(going.length)), () => void Promise.all(going.map(stopRun))]);
  const picked = targetOf(where);
  if (isDotnet(picked) && !runs.get(runKey(where, picked!.id))?.running) {
    const name = short(picked!.label).replace(/^dotnet run /, "");
    entries.push([t("Build {0} ({1})", name, runConfigOf(where)), () => void runProject(false, picked, "build")]);
    entries.push([t("Rebuild (from scratch)"), () => void runProject(false, picked, "rebuild")]);
    entries.push([t("Clean (delete what was built)"), () => void runProject(false, picked, "clean")]);
  }
  showTreeMenu(event, entries.concat((targets.get(where) ?? []).map((one): [string, () => void] => {
    const running = runs.get(runKey(where, one.id))?.running;
    return [`${running ? "▶ " : one.id === current ? "● " : ""}${one.label}`, () => {
      remember(TARGET_KEY, JSON.stringify({ ...pickedIds(), [where]: one.id }));
      void loadTargets(where);
      if (!running) return void runProject(false);
      shownRun.set(where, runKey(where, one.id));
      runOut.hidden = false;
      renderRun();
    }];
  })));
});

async function stopRun(run: Run) {
  run.stopped = true;
  await invoke("stop_project", { root: run.root, target: run.id }).catch(() => {});
}

/** The Run button: starts the picked target of the project, or stops it when it is running. */
async function runProject(toggle = true, wanted?: Target, action: "run" | "build" | "rebuild" | "clean" = "run") {
  const where = root;
  if (!where) return;
  if (!targets.has(where)) await loadTargets(where);
  const target = wanted ?? targetOf(where);
  const key = runKey(where, target?.id ?? "");
  const running = runs.get(key);
  if (running?.running) return toggle ? stopRun(running) : undefined;
  const run: Run = { root: where, id: target?.id ?? "", label: target?.label ?? "", lines: [], running: true, stopped: false, status: t("Building…") };
  runs.set(key, run);
  shownRun.set(where, key);
  runOut.hidden = false;
  renderRun();
  try {
    // The build reads the files from disk, so everything edited in this project is saved first.
    for (const file of files.values()) if (file.root === where) await saveFile(file);
    renderHead();
    const config = runConfigOf(where, target);
    const started = await invoke<Target>("run_project", { root: where, target: target?.id ?? null, config: config || null, action });
    if (run.running) run.status = t("Running {0}", config ? `${started.label} · ${config}` : started.label);
    if (action === "run") keepRunSet(where);
  } catch (error) {
    run.running = false;
    run.status = t(String(error));
  }
  if (root === where) renderRun();
}

void listen<{ root: string; target: string; line: string }>("run-output", ({ payload }) => {
  const run = runs.get(runKey(payload.root, payload.target));
  if (!run) return;
  run.lines.push(payload.line);
  if (run.lines.length > MAX_LINES) run.lines.splice(0, run.lines.length - MAX_LINES);
  // A web front end announces its address: show it in the preview straight away (once per run).
  const address = !run.previewed && /^npm |manage\.py/.test(run.label) ? localUrl(payload.line) : null;
  if (address && payload.root === root && isOpen()) {
    run.previewed = true;
    window.dispatchEvent(new CustomEvent("nook-preview-auto", { detail: address }));
  }
  if (payload.root !== root || runOut.hidden || shownRunOf(root) !== run) return;
  // Add just the new line (redrawing everything on each line would be slow during a build).
  const atEnd = runLog.scrollTop + runLog.clientHeight >= runLog.scrollHeight - 30;
  runLog.append(logLine(payload.line));
  while (runLog.childElementCount > MAX_LINES) runLog.firstElementChild!.remove();
  if (atEnd) runLog.scrollTop = runLog.scrollHeight;
});
void listen<{ root: string; target: string; code: number | null }>("run-exit", ({ payload }) => {
  const run = runs.get(runKey(payload.root, payload.target));
  if (!run) return;
  run.running = false;
  run.status = run.stopped ? t("Stopped.") : payload.code === 0 ? t("Finished.") : t("Ended with an error (code {0}).", String(payload.code ?? "?"));
  const errors = run.lines.filter((line) => parseBuildLine(line)?.kind === "error").length;
  if (errors && !run.stopped) run.status += ` ${t("Click an error to go to it.")}`;
  if (payload.root === root) renderRun();
});
runBtn.addEventListener("click", () => void runProject());
// "Fix": the errors of the shown run go to the agent (each once – a build repeats them).
runFix.addEventListener("click", () => {
  const run = shownRunOf(root);
  if (!run) return;
  const seen = new Set<string>();
  const troubles = run.lines.flatMap((line) => {
    const trouble = buildTrouble(run.root, line);
    const key = trouble ? `${trouble.path}:${trouble.line}:${trouble.message}` : "";
    if (!trouble || trouble.kind !== "error" || seen.has(key)) return [];
    seen.add(key);
    return [trouble];
  });
  window.dispatchEvent(new CustomEvent("nook-fix", { detail: troubles }));
});
splitter(document.querySelector<HTMLElement>("#run-edge")!, runOut, "agentnook.run.height", { edge: "top", min: 60, max: 600, initial: 150 });
splitter(treeEdge, tree, "agentnook.tree.width", { edge: "right", min: 110, max: 520, initial: 190 });

// --- the conversation beside the files (instead of hidden behind them) ---

const CHAT_SIDE = "agentnook.files.chat";
const chatEdge = document.querySelector<HTMLElement>("#chat-edge")!;
const railChat = document.querySelector<HTMLButtonElement>("#rail-chat")!;
splitter(chatEdge, document.querySelector<HTMLElement>("#panes")!, "agentnook.files.chat.width", { edge: "left", min: 240, max: 1200, initial: 380 });
function showChatSide(on: boolean, save = true) {
  appEl.toggleAttribute("data-chat-side", on);
  railChat.setAttribute("aria-pressed", String(on));
  chatEdge.hidden = !on || !isOpen();
  if (save) remember(CHAT_SIDE, on ? "1" : "0");
}
railChat.addEventListener("click", () => showChatSide(!appEl.hasAttribute("data-chat-side")));
showChatSide(localStorage.getItem(CHAT_SIDE) === "1", false);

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
  const names = entries.map((entry) => entry.name);
  // Files that belong to another one (Form1.Designer.cs, Form1.resx) are tucked under it.
  const nested = nestedFiles(entries.filter((entry) => !entry.dir).map((entry) => entry.name));
  const ordered: [Entry, number][] = [];
  for (const entry of entries) {
    if (nested.has(entry.name)) continue;
    ordered.push([entry, depth]);
    for (const child of entries) if (nested.get(child.name) === entry.name) ordered.push([child, depth + 1]);
  }
  const parents = new Set(nested.values());
  for (const [entry, at] of ordered) {
    const full = path ? `${path}/${entry.name}` : entry.name;
    const row = document.createElement("button");
    row.type = "button";
    row.className = "tree-row";
    row.style.paddingLeft = `${8 + at * 12}px`;
    row.textContent = entry.name;
    row.title = full;
    // The picture is drawn by CSS (::before), so the row's text stays just the name.
    row.style.setProperty("--icon", iconUrl(iconKind(entry.name, entry.dir, names)));
    list.append(row);
    if (!entry.dir) {
      row.dataset.path = full;
      row.toggleAttribute("data-current", current?.root === root && current.path === full);
      const under = nested.get(entry.name);
      if (under) {
        // Shown only while its parent is unfolded – or while it is the open file.
        const parentFull = path ? `${path}/${under}` : under;
        row.dataset.under = parentFull;
        row.hidden = !expandedIn().has(`nest:${parentFull}`) && !row.hasAttribute("data-current");
      }
      if (parents.has(entry.name)) {
        const key = `nest:${full}`;
        row.dataset.nest = expandedIn().has(key) ? "open" : "closed";
        row.addEventListener("click", (event) => {
          // A click on the little arrow folds and unfolds; anywhere else opens the file.
          if (event.clientX - row.getBoundingClientRect().left > 8 + at * 12 + 14) return void openFile(full);
          const on = row.dataset.nest !== "open";
          row.dataset.nest = on ? "open" : "closed";
          if (on) expandedIn().add(key);
          else expandedIn().delete(key);
          for (const child of list.querySelectorAll<HTMLElement>("[data-under]")) if (child.dataset.under === full) child.hidden = !on;
        });
        continue;
      }
      row.addEventListener("click", () => void openFile(full));
      continue;
    }
    row.dataset.folder = full;
    const children = document.createElement("div");
    list.append(children);
    // Folders that were open stay open when the tree is drawn again (after a new file, a rename…).
    const open = (on: boolean) => {
      children.hidden = !on;
      row.dataset.dir = on ? "open" : "closed";
      if (on) expandedIn().add(full);
      else expandedIn().delete(full);
      if (on) void fillFolder(children, full, depth + 1); // also refreshes on every reopen
    };
    open(expandedIn().has(full));
    row.addEventListener("click", () => open(!!children.hidden));
  }
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "tree-empty";
    empty.style.paddingLeft = `${8 + depth * 12}px`;
    empty.textContent = t("empty");
    list.append(empty);
    // An empty chat folder: say what belongs here and offer the most likely first file.
    if (depth === 0 && isChatFolder(root) && active) {
      const tab = active;
      empty.textContent = t("Nothing here yet. Drop files into the window, or keep the conversation:");
      const keep = document.createElement("button");
      keep.type = "button";
      keep.className = "tree-row tree-action";
      keep.textContent = t("Save the chat here");
      keep.addEventListener("click", () => void saveChat(tab, ""));
      list.append(keep);
    }
  }
}

// --- Working with files in the tree: the right-click menu ---

const expanded = new Map<string, Set<string>>(); // the open folders of each project
function expandedIn(): Set<string> {
  let set = expanded.get(root);
  if (!set) expanded.set(root, (set = new Set()));
  return set;
}
const refreshTree = () => fillFolder(tree, "", 0);
let treeMenu: HTMLElement | null = null;
let compareFrom: { root: string; path: string } | null = null; // the file picked in the tree as the left side of a comparison
function closeTreeMenu() {
  treeMenu?.remove();
  treeMenu = null;
}

export const showMenu = (event: MouseEvent, entries: [string, () => void][]) => showTreeMenu(event, entries);
function showTreeMenu(event: MouseEvent, entries: [string, () => void][]) {
  closeTreeMenu();
  const menu = document.createElement("div");
  menu.className = "design-menu";
  for (const [label, run] of entries) {
    const item = document.createElement("button");
    item.type = "button";
    item.textContent = label;
    item.addEventListener("click", () => {
      closeTreeMenu();
      run();
    });
    menu.append(item);
  }
  const frame = view.getBoundingClientRect();
  Object.assign(menu.style, { left: `${event.clientX - frame.left}px`, top: `${event.clientY - frame.top}px` });
  view.append(menu);
  // Near the right or bottom edge the menu would be cut off: move it back inside.
  const left = Math.max(4, Math.min(event.clientX - frame.left, frame.width - menu.offsetWidth - 6));
  const top = Math.max(4, Math.min(event.clientY - frame.top, frame.height - menu.offsetHeight - 6));
  Object.assign(menu.style, { left: `${left}px`, top: `${top}px` });
  treeMenu = menu;
}
window.addEventListener("pointerdown", (event) => treeMenu && !treeMenu.contains(event.target as Node) && closeTreeMenu(), true);

/** A small field in the tree to type a name into; Enter confirms, Esc or a click elsewhere cancels. */
function askName(before: Element | null, parent: HTMLElement, depth: number, initial: string, done: (name: string) => void) {
  const input = document.createElement("input");
  input.className = "tree-input";
  input.spellcheck = false;
  input.value = initial;
  input.style.marginLeft = `${6 + depth * 12}px`;
  parent.insertBefore(input, before);
  input.focus();
  // Select the name without its extension, as file managers do.
  input.setSelectionRange(0, initial.includes(".") ? initial.lastIndexOf(".") : initial.length);
  let finished = false;
  const finish = (confirmed: boolean) => {
    if (finished) return;
    finished = true;
    const name = input.value.trim();
    input.remove();
    if (confirmed && name && name !== initial) done(name);
  };
  input.addEventListener("keydown", (event) => {
    event.stopPropagation(); // Esc here cancels the name, it must not hide the window
    if (event.key === "Enter") finish(true);
    if (event.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(false));
}

/** Runs a change to the files, shows what went wrong, and draws the tree again. */
async function change(work: () => Promise<void>) {
  try {
    await work();
  } catch (error) {
    nameEl.textContent = t(String(error));
  }
  await refreshTree();
}

/** The namespace new code in `folder` should use: the one its neighbours use, or the project's name. */
async function guessNamespace(folder: string): Promise<string> {
  for (const where of folder ? [folder, ""] : [""]) {
    const entries = await invoke<Entry[]>("list_dir", { root, path: where }).catch(() => []);
    for (const entry of entries.filter((e) => !e.dir && /\.cs$/i.test(e.name)).slice(0, 5)) {
      const code = await invoke<string>("read_text_file", { root, path: where ? `${where}/${entry.name}` : entry.name }).catch(() => "");
      const found = namespaceOf(code);
      if (found) return found;
    }
  }
  return (root.split(/[\\/]/).filter(Boolean).pop() ?? "App").replace(/\W/g, "_");
}

function createIn(folder: string, kind: "file" | "dir" | "form" | "pdf", row: HTMLElement | null) {
  const depth = folder ? folder.split("/").length : 0;
  if (folder) expandedIn().add(folder);
  // The field appears right under the folder's row (or at the top, for the project itself).
  const [parent, before] = row ? [row.parentElement!, row.nextElementSibling] : [tree, tree.firstElementChild];
  askName(before, parent, depth, kind === "form" ? "Form2" : kind === "pdf" ? t("Document") : "", (name) =>
    void change(async () => {
      const at = (file: string) => (folder ? `${folder}/${file}` : file);
      if (kind === "pdf") {
        // One empty page to start with; the editor opens on it straight away.
        const file = at(/\.pdf$/i.test(name) ? name : `${name}.pdf`);
        const where = root;
        const editor = await import("./pdf-editor");
        await editor.createPdf(where, file);
        return void editor.openPdfEditor(where, file);
      }
      if (kind === "dir") return void (await invoke("create_dir", { root, path: at(name) }));
      if (kind === "file") {
        await invoke("create_file", { root, path: at(name), text: "" });
        return void (await openFile(at(name)));
      }
      const form = name.replace(/\.cs$/i, "");
      if (!/^[A-Za-z_]\w*$/.test(form)) throw "That is not a valid name.";
      const files = formTemplate(await guessNamespace(folder), form);
      await invoke("create_file", { root, path: at(`${form}.cs`), text: files.code });
      await invoke("create_file", { root, path: at(`${form}.Designer.cs`), text: files.designer });
      await openFile(at(`${form}.Designer.cs`));
    }),
  );
}

/** The files open in the editor that are `path` itself or lie inside it. */
const openUnder = (path: string) => [...files.values()].filter((file) => file.root === root && under(file.path, path));

function renameEntry(path: string, row: HTMLElement) {
  const depth = path.split("/").length - 1;
  const name = path.split("/").pop()!;
  row.hidden = true;
  askName(row, row.parentElement!, depth, name, (next) =>
    void change(async () => {
      const affected = openUnder(path);
      if (affected.some(isDirty)) throw "Save the open files first.";
      const wasShown = current && under(current.path, path) ? current.path : null;
      const to = [...path.split("/").slice(0, -1), next].join("/");
      await invoke("rename_path", { root, from: path, to });
      for (const file of affected) closeFile(file.path, true);
      for (const folder of [...expandedIn()]) if (under(folder, path)) expandedIn().delete(folder);
      if (wasShown) await openFile(to + wasShown.slice(path.length));
    }),
  );
  // The row comes back when the name was not changed (the tree is redrawn otherwise).
  setTimeout(() => new MutationObserver((_, watcher) => { row.hidden = false; watcher.disconnect(); }).observe(row.parentElement!, { childList: true }));
}

function deleteEntry(path: string) {
  void change(async () => {
    await invoke("delete_path", { root, path });
    for (const file of openUnder(path)) closeFile(file.path, true);
  });
}

tree.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  const row = (event.target as HTMLElement).closest<HTMLElement>(".tree-row");
  const folder = row?.dataset.folder;
  const file = row?.dataset.path;
  const path = folder ?? file;
  // New things go into the clicked folder, next to the clicked file, or into the project itself.
  const into = folder ?? (file?.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
  const anchor = folder ? row! : null;
  const entries: [string, () => void][] = [
    [t("New file"), () => createIn(into, "file", anchor)],
    [t("New folder"), () => createIn(into, "dir", anchor)],
    [t("New form (WinForms)"), () => createIn(into, "form", anchor)],
    [t("New PDF document"), () => createIn(into, "pdf", anchor)],
  ];
  if (active) {
    const tab = active;
    entries.push([t("Save the chat here"), () => void saveChat(tab, into)]);
  }
  // Anything can be handed to Windows: a PDF opens in its reader, a folder in File Explorer.
  const outside = (reveal: boolean) => void invoke("open_outside", { root, path: path ?? "", reveal }).catch((error) => showNote(t(String(error))));
  if (file && /\.(cs|vb|fs)proj$/i.test(path ?? "")) entries.push([t("NuGet packages…"), () => window.dispatchEvent(new CustomEvent("nook-nuget", { detail: path }))]);
  if (file && /\.pdf$/i.test(path ?? "")) {
    const where = root;
    entries.push([t("Edit the PDF"), () => void editPdf(where, path!)]);
  }
  if (file && !/\.(pdf|png|jpe?g|gif|webp|bmp|ico)$/i.test(file)) {
    entries.push([t("Open to the side"), () => void openSide(file)]);
    if (compareFrom && compareFrom.root === root && compareFrom.path !== file) {
      const first = compareFrom.path;
      entries.push([t("Compare with {0}", first.split("/").pop()!), () => void compareFiles(first, file)]);
    }
    entries.push([t("Select for comparing"), () => {
      compareFrom = { root, path: file };
      for (const one of tree.querySelectorAll("[data-compare]")) one.removeAttribute("data-compare");
      row?.setAttribute("data-compare", "");
      nameEl.textContent = t("“{0}” is picked. Now right-click the other file → Compare with {0}.", file.split("/").pop()!);
    }]);
  }
  if (file) entries.push([t("Open in its program"), () => outside(false)]);
  entries.push([t("Show in File Explorer"), () => outside(!!path)]);
  if (path && row) {
    entries.push([t("Rename"), () => renameEntry(path, row)]);
    // Deleting asks once more: the menu is replaced by a single question.
    entries.push([t("Delete"), () => showTreeMenu(event, [[t("Move “{0}” to the Recycle Bin", path.split("/").pop()!), () => deleteEntry(path)], [t("Cancel"), () => {}]])]);
  }
  showTreeMenu(event, entries);
});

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
    runOut.hidden = !runsOf(root).some((run) => run.running);
    renderRun();
  }
  runBtn.hidden = isChatFolder(root); // a chat without a project has nothing to build and start
  syncTerminal();
  tell("project");
  runPick.hidden = true;
  void loadTargets(root);
  void fillFolder(tree, "", 0);
  const last = shown.get(root);
  const saved = openTabs.has(root) ? undefined : kept().projects?.[root];
  if (opensItself) renderHead();
  else if (saved?.tabs.length) void reopen(root, saved);
  else if (last) void openFile(last);
  else renderHead();
}

export function toggleFiles(open = !isOpen()) {
  if (open && (!active || !isEditorOn())) return;
  view.hidden = !open;
  appEl.toggleAttribute("data-files", open);
  filesBtn.setAttribute("aria-pressed", String(open));
  chatEdge.hidden = !open || !appEl.hasAttribute("data-chat-side");
  if (open) refreshFiles();
  else tell("project");
  keep();
}

filesBtn.hidden = !isEditorOn();
filesBtn.addEventListener("click", () => toggleFiles());
saveBtn.addEventListener("click", () => void save());
formatBtn.addEventListener("click", () => {
  // The same as Shift+Alt+F: the formatter of the file's language (HTML, CSS, JSON, XML, TS/JS, C# with its server).
  editor?.focus();
  void editor?.getAction("editor.action.formatDocument")?.run();
});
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
    // With Shift: the conversation beside the files (opens the files first when needed).
    if (!event.shiftKey) toggleFiles();
    else if (!isOpen()) (toggleFiles(true), showChatSide(true));
    else showChatSide(!appEl.hasAttribute("data-chat-side"));
  }
});
// Keys pressed inside the editor belong to the editor: Ctrl+D, Ctrl+N or Esc must not delete
// a chat or hide the window while you are typing code. (Ctrl+E and F11 still get through.)
diffHost.addEventListener("keydown", (event) => {
  const passes = event.key === "F11" || event.key === "F5" || (event.ctrlKey && event.key.toLowerCase() === "e");
  if (!passes) event.stopPropagation();
});
host.addEventListener("keydown", (event) => {
  const passes = event.key === "F11" || event.key === "F5" || (event.ctrlKey && event.key.toLowerCase() === "e");
  if (!passes) event.stopPropagation();
});
// Coming back to the window: the agent may have changed the open file meanwhile.
window.addEventListener("focus", () => {
  const file = current;
  if (!isOpen() || !file || file.root !== root || file.conflict !== undefined) return;
  // `load` takes the new text when we have no edits, and marks a conflict when we do.
  void load(file.path).then(() => {
    if (current !== file) return;
    renderHead();
    if (designer) void designer.refresh();
  }, () => {});
});
