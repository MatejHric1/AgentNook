// Staršie rozhovory: zoznam, nový rozhovor, načítanie starého.

import { invoke } from "@tauri-apps/api/core";
import { setStatus } from "./chrome";
import { menuEl } from "./dom";
import { matchesQuery, pinnedFirst, timeAgo } from "./format";
import { closeMenu, menuItem, menuItemWithTrash, menuSearch } from "./menu";
import { addMessage, append, showError } from "./messages";
import { applySession } from "./settings-panel";
import { remember } from "./store";
import { active } from "./state";
import { rememberChat, sessionReady } from "./tabs";
import { Session, SessionInfo, Tab } from "./types";

// Pripnuté rozhovory: ostávajú navrchu zoznamu. Pamätáme si len ich čísla.
export const PINNED_KEY = "agentbar.chats.pinned";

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
  pin.title = pinned ? "Odopnúť" : "Pripnúť navrch zoznamu";
  pin.setAttribute("aria-label", `${pin.title}: ${title}`);
  pin.setAttribute("aria-pressed", String(pinned));
  pin.addEventListener("click", () => {
    const rest = pinnedChats().filter((id) => id !== sessionId);
    remember(PINNED_KEY, JSON.stringify(pinned ? rest : [sessionId, ...rest].slice(0, 200)));
    void openHistory(true); // zoznam sa prekreslí s novým poradím
  });
  return pin;
}

/** Ponuka rozhovorov v priečinku aktívnej karty: nový, alebo niektorý starší. */
export async function openHistory(refresh = false) {
  const tab = active;
  if (!tab?.sessionId || tab.busy) return;
  if (!menuEl.hidden && !refresh) return closeMenu();

  menuEl.replaceChildren();
  menuEl.hidden = false;
  menuItem("＋ Nový rozhovor", "Ctrl+N", () => void newChat(tab));
  if (tab.resume) menuItem("Zmazať tento rozhovor…", "Ctrl+D", () => askDeleteChat(tab));
  try {
    const result = await invoke<{ sessions?: SessionInfo[] }>("list_sessions", { tab: tab.id });
    if (menuEl.hidden || tab !== active) return; // ponuka sa medzitým zavrela
    const rows: { title: string; row: HTMLElement }[] = [];
    const pinned = new Set(pinnedChats());
    const sessions = pinnedFirst((result.sessions ?? []).slice(0, 300), (s) => pinned.has(s.sessionId));
    for (const session of sessions) {
      if (session.sessionId === tab.sessionId) continue;
      const title = session.title || "Rozhovor bez názvu";
      const row = menuItemWithTrash(
        title,
        timeAgo(session.updatedAt),
        () => void loadChat(tab, session),
        async () => void (await invoke("delete_session", { tab: tab.id, sessionId: session.sessionId })),
        [pinButton(session.sessionId, title, pinned.has(session.sessionId))],
      );
      rows.push({ title, row });
    }
    // Pri viacerých rozhovoroch pole na hľadanie: píšeš a zoznam sa zužuje, Enter otvorí prvý.
    if (rows.length > 5) {
      const visible = () => rows.filter(({ row }) => row.isConnected && !row.hidden);
      menuSearch(
        `Hľadať v rozhovoroch (${rows.length})…`,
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
 * Zmazanie rozhovoru: najprv sa opýta (karta s dvoma tlačidlami), až potom maže.
 * Zmazaný rozhovor sa nedá vrátiť, preto tu potvrdenie nikdy nepreskakujeme.
 */
export function askDeleteChat(tab: Tab) {
  if (!tab.sessionId || tab.busy) return;
  // Rozhovor, do ktorého sa ešte nič nenapísalo, nie je uložený – niet čo mazať.
  if (!tab.resume) return void addMessage(tab, "note", "Tento rozhovor je prázdny, niet čo mazať.");
  if (tab.pane.querySelector(".permission.confirm")) return; // otázka už visí

  const old = tab.sessionId;
  const card = document.createElement("div");
  card.className = "permission confirm";
  const title = document.createElement("div");
  title.className = "permission-title";
  title.textContent = "Naozaj zmazať tento rozhovor?";
  const what = document.createElement("div");
  what.className = "permission-what";
  what.textContent = "Zmizne natrvalo aj zo zoznamu Rozhovory. Súbory v projekte ostanú, ako sú.";
  const buttons = document.createElement("div");
  buttons.className = "permission-options";

  const keep = document.createElement("button");
  keep.type = "button";
  keep.textContent = "Nechať";
  keep.addEventListener("click", () => card.remove());

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "danger";
  remove.textContent = "Zmazať";
  remove.addEventListener("click", async () => {
    card.remove();
    if (tab.sessionId !== old || tab.busy) return; // medzitým sa v karte otvorilo niečo iné
    try {
      // Najprv prejdeme do nového rozhovoru, až potom zmažeme starý – nemažeme pod sebou.
      await newChat(tab);
      await invoke("delete_session", { tab: tab.id, sessionId: old });
      addMessage(tab, "note", "Rozhovor zmazaný.");
    } catch (error) {
      showError(tab, error);
    }
  });

  buttons.append(keep, remove);
  card.append(title, what, buttons);
  append(tab, card);
  tab.pane.scrollTop = tab.pane.scrollHeight;
  keep.focus(); // Enter omylom nič nezmaže
}

// Skratky: Ctrl+N nový rozhovor, Ctrl+D zmazať rozhovor (s otázkou).
window.addEventListener("keydown", (event) => {
  if (!event.ctrlKey || event.altKey || event.shiftKey) return;
  const key = event.key.toLowerCase();
  if (key !== "n" && key !== "d") return;
  event.preventDefault(); // inak by Ctrl+N otvorilo nové okno prehliadača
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

/** Načíta starší rozhovor. `quiet` = ak sa to nepodarí (napr. už neexistuje), ticho začne nový. */
export async function loadChat(tab: Tab, info: SessionInfo, quiet = false) {
  // Agent starý rozhovor prehrá ako bežné udalosti; číslo relácie preto nastavíme vopred.
  tab.sessionId = info.sessionId;
  tab.streaming = null;
  tab.toolRows.clear();
  tab.context = "";
  tab.replaying = true;
  tab.pane.replaceChildren();
  setStatus(tab, "busy", "Načítavam…");
  try {
    const session = await invoke<Session | null>("load_session", { tab: tab.id, sessionId: info.sessionId });
    if (session) applySession(tab, session);
    setStatus(tab, "ready", "Pripravený");
    rememberChat(tab, info.sessionId);
  } catch (error) {
    if (quiet) {
      await newChat(tab);
    } else {
      showError(tab, error);
      setStatus(tab, "error", "Chyba");
    }
  } finally {
    tab.replaying = false;
    tab.streaming = null;
    tab.pane.scrollTop = tab.pane.scrollHeight;
  }
}
