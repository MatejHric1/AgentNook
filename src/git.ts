// Git beside the code: which files changed since the last commit, a comparison for each,
// committing with a message, switching and creating branches, pull and push.
//
// It works with the project's real repository (src-tauri/src/git.rs runs the `git` program) –
// not to be confused with changes.ts, which keeps its own hidden snapshots to show and undo
// what the agent did.

import { invoke } from "@tauri-apps/api/core";
import { closeDiff, currentRoot, filesOpen, onFilesChange, saveProject, showDiff, showFile, showMenu, syncWithDisk } from "./files";
import { lang, t } from "./i18n";
import { splitter } from "./splitter";
import { remember } from "./store";

type GitFile = { path: string; status: string };
type State = { repo: boolean; outer: boolean; branch: string; branches: string[]; upstream: boolean; ahead: number; behind: number; merging: boolean; files: GitFile[] };
type Commit = { hash: string; short: string; subject: string; author: string; when: string };

const panel = document.querySelector<HTMLElement>("#git")!;
const edge = document.querySelector<HTMLElement>("#git-edge")!;
const railBtn = document.querySelector<HTMLButtonElement>("#rail-git")!;
const branchBtn = document.querySelector<HTMLButtonElement>("#git-branch")!;
const pullBtn = document.querySelector<HTMLButtonElement>("#git-pull")!;
const pushBtn = document.querySelector<HTMLButtonElement>("#git-push")!;
const newBranch = document.querySelector<HTMLInputElement>("#git-new")!;
const body = document.querySelector<HTMLElement>("#git-body")!;
const message = document.querySelector<HTMLTextAreaElement>("#git-message")!;
const commitBtn = document.querySelector<HTMLButtonElement>("#git-commit")!;
const noteEl = document.querySelector<HTMLElement>("#git-note")!;
const list = document.querySelector<HTMLElement>("#git-list")!;

const OPEN_KEY = "agentnook.git.open";
const states = new Map<string, State>(); // what Git said last, by project
const skipped = new Map<string, Set<string>>(); // files unticked for the next commit
const drafts = new Map<string, string>(); // the commit message being written, by project
let note = ""; // what the last action said (or why it failed)
let working = false; // an action is running: the buttons wait
let noGit = false;
const isShown = () => !panel.hidden;
const skippedIn = (root: string) => skipped.get(root) ?? skipped.set(root, new Set()).get(root)!;

const STATUS: Record<string, string> = { M: "M", A: "A", D: "D", R: "R", U: "!", "?": "N" };
const statusTitle = (status: string) =>
  status === "?" || status === "A" ? t("new") : status === "D" ? t("deleted") : status === "U" ? t("in conflict") : status === "R" ? t("renamed") : t("modified");

/** Asks Git how the project stands and draws the answer. */
async function refresh() {
  const root = currentRoot();
  if (!root || !isShown()) return;
  try {
    const state = await invoke<State>("git_state", { root });
    noGit = false;
    states.set(root, state);
  } catch (error) {
    noGit = String(error).includes("Git was not found");
    if (!noGit) note = String(error);
    states.delete(root);
  }
  if (root === currentRoot()) render();
  if (root === currentRoot() && !historyEl.hidden) void renderHistory();
}

// --- history: the last commits, the files of each, and what a commit changed in a file ---

const historyEl = document.querySelector<HTMLElement>("#git-history")!;
const historyToggle = document.querySelector<HTMLButtonElement>("#git-history-toggle")!;
const HISTORY_KEY = "agentnook.git.history";
let unfolded = ""; // the commit whose files are listed

async function renderHistory() {
  const root = currentRoot();
  const commits = await invoke<Commit[]>("git_log", { root }).catch(() => [] as Commit[]);
  if (root !== currentRoot()) return;
  historyEl.replaceChildren();
  if (!commits.length) {
    const text = document.createElement("div");
    text.className = "git-empty";
    text.textContent = t("No commits yet.");
    return void historyEl.append(text);
  }
  for (const commit of commits) {
    const row = document.createElement("div");
    row.className = "change-row git-commit-row";
    const date = new Date(commit.when);
    row.title = `${commit.subject}\n${commit.author} · ${date.toLocaleString(lang)} · ${commit.short}`;
    const name = document.createElement("span");
    name.className = "change-name";
    name.textContent = commit.subject;
    const when = document.createElement("small");
    when.textContent = date.toLocaleDateString(lang, { day: "numeric", month: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
    row.append(name, when);
    const files = document.createElement("div");
    files.className = "git-commit-files";
    files.hidden = unfolded !== commit.hash;
    row.addEventListener("click", () => {
      unfolded = unfolded === commit.hash ? "" : commit.hash;
      void renderHistory();
    });
    historyEl.append(row, files);
    if (!files.hidden) void fillCommit(root, commit, files);
  }
}

async function fillCommit(root: string, commit: Commit, box: HTMLElement) {
  const files = await invoke<GitFile[]>("git_commit_files", { root, hash: commit.hash }).catch(() => [] as GitFile[]);
  for (const file of files) {
    const row = document.createElement("div");
    row.className = "change-row";
    row.dataset.status = file.status;
    const slash = file.path.lastIndexOf("/");
    const name = document.createElement("span");
    name.className = "change-name";
    name.textContent = file.path.slice(slash + 1);
    const folder = document.createElement("small");
    folder.textContent = file.path.slice(0, Math.max(slash, 0));
    const kind = document.createElement("i");
    kind.textContent = STATUS[file.status] ?? file.status;
    row.append(name, folder, kind);
    row.addEventListener("click", async () => {
      try {
        const [before, after] = await Promise.all([true, false].map((early) => invoke<string | null>("git_text", { root, hash: commit.hash, path: file.path, before: early })));
        if (root !== currentRoot()) return;
        await showDiff({ path: file.path, original: before ?? "", text: after ?? "", deleted: false, note: t("{0} in the commit “{1}” ({2}) – before on the left, after on the right.", file.path, commit.subject, commit.short) });
      } catch (error) {
        note = String(error);
        render();
      }
    });
    box.append(row);
  }
}
historyToggle.addEventListener("click", () => {
  const open = historyEl.hidden;
  historyEl.hidden = !open;
  historyToggle.setAttribute("aria-expanded", String(open));
  remember(HISTORY_KEY, open ? "1" : "0");
  if (open) void renderHistory();
});
let timer = 0;
const refreshSoon = () => {
  clearTimeout(timer);
  timer = window.setTimeout(() => void refresh(), 400);
};

function render() {
  const root = currentRoot();
  const state = states.get(root);
  const repo = !!state?.repo;
  branchBtn.hidden = pullBtn.hidden = pushBtn.hidden = body.hidden = historyToggle.hidden = !repo;
  const history = repo && localStorage.getItem(HISTORY_KEY) === "1";
  if (historyEl.hidden === history) {
    historyEl.hidden = !history;
    historyToggle.setAttribute("aria-expanded", String(history));
    if (history) void renderHistory();
  }
  list.replaceChildren();
  noteEl.textContent = note ? t(note) : "";
  noteEl.hidden = !note;
  if (!repo) {
    const text = document.createElement("div");
    text.className = "git-empty";
    text.textContent = noGit
      ? t("Git is not installed on this computer.")
      : state?.outer
        ? t("This folder is a part of a larger repository. Open the repository's top folder to work with Git here.")
        : t("This project is not a Git repository yet.");
    list.append(text);
    if (!noGit && !state?.outer && state) {
      const init = document.createElement("button");
      init.type = "button";
      init.className = "icon git-commit";
      init.textContent = t("Create a repository");
      init.addEventListener("click", () => void act(() => invoke("git_init", { root })));
      list.append(init);
    }
    return;
  }
  branchBtn.textContent = `⎇ ${state.branch} ▾`;
  pullBtn.textContent = state.behind ? `↓ ${state.behind}` : "↓";
  pushBtn.textContent = state.ahead ? `↑ ${state.ahead}` : "↑";
  pullBtn.disabled = working || !state.upstream;
  pushBtn.disabled = working || (state.upstream && !state.ahead);
  if (message.value !== (drafts.get(root) ?? "")) message.value = drafts.get(root) ?? "";
  const skip = skippedIn(root);
  // While a merge waits, the commit takes everything – but only once no conflict is left.
  const conflicts = state.files.some((file) => file.status === "U");
  if (state.merging) skip.clear();
  const chosen = conflicts ? [] : state.files.filter((file) => !skip.has(file.path));
  commitBtn.textContent = chosen.length === state.files.length ? t("Commit ({0})", String(chosen.length)) : t("Commit {0} of {1}", String(chosen.length), String(state.files.length));
  commitBtn.disabled = working || !chosen.length || !message.value.trim();
  if (state.merging) {
    // The merge can be finished without a message (Git has one ready) and without changed files.
    commitBtn.textContent = t("Finish the merge");
    commitBtn.disabled = working || conflicts;
    // A merge stopped on conflicts: say what to do, and offer the way out.
    const text = document.createElement("div");
    text.className = "git-empty";
    text.textContent = t("A merge is waiting. For each file in conflict choose “Mine” or “Theirs” (or edit it by hand), then commit.");
    const abort = document.createElement("button");
    abort.type = "button";
    abort.className = "icon git-commit";
    abort.textContent = t("Give up the merge");
    let sure = 0;
    abort.addEventListener("click", () => {
      if (!abort.hasAttribute("data-ask")) {
        abort.setAttribute("data-ask", "");
        abort.textContent = t("Really?");
        sure = window.setTimeout(() => (abort.removeAttribute("data-ask"), (abort.textContent = t("Give up the merge"))), 3000);
        return;
      }
      clearTimeout(sure);
      void act(() => invoke("git_abort", { root }));
    });
    list.append(text, abort);
  }
  if (!state.files.length) {
    const text = document.createElement("div");
    text.className = "git-empty";
    text.textContent = t("Nothing changed since the last commit.");
    return void list.append(text);
  }
  for (const file of state.files) {
    const row = document.createElement("div");
    row.className = "change-row";
    row.dataset.status = file.status === "?" ? "A" : file.status;
    row.title = t("Show what changed in {0}", file.path);
    const tick = document.createElement("input");
    tick.type = "checkbox";
    tick.checked = !skip.has(file.path);
    tick.title = t("Include in the commit");
    tick.addEventListener("click", (event) => event.stopPropagation());
    tick.addEventListener("change", () => {
      if (tick.checked) skip.delete(file.path);
      else skip.add(file.path);
      render();
    });
    const slash = file.path.lastIndexOf("/");
    const name = document.createElement("span");
    name.className = "change-name";
    name.textContent = file.path.slice(slash + 1);
    const folder = document.createElement("small");
    folder.textContent = file.path.slice(0, Math.max(slash, 0));
    const kind = document.createElement("i");
    kind.textContent = STATUS[file.status] ?? file.status;
    kind.title = statusTitle(file.status);
    const back = document.createElement("button");
    back.type = "button";
    back.className = "icon";
    back.textContent = "↶";
    back.title = file.status === "?" ? t("Delete this new file (to the Recycle Bin)") : t("Throw away the changes in this file");
    back.disabled = working;
    // Hard to undo, so it asks once more: the second click within three seconds does it.
    let asked = 0;
    back.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!back.hasAttribute("data-ask")) {
        back.setAttribute("data-ask", "");
        back.textContent = "?";
        asked = window.setTimeout(() => {
          back.removeAttribute("data-ask");
          back.textContent = "↶";
        }, 3000);
        return;
      }
      clearTimeout(asked);
      void act(() => (file.status === "?" ? invoke("delete_path", { root, path: file.path }) : invoke("git_discard", { root, path: file.path })));
    });
    if (file.status === "U") {
      // A conflict: take one whole side with a click, or open the file and settle it by hand.
      const side = (label: string, which: string, title: string) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "icon fix-btn";
        button.textContent = label;
        button.title = title;
        button.disabled = working;
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          void act(() => invoke("git_resolve", { root, path: file.path, side: which }));
        });
        return button;
      };
      row.title = t("In conflict – click to open the file");
      row.append(name, folder, kind, side(t("Mine"), "ours", t("Keep the version of this branch")), side(t("Theirs"), "theirs", t("Take the version being merged in")));
      row.addEventListener("click", () => void showFile(file.path));
      list.append(row);
      continue;
    }
    // While a merge waits there is nothing to choose: its commit takes every file.
    if (state.merging) row.append(name, folder, kind);
    else row.append(tick, name, folder, kind, back);
    row.addEventListener("click", () => void look(root, file));
    list.append(row);
  }
}

/** Opens a file next to how it is in the last commit. */
async function look(root: string, file: GitFile) {
  try {
    const original = await invoke<string | null>("git_original", { root, path: file.path });
    if (root !== currentRoot()) return;
    await showDiff({ path: file.path, original: original ?? "", deleted: file.status === "D", note: t("{0} compared with the last commit (the old text is on the left).", file.path) });
  } catch (error) {
    note = String(error);
    render();
  }
}

/** Runs one Git action: the buttons wait, the files on disk are read again afterwards. */
async function act(work: () => Promise<unknown>, done = "") {
  if (working) return;
  working = true;
  note = "";
  render();
  try {
    await saveProject(); // Git reads the disk, not the editor
    const said = await work();
    note = done || (typeof said === "string" ? t(said.split("\n").pop() ?? "") : "");
  } catch (error) {
    note = String(error);
  }
  working = false;
  closeDiff();
  await syncWithDisk();
  await refresh();
}

function commit() {
  const root = currentRoot();
  const state = states.get(root);
  const text = message.value.trim();
  if (!state || (!text && !state.merging)) return;
  const paths = state.files.filter((file) => !skippedIn(root).has(file.path)).map((file) => file.path);
  if (!paths.length && !state.merging) return;
  void act(async () => {
    await invoke("git_commit", { root, message: text, paths });
    drafts.delete(root);
    skipped.delete(root);
    message.value = "";
  }, t("Committed."));
}

message.addEventListener("input", () => {
  drafts.set(currentRoot(), message.value);
  const state = states.get(currentRoot());
  if (state?.merging) return;
  commitBtn.disabled = working || !message.value.trim() || !state?.files.some((file) => !skippedIn(currentRoot()).has(file.path));
});
// Typing here must not trigger the window's own shortcuts (Esc hides the window, Ctrl+D…).
for (const field of [message, newBranch]) field.addEventListener("keydown", (event) => event.stopPropagation());
message.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.ctrlKey) commit();
});
commitBtn.addEventListener("click", commit);
pullBtn.addEventListener("click", () => void act(() => invoke<string>("git_sync", { root: currentRoot(), what: "pull" })));
pushBtn.addEventListener("click", () => void act(() => invoke<string>("git_sync", { root: currentRoot(), what: "push" }), t("Pushed.")));
document.querySelector("#git-refresh")!.addEventListener("click", () => {
  note = "";
  // A look at the server too, so the arrows show how far apart we are; it may fail quietly (offline).
  const root = currentRoot();
  if (states.get(root)?.upstream) void invoke("git_sync", { root, what: "fetch" }).catch(() => {}).then(refresh);
  void refresh();
});

// The branch button: every local branch (a click switches to it) and "New branch…".
branchBtn.addEventListener("click", (event) => {
  const root = currentRoot();
  const state = states.get(root);
  if (!state) return;
  const entries: [string, () => void][] = state.branches.map((name) => [
    `${name === state.branch ? "● " : ""}${name}`,
    () => name !== state.branch && void act(() => invoke("git_switch", { root, branch: name, create: false }), t("Switched to {0}.", name)),
  ]);
  entries.push([t("New branch…"), () => {
    newBranch.hidden = false;
    newBranch.value = "";
    newBranch.focus();
  }]);
  showMenu(event, entries);
});
newBranch.placeholder = t("Name of the new branch (Enter creates it)");
newBranch.addEventListener("keydown", (event) => {
  if (event.key === "Escape") newBranch.hidden = true;
  if (event.key !== "Enter") return;
  const name = newBranch.value.trim();
  newBranch.hidden = true;
  if (name) void act(() => invoke("git_switch", { root: currentRoot(), branch: name, create: true }), t("Switched to {0}.", name));
});
newBranch.addEventListener("blur", () => (newBranch.hidden = true));
message.placeholder = t("What did you change? (Ctrl+Enter commits)");

function show(on: boolean) {
  if (on && !filesOpen()) return;
  panel.hidden = edge.hidden = !on;
  railBtn.setAttribute("aria-pressed", String(on));
  remember(OPEN_KEY, on ? "1" : "0");
  if (on) void refresh();
}
railBtn.addEventListener("click", () => show(!isShown()));

// The Files view tells us what goes on: another project, a save.
onFilesChange((what) => {
  if (what === "project") {
    const on = filesOpen() && localStorage.getItem(OPEN_KEY) === "1";
    panel.hidden = edge.hidden = !on;
    railBtn.setAttribute("aria-pressed", String(on));
    note = "";
    if (on) {
      render();
      void refresh();
    }
  }
  if (what === "saved" && isShown()) refreshSoon();
});
// The agent changed files, or you come back from another program (maybe from a Git tool).
window.addEventListener("nook-disk", () => isShown() && refreshSoon());
window.addEventListener("focus", () => isShown() && refreshSoon());

splitter(edge, panel, "agentnook.git.width", { edge: "right", min: 170, max: 520, initial: 240 });
