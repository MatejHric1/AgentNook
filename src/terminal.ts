// A terminal under the editor: a real command line (PowerShell) in the project's folder, for
// the things you would otherwise open another window for – git, dotnet, npm.
//
// The shell itself runs on the Rust side (src-tauri/src/terminal.rs); here xterm.js draws what
// it prints and sends back what you type. Each project has its own terminals (as many as you
// open with "+"), which keep running while you look at another tab. The library is loaded only when first needed.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { currentRoot, filesOpen, toggleFiles } from "./files";
import { t } from "./i18n";
import { splitter } from "./splitter";
import { remember } from "./store";

type Xterm = import("@xterm/xterm").Terminal;
/** Which command line runs in a terminal. */
type Kind = "powershell" | "cmd";
const KINDS: Record<Kind, string> = { powershell: "PowerShell", cmd: "cmd" };
const KIND_KEY = "agentnook.term.shell"; // the kind picked last; the first terminal of a project uses it
const lastKind = (): Kind => (localStorage.getItem(KIND_KEY) === "cmd" ? "cmd" : "powershell");
type Shell = { id: string; root: string; name: number; kind: Kind; term: Xterm; fit: import("@xterm/addon-fit").FitAddon; el: HTMLElement; alive: boolean };
/** The terminals of one project and which of them is shown. */
type Group = { shells: Shell[]; shown: Shell | null; count: number; opening: boolean };

const panel = document.querySelector<HTMLElement>("#term")!;
const host = document.querySelector<HTMLElement>("#term-host")!;
const railBtn = document.querySelector<HTMLButtonElement>("#rail-term")!;
const OPEN_KEY = "agentnook.term.open";
const tabsEl = document.querySelector<HTMLElement>("#term-tabs")!;
const groups = new Map<string, Group>(); // by project folder
const everyShell = () => [...groups.values()].flatMap((group) => group.shells);
function groupOf(root: string): Group {
  let group = groups.get(root);
  if (!group) groups.set(root, (group = { shells: [], shown: null, count: 0, opening: false }));
  return group;
}
const isShown = () => !panel.hidden;

// Which terminals each project had (JSON: folder → kinds), so they come back after a restart.
// Only the terminals come back, as fresh shells – what ran in them ended with the app.
const KEPT_KEY = "agentnook.term.kept";
function keptKinds(): Record<string, Kind[]> {
  try {
    return JSON.parse(localStorage.getItem(KEPT_KEY) ?? "{}") as Record<string, Kind[]>;
  } catch {
    return {};
  }
}
function keepKinds(root: string) {
  const all = keptKinds();
  const kinds = groups.get(root)?.shells.map((shell) => shell.kind) ?? [];
  if (kinds.length) all[root] = kinds;
  else delete all[root];
  remember(KEPT_KEY, JSON.stringify(all));
}

/** The terminal's colours follow the window's theme. */
function colours() {
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  return { background: color("--bg"), foreground: color("--text"), cursor: color("--accent"), selectionBackground: color("--line") };
}

/** Starts (or restarts) the shell behind a terminal. */
async function start(shell: Shell) {
  shell.id = crypto.randomUUID();
  shell.alive = true;
  try {
    await invoke("term_open", { id: shell.id, cwd: shell.root, shell: shell.kind, cols: shell.term.cols, rows: shell.term.rows });
  } catch (error) {
    shell.alive = false;
    shell.term.writeln(t(String(error)));
  }
}

async function create(root: string, name: number, kind: Kind): Promise<Shell> {
  const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/xterm/css/xterm.css")]);
  const el = document.createElement("div");
  el.className = "term-view";
  host.append(el);
  const term = new Terminal({ fontFamily: "Cascadia Mono, Consolas, monospace", fontSize: 13, cursorBlink: true, theme: colours() });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  fit.fit();
  const shell: Shell = { id: "", root, name, kind, term, fit, el, alive: false };
  term.onData((data) => {
    if (shell.alive) void invoke("term_write", { id: shell.id, data }).catch(() => {});
    else if (data === "\r") void start(shell); // Enter in an ended terminal starts a new shell
  });
  term.onResize(({ cols, rows }) => shell.alive && void invoke("term_resize", { id: shell.id, cols, rows }).catch(() => {}));
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== "keydown" || !event.ctrlKey) return true;
    const key = event.key.toLowerCase();
    // Ctrl+V: leave it to the browser – its "paste" then lands in the terminal.
    if (key === "v") return false;
    // Ctrl+C copies when something is selected; otherwise it interrupts the running program.
    if (key === "c" && term.hasSelection()) {
      void navigator.clipboard.writeText(term.getSelection());
      term.clearSelection();
      return false;
    }
    return !(key === "j" || event.code === "Backquote" || key === "e"); // our own shortcuts pass by
  });
  await start(shell);
  return shell;
}

/** Opens one more terminal in a project and shows it. */
async function addShell(root: string, kind: Kind = lastKind()) {
  const group = groupOf(root);
  if (group.opening) return; // one is already on its way
  group.opening = true;
  // Only the shown terminal may be visible: xterm measures itself by its element.
  for (const other of everyShell()) other.el.hidden = true;
  try {
    const shell = await create(root, ++group.count, kind);
    group.shells.push(shell);
    group.shown = shell;
    keepKinds(root);
  } finally {
    group.opening = false;
  }
}

/** Shows the terminals of the project the Files view is showing (and starts the first one). */
async function showCurrent(focus: boolean) {
  const root = currentRoot();
  if (!isShown() || !root) return;
  const group = groupOf(root);
  if (!group.shells.length) {
    // The first look at this project: the terminals it had last time, or one of the usual kind.
    const kinds = (keptKinds()[root] ?? []).filter((kind) => kind in KINDS).slice(0, 6);
    for (const kind of kinds.length ? kinds : [lastKind()]) await addShell(root, kind);
    group.shown = group.shells[0] ?? null;
  }
  if (root !== currentRoot()) return showCurrent(focus); // the tab changed while the shell started
  const shell = group.shown ?? group.shells[0];
  if (!shell) return;
  group.shown = shell;
  for (const other of everyShell()) other.el.hidden = other !== shell;
  renderTabs();
  shell.term.options.theme = colours();
  shell.fit.fit();
  if (focus) shell.term.focus();
}

/** The row of terminals in the panel's head: a click shows one, × ends it. */
function renderTabs() {
  const group = groupOf(currentRoot());
  tabsEl.replaceChildren();
  for (const shell of group.shells) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "file-tab";
    tab.toggleAttribute("data-current", shell === group.shown);
    const label = document.createElement("span");
    label.textContent = `${KINDS[shell.kind]} ${shell.name}`;
    const close = document.createElement("span");
    close.className = "file-close";
    close.textContent = "×";
    close.title = t("Close");
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      endShell(shell);
    });
    tab.append(label, close);
    tab.addEventListener("click", () => {
      group.shown = shell;
      void showCurrent(true);
    });
    tab.addEventListener("auxclick", (event) => event.button === 1 && endShell(shell));
    tabsEl.append(tab);
  }
}

function closeShell(shell: Shell) {
  void invoke("term_close", { id: shell.id }).catch(() => {});
  shell.term.dispose();
  shell.el.remove();
}

/** Ends one terminal; its neighbour is shown, and without any the panel closes. */
function endShell(shell: Shell) {
  const group = groupOf(shell.root);
  const at = group.shells.indexOf(shell);
  if (at < 0) return;
  group.shells.splice(at, 1);
  closeShell(shell);
  keepKinds(shell.root);
  if (group.shown === shell) group.shown = group.shells[Math.min(at, group.shells.length - 1)] ?? null;
  if (shell.root !== currentRoot()) return;
  if (group.shells.length) void showCurrent(true);
  else toggleTerminal(false);
}

/** Opens or closes the panel. */
export function toggleTerminal(on = !isShown()) {
  if (on && !filesOpen()) toggleFiles(true);
  if (on && !filesOpen()) return; // no project is open
  panel.hidden = !on;
  railBtn.setAttribute("aria-pressed", String(on));
  remember(OPEN_KEY, on ? "1" : "0");
  if (on) void showCurrent(true);
}

/** The Files view changed project (another tab): the panel follows. Called by files.ts. */
export function syncTerminal() {
  if (!filesOpen()) return;
  // The panel is open or closed as it was left – the same for every project.
  const on = localStorage.getItem(OPEN_KEY) === "1";
  panel.hidden = !on;
  railBtn.setAttribute("aria-pressed", String(on));
  void showCurrent(false);
}

/** The project's last tab was closed: its shell has nobody to serve. */
export function closeTerminal(root: string) {
  const group = groups.get(root);
  if (!group) return;
  groups.delete(root);
  for (const shell of group.shells) closeShell(shell);
  keepKinds(root);
}

void listen<{ id: string; data: string }>("term-output", ({ payload }) => {
  for (const shell of everyShell()) if (shell.id === payload.id) shell.term.write(payload.data);
});
void listen<{ id: string }>("term-exit", ({ payload }) => {
  for (const shell of everyShell()) {
    if (shell.id !== payload.id) continue;
    shell.alive = false;
    shell.term.writeln(`\r\n${t("The terminal has ended – press Enter to start it again.")}`);
  }
});

// The terminal's size in letters follows the panel's size in pixels.
new ResizeObserver(() => {
  const shell = groups.get(currentRoot())?.shown;
  if (isShown() && shell && !shell.el.hidden && host.clientHeight > 0) shell.fit.fit();
}).observe(host);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  for (const shell of everyShell()) shell.term.options.theme = colours();
});

splitter(document.querySelector<HTMLElement>("#term-edge")!, panel, "agentnook.term.height", { edge: "top", min: 90, max: 700, initial: 220 });
railBtn.addEventListener("click", () => toggleTerminal());
document.querySelector("#term-close")!.addEventListener("click", () => toggleTerminal(false));
// "+" asks which command line the new terminal should run; the answer is remembered.
const addBtn = document.querySelector<HTMLButtonElement>("#term-add")!;
let kindMenu: HTMLElement | null = null;
const closeKindMenu = () => {
  kindMenu?.remove();
  kindMenu = null;
};
addBtn.addEventListener("click", () => {
  if (kindMenu) return closeKindMenu();
  const menu = document.createElement("div");
  menu.className = "design-menu term-menu";
  for (const kind of Object.keys(KINDS) as Kind[]) {
    const item = document.createElement("button");
    item.type = "button";
    item.textContent = kind === "cmd" ? t("Command Prompt (cmd)") : KINDS[kind];
    item.addEventListener("click", () => {
      closeKindMenu();
      remember(KIND_KEY, kind);
      const root = currentRoot();
      if (root) void addShell(root, kind).then(() => showCurrent(true));
    });
    menu.append(item);
  }
  panel.append(menu);
  kindMenu = menu;
});
window.addEventListener("pointerdown", (event) => kindMenu && !kindMenu.contains(event.target as Node) && !addBtn.contains(event.target as Node) && closeKindMenu(), true);
// ↻ starts the shown terminal afresh: the old shell is stopped, a new one takes its place.
document.querySelector("#term-restart")!.addEventListener("click", () => {
  const shell = groups.get(currentRoot())?.shown;
  if (!shell) return;
  void invoke("term_close", { id: shell.id }).catch(() => {});
  shell.term.reset();
  void start(shell).then(() => shell.term.focus());
});

// Keys typed into the terminal belong to it: Esc, Ctrl+D or Ctrl+N must not hide the window or
// delete a chat. (F5, F11 and our own Ctrl shortcuts still get through.)
host.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  const passes = event.key === "F11" || event.key === "F5" || (event.ctrlKey && (key === "e" || key === "j" || event.code === "Backquote"));
  if (!passes) event.stopPropagation();
});
// Ctrl+J (or Ctrl+`, as in VS Code) shows and hides the terminal.
document.addEventListener("keydown", (event) => {
  if (event.ctrlKey && !event.altKey && !event.shiftKey && (event.key.toLowerCase() === "j" || event.code === "Backquote")) {
    event.preventDefault();
    toggleTerminal();
  }
});
