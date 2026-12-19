// Karty: vytvorenie, prepínanie, zatvorenie, spustenie agenta a pamätanie projektov.

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { markSeen, setMascot } from "./mascot";
import { autoGrow, renderChrome, setStatus } from "./chrome";
import { emptyEl, input, menuEl, panesEl, tabsEl } from "./dom";
import { dropIndex, folderName } from "./format";
import { loadChat } from "./history";
import { closeMenu, menuItem } from "./menu";
import { showEmpty, showError } from "./messages";
import { applySession, renderOptions } from "./settings-panel";
import { setupCard, setupReady } from "./setup";
import { remember } from "./store";
import { ACTIVE_KEY, TABS_KEY, active, setActive, tabs } from "./state";
import { AuthMethod, OpenResult, PROVIDERS, Provider, Session, Tab } from "./types";
import { refreshQuota } from "./usage";

// --- Karty ---

export function saveTabs() {
  const list = tabs.map(({ id, cwd, provider, resume }) => ({ id, cwd, provider, resume }));
  remember(TABS_KEY, JSON.stringify(list));
  if (active) remember(ACTIVE_KEY, active.id);
}

// --- Nedávne projekty: aby priečinok nebolo treba zakaždým hľadať ---

export const RECENT_KEY = "agentbar.recent";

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

/** Zapamätá si, ktorý rozhovor je v karte otvorený – po reštarte sa načíta ten istý. */
export function rememberChat(tab: Tab, sessionId: string | null) {
  tab.resume = sessionId;
  saveTabs();
}

export function createTab(id: string, cwd: string, provider: Provider): Tab {
  const pane = document.createElement("main");
  pane.className = "messages";
  pane.hidden = true;
  panesEl.append(pane);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "tab";
  button.dataset.state = "idle";
  const label = document.createElement("span");
  label.className = "tab-name";
  label.textContent = folderName(cwd);
  const close = document.createElement("span");
  close.className = "tab-close";
  close.textContent = "×";
  close.title = "Zavrieť kartu";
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
    status: { state: "idle", text: "Nespustené" },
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
    resume: null,
    usage: null,
    meters: [],
    commands: [],
  };
  button.title = `${cwd}\n${PROVIDERS[provider]}`;
  let dragged = false; // práve sa ťahalo – pustenie myši nemá kartu ešte aj „kliknúť“
  button.addEventListener("click", (event) => {
    if (dragged) return void (dragged = false);
    if (event.target === close) void closeTab(tab);
    else activate(tab);
  });
  // Ťahaním sa karta presunie medzi ostatnými; poradie sa pamätá.
  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target === close || tabs.length < 2) return;
    const startX = event.clientX;
    dragged = false;
    const move = (e: PointerEvent) => {
      if (!dragged && Math.abs(e.clientX - startX) < 6) return; // malé cuknutie je ešte klik
      if (!dragged) try { button.setPointerCapture(e.pointerId); } catch { /* myš už je pustená */ }
      dragged = true;
      button.classList.add("dragging");
      const others = tabs.filter((t) => t !== tab);
      const centers = others.map((t) => {
        const box = t.button.getBoundingClientRect();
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
  for (const t of tabs) {
    t.pane.hidden = t !== tab;
    t.button.toggleAttribute("data-active", t === tab);
  }
  emptyEl.hidden = tab !== null;
  input.value = tab?.draft ?? "";
  autoGrow();
  renderChrome();
  renderOptions();
  closeMenu();
  if (tab) {
    clearUnread(tab);
    if (!tab.started) void startTab(tab);
    tab.button.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (!input.disabled) input.focus();
  }
  saveTabs();
}

export function clearUnread(tab: Tab) {
  tab.unread = false;
  tab.button.removeAttribute("data-unread");
  // Balíček v izbe zmizne, až keď je prečítané všetko.
  if (!tabs.some((t) => t.unread)) markSeen();
}

export async function closeTab(tab: Tab) {
  for (const cancel of [...tab.openPermissions]) cancel();
  await invoke("close_tab", { tab: tab.id }).catch(() => {});
  const index = tabs.indexOf(tab);
  tabs.splice(index, 1);
  tab.pane.remove();
  tab.button.remove();
  if (tab.busy && !tabs.some((t) => t.busy)) setMascot("idle");
  if (active === tab) {
    setActive(null);
    activate(tabs[Math.min(index, tabs.length - 1)] ?? null);
  }
  renderEmpty();
  saveTabs();
}

/** Otvorí projekt v novej karte. Bez priečinka sa naň najprv opýta. */
export async function addTab(cwd?: string, remember = true) {
  const picked = cwd ?? (await open({ directory: true, title: "Priečinok projektu, nad ktorým má agent pracovať" }));
  if (typeof picked !== "string") return;
  if (remember) rememberProject(picked);
  // Ak je projekt už otvorený, len naň prepneme.
  const existing = tabs.find((t) => t.cwd === picked);
  if (existing) return activate(existing);
  // Nová karta dostane toho dodávateľa, ktorý je práve vybraný.
  const provider: Provider = active?.provider ?? "claude";
  activate(createTab(crypto.randomUUID(), picked, provider));
  renderEmpty();
}

/** Rozhovor bez projektu: karta „Chat“ nad vlastným prázdnym priečinkom AgentBaru. */
export async function addChat() {
  await addTab(await invoke<string>("chat_folder"), false);
}

/** Ponuka pod „+“: nedávne projekty a voľba iného priečinka. */
export function openProjects() {
  if (!menuEl.hidden) return closeMenu();
  menuEl.replaceChildren();
  menuEl.hidden = false;
  for (const cwd of recentProjects()) {
    const opened = tabs.some((t) => t.cwd === cwd);
    menuItem(folderName(cwd), opened ? "otvorený" : cwd, () => void addTab(cwd));
  }
  menuItem("Iný priečinok…", "Ctrl+O", () => void addTab());
  menuItem("Len rozhovor (bez projektu)", "", () => void addChat());
}

/** Obrazovka „žiadna karta“: rovno ponúkne naposledy použité projekty. */
export function renderEmpty() {
  if (!setupReady()) {
    // Prvé spustenie: najprv doinštalovať, čo chýba; potom sa ukáže bežná obrazovka.
    showEmpty(emptyEl, "Vitaj v AgentBare. Než začneme, treba pár vecí pripraviť – stačí klikať zhora nadol.");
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
    recent.length ? "Pokračuj v projekte, alebo otvor iný priečinok." : "Otvor projekt – priečinok, nad ktorým má agent pracovať.",
    [
      ...recent.map((cwd) => ({ label: folderName(cwd), action: () => void addTab(cwd), plain: true })),
      { label: recent.length ? "Iný priečinok…" : "Otvoriť projekt", action: () => void addTab() },
      { label: "Len rozhovor (bez projektu)", action: () => void addChat(), plain: true },
    ],
  );
}

// --- Spustenie agenta v karte ---

export function resetTab(tab: Tab) {
  tab.sessionId = null;
  tab.agentNumber = null;
  tab.streaming = null;
  tab.toolRows.clear();
  tab.openPermissions.clear();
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
  showEmpty(tab.pane, "Pripravené. Napíš, čo treba spraviť.");
  setStatus(tab, "ready", "Pripravený");
  applySession(tab, session);
  void refreshQuota(tab); // nech je limit pod poľom vidno hneď
  if (tab === active) input.focus();
}

export async function startTab(tab: Tab) {
  tab.started = true;
  resetTab(tab);
  tab.button.title = `${tab.cwd}\n${PROVIDERS[tab.provider]}`;
  showEmpty(tab.pane, `Spúšťam ${PROVIDERS[tab.provider]}…`);
  setStatus(tab, "busy", "Pripájam…");

  try {
    const result = await invoke<OpenResult>("open_tab", {
      tab: tab.id,
      cwd: tab.cwd,
      provider: tab.provider,
    });
    tab.agentNumber = result.agentNumber;
    if (result.session) {
      sessionReady(tab, result.session);
      // Po reštarte pokračujeme v rozhovore, ktorý bol v karte naposledy.
      if (tab.resume) await loadChat(tab, { sessionId: tab.resume }, true);
    } else {
      askLogin(tab, result.authMethods ?? []);
    }
  } catch (error) {
    showEmpty(tab.pane, "Agenta sa nepodarilo spustiť.", [
      { label: "Skúsiť znova", action: () => void startTab(tab) },
    ]);
    showError(tab, error);
    setStatus(tab, "error", "Chyba");
  }
}

/** Agent chce prihlásenie: ponúkneme tlačidlo, ktoré otvorí prehliadač. */
export function askLogin(tab: Tab, methods: AuthMethod[]) {
  // Prihlásenie kľúčom API nepoužívame – ide nám o predplatné, nie o platené kľúče.
  const usable = methods.filter((m) => m.id !== "api-key");
  setStatus(tab, "idle", "Treba sa prihlásiť");
  showEmpty(
    tab.pane,
    `${PROVIDERS[tab.provider]} ešte nie je prihlásený. Prihlásenie prebehne v prehliadači.`,
    usable.map((method) => ({
      label: `Prihlásiť sa: ${method.name}`,
      action: async () => {
        showEmpty(tab.pane, "Dokonči prihlásenie v prehliadači…");
        setStatus(tab, "busy", "Čakám na prihlásenie…");
        try {
          const session = await invoke<Session | null>("login", { tab: tab.id, methodId: method.id });
          if (session) sessionReady(tab, session);
          else askLogin(tab, methods);
        } catch (error) {
          askLogin(tab, methods);
          showError(tab, error);
        }
      },
    })),
  );
}
