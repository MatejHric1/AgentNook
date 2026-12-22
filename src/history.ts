// Older chats: the list, a new chat, loading an old one.

import { invoke } from "@tauri-apps/api/core";
import { setStatus } from "./chrome";
import { menuEl } from "./dom";
import { saveChat } from "./export";
import { folderName, matchesQuery, pinnedFirst, timeAgo } from "./format";
import { openPopup, closePopup } from "./popup";
import { t } from "./i18n";
import { closeMenu, menuItem, menuItemWithTrash, menuSearch } from "./menu";
import { addMessage, append, showError } from "./messages";
import { applySession, reapplyPrefs } from "./settings-panel";
import { remember } from "./store";
import { active, tabs } from "./state";
import { activate, createTab, rememberChat, renderEmpty, sessionReady } from "./tabs";
import { Session, SessionInfo, Tab } from "./types";

// Pinned chats: they stay at the top of the list. We remember only their ids.
export const PINNED_KEY = "agentnook.chats.pinned";

function pinnedChats(): string[] {
  try {
    return JSON.parse(localStorage.getItem(PINNED_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

function pinButton(sessionId: string, title: string, pinned: boolean) {
  const pin = document.createElement("button");
  pin.type = "button";
  pin.className = "trash chat-pin";
  pin.textContent = "📌";
  pin.title = pinned ? t("Unpin") : t("Pin to top of the list");
  pin.setAttribute("aria-label", `${pin.title}: ${title}`);
  pin.setAttribute("aria-pressed", String(pinned));
  pin.addEventListener("click", () => {
    const rest = pinnedChats().filter((id) => id !== sessionId);
    remember(PINNED_KEY, JSON.stringify(pinned ? rest : [sessionId, ...rest].slice(0, 200)));
    void openHistory(true); // the list is redrawn in the new order
  });
  return pin;
}

/** The menu of chats in the active tab's folder: a new one, or one of the older ones. */
export async function openHistory(refresh = false) {
  const tab = active;
  if (!tab?.sessionId || tab.busy) return;
  if (!menuEl.hidden && !refresh) return closeMenu();

  menuEl.replaceChildren();
  menuEl.hidden = false;
  menuItem(t("＋ New chat"), "Ctrl+N", () => void newChat(tab));
  menuItem(t("Save this chat as a file…"), "Ctrl+Shift+S", () => void saveChat(tab));
  if (tab.resume) menuItem(t("Delete this chat…"), "Ctrl+D", () => askDeleteChat(tab));
  menuItem(t("Chats from all projects…"), "", () => void openAllChats(tab));
  try {
    const result = await invoke<{ sessions?: SessionInfo[] }>("list_sessions", { tab: tab.id });
    if (menuEl.hidden || tab !== active) return; // the menu was closed in the meantime
    const rows: { title: string; row: HTMLElement }[] = [];
    const pinned = new Set(pinnedChats());
    const sessions = pinnedFirst((result.sessions ?? []).slice(0, 300), (s) => pinned.has(s.sessionId));
    for (const session of sessions) {
      if (session.sessionId === tab.sessionId) continue;
      const title = session.title || t("Untitled chat");
      const row = menuItemWithTrash(
        title,
        timeAgo(session.updatedAt),
        () => void loadChat(tab, session),
        async () => void (await invoke("delete_session", { tab: tab.id, sessionId: session.sessionId })),
        [pinButton(session.sessionId, title, pinned.has(session.sessionId))],
      );
      rows.push({ title, row });
    }
    // With more chats there is a search box: typing narrows the list, Enter opens the first one.
    if (rows.length > 5) {
      const visible = () => rows.filter(({ row }) => row.isConnected && !row.hidden);
      menuSearch(
        t("Search chats ({0})…", rows.length),
        (query) => rows.forEach(({ title, row }) => (row.hidden = !matchesQuery(title, query))),
        () => visible()[0]?.row.querySelector<HTMLButtonElement>(".menu-item")?.click(),
      ).focus();
    }
  } catch (error) {
    closeMenu();
    showError(tab, error);
  }
}

const samePlace = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

/**
 * Every chat this tab's agent (Claude, Codex…) has saved on this computer, whatever folder
 * it was in – also the ones made in a terminal. A click opens the chat in a tab of its folder.
 */
export async function openAllChats(tab: Tab) {
  closeMenu();
  const body = openPopup(t("Chats from all projects"));
  body.parentElement!.classList.add("all-chats");
  const search = document.createElement("input");
  search.className = "design-search";
  search.spellcheck = false;
  search.placeholder = t("Search by name or folder…");
  const list = document.createElement("div");
  list.className = "all-chats-list";
  const note = document.createElement("div");
  note.className = "git-note";
  note.textContent = t("Loading…");
  body.append(search, note, list);
  search.focus();

  // The list may come in pages; a few thousand chats is as far as we go.
  const sessions: SessionInfo[] = [];
  try {
    let cursor: string | null = null;
    for (let page = 0; page < 40; page++) {
      const result: { sessions?: SessionInfo[]; nextCursor?: string | null } = await invoke("list_sessions", { tab: tab.id, all: true, cursor });
      sessions.push(...(result.sessions ?? []));
      cursor = result.nextCursor ?? null;
      if (!cursor) break;
    }
  } catch (error) {
    note.textContent = t(String(error));
    return;
  }
  if (!list.isConnected) return; // the pop-up was closed meanwhile

  // Grouped by folder; the folder with the newest chat comes first.
  const newest = (a: SessionInfo, b: SessionInfo) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
  const groups = new Map<string, SessionInfo[]>();
  for (const session of sessions.sort(newest)) {
    const key = session.cwd ?? "";
    groups.set(key, [...(groups.get(key) ?? []), session]);
  }
  const rows: { text: string; row: HTMLElement; head: HTMLElement }[] = [];
  for (const [cwd, chats] of groups) {
    const head = document.createElement("div");
    head.className = "all-chats-folder";
    const name = document.createElement("b");
    name.textContent = cwd ? folderName(cwd) : t("No folder");
    const where = document.createElement("small");
    where.textContent = cwd;
    head.append(name, where);
    list.append(head);
    for (const session of chats) {
      const title = session.title || t("Untitled chat");
      const row = document.createElement("button");
      row.type = "button";
      row.className = "all-chats-row";
      const label = document.createElement("span");
      label.textContent = title;
      const when = document.createElement("small");
      when.textContent = timeAgo(session.updatedAt);
      row.append(label, when);
      row.addEventListener("click", () => {
        closePopup();
        void openChatIn(tab, cwd || tab.cwd, session);
      });
      list.append(row);
      rows.push({ text: `${title} ${cwd}`, row, head });
    }
  }
  note.textContent = sessions.length ? "" : t("No saved chats yet.");
  note.hidden = sessions.length > 0;
  search.addEventListener("input", () => {
    for (const { text, row } of rows) row.hidden = !matchesQuery(text, search.value);
    // A folder with nothing left under it hides too.
    for (const head of new Set(rows.map((r) => r.head))) head.hidden = !rows.some((r) => r.head === head && !r.row.hidden);
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") rows.find((r) => !r.row.hidden)?.row.click();
  });
}

/** Opens a chat in a tab of its own folder: this tab, another open one, or a new one. */
async function openChatIn(from: Tab, cwd: string, session: SessionInfo) {
  const idle = (tab: Tab) => samePlace(tab.cwd, cwd) && tab.provider === from.provider && !tab.busy;
  const tab = idle(from) ? from : tabs.find(idle);
  if (tab?.sessionId) {
    activate(tab);
    return loadChat(tab, session);
  }
  // A tab that has not started yet (or a new one) loads the chat as its "last chat" when it starts.
  const target = tab ?? createTab(crypto.randomUUID(), cwd, from.provider);
  target.resume = session.sessionId;
  activate(target);
  renderEmpty();
}

/**
 * Deleting a chat: it asks first (a card with two buttons) and only then deletes.
 * A deleted chat cannot be brought back, so the confirmation is never skipped here.
 */
export function askDeleteChat(tab: Tab) {
  if (!tab.sessionId || tab.busy) return;
  // A chat nothing has been written into yet is not saved – there is nothing to delete.
  if (!tab.resume) return void addMessage(tab, "note", t("This chat is empty, nothing to delete."));
  if (tab.pane.querySelector(".permission.confirm")) return; // the question is already showing

  const old = tab.sessionId;
  const card = document.createElement("div");
  card.className = "permission confirm";
  const title = document.createElement("div");
  title.className = "permission-title";
  title.textContent = t("Really delete this chat?");
  const what = document.createElement("div");
  what.className = "permission-what";
  what.textContent = t("It also disappears from the Chats list for good. Project files stay as they are.");
  const buttons = document.createElement("div");
  buttons.className = "permission-options";

  const keep = document.createElement("button");
  keep.type = "button";
  keep.textContent = t("Keep");
  keep.addEventListener("click", () => card.remove());

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "danger";
  remove.textContent = t("Delete");
  remove.addEventListener("click", async () => {
    card.remove();
    if (tab.sessionId !== old || tab.busy) return; // something else was opened in the tab meanwhile
    try {
      // Move to a new chat first and only then delete the old one – never delete the one we're in.
      await newChat(tab);
      await invoke("delete_session", { tab: tab.id, sessionId: old });
      addMessage(tab, "note", t("Chat deleted."));
    } catch (error) {
      showError(tab, error);
    }
  });

  buttons.append(keep, remove);
  card.append(title, what, buttons);
  append(tab, card);
  tab.pane.scrollTop = tab.pane.scrollHeight;
  keep.focus(); // an accidental Enter deletes nothing
}

// Shortcuts: Ctrl+N new chat, Ctrl+D delete chat (with a confirmation).
window.addEventListener("keydown", (event) => {
  if (!event.ctrlKey || event.altKey || event.shiftKey) return;
  const key = event.key.toLowerCase();
  if (key !== "n" && key !== "d") return;
  event.preventDefault(); // otherwise Ctrl+N would open a new browser window
  const tab = active;
  if (!tab?.sessionId || tab.busy) return;
  if (key === "n") void newChat(tab);
  else askDeleteChat(tab);
});

export async function newChat(tab: Tab) {
  try {
    const session = await invoke<Session | null>("new_chat", { tab: tab.id });
    if (session) sessionReady(tab, session);
    rememberChat(tab, null);
  } catch (error) {
    showError(tab, error);
  }
}

/** Loads an older chat. `quiet` = if it fails (e.g. it no longer exists), silently start a new one. */
export async function loadChat(tab: Tab, info: SessionInfo, quiet = false) {
  // The agent replays the old chat as ordinary events, so the session id is set up front.
  tab.sessionId = info.sessionId;
  tab.streaming = null;
  tab.toolRows.clear();
  tab.context = "";
  tab.replaying = true;
  tab.pane.replaceChildren();
  setStatus(tab, "busy", t("Loading…"));
  try {
    const session = await invoke<Session | null>("load_session", { tab: tab.id, sessionId: info.sessionId });
    if (session) applySession(tab, session);
    await reapplyPrefs(tab);
    setStatus(tab, "ready", t("Ready"));
    rememberChat(tab, info.sessionId);
  } catch (error) {
    if (quiet) {
      await newChat(tab);
    } else {
      showError(tab, error);
      setStatus(tab, "error", t("Error"));
    }
  } finally {
    tab.replaying = false;
    tab.streaming = null;
    tab.pane.scrollTop = tab.pane.scrollHeight;
  }
}

// Ctrl+Shift+S saves the conversation as a file.
document.addEventListener("keydown", (event) => {
  if (event.ctrlKey && event.shiftKey && !event.altKey && event.key.toLowerCase() === "s" && active) {
    event.preventDefault();
    void saveChat(active);
  }
});
