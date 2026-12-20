// A terminal under the editor: a real command line (PowerShell) in the project's folder, for
// the things you would otherwise open another window for – git, dotnet, npm.
//
// The shell itself runs on the Rust side (src-tauri/src/terminal.rs); here xterm.js draws what
// it prints and sends back what you type. Each project has its own terminal, which keeps
// running while you look at another tab. The library is loaded only when first needed.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { currentRoot, filesOpen, toggleFiles } from "./files";
import { t } from "./i18n";
import { splitter } from "./splitter";
import { remember } from "./store";

type Xterm = import("@xterm/xterm").Terminal;
type Shell = { id: string; root: string; term: Xterm; fit: import("@xterm/addon-fit").FitAddon; el: HTMLElement; alive: boolean };

const panel = document.querySelector<HTMLElement>("#term")!;
const host = document.querySelector<HTMLElement>("#term-host")!;
const railBtn = document.querySelector<HTMLButtonElement>("#rail-term")!;
const OPEN_KEY = "agentnook.term.open";
const shells = new Map<string, Shell>(); // by project folder
const isShown = () => !panel.hidden;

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
    await invoke("term_open", { id: shell.id, cwd: shell.root, cols: shell.term.cols, rows: shell.term.rows });
  } catch (error) {
    shell.alive = false;
    shell.term.writeln(t(String(error)));
  }
}

async function create(root: string): Promise<Shell> {
  const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/xterm/css/xterm.css")]);
  const el = document.createElement("div");
  el.className = "term-view";
  host.append(el);
  const term = new Terminal({ fontFamily: "Cascadia Mono, Consolas, monospace", fontSize: 13, cursorBlink: true, theme: colours() });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  fit.fit();
  const shell: Shell = { id: "", root, term, fit, el, alive: false };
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

/** Shows the terminal of the project the Files view is showing. */
async function showCurrent(focus: boolean) {
  const root = currentRoot();
  if (!isShown() || !root) return;
  for (const other of shells.values()) other.el.hidden = other.root !== root;
  let shell = shells.get(root);
  if (!shell) {
    const pending = create(root);
    shell = await pending;
    if (shells.has(root)) return void closeShell(shell); // two calls raced; keep the first
    shells.set(root, shell);
    shell.el.hidden = root !== currentRoot();
  }
  shell.term.options.theme = colours();
  shell.fit.fit();
  if (focus) shell.term.focus();
}

function closeShell(shell: Shell) {
  void invoke("term_close", { id: shell.id }).catch(() => {});
  shell.term.dispose();
  shell.el.remove();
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
  if (localStorage.getItem(OPEN_KEY) === "1" && !isShown()) {
    panel.hidden = false;
    railBtn.setAttribute("aria-pressed", "true");
  }
  void showCurrent(false);
}

/** The project's last tab was closed: its shell has nobody to serve. */
export function closeTerminal(root: string) {
  const shell = shells.get(root);
  if (!shell) return;
  shells.delete(root);
  closeShell(shell);
}

void listen<{ id: string; data: string }>("term-output", ({ payload }) => {
  for (const shell of shells.values()) if (shell.id === payload.id) shell.term.write(payload.data);
});
void listen<{ id: string }>("term-exit", ({ payload }) => {
  for (const shell of shells.values()) {
    if (shell.id !== payload.id) continue;
    shell.alive = false;
    shell.term.writeln(`\r\n${t("The terminal has ended – press Enter to start it again.")}`);
  }
});

// The terminal's size in letters follows the panel's size in pixels.
new ResizeObserver(() => {
  const shell = shells.get(currentRoot());
  if (isShown() && shell && !shell.el.hidden && host.clientHeight > 0) shell.fit.fit();
}).observe(host);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  for (const shell of shells.values()) shell.term.options.theme = colours();
});

splitter(document.querySelector<HTMLElement>("#term-edge")!, panel, "agentnook.term.height", { edge: "top", min: 90, max: 700, initial: 220 });
railBtn.addEventListener("click", () => toggleTerminal());
document.querySelector("#term-close")!.addEventListener("click", () => toggleTerminal(false));
document.querySelector("#term-restart")!.addEventListener("click", () => {
  const root = currentRoot();
  closeTerminal(root);
  void showCurrent(true);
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
