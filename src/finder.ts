// Finding things in the project: "go to file" (Ctrl+P) and searching the text of all files
// (Ctrl+Shift+F). One small panel over the Files view serves both.

import { invoke } from "@tauri-apps/api/core";
import { currentRoot, filesOpen, isEditorOn, openAt, toggleFiles } from "./files";
import { fuzzyScore } from "./format";
import { t } from "./i18n";
import { active } from "./state";

type Hit = { path: string; line: number; column: number; text: string };
type Mode = "files" | "text";

const panel = document.querySelector<HTMLElement>("#finder")!;
const input = document.querySelector<HTMLInputElement>("#finder-input")!;
const list = document.querySelector<HTMLElement>("#finder-list")!;
const MAX_SHOWN = 60;

let mode: Mode = "files";
let allFiles: string[] = [];
let hits: Hit[] = [];
let picked = 0;
let timer = 0;
let request = 0;

const isShown = () => !panel.hidden;

function close() {
  panel.hidden = true;
  request++; // an answer still on its way is no longer wanted
}

async function open(next: Mode) {
  if (!active || !isEditorOn()) return;
  if (!filesOpen()) toggleFiles(true);
  mode = next;
  panel.hidden = false;
  panel.dataset.mode = mode;
  input.placeholder = mode === "files" ? t("Go to file – type a part of its name") : t("Search in all files of the project");
  input.value = "";
  hits = [];
  render();
  input.focus();
  if (mode === "files") {
    const mine = ++request;
    const found = await invoke<string[]>("list_files", { root: currentRoot() }).catch(() => []);
    if (mine !== request) return;
    allFiles = found;
    search();
  }
}

function search() {
  const typed = input.value.trim();
  if (mode === "files") {
    hits = allFiles
      .map((path) => ({ path, score: fuzzyScore(path, typed) }))
      .filter((file) => file.score >= 0)
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, MAX_SHOWN)
      .map(({ path }) => ({ path, line: 0, column: 0, text: "" }));
    picked = 0;
    return render();
  }
  // The text search runs in Rust; wait until the typing pauses so it is not started for every letter.
  clearTimeout(timer);
  const mine = ++request;
  timer = window.setTimeout(async () => {
    const found = typed.length < 2 ? [] : await invoke<Hit[]>("search_text", { root: currentRoot(), query: typed, matchCase: false }).catch(() => []);
    if (mine !== request) return;
    hits = found;
    picked = 0;
    render();
  }, 200);
}

function render() {
  list.replaceChildren();
  if (!hits.length) {
    const none = document.createElement("div");
    none.className = "finder-none";
    none.textContent = mode === "text" && input.value.trim().length < 2 ? t("Type at least two characters.") : t("Nothing found.");
    list.append(none);
    return;
  }
  hits.forEach((hit, index) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "finder-row";
    row.toggleAttribute("data-picked", index === picked);
    const name = document.createElement("b");
    const where = document.createElement("span");
    const slash = hit.path.lastIndexOf("/");
    name.textContent = hit.path.slice(slash + 1) + (mode === "text" ? `:${hit.line + 1}` : "");
    // Go to file: the folder next to the name. Search: the line that was found.
    where.textContent = mode === "files" ? hit.path.slice(0, Math.max(slash, 0)) : hit.text;
    row.title = hit.path;
    row.append(name, where);
    row.addEventListener("click", () => choose(index));
    list.append(row);
  });
  list.querySelector("[data-picked]")?.scrollIntoView({ block: "nearest" });
}

function choose(index: number) {
  const hit = hits[index];
  if (!hit) return;
  close();
  void openAt(hit.path, hit.line, hit.column + 1);
}

input.addEventListener("input", search);
input.addEventListener("keydown", (event) => {
  event.stopPropagation(); // keys typed here are for the search, not shortcuts of the window
  if (event.key === "Escape") close();
  if (event.key === "Enter") choose(picked);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    picked = Math.max(0, Math.min(hits.length - 1, picked + (event.key === "ArrowDown" ? 1 : -1)));
    render();
  }
});
window.addEventListener("pointerdown", (event) => isShown() && !panel.contains(event.target as Node) && close(), true);
document.querySelector("#rail-find")!.addEventListener("click", () => void open("text"));

// Capture phase: the shortcuts work also while the code editor has the keyboard.
document.addEventListener(
  "keydown",
  (event) => {
    if (!event.ctrlKey || event.altKey) return;
    const key = event.key.toLowerCase();
    const wanted: Mode | null = key === "p" && !event.shiftKey ? "files" : key === "f" && event.shiftKey ? "text" : null;
    if (!wanted) return;
    event.preventDefault(); // Ctrl+P would otherwise open the print dialog
    event.stopPropagation();
    void open(wanted);
  },
  true,
);
