// What the agent changed: a bar above the input box lists the files, each can be looked at
// (old text against new), accepted or put back. Every message you send also remembers how the
// project looked before it, so the files can be returned to that moment.
//
// The snapshots are kept by the Rust side (src-tauri/src/checkpoints.rs, a hidden Git store
// outside the project). Without Git on the computer this whole feature quietly stays off.

import { invoke } from "@tauri-apps/api/core";
import { closeDiff, showDiff, shownDiff, syncWithDisk } from "./files";
import { pendingChanges, type FileChange } from "./format";
import { t } from "./i18n";
import { addMessage } from "./messages";
import { active, tabs } from "./state";
import { remember } from "./store";
import { saveTabs } from "./tabs";
import { Tab } from "./types";

const bar = document.querySelector<HTMLElement>("#changes")!;
const diffText = document.querySelector<HTMLElement>("#diff-text")!;
const diffRevert = document.querySelector<HTMLButtonElement>("#diff-revert")!;
const diffAccept = document.querySelector<HTMLButtonElement>("#diff-accept")!;

const OPEN_KEY = "agentnook.changes.open"; // "1" = the list of files is unfolded
let noGit = false;
const GIT_OFFER = "agentnook.git.offer"; // "0" = the user does not want to be asked
let gitNote: "" | "installing" | string = ""; // what the installation is doing, or why it failed
const off = new Set<string>(); // projects too large to keep track of

/** Takes a snapshot of the project; null when that is not possible here. */
async function take(root: string): Promise<string | null> {
  if (noGit || off.has(root)) return null;
  try {
    return await invoke<string>("checkpoint_take", { root });
  } catch (error) {
    const said = String(error);
    if (said.includes("Git was not found")) {
      noGit = true;
      renderChanges(); // offers to install it
    }
    else if (said.includes("too large") || said.includes("too long")) off.add(root);
    return null;
  }
}

const wait = (ms: number) => new Promise<null>((done) => setTimeout(() => done(null), ms));

/**
 * Called just before a message goes to the agent: remembers how the project looks now.
 * Changes are counted from here – unless earlier ones still wait for a decision; then they add up.
 */
export async function checkpoint(tab: Tab, message: HTMLElement) {
  // The very first snapshot of a big project takes a while; the message does not wait for long.
  const id = await Promise.race([take(tab.cwd), wait(4000)]);
  if (!id || !tabs.includes(tab)) return;
  if (!tab.review.base || !tab.review.changes.length) {
    tab.review = { base: id, accepted: {}, changes: [] };
    saveTabs();
  }
  addRewind(tab, message, id);
  renderChanges();
}

/** The agent has started in a tab: prepare the snapshot store, or show what still waits from last time. */
export function wakeChanges(tab: Tab) {
  if (tab.review.base) void refreshChanges(tab);
  else void take(tab.cwd);
}

const timers = new WeakMap<Tab, number>();
/** Several tools finish in a row: one look at the files shortly after is enough. */
export function refreshChangesSoon(tab: Tab) {
  clearTimeout(timers.get(tab));
  timers.set(tab, window.setTimeout(() => void refreshChanges(tab), 600));
}

/** Asks which files differ from the snapshot now, and shows the answer. */
export async function refreshChanges(tab: Tab) {
  const base = tab.review.base;
  if (base && !noGit && !off.has(tab.cwd)) {
    try {
      const all = await invoke<FileChange[]>("checkpoint_changes", { root: tab.cwd, base });
      if (tab.review.base !== base) return; // a newer snapshot took over meanwhile
      tab.review.changes = pendingChanges(all, tab.review.accepted);
    } catch (error) {
      // The snapshot is gone (the store was deleted): there is nothing to compare with any more.
      if (!String(error).includes("too long")) forget(tab);
    }
  }
  window.dispatchEvent(new Event("nook-disk")); // the Git panel looks again too
  if (tab !== active) return;
  renderChanges();
  void syncWithDisk();
  const looking = shownDiff();
  if (looking !== null && !tab.review.changes.some((change) => change.path === looking)) closeDiff();
}

function forget(tab: Tab) {
  tab.review = { base: null, accepted: {}, changes: [] };
  saveTabs();
}

// --- deciding ---

function acceptAll(tab: Tab) {
  forget(tab);
  renderChanges();
  closeDiff();
}

function accept(tab: Tab, change: FileChange) {
  tab.review.accepted[change.path] = change.new ?? "-";
  tab.review.changes = tab.review.changes.filter((other) => other.path !== change.path);
  saveTabs();
  renderChanges();
  if (shownDiff() === change.path) closeDiff();
}

/** Puts files back to how they were (a file the agent created is removed). */
async function revert(tab: Tab, changes: FileChange[]) {
  try {
    await invoke("checkpoint_restore", { root: tab.cwd, items: changes.map((change) => ({ path: change.path, blob: change.old })) });
  } catch (error) {
    addMessage(tab, "error", t(String(error)));
  }
  await refreshChanges(tab);
}

async function look(tab: Tab, change: FileChange) {
  let original = "";
  try {
    if (change.old) original = await invoke<string>("checkpoint_text", { root: tab.cwd, blobId: change.old });
    if (tab !== active) return;
    await showDiff({ path: change.path, original, deleted: change.status === "D" });
  } catch (error) {
    return void addMessage(tab, "note", t(String(error)));
  }
  if (shownDiff() !== change.path) return;
  looking = { tab, change };
  diffText.textContent =
    change.status === "D" ? t("{0} was deleted by the agent – this is what it contained.", change.path)
    : change.status === "A" ? t("{0} is a new file from the agent.", change.path)
    : t("Changes by the agent in {0}. The old text is on the left (or in red).", change.path);
  diffRevert.textContent = change.status === "D" ? t("Bring it back") : change.status === "A" ? t("Remove the file") : t("Put back");
  diffRevert.disabled = diffAccept.disabled = tab.busy;
}

/** Opens the comparison of one changed file, if the agent changed it (after an edit in place). */
export function lookAt(tab: Tab, path: string) {
  const change = tab.review.changes.find((one) => one.path.toLowerCase() === path.toLowerCase());
  if (change) void look(tab, change);
}

/**
 * A button that does something hard to undo asks once more: the first click changes its text,
 * only a second one within three seconds runs the action.
 */
function twice(button: HTMLButtonElement, question: string, run: () => void) {
  let timer = 0;
  let label = "";
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (button.hasAttribute("data-ask")) {
      clearTimeout(timer);
      button.removeAttribute("data-ask");
      button.textContent = label;
      return run();
    }
    label = button.textContent ?? "";
    button.setAttribute("data-ask", "");
    button.textContent = question;
    timer = window.setTimeout(() => {
      button.removeAttribute("data-ask");
      button.textContent = label;
    }, 3000);
  });
}

// The bar above the comparison in the editor decides about the one file shown there.
let looking: { tab: Tab; change: FileChange } | null = null;
twice(diffRevert, t("Really?"), () => looking && void revert(looking.tab, [looking.change]));
diffAccept.addEventListener("click", () => looking && accept(looking.tab, looking.change));
document.querySelector("#diff-close")!.addEventListener("click", closeDiff);

// --- the bar above the input box ---

let drawn = ""; // what the bar shows now, so it is rebuilt only when something really changed

const button = (text: string, title = "") => {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "icon";
  el.textContent = text;
  if (title) el.title = title;
  return el;
};

function counts(changes: FileChange[]): HTMLElement {
  const stat = document.createElement("span");
  stat.className = "change-stat";
  const added = changes.reduce((sum, change) => sum + change.added, 0);
  const removed = changes.reduce((sum, change) => sum + change.removed, 0);
  if (added || removed) {
    const plus = document.createElement("span");
    plus.dataset.sign = "+";
    plus.textContent = `+${added}`;
    const minus = document.createElement("span");
    minus.dataset.sign = "-";
    minus.textContent = `−${removed}`;
    stat.append(plus, minus);
  }
  return stat;
}

export function renderChanges() {
  const tab = active;
  const changes = tab?.review.changes ?? [];
  const open = localStorage.getItem(OPEN_KEY) === "1";
  diffRevert.disabled = diffAccept.disabled = !!tab?.busy;
  const offer = !!tab && noGit && localStorage.getItem(GIT_OFFER) !== "0";
  const now = JSON.stringify([tab?.id, tab?.busy, open, changes, offer, gitNote]);
  if (now === drawn) return;
  drawn = now;
  if (offer) return void renderGitOffer();
  bar.hidden = !tab || !changes.length;
  bar.replaceChildren();
  if (!tab || !changes.length) return;

  const head = document.createElement("div");
  head.className = "changes-head";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "changes-toggle";
  toggle.setAttribute("aria-expanded", String(open));
  toggle.title = t("Files the agent changed – click to show them");
  toggle.textContent = changes.length === 1 ? t("1 file changed") : t("{0} files changed", changes.length);
  toggle.append(counts(changes));
  toggle.addEventListener("click", () => {
    remember(OPEN_KEY, open ? "0" : "1");
    renderChanges();
  });
  const revertAll = button(t("Put all back"), t("Return every file to how it was before the agent's changes"));
  twice(revertAll, t("Really put all back?"), () => void revert(tab, tab.review.changes));
  const acceptAll_ = button(t("Accept all"), t("Keep the changes and clear this list"));
  acceptAll_.addEventListener("click", () => acceptAll(tab));
  // While the agent is still writing, deciding would race with its next change.
  revertAll.disabled = acceptAll_.disabled = tab.busy;
  head.append(toggle, revertAll, acceptAll_);
  bar.append(head);
  if (!open) return;

  const list = document.createElement("div");
  list.className = "changes-list";
  for (const change of changes) {
    const row = document.createElement("div");
    row.className = "change-row";
    row.dataset.status = change.status;
    row.title = t("Show what changed in {0}", change.path);
    const slash = change.path.lastIndexOf("/");
    const name = document.createElement("span");
    name.className = "change-name";
    name.textContent = change.path.slice(slash + 1);
    const folder = document.createElement("small");
    folder.textContent = change.path.slice(0, Math.max(slash, 0));
    const kind = document.createElement("i");
    kind.textContent = change.status === "A" ? t("new") : change.status === "D" ? t("deleted") : "";
    const back = button("↶", change.status === "A" ? t("Remove the file") : t("Put back"));
    twice(back, "?", () => void revert(tab, [change]));
    const keep = button("✓", t("Accept"));
    keep.addEventListener("click", (event) => {
      event.stopPropagation();
      accept(tab, change);
    });
    back.disabled = keep.disabled = tab.busy;
    row.append(name, folder, kind, counts([change]), back, keep);
    row.addEventListener("click", () => void look(tab, change));
    list.append(row);
  }
  bar.append(list);
}

/** Without Git nothing above works: say so once, and offer to install it right here. */
function renderGitOffer() {
  bar.hidden = false;
  bar.replaceChildren();
  const note = document.createElement("div");
  note.className = "changes-note";
  const text = document.createElement("span");
  const installing = gitNote === "installing";
  text.textContent = installing
    ? t("Installing Git… Windows may ask for permission.")
    : gitNote
      ? t(gitNote)
      : t("To show what the agent changed and to take changes back, Agent Nook needs Git. It is not installed.");
  note.append(text);
  if (!installing) {
    const install = button(gitNote ? t("Try again") : t("Install Git"));
    install.classList.add("primary-text");
    install.addEventListener("click", () => void installGit());
    const later = button(t("Not now"));
    later.addEventListener("click", () => {
      remember(GIT_OFFER, "0");
      renderChanges();
    });
    note.append(install, later);
  }
  bar.append(note);
}

async function installGit() {
  gitNote = "installing";
  renderChanges();
  try {
    await invoke("git_install");
    gitNote = "";
    noGit = false;
    for (const tab of tabs) if (tab.sessionId) wakeChanges(tab);
  } catch (error) {
    gitNote = String(error);
  }
  renderChanges();
}

// --- back to the moment before a message ---

/** A small button on your message: puts the project's files back as they were when you sent it. */
function addRewind(tab: Tab, message: HTMLElement, id: string) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "rewind";
  // The button has no text of its own (CSS draws it), so the message's text stays just the message.
  el.title = t("Put the files back as they were before this message");
  let timer = 0;
  el.addEventListener("click", (event) => {
    event.stopPropagation();
    clearTimeout(timer);
    if (!el.dataset.ask) {
      el.dataset.ask = t("Put the files back?");
      timer = window.setTimeout(() => delete el.dataset.ask, 3000);
      return;
    }
    delete el.dataset.ask;
    void rewind(tab, id);
  });
  message.append(el);
}

async function rewind(tab: Tab, id: string) {
  if (tab.busy) return void addMessage(tab, "note", t("Wait until the agent finishes, or stop it first."));
  try {
    const all = await invoke<FileChange[]>("checkpoint_changes", { root: tab.cwd, base: id });
    if (!all.length) return void addMessage(tab, "note", t("The files are already as they were then."));
    await invoke("checkpoint_restore", { root: tab.cwd, items: all.map((change) => ({ path: change.path, blob: change.old })) });
    addMessage(tab, "note", all.length === 1 ? t("1 file was put back: {0}", all[0].path) : t("{0} files were put back.", all.length));
  } catch (error) {
    addMessage(tab, "error", t(String(error)));
  }
  await refreshChanges(tab);
}
