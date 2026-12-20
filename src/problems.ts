// Problems: the errors and warnings of the project's open files in one list (what the language
// servers and Monaco's own checks report), and a way to hand any of them to the agent:
// "Fix" on a row, the light bulb in the editor (Ctrl+.), or all of them at once.
//
// A language server only checks the files it was shown, so the list covers the open files;
// errors of the whole project come from the build – the Run output has its own "Fix" button.

import { currentRoot, filesOpen, onEditorReady, onFilesChange, openAt } from "./files";
import { invoke } from "@tauri-apps/api/core";
import { buildTrouble, fixRequest, relativeTo, type Trouble } from "./format";
import { t } from "./i18n";
import { submitText } from "./prompt";
import { splitter } from "./splitter";
import { active } from "./state";
import { remember } from "./store";

type Monaco = typeof import("monaco-editor");

const panel = document.querySelector<HTMLElement>("#problems")!;
const list = document.querySelector<HTMLElement>("#problems-list")!;
const count = document.querySelector<HTMLElement>("#problems-count")!;
const fixAll = document.querySelector<HTMLButtonElement>("#problems-fix")!;
const railBtn = document.querySelector<HTMLButtonElement>("#rail-problems")!;
const OPEN_KEY = "agentnook.problems.open";
const FIX = "agentnook.fix";
let monaco: Monaco | null = null;
let found: Trouble[] = [];

// "Check the project": the compilers are run over everything (check.rs), so problems in files
// that are not open show up too. The result is a picture of that moment – it is kept until
// the next check and says when it was taken.
const checkBtn = document.querySelector<HTMLButtonElement>("#problems-check")!;
const checks = new Map<string, { troubles: Trouble[]; at: string; note: string }>(); // by project
let checking = "";
async function checkProject() {
  const root = currentRoot();
  if (!root || checking) return;
  checking = root;
  render();
  try {
    const runs = await invoke<{ dir: string; tool: string; lines: string[] }[]>("check_project", { root });
    const troubles = runs.flatMap((run) => run.lines.flatMap((line) => {
      const trouble = buildTrouble(root, line);
      if (!trouble) return [];
      // `tsc` names files relative to the folder it ran in.
      const absolute = /^[A-Za-z]:[\\/]|^\//.test(trouble.path);
      return [{ ...trouble, path: absolute || !run.dir ? trouble.path : `${run.dir}/${trouble.path}` }];
    }));
    const at = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    checks.set(root, { troubles, at, note: "" });
  } catch (error) {
    checks.set(root, { troubles: [], at: "", note: String(error) });
  }
  checking = "";
  render();
}
checkBtn.addEventListener("click", () => void checkProject());

/** Hands problems to the agent of the active tab (queued when it is busy). */
export function fixWithAgent(troubles: Trouble[]) {
  const tab = active;
  if (!tab || !troubles.length) return;
  submitText(tab, fixRequest(troubles));
}

/** Everything Monaco has marked in the files of the shown project, errors first. */
function collect(): Trouble[] {
  const root = currentRoot();
  if (!monaco || !root) return [];
  const { Error, Warning } = monaco.MarkerSeverity;
  // Files open in the editor are judged live; the last check speaks for all the others.
  const open = new Set(monaco.editor.getModels().filter((model) => model.uri.scheme === "file").map((model) => (relativeTo(root, model.uri.path.replace(/^\//, "")) ?? "").toLowerCase()));
  const checked = (checks.get(root)?.troubles ?? []).filter((one) => !open.has(one.path.toLowerCase()));
  const live = monaco.editor
    .getModelMarkers({})
    .filter((marker) => marker.resource.scheme === "file" && marker.severity >= Warning)
    .flatMap((marker): Trouble[] => {
      const path = relativeTo(root, marker.resource.path.replace(/^\//, ""));
      if (path === null) return [];
      const code = typeof marker.code === "object" ? marker.code?.value : marker.code;
      return [{ path, line: marker.startLineNumber, column: marker.startColumn, message: marker.message, code: code ? String(code) : undefined, kind: marker.severity === Error ? "error" : "warning" }];
    });
  return [...live, ...checked]
    .sort((a, b) => (a.kind === b.kind ? a.path.localeCompare(b.path) || a.line - b.line : a.kind === "error" ? -1 : 1));
}

function render() {
  found = collect();
  const errors = found.filter((one) => one.kind === "error").length;
  // The icon on the rail tells how many there are, also while the panel is closed.
  railBtn.dataset.count = found.length ? String(Math.min(found.length, 99)) : "";
  railBtn.toggleAttribute("data-errors", errors > 0);
  if (panel.hidden) return;
  const check = checks.get(currentRoot());
  const whole = check?.at ? ` · ${t("whole project checked at {0}", check.at)}` : "";
  count.textContent = checking === currentRoot()
    ? t("Checking the whole project…")
    : check?.note
      ? t(check.note)
      : found.length
        ? t("Problems: {0} errors, {1} warnings", String(errors), String(found.length - errors)) + whole
        : check?.at ? t("No problems in the project (checked at {0}).", check.at) : t("No problems in the open files.");
  checkBtn.disabled = !!checking;
  fixAll.hidden = !found.length;
  list.replaceChildren();
  for (const one of found.slice(0, 300)) {
    const row = document.createElement("div");
    row.className = `problem-row run-${one.kind}`;
    row.title = t("Open in the editor");
    const text = document.createElement("span");
    text.textContent = one.message.split("\n")[0];
    const where = document.createElement("small");
    where.textContent = `${one.path}:${one.line}`;
    const fix = document.createElement("button");
    fix.type = "button";
    fix.className = "icon";
    fix.textContent = t("Fix");
    fix.title = t("Ask the agent to fix this");
    fix.addEventListener("click", (event) => {
      event.stopPropagation();
      fixWithAgent([one]);
    });
    row.append(text, where, fix);
    row.addEventListener("click", () => void openAt(one.path, one.line - 1, one.column));
    list.append(row);
  }
}
let timer = 0;
const renderSoon = () => {
  clearTimeout(timer);
  timer = window.setTimeout(render, 300);
};

function show(on: boolean) {
  if (on && !filesOpen()) return;
  panel.hidden = !on;
  railBtn.setAttribute("aria-pressed", String(on));
  remember(OPEN_KEY, on ? "1" : "0");
  render();
}
railBtn.addEventListener("click", () => show(!!panel.hidden));
document.querySelector("#problems-close")!.addEventListener("click", () => show(false));
fixAll.addEventListener("click", () => fixWithAgent(found));
onFilesChange((what) => {
  if (what !== "project") return;
  panel.hidden = !(filesOpen() && localStorage.getItem(OPEN_KEY) === "1");
  railBtn.setAttribute("aria-pressed", String(!panel.hidden));
  render();
});

onEditorReady((lib) => {
  monaco = lib;
  lib.editor.onDidChangeMarkers(renderSoon);
  render();
  // The light bulb (Ctrl+.) on a line with a problem offers to give it to the agent.
  lib.editor.registerCommand(FIX, (_accessor, troubles: Trouble[]) => fixWithAgent(troubles));
  lib.languages.registerCodeActionProvider("*", {
    provideCodeActions(model, _range, context) {
      const root = currentRoot();
      const path = relativeTo(root, model.uri.path.replace(/^\//, ""));
      const markers = context.markers.filter((marker) => marker.severity >= lib.MarkerSeverity.Warning);
      if (model.uri.scheme !== "file" || path === null || !markers.length) return { actions: [], dispose() {} };
      const troubles = markers.map((marker): Trouble => ({
        path, line: marker.startLineNumber, column: marker.startColumn, message: marker.message,
        kind: marker.severity === lib.MarkerSeverity.Error ? "error" : "warning",
      }));
      const title = t("Fix with the agent");
      return { actions: [{ title, kind: "quickfix", diagnostics: markers, command: { id: FIX, title, arguments: [troubles] } }], dispose() {} };
    },
  });
});

splitter(document.querySelector<HTMLElement>("#problems-edge")!, panel, "agentnook.problems.height", { edge: "top", min: 70, max: 600, initial: 150 });
