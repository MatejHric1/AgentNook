// Tabs: creating, switching, closing, starting the agent and remembering projects.

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { markSeen, setMascot } from "./mascot";
import { autoGrow, renderChrome, setStatus } from "./chrome";
import { renderChanges, wakeChanges } from "./changes";
import { emptyEl, input, menuEl, panesEl, tabsEl } from "./dom";
import { refreshFiles } from "./files";
import { canSleep, dropIndex, folderName } from "./format";
import { loadChat } from "./history";
import { t } from "./i18n";
import { closeMenu, menuItem } from "./menu";
import { catchUp, nearBottom, showEmpty, showError } from "./messages";
import { closePopup, openPopup } from "./popup";
import { applySession, reapplyPrefs, renderOptions } from "./settings-panel";
import { setupCard, setupReady } from "./setup";
import { remember } from "./store";
import { ACTIVE_KEY, TABS_KEY, active, setActive, tabs } from "./state";
import { AuthMethod, OpenResult, PROVIDERS, Provider, Session, Tab } from "./types";
import { refreshQuota } from "./usage";
import { unsaved } from "./unsaved";
import { closeTerminal } from "./terminal";
import { stopLsp } from "./lsp";

// --- Tabs ---

export function saveTabs() {
  const list = tabs.map(({ id, cwd, provider, resume, prefs, review }) => ({ id, cwd, provider, resume, prefs, review: { base: review.base, accepted: review.accepted } }));
  remember(TABS_KEY, JSON.stringify(list));
  if (active) remember(ACTIVE_KEY, active.id);
}

// --- Recent projects: so the folder doesn't have to be looked up every time ---

export const RECENT_KEY = "agentnook.recent";

export function recentProjects(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

export function rememberProject(cwd: string) {
  const list = [cwd, ...recentProjects().filter((p) => p !== cwd)].slice(0, 10);
  remember(RECENT_KEY, JSON.stringify(list));
}

/** Remembers which chat is open in the tab – after a restart the same one is loaded. */
export function rememberChat(tab: Tab, sessionId: string | null) {
  tab.resume = sessionId;
  saveTabs();
}

export function createTab(id: string, cwd: string, provider: Provider): Tab {
  const pane = document.createElement("main");
  pane.className = "messages";
  pane.hidden = true;
  panesEl.append(pane);
  // Whether the reader is at the end is noted on every scroll; when the pane changes size
  // (the window or the chat's edge is dragged while the agent writes) the end stays in view.
  pane.addEventListener("scroll", () => void nearBottom(pane), { passive: true });
  new ResizeObserver(() => {
    if (pane.clientHeight && pane.dataset.away !== "1") pane.scrollTop = pane.scrollHeight;
  }).observe(pane);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "tab";
  button.dataset.state = "idle";
  const label = document.createElement("span");
  label.className = "tab-name";
  // Several tabs can share a folder (plain chats do): the second one is "Chat 2", and so on.
  const twins = tabs.filter((x) => x.cwd === cwd).length;
  label.textContent = twins ? `${folderName(cwd)} ${twins + 1}` : folderName(cwd);
  const close = document.createElement("span");
  close.className = "tab-close";
  close.textContent = "×";
  close.title = t("Close tab");
  button.append(label, close);
  tabsEl.append(button);

  const tab: Tab = {
    id,
    cwd,
    provider,
    pane,
    button,
    started: false,
    sessionId: null,
    agentNumber: null,
    status: { state: "idle", text: t("Not started") },
    busy: false,
    streaming: null,
    toolRows: new Map(),
    openPermissions: new Set(),
    draft: "",
    unread: false,
    options: [],
    modes: null,
    context: "",
    quota: "",
    replaying: false,
    queue: [],
    pictures: [],
    prefs: { options: {} },
    resume: null,
    usage: null,
    meters: [],
    commands: [],
    review: { base: null, accepted: {}, changes: [] },
  };
  button.title = `${cwd}\n${PROVIDERS[provider]}`;
  let dragged = false; // a drag just happened – releasing the mouse must not also "click" the tab
  button.addEventListener("click", (event) => {
    if (dragged) return void (dragged = false);
    if (event.target === close) {
      // Unsaved files in the editor: the first click only warns, the second (within 3 s) closes.
      const lastOfProject = !tabs.some((other) => other !== tab && other.cwd === tab.cwd);
      if (unsaved(tab.cwd) && lastOfProject && close.textContent !== "?") {
        close.textContent = "?";
        close.title = t("Unsaved files in the editor – click again to close anyway");
        window.setTimeout(() => {
          close.textContent = "×";
          close.title = t("Close tab");
        }, 3000);
        return;
      }
      void closeTab(tab);
    }
    else activate(tab);
  });
  // Dragging moves the tab among the others; the order is remembered.
  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target === close || tabs.length < 2) return;
    const startX = event.clientX;
    dragged = false;
    const move = (e: PointerEvent) => {
      if (!dragged && Math.abs(e.clientX - startX) < 6) return; // a small twitch is still a click
      if (!dragged) try { button.setPointerCapture(e.pointerId); } catch { /* the mouse is already released */ }
      dragged = true;
      button.classList.add("dragging");
      const others = tabs.filter((x) => x !== tab);
      const centers = others.map((x) => {
        const box = x.button.getBoundingClientRect();
        return box.left + box.width / 2;
      });
      const index = dropIndex(centers, e.clientX);
      if (tabs.indexOf(tab) === index) return;
      if (index < others.length) others[index].button.before(button);
      else tabsEl.append(button);
      tabs.splice(tabs.indexOf(tab), 1);
      tabs.splice(index, 0, tab);
    };
    const up = () => {
      button.removeEventListener("pointermove", move);
      button.removeEventListener("pointerup", up);
      button.removeEventListener("pointercancel", up);
      button.classList.remove("dragging");
      if (dragged) saveTabs();
    };
    button.addEventListener("pointermove", move);
    button.addEventListener("pointerup", up);
    button.addEventListener("pointercancel", up);
  });
  tabs.push(tab);
  return tab;
}

export function activate(tab: Tab | null) {
  if (active) active.draft = input.value;
  setActive(tab);
  for (const x of tabs) {
    x.pane.hidden = x !== tab;
    x.button.toggleAttribute("data-active", x === tab);
  }
  emptyEl.hidden = tab !== null;
  input.value = tab?.draft ?? "";
  autoGrow();
  renderChrome();
  renderOptions();
  closeMenu();
  refreshFiles(); // the Files view follows the active tab's project
  renderChanges();
  if (tab) {
    clearUnread(tab);
    catchUp(tab);
    if (!tab.started) void startTab(tab);
    tab.button.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (!input.disabled) input.focus();
  }
  saveTabs();
}

// --- Sleeping tabs ---
// Every started tab keeps its own agent process (hundreds of MB). A tab left alone in the
// background for a while is put to sleep: the process stops, the tab stays. Clicking it starts
// the agent again and loads the conversation back (the same path as after restarting the app).

const SLEEP_AFTER = 15 * 60_000;
const lastUsed = new WeakMap<Tab, number>(); // a WeakMap forgets a tab once the tab itself is gone

export async function sleepTab(tab: Tab) {
  await invoke("close_tab", { tab: tab.id }).catch(() => {});
  tab.started = false;
  resetTab(tab);
  setStatus(tab, "idle", t("Sleeping"));
  tab.button.title = `${tab.cwd}\n${t("Sleeping – click to wake it up")}`;
}

setInterval(() => {
  const now = Date.now();
  for (const tab of tabs) {
    const onScreen = tab === active; // the open tab stays awake, even while the window is hidden
    const waiting = tab.openPermissions.size > 0 || tab.queue.length > 0;
    if (onScreen || tab.busy || waiting || !lastUsed.has(tab)) lastUsed.set(tab, now);
    const idleMs = now - (lastUsed.get(tab) ?? now);
    if (canSleep({ started: tab.started, onScreen, busy: tab.busy, waiting, idleMs }, SLEEP_AFTER)) void sleepTab(tab);
  }
}, 60_000);

export function clearUnread(tab: Tab) {
  tab.unread = false;
  tab.button.removeAttribute("data-unread");
  // The parcel in the room disappears only once everything has been read.
  if (!tabs.some((x) => x.unread)) markSeen();
}

export async function closeTab(tab: Tab) {
  for (const cancel of [...tab.openPermissions]) cancel();
  await invoke("close_tab", { tab: tab.id }).catch(() => {});
  const index = tabs.indexOf(tab);
  tabs.splice(index, 1);
  // The project's language servers (started by the editor) has nobody to serve any more.
  if (!tabs.some((other) => other.cwd === tab.cwd)) {
    stopLsp(tab.cwd);
    closeTerminal(tab.cwd);
  }
  tab.pane.remove();
  tab.button.remove();
  if (tab.busy && !tabs.some((x) => x.busy)) setMascot("idle");
  if (active === tab) {
    setActive(null);
    activate(tabs[Math.min(index, tabs.length - 1)] ?? null);
  }
  renderEmpty();
  saveTabs();
}

/** Opens a project in a new tab. Without a folder it asks for one first. */
export async function addTab(cwd?: string, remember = true, another = false) {
  const picked = cwd ?? (await open({ directory: true, title: t("Project folder the agent should work in") }));
  if (typeof picked !== "string") return;
  if (remember) rememberProject(picked);
  // If the project is already open, just switch to it (`another` asks for a second tab anyway).
  const existing = tabs.find((x) => x.cwd === picked);
  if (existing && !another) return activate(existing);
  // A new tab gets whichever provider is currently selected.
  const provider: Provider = active?.provider ?? "claude";
  activate(createTab(crypto.randomUUID(), picked, provider));
  renderEmpty();
}

/** A chat without a project: a "Chat" tab over Agent Nook's own empty folder. */
export async function addChat() {
  // Always a new tab: you can have several plain chats side by side.
  await addTab(await invoke<string>("chat_folder"), false, true);
}

const HOME_KEY = "agentnook.projects.home";

/** A new project from nothing: asks for a name and a place, creates the folder and opens it as a tab. */
export async function newProject() {
  closeMenu();
  let place = localStorage.getItem(HOME_KEY) || (await invoke<string>("projects_home").catch(() => ""));
  const body = openPopup(t("New project"));
  const name = document.createElement("input");
  name.className = "design-search";
  name.spellcheck = false;
  name.placeholder = t("Name of the project (its folder)");
  const where = document.createElement("div");
  where.className = "new-where";
  const path = document.createElement("small");
  const change = document.createElement("button");
  change.type = "button";
  change.className = "icon fix-btn";
  change.textContent = t("Change…");
  where.append(path, change);
  const note = document.createElement("div");
  note.className = "git-note";
  note.hidden = true;
  const create = document.createElement("button");
  create.type = "button";
  create.className = "primary";
  create.textContent = t("Create and open");
  body.append(name, where, note, create);
  const show = () => {
    path.textContent = t("In: {0}", place || "?");
    path.title = place;
    create.disabled = !name.value.trim() || !place;
  };
  change.addEventListener("click", async () => {
    const picked = await open({ directory: true, defaultPath: place || undefined, title: t("Where the new project's folder should be") });
    if (typeof picked === "string") place = picked;
    show();
    name.focus();
  });
  const go = async () => {
    if (create.disabled) return;
    try {
      const folder = await invoke<string>("create_project", { parent: place, name: name.value });
      remember(HOME_KEY, place);
      closePopup();
      await addTab(folder);
    } catch (error) {
      note.textContent = t(String(error));
      note.hidden = false;
    }
  };
  name.addEventListener("input", show);
  name.addEventListener("keydown", (event) => event.key === "Enter" && void go());
  create.addEventListener("click", () => void go());
  show();
  name.focus();
}

/** The menu under "+": recent projects and the option to pick another folder. */
export function openProjects() {
  if (!menuEl.hidden) return closeMenu();
  menuEl.replaceChildren();
  menuEl.hidden = false;
  for (const cwd of recentProjects()) {
    const opened = tabs.some((x) => x.cwd === cwd);
    menuItem(folderName(cwd), opened ? t("open") : cwd, () => void addTab(cwd));
  }
  menuItem(t("Another folder…"), "Ctrl+O", () => void addTab());
  menuItem(t("New project…"), "Ctrl+Shift+N", () => void newProject());
  menuItem(t("Just chat (no project)"), "", () => void addChat());
  // A second agent over the same folder (say Claude and Codex side by side).
  const here = active;
  if (here) menuItem(t("Another tab for {0}", folderName(here.cwd)), "", () => void addTab(here.cwd, false, true));
}

/** The "no tab" screen: offers the most recently used projects right away. */
export function renderEmpty() {
  if (!setupReady()) {
    // First run: install what is missing first; then the regular screen is shown.
    showEmpty(emptyEl, t("Welcome to Agent Nook. A few things need setting up before we start – just click through from top to bottom."));
    emptyEl.firstElementChild!.append(
      setupCard(() => {
        renderEmpty();
        if (tabs[0]) activate(tabs[0]);
      }),
    );
    return;
  }
  const recent = recentProjects().slice(0, 5);
  showEmpty(
    emptyEl,
    recent.length ? t("Continue a project, or open another folder.") : t("Open a project – the folder the agent should work in."),
    [
      ...recent.map((cwd) => ({ label: folderName(cwd), action: () => void addTab(cwd), plain: true })),
      { label: recent.length ? t("Another folder…") : t("Open project"), action: () => void addTab() },
      { label: t("New project…"), action: () => void newProject(), plain: true },
      { label: t("Just chat (no project)"), action: () => void addChat(), plain: true },
    ],
  );
}

// --- Starting the agent in a tab ---

export function resetTab(tab: Tab) {
  tab.sessionId = null;
  tab.agentNumber = null;
  tab.streaming = null;
  tab.toolRows.clear();
  tab.openPermissions.clear();
  tab.queue = [];
  tab.busy = false;
  tab.options = [];
  tab.modes = null;
  tab.context = "";
  tab.usage = null;
  tab.commands = [];
}

export function sessionReady(tab: Tab, session: Session) {
  tab.sessionId = session.sessionId;
  tab.streaming = null;
  tab.toolRows.clear();
  tab.context = "";
  showEmpty(tab.pane, t("Ready. Type what needs doing."));
  setStatus(tab, "ready", t("Ready"));
  applySession(tab, session);
  void reapplyPrefs(tab); // a new chat starts with the agent's defaults – put back the user's model
  void refreshQuota(tab); // so the limit under the input shows right away
  wakeChanges(tab);
  if (tab === active) input.focus();
}

export async function startTab(tab: Tab) {
  tab.started = true;
  resetTab(tab);
  tab.button.title = `${tab.cwd}\n${PROVIDERS[tab.provider]}`;
  showEmpty(tab.pane, t("Starting {0}…", PROVIDERS[tab.provider]));
  setStatus(tab, "busy", t("Connecting…"));

  try {
    const result = await invoke<OpenResult>("open_tab", {
      tab: tab.id,
      cwd: tab.cwd,
      provider: tab.provider,
    });
    tab.agentNumber = result.agentNumber;
    if (result.session) {
      sessionReady(tab, result.session);
      // After a restart we continue the chat that was last open in the tab.
      if (tab.resume) await loadChat(tab, { sessionId: tab.resume }, true);
    } else {
      askLogin(tab, result.authMethods ?? []);
    }
  } catch (error) {
    showEmpty(tab.pane, t("The agent failed to start."), [
      { label: t("Try again"), action: () => void startTab(tab) },
    ]);
    showError(tab, error);
    setStatus(tab, "error", t("Error"));
  }
}

/** The agent wants a sign-in: offer a button that opens the browser. */
export function askLogin(tab: Tab, methods: AuthMethod[]) {
  // We don't use API-key sign-in – the point is the account you already have, not paid keys.
  // (Gemini also offers its enterprise platform, formerly Vertex AI, which is key-based too.)
  const usable = methods.filter((m) => !/api-key|vertex|gateway|platform/.test(m.id));
  setStatus(tab, "idle", t("Sign-in needed"));
  showEmpty(
    tab.pane,
    t("{0} is not signed in yet. Sign-in happens in the browser.", PROVIDERS[tab.provider]),
    usable.map((method) => ({
      label: t("Sign in: {0}", method.name),
      action: async () => {
        showEmpty(tab.pane, t("Finish signing in in the browser…"));
        setStatus(tab, "busy", t("Waiting for sign-in…"));
        try {
          const session = await invoke<Session | null>("login", {
            tab: tab.id,
            methodId: method.id,
            provider: tab.provider,
          });
          if (session) sessionReady(tab, session);
          // Gemini signs in outside the running agent; if it has not noticed, start it afresh.
          else if (tab.provider === "gemini") void startTab(tab);
          else askLogin(tab, methods);
        } catch (error) {
          askLogin(tab, methods);
          showError(tab, error);
        }
      },
    })),
  );
}
