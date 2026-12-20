// Older chats: the list, a new chat, loading an old one.

import { invoke } from "@tauri-apps/api/core";
import { setStatus } from "./chrome";
import { menuEl } from "./dom";
import { saveChat } from "./export";
import { matchesQuery, pinnedFirst, timeAgo } from "./format";
import { t } from "./i18n";
import { closeMenu, menuItem, menuItemWithTrash, menuSearch } from "./menu";
import { addMessage, append, showError } from "./messages";
import { applySession, reapplyPrefs } from "./settings-panel";
import { remember } from "./store";
import { active } from "./state";
import { rememberChat, sessionReady } from "./tabs";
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
