// Debugging .NET programs: breakpoints (a click beside the line number, or F9), "Debug" starts
// the program under the debugger, and when it stops you see where (call stack), the variables,
// and can step on (F10) or continue (F5).
//
// The debugger itself is netcoredbg, started by the Rust side (src-tauri/src/dap.rs); here we
// speak the Debug Adapter Protocol with it: requests get a response, events come on their own.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { currentRoot, filesOpen, onEditorReady, onFilesChange, openAt, runConfigOf, runTargetOf, saveProject } from "./files";
import { relativeTo } from "./format";
import { t } from "./i18n";
import { splitter } from "./splitter";
import { remember } from "./store";

type Monaco = typeof import("monaco-editor");
type Editor = import("monaco-editor").editor.IStandaloneCodeEditor;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Frame = { id: number; name: string; path: string | null; line: number };
type Session = {
  id: string;
  root: string;
  seq: number;
  pending: Map<number, (body: Json | null) => void>;
  state: "starting" | "running" | "paused" | "ended";
  thread: number;
  frames: Frame[];
  frame: number; // the frame whose variables are shown
  note: string;
  failed?: boolean; // it never started (the build failed, the debugger did not answer)
};

const panel = document.querySelector<HTMLElement>("#debug")!;
const statusEl = document.querySelector<HTMLElement>("#debug-status")!;
const stackEl = document.querySelector<HTMLElement>("#debug-stack")!;
const varsEl = document.querySelector<HTMLElement>("#debug-vars")!;
const outEl = document.querySelector<HTMLElement>("#debug-out")!;
const debugBtn = document.querySelector<HTMLButtonElement>("#debug-btn")!;
const offerEl = document.querySelector<HTMLElement>("#debug-offer")!;
const controls = ["continue", "next", "stepIn", "stepOut", "stop"].map((name) => document.querySelector<HTMLButtonElement>(`#debug-${name}`)!);

let monaco: Monaco | null = null;
let editor: Editor | null = null;
let session: Session | null = null;

// --- breakpoints: remembered per project, drawn as red dots beside the line numbers ---

const BREAKS_KEY = "agentnook.debug.breaks"; // JSON: "folder|file" → lines
let breaks: Record<string, number[]> = {};
try {
  breaks = JSON.parse(localStorage.getItem(BREAKS_KEY) ?? "{}") as Record<string, number[]>;
} catch {
  // a broken note is no note
}
const keyOf = (root: string, path: string) => `${root}|${path.toLowerCase()}`;
let dots: import("monaco-editor").editor.IEditorDecorationsCollection | null = null;
let arrow: import("monaco-editor").editor.IEditorDecorationsCollection | null = null;

/** The shown file as a path inside the project (null for the comparison view and foreign files). */
function shownPath(): string | null {
  const model = editor?.getModel();
  if (!model || model.uri.scheme !== "file") return null;
  return relativeTo(currentRoot(), model.uri.path.replace(/^\//, ""));
}

function drawBreaks() {
  if (!monaco || !editor) return;
  const path = shownPath();
  const lines = path === null ? [] : (breaks[keyOf(currentRoot(), path)] ?? []);
  const max = editor.getModel()?.getLineCount() ?? 0;
  dots ??= editor.createDecorationsCollection();
  dots.set(lines.filter((line) => line <= max).map((line) => ({
    range: new monaco!.Range(line, 1, line, 1),
    options: { glyphMarginClassName: "debug-dot", stickiness: monaco!.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
  })));
  // The line the program is stopped at, when it is in this file.
  const frame = session?.state === "paused" ? session.frames[session.frame] : undefined;
  const here = frame && path !== null && frame.path?.toLowerCase() === path.toLowerCase() ? frame.line : 0;
  arrow ??= editor.createDecorationsCollection();
  arrow.set(here && here <= max ? [{ range: new monaco.Range(here, 1, here, 1), options: { isWholeLine: true, className: "debug-line", glyphMarginClassName: "debug-arrow" } }] : []);
}

function toggleBreak(line: number) {
  const path = shownPath();
  const root = currentRoot();
  if (path === null) return;
  const key = keyOf(root, path);
  const lines = new Set(breaks[key] ?? []);
  if (!lines.delete(line)) lines.add(line);
  if (lines.size) breaks[key] = [...lines].sort((a, b) => a - b);
  else delete breaks[key];
  remember(BREAKS_KEY, JSON.stringify(breaks));
  drawBreaks();
  // A running debugger learns about the change at once.
  if (session && session.root === root && session.state !== "ended") void sendBreaks(session, path);
}

// --- talking to the debugger ---

function request(to: Session, command: string, args: Json = {}): Promise<Json | null> {
  return new Promise((resolve) => {
    const seq = ++to.seq;
    const timer = window.setTimeout(() => {
      to.pending.delete(seq);
      resolve(null);
    }, 20000);
    to.pending.set(seq, (body) => {
      clearTimeout(timer);
      resolve(body);
    });
    void invoke("dap_send", { id: to.id, message: { seq, type: "request", command, arguments: args } }).catch(() => resolve(null));
  });
}

const absolute = (root: string, path: string) => `${root.replace(/[\\/]+$/, "")}\\${path.replace(/\//g, "\\")}`;
function sendBreaks(to: Session, path: string) {
  const lines = breaks[keyOf(to.root, path)] ?? [];
  // Always the same spelling of the path: the debugger takes "Program.cs" and "program.cs" for two files.
  return request(to, "setBreakpoints", { source: { path: absolute(to.root, path.toLowerCase()) }, breakpoints: lines.map((line) => ({ line })) });
}

function log(text: string, kind = "") {
  const atEnd = outEl.scrollTop + outEl.clientHeight >= outEl.scrollHeight - 30;
  // One piece of output may carry several lines.
  for (const part of text.replace(/\r?\n$/, "").split(/\r?\n/)) {
    const line = document.createElement("div");
    if (kind) line.className = kind;
    line.textContent = part || " ";
    outEl.append(line);
  }
  while (outEl.childElementCount > 2000) outEl.firstElementChild!.remove();
  if (atEnd) outEl.scrollTop = outEl.scrollHeight;
}

async function received(to: Session, message: Json) {
  if (message.type === "response") {
    const done = to.pending.get(message.request_seq);
    to.pending.delete(message.request_seq);
    if (!message.success && message.message) to.note = String(message.message);
    return done?.(message.success ? (message.body ?? {}) : null);
  }
  if (message.type !== "event") return;
  const body: Json = message.body ?? {};
  if (message.event === "initialized") {
    // The debugger is ready for breakpoints; after them it may let the program run.
    const mine = Object.keys(breaks).filter((key) => key.startsWith(`${to.root}|`));
    for (const key of mine) await sendBreaks(to, key.slice(to.root.length + 1));
    await request(to, "configurationDone");
    if (to.state === "starting") to.state = "running";
  } else if (message.event === "output") {
    // "telemetry" and the debugger's own chatter are left out.
    if (body.category !== "telemetry" && body.output) log(String(body.output), body.category === "stderr" ? "run-error" : "");
  } else if (message.event === "stopped") {
    to.state = "paused";
    to.thread = body.threadId ?? to.thread;
    to.note = body.reason === "exception" ? t("Stopped on an exception: {0}", String(body.text ?? body.description ?? "")) : "";
    await loadStack(to);
  } else if (message.event === "continued") {
    to.state = "running";
    to.frames = [];
  } else if (message.event === "terminated" || message.event === "exited") {
    if (message.event === "exited" && body.exitCode !== undefined) log(t("The program ended (code {0}).", String(body.exitCode)));
    return end(to);
  }
  if (session === to) render();
}

async function loadStack(to: Session) {
  const stack = await request(to, "stackTrace", { threadId: to.thread, startFrame: 0, levels: 40 });
  to.frames = ((stack?.stackFrames ?? []) as Json[]).map((frame) => ({
    id: frame.id,
    name: String(frame.name ?? "?"),
    path: frame.source?.path ? relativeTo(to.root, String(frame.source.path)) : null,
    line: frame.line ?? 0,
  }));
  // Show the topmost frame that is in the project's own code.
  const first = to.frames.findIndex((frame) => frame.path !== null);
  to.frame = Math.max(first, 0);
  await showFrame(to);
}

async function showFrame(to: Session) {
  const frame = to.frames[to.frame];
  if (frame?.path && to.root === currentRoot() && filesOpen()) await openAt(frame.path, frame.line - 1);
  render();
  varsEl.replaceChildren();
  if (!frame) return;
  const scopes = await request(to, "scopes", { frameId: frame.id });
  for (const scope of (scopes?.scopes ?? []) as Json[]) await fillVariables(to, scope.variablesReference, varsEl, 0);
}

/** Lists the variables behind a reference; one with parts inside unfolds on a click. */
async function fillVariables(to: Session, reference: number, box: HTMLElement, depth: number) {
  const answer = await request(to, "variables", { variablesReference: reference });
  for (const variable of ((answer?.variables ?? []) as Json[]).slice(0, 300)) {
    const row = document.createElement("div");
    row.className = "debug-var";
    row.style.paddingLeft = `${8 + depth * 14}px`;
    row.title = String(variable.type ?? "");
    const name = document.createElement("b");
    name.textContent = String(variable.name);
    const value = document.createElement("span");
    value.textContent = String(variable.value ?? "");
    row.append(name, value);
    box.append(row);
    if (!variable.variablesReference) continue;
    row.dataset.folded = "";
    const inside = document.createElement("div");
    inside.hidden = true;
    box.append(inside);
    row.addEventListener("click", () => {
      inside.hidden = !inside.hidden;
      row.toggleAttribute("data-open", !inside.hidden);
      if (!inside.hidden && !inside.childElementCount && session === to) void fillVariables(to, variable.variablesReference, inside, depth + 1);
    });
  }
}

function end(to: Session) {
  if (to.state === "ended") return;
  to.state = "ended";
  to.frames = [];
  for (const done of to.pending.values()) done(null);
  to.pending.clear();
  void invoke("dap_stop", { id: to.id }).catch(() => {});
  if (session === to) render();
}

// --- starting ---

async function start() {
  const root = currentRoot();
  const target = runTargetOf(root);
  if (!root || !target || (session && session.state !== "ended")) return;
  panel.hidden = false;
  outEl.replaceChildren();
  if (!(await invoke<boolean>("dap_status").catch(() => false))) {
    offerEl.hidden = false;
    statusEl.textContent = "";
    return;
  }
  offerEl.hidden = true;
  const mine: Session = { id: crypto.randomUUID(), root, seq: 0, pending: new Map(), state: "starting", thread: 0, frames: [], frame: 0, note: "" };
  session = mine;
  statusEl.textContent = t("Building…");
  render(false);
  try {
    await saveProject(); // the build reads the disk
    const built = await invoke<{ program: string; cwd: string }>("debug_prepare", { root, target: target.id, config: runConfigOf(root) || null });
    if (mine.state === "ended") return;
    await invoke("dap_start", { id: mine.id, cwd: built.cwd });
    const hello = await request(mine, "initialize", { clientID: "agentnook", adapterID: "coreclr", linesStartAt1: true, columnsStartAt1: true, pathFormat: "path" });
    if (!hello) throw new Error(mine.note || "The debugger does not answer.");
    // The answer to "launch" comes only after the breakpoints are set (see the `initialized` event).
    void request(mine, "launch", { name: ".NET", type: "coreclr", request: "launch", program: built.program, args: [], cwd: built.cwd, stopAtEntry: false, console: "internalConsole", justMyCode: true }).then((launched) => {
      if (!launched && mine.state !== "ended") {
        log(t(mine.note || "The program did not start."), "run-error");
        end(mine);
      }
    });
  } catch (error) {
    // A failed build comes as its error lines.
    // (`dotnet` says each one twice – once is enough.)
    for (const line of new Set(String(error instanceof Error ? error.message : error).split(/\r?\n/))) log(t(line), "run-error");
    mine.failed = true;
    end(mine);
  }
  render();
}

function stop() {
  const mine = session;
  if (!mine || mine.state === "ended") return;
  void request(mine, "disconnect", { terminateDebuggee: true });
  window.setTimeout(() => end(mine), 400);
}

function step(command: "continue" | "next" | "stepIn" | "stepOut") {
  const mine = session;
  if (!mine || mine.state !== "paused") return;
  mine.state = "running";
  mine.frames = [];
  render();
  void request(mine, command, { threadId: mine.thread });
}

// --- drawing ---

function render(withStatus = true) {
  const mine = session;
  const paused = mine?.state === "paused";
  const alive = !!mine && mine.state !== "ended";
  for (const button of controls) button.disabled = button.id === "debug-stop" ? !alive : !paused;
  debugBtn.toggleAttribute("data-running", alive);
  if (withStatus) {
    statusEl.textContent = !mine ? ""
      : mine.state === "starting" ? t("Starting…")
      : mine.state === "running" ? t("Running – it stops at a breakpoint.")
      : mine.state === "paused" ? (mine.note || t("Stopped at {0}", mine.frames[mine.frame] ? `${mine.frames[mine.frame].path ?? mine.frames[mine.frame].name}:${mine.frames[mine.frame].line}` : "?"))
      : mine.failed ? t("The program did not start – see the output.")
      : t("Debugging ended.");
  }
  stackEl.replaceChildren();
  if (!paused) varsEl.replaceChildren();
  mine?.frames.forEach((frame, index) => {
    const row = document.createElement("div");
    row.className = "debug-frame";
    row.toggleAttribute("data-current", index === mine.frame);
    row.toggleAttribute("data-foreign", frame.path === null);
    const name = document.createElement("span");
    name.textContent = frame.name;
    const where = document.createElement("small");
    where.textContent = frame.path ? `${frame.path.split("/").pop()}:${frame.line}` : "";
    row.append(name, where);
    row.addEventListener("click", () => {
      mine.frame = index;
      void showFrame(mine);
    });
    stackEl.append(row);
  });
  drawBreaks();
}

// --- wiring ---

// A freshly loaded window knows no debugger: whatever was left running by the last one is stopped.
void invoke("dap_stop", { id: null }).catch(() => {});

void listen<{ id: string; message: Json }>("dap-message", ({ payload }) => {
  if (session?.id === payload.id && payload.message) void received(session, payload.message);
});
void listen<{ id: string }>("dap-exit", ({ payload }) => {
  if (session?.id === payload.id) end(session);
});

debugBtn.addEventListener("click", () => (session && session.state !== "ended" ? stop() : void start()));
document.querySelector("#debug-continue")!.addEventListener("click", () => step("continue"));
document.querySelector("#debug-next")!.addEventListener("click", () => step("next"));
document.querySelector("#debug-stepIn")!.addEventListener("click", () => step("stepIn"));
document.querySelector("#debug-stepOut")!.addEventListener("click", () => step("stepOut"));
document.querySelector("#debug-stop")!.addEventListener("click", stop);
document.querySelector("#debug-close")!.addEventListener("click", () => (panel.hidden = true));
document.querySelector("#debug-install")!.addEventListener("click", async () => {
  statusEl.textContent = t("Downloading the debugger…");
  offerEl.hidden = true;
  try {
    await invoke("dap_install");
    void start();
  } catch (error) {
    statusEl.textContent = t(String(error));
    offerEl.hidden = false;
  }
});

// While the program is stopped, F5 continues and F10 steps over (before F5 would start a run).
window.addEventListener("keydown", (event) => {
  if (session?.state !== "paused" || event.ctrlKey || event.altKey) return;
  const command = event.key === "F5" ? "continue" : event.key === "F10" ? "next" : null;
  if (!command) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  step(command);
}, true);

// "Debug" is offered where the picked run target is a .NET program.
onFilesChange((what) => {
  if (what === "saved") return;
  const target = runTargetOf(currentRoot());
  debugBtn.hidden = !target || !/^dotnet run /.test(target.label);
  if (what === "project") panel.hidden = panel.hidden || !filesOpen() || session?.root !== currentRoot();
  drawBreaks();
});

onEditorReady((lib) => {
  monaco = lib;
  editor = (lib.editor.getEditors()[0] as Editor | undefined) ?? null;
  if (!editor) return;
  editor.updateOptions({ glyphMargin: true });
  // A click in the strip left of the line numbers sets or removes a breakpoint.
  editor.onMouseDown((event) => {
    if (event.target.type === lib.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && event.target.position) toggleBreak(event.target.position.lineNumber);
  });
  editor.addAction({
    id: "agentnook.breakpoint",
    label: t("Toggle breakpoint"),
    keybindings: [lib.KeyCode.F9],
    run: (ed) => toggleBreak(ed.getPosition()?.lineNumber ?? 1),
  });
  editor.onDidChangeModel(drawBreaks);
  drawBreaks();
});

splitter(document.querySelector<HTMLElement>("#debug-edge")!, panel, "agentnook.debug.height", { edge: "top", min: 110, max: 700, initial: 220 });
