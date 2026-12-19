// Okno aplikácie. Rust (src-tauri) spúšťa agentov a prenáša správy;
// tu ich len vykresľujeme a posielame späť to, čo napíše používateľ.
//
// Okno má karty. Každá karta = jeden projekt (priečinok) + jeden agent (Claude alebo Codex).
// Karty pracujú nezávisle, takže v jednej môže agent robiť, kým v druhej píšeš.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import DOMPurify from "dompurify";
import { marked } from "marked";
import {
  applyTheme,
  BUDDIES,
  type Buddy,
  currentBuddy,
  currentTheme,
  FESTIVE_KEY,
  isFestive,
  isQuiet,
  markSeen,
  mascotSay,
  QUIET_KEY,
  setBuddy,
  setFlag,
  setMascot,
  setTheme,
  THEMES,
} from "./mascot";

// --- Tvary správ protokolu ACP (len to, čo zatiaľ používame) ---

interface ContentBlock {
  type: string;
  text?: string;
}

/** Čo nástroj ukazuje: zmenu súboru (diff) alebo text (napr. výstup príkazu). */
interface ToolContent {
  type: string;
  path?: string;
  oldText?: string | null;
  newText?: string;
  content?: ContentBlock;
}

interface SessionUpdate {
  sessionUpdate: string;
  /** Pri texte jeden kúsok, pri nástroji zoznam toho, čo ukazuje. */
  content?: ContentBlock | ToolContent[];
  _meta?: { claudeCode?: { toolName?: string } };
  toolCallId?: string;
  title?: string | null;
  status?: string | null;
  /** Druh nástroja: read, edit, execute, search… */
  kind?: string | null;
  configOptions?: ConfigOption[];
  currentModeId?: string;
  /** Spotreba kontextu: koľko tokenov je použitých z koľkých. */
  used?: number;
  size?: number;
  cost?: { amount: number; currency: string } | null;
  /** Príkazy s lomkou, ktoré agent ponúka (napr. /compact alebo skilly z pluginov). */
  availableCommands?: SlashCommand[];
}

interface SlashCommand {
  name: string;
  description?: string;
}

/** Nastavenie rozhovoru, ktoré agent ponúka ako výber (model, úsilie…). */
interface ConfigOption {
  id: string;
  name: string;
  category?: string;
  currentValue: string;
  options: { value: string; name: string; description?: string }[];
}

interface Modes {
  currentModeId: string;
  availableModes: { id: string; name: string; description?: string }[];
}

interface QuotaMeter {
  meterId: string;
  label: string;
  usedPercent?: number;
  resetsAt?: string;
}

interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

interface AcpMessage {
  id?: number | string;
  method?: string;
  params?: {
    sessionId?: string;
    update?: SessionUpdate;
    toolCall?: { toolCallId: string; title?: string | null };
    options?: PermissionOption[];
    pools?: Pools;
  };
}

/** Udalosť z Rustu: správa od agenta a meno karty, ktorej patrí. */
interface TabEvent {
  tab: string;
  message: AcpMessage;
}

interface SessionInfo {
  sessionId: string;
  title?: string | null;
  updatedAt?: string | null;
}

interface AuthMethod {
  id: string;
  name: string;
}

interface Session {
  sessionId: string;
  modes?: Modes | null;
  configOptions?: ConfigOption[] | null;
}

interface OpenResult {
  agentNumber: number;
  agentInfo?: { title?: string; name?: string };
  authMethods?: AuthMethod[];
  /** `null` = agent chce najprv prihlásenie. */
  session: Session | null;
}

// --- Dodávatelia a karty ---

const PROVIDERS = {
  claude: "Claude Code",
  codex: "Codex (ChatGPT)",
} as const;
type Provider = keyof typeof PROVIDERS;

type Status = "idle" | "ready" | "busy" | "error";

interface Tab {
  id: string;
  cwd: string;
  provider: Provider;
  /** Vlastný zoznam správ – pri prepnutí karty sa len ukáže iný. */
  pane: HTMLElement;
  button: HTMLButtonElement;
  /** Agenta spúšťame až pri prvom otvorení karty, nie všetkých naraz pri štarte. */
  started: boolean;
  sessionId: string | null;
  agentNumber: number | null;
  status: { state: Status; text: string };
  busy: boolean;
  /** Odsek, do ktorého práve pritekajú kúsky textu (odpoveď alebo úvaha). */
  streaming: { kind: string; el: HTMLElement; text: string; started: number } | null;
  /** Riadky volaní nástrojov podľa ich čísla, aby sme ich vedeli neskôr aktualizovať. */
  toolRows: Map<string, HTMLElement>;
  /** Otvorené žiadosti o povolenie: funkcia, ktorá ich zruší. */
  openPermissions: Set<() => void>;
  /** Rozpísaná správa, aby sa pri prepnutí karty nestratila. */
  draft: string;
  unread: boolean;
  /** Čo agent ponúka na výber: model, úsilie… a režim povolení. */
  options: ConfigOption[];
  modes: Modes | null;
  /** Texty o spotrebe: zaplnenie kontextu a limit predplatného. */
  context: string;
  quota: string;
  /** Práve sa prehráva starší rozhovor – postavičku tým nerušíme. */
  replaying: boolean;
  /** Číslo rozhovoru, v ktorom sa má po reštarte pokračovať (alebo nič). */
  resume: string | null;
  /** Podklady pre /usage a ponuku príkazov. */
  usage: { used: number; size: number; cost?: { amount: number; currency: string } | null } | null;
  meters: QuotaMeter[];
  commands: SlashCommand[];
}

const TABS_KEY = "agentbar.tabs";
const ACTIVE_KEY = "agentbar.active";

const tabs: Tab[] = [];
let active: Tab | null = null;

// --- Prvky stránky ---

const appEl = document.querySelector<HTMLElement>("#app")!;
const tabsEl = document.querySelector<HTMLElement>("#tabs")!;
const addBtn = document.querySelector<HTMLButtonElement>("#add")!;
const panesEl = document.querySelector<HTMLElement>("#panes")!;
const statusEl = document.querySelector<HTMLElement>("#status")!;
const statusTextEl = document.querySelector<HTMLElement>("#status-text")!;
const settingsBtn = document.querySelector<HTMLButtonElement>("#settings")!;
const settingsPanel = document.querySelector<HTMLElement>("#settings-panel")!;
const slashEl = document.querySelector<HTMLElement>("#slash")!;
const usageEl = document.querySelector<HTMLElement>("#usage")!;
const historyBtn = document.querySelector<HTMLButtonElement>("#history")!;
const themeBtn = document.querySelector<HTMLButtonElement>("#theme")!;
const menuEl = document.querySelector<HTMLElement>("#menu")!;
const composer = document.querySelector<HTMLFormElement>("#composer")!;
const input = document.querySelector<HTMLTextAreaElement>("#input")!;
const sendBtn = document.querySelector<HTMLButtonElement>("#send")!;

const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;

// --- Vykresľovanie do karty ---

/** Je používateľ odrolovaný (takmer) na konci? Len vtedy rolujeme automaticky. */
function nearBottom(pane: HTMLElement): boolean {
  return pane.scrollHeight - pane.scrollTop - pane.clientHeight < 60;
}

function append(tab: Tab, el: HTMLElement) {
  const stick = nearBottom(tab.pane);
  tab.pane.querySelector(".empty")?.remove();
  tab.pane.append(el);
  if (stick) tab.pane.scrollTop = tab.pane.scrollHeight;
}

function addMessage(tab: Tab, kind: string, text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `msg ${kind}`;
  el.textContent = text;
  append(tab, el);
  return el;
}

/** Prevedie Markdown (tučné, zoznamy, kód…) na HTML. DOMPurify z neho vyhodí všetko nebezpečné. */
function renderMarkdown(text: string): string {
  const html = marked.parse(text, { async: false, gfm: true, breaks: true });
  return DOMPurify.sanitize(html);
}

/** Úvaha agenta: zbalený riadok „Premýšľal 3 s“, klikom sa rozbalí celý text. */
function addThought(tab: Tab): HTMLElement {
  const el = document.createElement("details");
  el.className = "msg thought";
  el.append(document.createElement("summary"), document.createElement("div"));
  append(tab, el);
  return el;
}

function addChunk(tab: Tab, kind: string, text: string) {
  if (tab.streaming?.kind !== kind) {
    const el = kind === "thought" ? addThought(tab) : addMessage(tab, kind, "");
    tab.streaming = { kind, el, text: "", started: Date.now() };
  }
  const stick = nearBottom(tab.pane);
  const { el, started } = tab.streaming;
  tab.streaming.text += text;
  // Odpoveď prichádza po kúskoch, preto ju zakaždým vykreslíme celú odznova.
  if (kind === "agent") {
    el.innerHTML = renderMarkdown(tab.streaming.text);
  } else if (kind === "thought") {
    const seconds = Math.round((Date.now() - started) / 1000);
    // Pri prehrávaní starého rozhovoru nevieme, ako dlho úvaha trvala.
    el.firstElementChild!.textContent = tab.replaying ? "Úvaha" : seconds ? `Premýšľal ${seconds} s` : "Premýšľal chvíľu";
    el.lastElementChild!.textContent = tab.streaming.text;
  } else {
    el.textContent = tab.streaming.text;
  }
  if (stick) tab.pane.scrollTop = tab.pane.scrollHeight;
}

/** Riadok nástroja: prvé slovo (čo robí) tučne, zvyšok (s čím) tlmene – napr. „Read zima.txt“. */
function setToolTitle(row: HTMLElement, title: string) {
  // Príkaz do terminálu býva dlhý a jeho prvé slovo nič nehovorí („cd“, „$out“),
  // preto dostane vlastnú nálepku a celý text ide do popisu.
  const kind = row.dataset.kind;
  const [name, ...rest] =
    kind === "execute"
      ? ["Príkaz", title]
      : kind === "compact"
        ? ["Zhutňujem rozhovor", "staršie správy sa zhrnú, aby bolo miesto na ďalšie"]
        : title.split(" ");
  const head = row.firstElementChild!;
  head.children[0].textContent = name;
  head.children[1].textContent = rest.join(" ");
  (head.children[1] as HTMLElement).title = title;
}

/** Nový riadok nástroja: hlavička (názov, popis, počty zmien) a telo s podrobnosťami. */
function createToolRow(): HTMLElement {
  const row = document.createElement("div");
  row.className = "tool";
  row.dataset.status = "pending";
  const head = document.createElement("div");
  head.className = "tool-head";
  head.append(document.createElement("b"), document.createElement("span"), document.createElement("i"));
  // Klik na hlavičku telo zbalí alebo rozbalí.
  head.addEventListener("click", () => row.toggleAttribute("data-closed"));
  const body = document.createElement("div");
  body.className = "tool-body";
  row.append(head, body);
  return row;
}

type DiffLine = { sign: "+" | "-" | " "; text: string };

/**
 * Porovná dva texty po riadkoch. Hľadá najdlhšiu spoločnú postupnosť riadkov:
 * čo v nej nie je, je buď odobraté (−), alebo pridané (+).
 */
function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText ? oldText.split("\n") : [];
  const b = newText ? newText.split("\n") : [];
  // Pri obrovských textoch by tabuľka zabrala priveľa pamäte – ukážeme len staré a nové.
  if (a.length * b.length > 400_000) {
    return [...a.map((text) => ({ sign: "-" as const, text })), ...b.map((text) => ({ sign: "+" as const, text }))];
  }
  // table[i][j] = dĺžka spoločnej postupnosti pre a od riadku i a b od riadku j.
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) lines.push({ sign: " ", text: a[i++] }), j++;
    else if (j >= b.length || (i < a.length && table[i + 1][j] >= table[i][j + 1])) lines.push({ sign: "-", text: a[i++] });
    else lines.push({ sign: "+", text: b[j++] });
  }
  return lines;
}

const MAX_LINES = 300; // dlhšie zmeny a výstupy skrátime, nech sa okno nezadrháva

/** Výstup príkazu chodí zabalený ako blok kódu v Markdowne – obal dáme preč. */
const stripFence = (text: string) => text.match(/^```\w*\n([\s\S]*?)\n?```\s*$/)?.[1] ?? text;

/** Vykreslí telo nástroja: zmeny súborov červeno/zeleno, ostatné ako text. */
function renderToolBody(row: HTMLElement, content: ToolContent[]) {
  const [head, body] = row.children as unknown as [HTMLElement, HTMLElement];
  body.replaceChildren();
  let added = 0;
  let removed = 0;

  for (const item of content) {
    if (item.type === "diff") {
      const lines = diffLines(item.oldText ?? "", item.newText ?? "");
      added += lines.filter((l) => l.sign === "+").length;
      removed += lines.filter((l) => l.sign === "-").length;
      const box = document.createElement("div");
      box.className = "diff";
      for (const line of lines.slice(0, MAX_LINES)) {
        const el = document.createElement("div");
        el.dataset.sign = line.sign;
        el.textContent = line.text || " ";
        box.append(el);
      }
      if (lines.length > MAX_LINES) {
        const more = document.createElement("small");
        more.textContent = `… a ďalších ${lines.length - MAX_LINES} riadkov`;
        box.append(more);
      }
      body.append(box);
    } else if (item.type === "content" && item.content?.text?.trim()) {
      const lines = stripFence(item.content.text).split("\n");
      const out = document.createElement("pre");
      out.textContent = lines.slice(0, MAX_LINES).join("\n") + (lines.length > MAX_LINES ? `\n… a ďalších ${lines.length - MAX_LINES} riadkov` : "");
      body.append(out);
    }
  }

  const stat = head.children[2];
  stat.replaceChildren();
  if (added || removed) {
    const plus = document.createElement("span");
    plus.dataset.sign = "+";
    plus.textContent = `+${added}`;
    const minus = document.createElement("span");
    minus.dataset.sign = "-";
    minus.textContent = `−${removed}`;
    stat.append(plus, minus);
  }
  row.toggleAttribute("data-has-body", body.childElementCount > 0);
  // Zmeny a výstup príkazu sú vidno hneď; prečítané súbory a hľadanie až po kliknutí.
  const kind = row.dataset.kind;
  if (!row.dataset.seen && body.childElementCount) {
    row.dataset.seen = "1";
    row.toggleAttribute("data-closed", kind !== "edit" && kind !== "execute");
  }
}

/** Prázdna karta s textom uprostred a voliteľnými tlačidlami. */
function showEmpty(
  pane: HTMLElement,
  text: string,
  buttons: { label: string; action: () => void; plain?: boolean }[] = [],
) {
  pane.replaceChildren();
  const box = document.createElement("div");
  box.className = "empty";
  const p = document.createElement("p");
  p.textContent = text;
  box.append(p);
  for (const { label, action, plain } of buttons) {
    const btn = document.createElement("button");
    btn.className = plain ? "wide" : "primary";
    btn.textContent = label;
    btn.addEventListener("click", action);
    box.append(btn);
  }
  pane.append(box);
}

function showError(tab: Tab, error: unknown) {
  tab.streaming = null;
  addMessage(tab, "error", String(error));
}

// --- Lišta, stav a pole na písanie ukazujú vždy aktívnu kartu ---

function setStatus(tab: Tab, state: Status, text: string) {
  tab.status = { state, text };
  tab.button.dataset.state = state;
  if (tab === active) renderChrome();
}

function renderChrome() {
  const tab = active;
  statusEl.dataset.state = tab?.status.state ?? "idle";
  statusTextEl.textContent = tab?.status.text ?? "Žiadny projekt";
  settingsBtn.disabled = !tab || tab.busy;

  const ready = !!tab?.sessionId;
  input.disabled = !ready;
  sendBtn.disabled = !ready;
  sendBtn.textContent = tab?.busy ? "■" : "↑";
  sendBtn.title = tab?.busy ? "Zastaviť" : "Odoslať (Enter)";
  sendBtn.dataset.mode = tab?.busy ? "stop" : "send";
  historyBtn.disabled = !ready || !!tab?.busy;
  usageEl.textContent = [tab?.context, tab?.quota].filter(Boolean).join(" · ");
}

// --- Panel nastavení rozhovoru ---
// Pod poľom na písanie je jedno tlačidlo s názvom modelu. Otvorí panel, kde sa dá vybrať
// dodávateľ, model, úsilie (posuvník) a režim povolení. Ponuku modelov a úrovní posiela agent.

const optionOf = (tab: Tab, category: string) => tab.options.find((o) => o.category === category);
const currentName = (option?: ConfigOption) =>
  option?.options.find((o) => o.value === option.currentValue)?.name ?? "";

/** Nadpis oddielu v paneli. */
function section(title: string): HTMLElement {
  const box = document.createElement("section");
  const heading = document.createElement("h4");
  heading.textContent = title;
  box.append(heading);
  settingsPanel.append(box);
  return box;
}

/** Tlačidlo-voľba; `on` = práve vybraná. */
function choice(parent: HTMLElement, label: string, detail: string, on: boolean, action: () => void) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "choice";
  btn.toggleAttribute("data-on", on);
  const name = document.createElement("span");
  name.textContent = label;
  btn.append(name);
  if (detail) {
    const small = document.createElement("small");
    small.textContent = detail;
    btn.append(small);
  }
  btn.addEventListener("click", action);
  parent.append(btn);
}

/** Pošle agentovi zmenu nastavenia a prekreslí panel podľa toho, čo vráti. */
async function changeOption(tab: Tab, option: ConfigOption, value: string) {
  try {
    const result = await invoke<{ configOptions?: ConfigOption[] }>("set_option", {
      tab: tab.id,
      configId: option.id,
      value,
    });
    // Zmena modelu môže zmeniť aj ponuku úsilia, preto si berieme celý nový zoznam.
    if (result.configOptions) tab.options = result.configOptions;
    else option.currentValue = value;
  } catch (error) {
    showError(tab, error);
  }
  if (tab === active) renderOptions();
}

function setProvider(tab: Tab, provider: Provider) {
  if (tab.provider === provider) return;
  // Iný dodávateľ = iný agent, takže rozhovor v karte začína odznova.
  tab.provider = provider;
  rememberChat(tab, null); // starý rozhovor patril inému agentovi
  void startTab(tab);
}

/** Prekreslí tlačidlo s modelom a (ak je otvorený) panel nastavení pre aktívnu kartu. */
function renderOptions() {
  const tab = active;
  const model = tab && optionOf(tab, "model");
  const effort = tab && optionOf(tab, "thought_level");

  // Tlačidlo: „Fable 5.2 · High“, alebo aspoň meno dodávateľa, kým sa agent nepripojil.
  const parts = [currentName(model ?? undefined), effort?.currentValue !== "default" ? currentName(effort ?? undefined) : ""];
  settingsBtn.textContent = parts.filter(Boolean).join(" · ") || (tab ? PROVIDERS[tab.provider] : "Model");
  settingsBtn.disabled = !tab || tab.busy;

  settingsPanel.replaceChildren();
  if (!tab || settingsPanel.hidden) return;

  const providers = section("Kto pracuje");
  providers.classList.add("row");
  for (const [id, name] of Object.entries(PROVIDERS) as [Provider, string][]) {
    choice(providers, name, "", tab.provider === id, () => setProvider(tab, id));
  }
  if (!tab.sessionId) return;

  if (model) {
    const list = section("Model");
    list.classList.add("list");
    for (const o of model.options) {
      choice(list, o.name, o.description ?? "", o.value === model.currentValue, () => void changeOption(tab, model, o.value));
    }
  }

  if (effort && effort.options.length > 1) {
    const box = section("Úsilie");
    const label = document.createElement("output");
    label.textContent = currentName(effort);
    box.querySelector("h4")!.append(label);

    // Posuvník má toľko zarážok, koľko úrovní agent ponúka.
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = String(effort.options.length - 1);
    slider.step = "1";
    slider.value = String(Math.max(0, effort.options.findIndex((o) => o.value === effort.currentValue)));
    const paint = () => slider.style.setProperty("--fill", `${(Number(slider.value) / Number(slider.max)) * 100}%`);
    paint();
    slider.addEventListener("input", () => {
      paint();
      label.textContent = effort.options[Number(slider.value)].name;
    });
    slider.addEventListener("change", () => void changeOption(tab, effort, effort.options[Number(slider.value)].value));

    const ends = document.createElement("div");
    ends.className = "slider-ends";
    ends.innerHTML = "<span>rýchlejšie</span><span>dôkladnejšie</span>";
    box.append(slider, ends);
  }

  if (tab.modes) {
    const modes = tab.modes;
    const list = section("Povolenia");
    list.classList.add("list");
    for (const m of modes.availableModes) {
      choice(list, m.name, m.description ?? "", m.id === modes.currentModeId, async () => {
        try {
          await invoke("set_mode", { tab: tab.id, modeId: m.id });
          modes.currentModeId = m.id;
        } catch (error) {
          showError(tab, error);
        }
        if (tab === active) renderOptions();
      });
    }
  }
}

function toggleSettings(show = settingsPanel.hidden) {
  settingsPanel.hidden = !show;
  renderOptions();
}

/** Zapamätá si, čo relácia ponúka (modely, režimy), a prekreslí výbery. */
function applySession(tab: Tab, session: { modes?: Modes | null; configOptions?: ConfigOption[] | null }) {
  if (session.configOptions) tab.options = session.configOptions;
  if (session.modes) tab.modes = session.modes;
  if (tab === active) renderOptions();
}

function autoGrow() {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight + 2}px`;
}

/** Text do bubliny postavičky; pri viacerých kartách s menom projektu, aby bolo jasné, kto hovorí. */
function petSay(tab: Tab, text: string, sticky = false) {
  mascotSay(tabs.length > 1 && text ? `${folderName(tab.cwd)}: ${text}` : text, sticky);
}

// --- Karty ---

function saveTabs() {
  const list = tabs.map(({ id, cwd, provider, resume }) => ({ id, cwd, provider, resume }));
  localStorage.setItem(TABS_KEY, JSON.stringify(list));
  if (active) localStorage.setItem(ACTIVE_KEY, active.id);
}

// --- Nedávne projekty: aby priečinok nebolo treba zakaždým hľadať ---

const RECENT_KEY = "agentbar.recent";

function recentProjects(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

function rememberProject(cwd: string) {
  const list = [cwd, ...recentProjects().filter((p) => p !== cwd)].slice(0, 10);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

/** Zapamätá si, ktorý rozhovor je v karte otvorený – po reštarte sa načíta ten istý. */
function rememberChat(tab: Tab, sessionId: string | null) {
  tab.resume = sessionId;
  saveTabs();
}

function createTab(id: string, cwd: string, provider: Provider): Tab {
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
  button.addEventListener("click", (event) => {
    if (event.target === close) void closeTab(tab);
    else activate(tab);
  });
  tabs.push(tab);
  return tab;
}

function activate(tab: Tab | null) {
  if (active) active.draft = input.value;
  active = tab;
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

function clearUnread(tab: Tab) {
  tab.unread = false;
  tab.button.removeAttribute("data-unread");
  // Balíček v izbe zmizne, až keď je prečítané všetko.
  if (!tabs.some((t) => t.unread)) markSeen();
}

async function closeTab(tab: Tab) {
  for (const cancel of [...tab.openPermissions]) cancel();
  await invoke("close_tab", { tab: tab.id }).catch(() => {});
  const index = tabs.indexOf(tab);
  tabs.splice(index, 1);
  tab.pane.remove();
  tab.button.remove();
  if (tab.busy && !tabs.some((t) => t.busy)) setMascot("idle");
  if (active === tab) {
    active = null;
    activate(tabs[Math.min(index, tabs.length - 1)] ?? null);
  }
  renderEmpty();
  saveTabs();
}

/** Otvorí projekt v novej karte. Bez priečinka sa naň najprv opýta. */
async function addTab(cwd?: string) {
  const picked = cwd ?? (await open({ directory: true, title: "Priečinok projektu, nad ktorým má agent pracovať" }));
  if (typeof picked !== "string") return;
  rememberProject(picked);
  // Ak je projekt už otvorený, len naň prepneme.
  const existing = tabs.find((t) => t.cwd === picked);
  if (existing) return activate(existing);
  // Nová karta dostane toho dodávateľa, ktorý je práve vybraný.
  const provider: Provider = active?.provider ?? "claude";
  activate(createTab(crypto.randomUUID(), picked, provider));
  renderEmpty();
}

/** Ponuka pod „+“: nedávne projekty a voľba iného priečinka. */
function openProjects() {
  if (!menuEl.hidden) return closeMenu();
  menuEl.replaceChildren();
  menuEl.hidden = false;
  for (const cwd of recentProjects()) {
    const opened = tabs.some((t) => t.cwd === cwd);
    menuItem(folderName(cwd), opened ? "otvorený" : cwd, () => void addTab(cwd));
  }
  menuItem("Iný priečinok…", "", () => void addTab());
}

// --- Sprievodca inštaláciou ---
// AgentBar potrebuje Node.js a v ňom bežiacich agentov. Čo chýba, vie doinštalovať sám.

interface SetupStatus {
  /** Verzia Node.js, alebo null, ak nie je nainštalovaný. */
  node: string | null;
  agents: boolean;
}

// Kým sa stav nezistí, predpokladáme, že je všetko v poriadku.
let setup: SetupStatus = { node: "?", agents: true };
const setupReady = () => !!setup.node && setup.agents;
/** Riadok, kam sa práve vypisuje priebeh inštalácie (len jeden naraz). */
let setupLog: HTMLElement | null = null;
void listen<string>("setup-log", ({ payload }) => {
  if (setupLog) setupLog.textContent = payload.slice(0, 160);
});

/** Karta so stavom a tlačidlami. `onReady` sa zavolá, keď je všetko nainštalované. */
function setupCard(onReady?: () => void): HTMLElement {
  const card = document.createElement("div");
  card.className = "card setup";
  let running = false;

  const run = async (command: string, log: HTMLElement) => {
    running = true;
    render();
    setupLog = log;
    let failed = "";
    try {
      await invoke(command);
    } catch (error) {
      failed = String(error);
    }
    setupLog = null;
    running = false;
    setup = await invoke<SetupStatus>("setup_status");
    render();
    if (failed) card.querySelector(".setup-log")!.textContent = failed;
    else if (setupReady()) onReady?.();
  };

  const render = () => {
    const title = document.createElement("div");
    title.className = "card-title";
    title.textContent = setupReady() ? "Všetko potrebné je nainštalované" : "Ešte treba doinštalovať";
    const log = document.createElement("small");
    log.className = "setup-log";
    log.textContent = running ? "Pracujem… môže to trvať pár minút." : "";

    const row = (name: string, state: string, ok: boolean, button: string, command: string, enabled = true) => {
      const line = document.createElement("div");
      line.className = "setup-row";
      line.toggleAttribute("data-ok", ok);
      const text = document.createElement("div");
      const strong = document.createElement("b");
      strong.textContent = name;
      const small = document.createElement("small");
      small.textContent = state;
      text.append(strong, small);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = button;
      if (!ok) btn.className = "primary";
      btn.disabled = running || !enabled;
      btn.addEventListener("click", () => void run(command, log));
      line.append(text, btn);
      return line;
    };

    card.replaceChildren(
      title,
      row(
        "Node.js",
        setup.node ? `nainštalovaný (${setup.node})` : "chýba – v ňom agenti bežia. Windows sa opýta na povolenie.",
        !!setup.node,
        setup.node ? "Nainštalovať znova" : "Nainštalovať",
        "install_node",
      ),
      row(
        "Agenti Claude Code a Codex",
        setup.agents ? "nainštalovaní" : "chýbajú – stiahne sa niekoľko sto MB",
        setup.agents,
        setup.agents ? "Stiahnuť znova" : "Stiahnuť",
        "install_agents",
        !!setup.node,
      ),
      log,
    );
  };
  render();
  return card;
}

/** Obrazovka „žiadna karta“: rovno ponúkne naposledy použité projekty. */
function renderEmpty() {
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
    ],
  );
}

// --- Spustenie agenta v karte ---

function resetTab(tab: Tab) {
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

function sessionReady(tab: Tab, session: Session) {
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

// --- Staršie rozhovory ---

function closeMenu() {
  menuEl.hidden = true;
  menuEl.replaceChildren();
}

function menuItem(label: string, detail: string, action: () => void) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "menu-item";
  const name = document.createElement("span");
  name.textContent = label;
  const when = document.createElement("small");
  when.textContent = detail;
  item.append(name, when);
  item.addEventListener("click", () => {
    closeMenu();
    action();
  });
  menuEl.append(item);
}

/** „pred 5 min“, „včera“, alebo dátum. */
function timeAgo(iso?: string | null): string {
  if (!iso) return "";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "teraz";
  if (minutes < 60) return `pred ${minutes} min`;
  if (minutes < 60 * 24) return `pred ${Math.round(minutes / 60)} h`;
  if (minutes < 60 * 48) return "včera";
  return new Date(iso).toLocaleDateString("sk");
}

/** Ponuka rozhovorov v priečinku aktívnej karty: nový, alebo niektorý starší. */
async function openHistory() {
  const tab = active;
  if (!tab?.sessionId || tab.busy) return;
  if (!menuEl.hidden) return closeMenu();

  menuEl.replaceChildren();
  menuEl.hidden = false;
  menuItem("＋ Nový rozhovor", "", () => void newChat(tab));
  try {
    const result = await invoke<{ sessions?: SessionInfo[] }>("list_sessions", { tab: tab.id });
    if (menuEl.hidden || tab !== active) return; // ponuka sa medzitým zavrela
    for (const session of (result.sessions ?? []).slice(0, 30)) {
      if (session.sessionId === tab.sessionId) continue;
      menuItem(session.title || "Rozhovor bez názvu", timeAgo(session.updatedAt), () => void loadChat(tab, session));
    }
  } catch (error) {
    closeMenu();
    showError(tab, error);
  }
}

async function newChat(tab: Tab) {
  try {
    const session = await invoke<Session | null>("new_chat", { tab: tab.id });
    if (session) sessionReady(tab, session);
    rememberChat(tab, null);
  } catch (error) {
    showError(tab, error);
  }
}

/** Načíta starší rozhovor. `quiet` = ak sa to nepodarí (napr. už neexistuje), ticho začne nový. */
async function loadChat(tab: Tab, info: SessionInfo, quiet = false) {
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

async function startTab(tab: Tab) {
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
function askLogin(tab: Tab, methods: AuthMethod[]) {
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

// --- Udalosti od agenta ---

/** Text z kúska správy (nástroje majú v `content` zoznam, ten sem nepatrí). */
const chunkText = (update: SessionUpdate) => (Array.isArray(update.content) ? undefined : update.content?.text);

function onSessionUpdate(tab: Tab, update: SessionUpdate) {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      if (chunkText(update)) addChunk(tab, "agent", chunkText(update)!);
      break;
    case "agent_thought_chunk":
      if (chunkText(update)) addChunk(tab, "thought", chunkText(update)!);
      break;
    case "user_message_chunk":
      // Chodí len pri prehrávaní staršieho rozhovoru – živé správy si kreslíme sami.
      if (chunkText(update)) addChunk(tab, "user", chunkText(update)!);
      break;
    case "config_option_update":
      if (update.configOptions) applySession(tab, { configOptions: update.configOptions });
      break;
    case "current_mode_update":
      if (tab.modes && update.currentModeId) {
        tab.modes.currentModeId = update.currentModeId;
        if (tab === active) renderOptions();
      }
      break;
    case "available_commands_update":
      tab.commands = update.availableCommands ?? [];
      break;
    case "usage_update":
      if (update.used !== undefined && update.size) {
        tab.usage = { used: update.used, size: update.size, cost: update.cost ?? tab.usage?.cost };
        tab.context = `kontext ${Math.round((update.used / update.size) * 100)} %`;
        if (tab === active) renderChrome();
      }
      break;
    case "tool_call":
    case "tool_call_update": {
      if (!update.toolCallId) break;
      tab.streaming = null;
      let row = tab.toolRows.get(update.toolCallId);
      if (!row) {
        row = createToolRow();
        setToolTitle(row, "Nástroj");
        tab.toolRows.set(update.toolCallId, row);
        append(tab, row);
      }
      // Keď je rozhovor pridlhý, agent si ho zhrnie. Hlási to ako nástroj s menom „compact“.
      const compact = update._meta?.claudeCode?.toolName === "compact";
      if (compact) row.dataset.kind = "compact";
      else if (update.kind) row.dataset.kind = update.kind;
      if (update.title) {
        setToolTitle(row, update.title);
        // V izbe vidno, čo agent práve robí (pri prehrávaní starého rozhovoru nie).
        const say = compact ? "Upratuje si pamäť…" : row.dataset.kind === "execute" ? "Spúšťa príkaz…" : update.title;
        if (!tab.replaying) petSay(tab, say);
      }
      if (update.status) row.dataset.status = update.status;
      if (Array.isArray(update.content)) {
        const stick = nearBottom(tab.pane);
        renderToolBody(row, update.content);
        if (stick) tab.pane.scrollTop = tab.pane.scrollHeight;
      }
      break;
    }
    // Ostatné druhy (plán, zoznam príkazov, spotreba…) príde na rad neskôr.
  }
}

function onPermissionRequest(tab: Tab, message: AcpMessage) {
  const requestId = message.id!;
  const options = message.params?.options ?? [];
  tab.streaming = null;

  const card = document.createElement("div");
  card.className = "permission";

  const title = document.createElement("div");
  title.className = "permission-title";
  title.textContent = "Agent žiada o povolenie";

  const what = document.createElement("div");
  what.className = "permission-what";
  what.textContent = message.params?.toolCall?.title ?? "neznáma akcia";

  const buttons = document.createElement("div");
  buttons.className = "permission-options";

  const finish = (optionId: string | null, label: string) => {
    tab.openPermissions.delete(cancel);
    card.dataset.done = "";
    buttons.remove();
    title.textContent = label;
    invoke("respond_permission", { tab: tab.id, requestId, optionId }).catch((e) => showError(tab, e));
    petSay(tab, "");
  };
  const cancel = () => finish(null, "Žiadosť zrušená");
  tab.openPermissions.add(cancel);

  for (const option of options) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = option.name;
    if (option.kind.startsWith("allow")) btn.className = "primary";
    btn.addEventListener("click", () => finish(option.optionId, `Vybrané: ${option.name}`));
    buttons.append(btn);
  }

  card.append(title, what, buttons);
  append(tab, card);
  petSay(tab, "Môžem? Pozri sa…", true);
  if (tab !== active) tab.button.setAttribute("data-unread", "");
}

// --- Akcie používateľa ---

// --- Príkazy s lomkou ---
// Tieto tri vybavuje AgentBar sám, preto fungujú rovnako pre Claude aj Codex.
// Všetko ostatné, čo sa začína lomkou, ide agentovi (napr. /compact alebo skill z pluginu).

const LOCAL_COMMANDS: SlashCommand[] = [
  { name: "usage", description: "Spotreba: kontext rozhovoru a limity predplatného" },
  { name: "model", description: "Vybrať model, úsilie a povolenia (alebo rovno: /model sonnet)" },
  { name: "new", description: "Začať nový rozhovor v tomto projekte" },
  { name: "update", description: "Pozrieť, či nevyšla novšia verzia AgentBaru" },
  { name: "setup", description: "Skontrolovať a doinštalovať, čo AgentBar potrebuje" },
];

const METER_NAMES: Record<string, string> = {
  five_hour: "Limit na 5 hodín",
  seven_day: "Týždenný limit",
  seven_day_overage_included: "Týždenný limit vrátane doplatku",
};

/** Jeden riadok karty spotreby: názov, percentá, pásik a poznámka. */
function usageRow(card: HTMLElement, label: string, percent: number, note: string) {
  const row = document.createElement("div");
  row.className = "usage-row";
  const head = document.createElement("div");
  const name = document.createElement("span");
  name.textContent = label;
  const value = document.createElement("b");
  value.textContent = `${Math.round(percent)} %`;
  head.append(name, value);
  const bar = document.createElement("div");
  bar.className = "bar-track";
  bar.style.setProperty("--fill", `${Math.min(100, Math.max(0, percent))}%`);
  if (percent >= 80) bar.dataset.high = "";
  const small = document.createElement("small");
  small.textContent = note;
  row.append(head, bar, small);
  card.append(row);
}

type Pools = { poolId: string; meters?: QuotaMeter[] }[];

/** Zapamätá si limity predplatného, ktoré agent poslal (sám od seba alebo na požiadanie). */
function applyQuota(tab: Tab, pools: Pools) {
  const names: Record<string, string> = { five_hour: "5 h", seven_day: "týždeň" };
  tab.quota = (pools.find((p) => p.poolId === "plan")?.meters ?? [])
    .filter((m) => m.usedPercent !== undefined && m.meterId in names)
    .map((m) => `limit ${names[m.meterId]} ${Math.round(m.usedPercent ?? 0)} %`)
    .join(" · ");
  // Ten istý limit môže prísť vo viacerých skupinách – necháme si každý len raz.
  tab.meters = pools
    .flatMap((p) => p.meters ?? [])
    .filter((m, i, all) => m.usedPercent !== undefined && all.findIndex((x) => x.meterId === m.meterId) === i);
  if (tab === active) renderChrome();
}

/** Vypýta si limity hneď, bez čakania na prvú správu. Kto to nevie (iný dodávateľ), toho necháme. */
async function refreshQuota(tab: Tab) {
  try {
    const result = await invoke<{ pools?: Pools }>("quota_status", { tab: tab.id });
    if (result?.pools?.length) applyQuota(tab, result.pools);
  } catch {
    // Agent túto otázku nepozná – údaje prídu (ak vôbec) až s prvou odpoveďou.
  }
}

async function showUsage(tab: Tab) {
  const card = document.createElement("div");
  card.className = "card";
  const title = document.createElement("div");
  title.className = "card-title";
  title.textContent = `Spotreba – ${PROVIDERS[tab.provider]}`;
  const wait = document.createElement("small");
  wait.textContent = "Zisťujem…";
  card.append(title, wait);
  append(tab, card);
  tab.pane.scrollTop = tab.pane.scrollHeight;
  await refreshQuota(tab); // čerstvé čísla priamo od agenta
  wait.remove();

  if (tab.usage) {
    const { used, size, cost } = tab.usage;
    const tokens = `${used.toLocaleString("sk")} z ${size.toLocaleString("sk")} tokenov`;
    const price = cost ? ` · orientačná cena ${cost.amount.toFixed(2)} ${cost.currency}` : "";
    usageRow(card, "Kontext tohto rozhovoru", (used / size) * 100, tokens + price);
  }
  for (const meter of tab.meters) {
    const resets = meter.resetsAt ? `obnoví sa ${new Date(meter.resetsAt).toLocaleString("sk", { dateStyle: "medium", timeStyle: "short" })}` : "";
    usageRow(card, METER_NAMES[meter.meterId] ?? meter.label, meter.usedPercent ?? 0, resets);
  }
  if (!tab.usage && !tab.meters.length) {
    const note = document.createElement("small");
    note.textContent = "Agent zatiaľ žiadne údaje neposlal – objavia sa po prvej správe.";
    card.append(note);
  } else if (!tab.usage) {
    const note = document.createElement("small");
    note.textContent = "Kontext rozhovoru je zatiaľ prázdny.";
    card.append(note);
  }
  tab.pane.scrollTop = tab.pane.scrollHeight;
}

/** Skúsi príkaz vybaviť v AgentBare. Vráti false, ak ho má dostať agent. */
function runLocalCommand(tab: Tab, text: string): boolean {
  const [command, ...rest] = text.slice(1).split(/\s+/);
  const arg = rest.join(" ").toLowerCase();
  switch (command.toLowerCase()) {
    case "update":
      void checkUpdate(tab);
      return true;
    case "setup":
      append(tab, setupCard());
      tab.pane.scrollTop = tab.pane.scrollHeight;
      return true;
    case "usage":
      void showUsage(tab);
      return true;
    case "new":
    case "clear":
      void newChat(tab);
      return true;
    case "model": {
      const model = optionOf(tab, "model");
      const wanted = arg && model?.options.find((o) => o.value.toLowerCase() === arg || o.name.toLowerCase().includes(arg));
      if (model && wanted) {
        void changeOption(tab, model, wanted.value).then(() => addMessage(tab, "note", `Model: ${wanted.name}`));
      } else {
        if (arg) addMessage(tab, "note", `Model „${arg}“ som v ponuke nenašiel – vyber si zo zoznamu.`);
        toggleSettings(true);
      }
      return true;
    }
    default:
      return false;
  }
}

/** Ponuka príkazov nad poľom na písanie – ukáže sa, keď správa začína lomkou. */
let slashIndex = 0;

function slashMatches(): SlashCommand[] {
  const typed = input.value;
  if (!active || !typed.startsWith("/") || /\s/.test(typed)) return [];
  const prefix = typed.slice(1).toLowerCase();
  const local = new Set(LOCAL_COMMANDS.map((c) => c.name));
  return [...LOCAL_COMMANDS, ...active.commands.filter((c) => !local.has(c.name))]
    .filter((c) => c.name.toLowerCase().includes(prefix))
    .sort((a, b) => Number(b.name.startsWith(prefix)) - Number(a.name.startsWith(prefix)))
    .slice(0, 8);
}

function renderSlash() {
  const matches = slashMatches();
  slashEl.hidden = matches.length === 0;
  slashEl.replaceChildren();
  slashIndex = Math.min(slashIndex, Math.max(0, matches.length - 1));
  matches.forEach((command, i) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "choice";
    item.toggleAttribute("data-on", i === slashIndex);
    const name = document.createElement("span");
    name.textContent = `/${command.name}`;
    const detail = document.createElement("small");
    detail.textContent = command.description ?? "";
    item.append(name, detail);
    // mousedown, nie click: pole na písanie pri tom nestratí kurzor
    item.addEventListener("mousedown", (event) => {
      event.preventDefault();
      pickSlash(command);
    });
    slashEl.append(item);
  });
}

/** Vybraný príkaz: vlastný sa hneď vykoná, agentov sa doplní do poľa (môže chcieť ešte text). */
function pickSlash(command: SlashCommand) {
  const isLocal = LOCAL_COMMANDS.some((c) => c.name === command.name);
  input.value = isLocal ? `/${command.name}` : `/${command.name} `;
  autoGrow();
  renderSlash();
  if (isLocal) void sendPrompt();
  else input.focus();
}

async function sendPrompt() {
  const tab = active;
  const text = input.value.trim();
  if (!tab || !text || tab.busy || !tab.sessionId) return;

  if (text.startsWith("/") && runLocalCommand(tab, text)) {
    input.value = "";
    autoGrow();
    renderSlash();
    return;
  }

  input.value = "";
  autoGrow();
  tab.streaming = null;
  addMessage(tab, "user", text);
  tab.pane.scrollTop = tab.pane.scrollHeight;
  tab.busy = true;
  setStatus(tab, "busy", "Pracuje…");
  rememberChat(tab, tab.sessionId); // odteraz má rozhovor obsah, oplatí sa ho pamätať
  setMascot("fetch"); // postavička odnesie správu k počítaču

  let delivered = false;
  try {
    const result = await invoke<{ stopReason?: string }>("send_prompt", { tab: tab.id, text });
    if (result.stopReason === "cancelled") {
      addMessage(tab, "note", "Zastavené");
    } else {
      if (result.stopReason && result.stopReason !== "end_turn") {
        addMessage(tab, "note", `Agent skončil: ${result.stopReason}`);
      }
      delivered = true;
    }
  } catch (error) {
    showError(tab, error);
  } finally {
    tab.streaming = null;
    tab.busy = false;
    if (tabs.includes(tab)) finishTurn(tab, delivered);
  }
}

/** Ťah agenta skončil: stav karty, bodka „neprečítané“ a postavička v izbe. */
function finishTurn(tab: Tab, delivered: boolean) {
  if (tab.sessionId) setStatus(tab, "ready", "Pripravený");
  const othersBusy = tabs.some((t) => t.busy);
  const watching = tab === active && document.hasFocus();

  if (delivered && !watching) {
    tab.unread = true;
    tab.button.setAttribute("data-unread", "");
  }
  if (othersBusy) {
    // Iná karta ešte pracuje – postavička ostáva pri počítači a len to oznámi.
    if (delivered) petSay(tab, "hotovo!");
  } else if (delivered) {
    setMascot("deliver"); // hotovú odpoveď donesie ako balíček
    if (watching) markSeen(); // pozeráš sa, netreba upozorňovať
  } else {
    setMascot("idle");
  }
}

function stopPrompt() {
  const tab = active;
  if (!tab) return;
  // Podľa protokolu treba pri zastavení zrušiť aj nezodpovedané žiadosti o povolenie.
  for (const cancel of [...tab.openPermissions]) cancel();
  invoke("cancel_prompt", { tab: tab.id }).catch((e) => showError(tab, e));
}

// --- Zapojenie ---

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  if (active?.busy) stopPrompt();
  else void sendPrompt();
});

input.addEventListener("input", () => {
  autoGrow();
  slashIndex = 0;
  renderSlash();
});
input.addEventListener("blur", () => (slashEl.hidden = true));
input.addEventListener("keydown", (event) => {
  // Kým je otvorená ponuka príkazov, šípky v nej vyberajú a Enter/Tab potvrdí.
  const matches = slashEl.hidden ? [] : slashMatches();
  if (matches.length) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      slashIndex = (slashIndex + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
      return renderSlash();
    }
    const exact = matches[slashIndex].name === input.value.slice(1);
    if (event.key === "Tab" || (event.key === "Enter" && !exact)) {
      event.preventDefault();
      return pickSlash(matches[slashIndex]);
    }
    if (event.key === "Escape") {
      event.stopPropagation();
      return void (slashEl.hidden = true);
    }
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!active?.busy) void sendPrompt();
  }
});

addBtn.addEventListener("click", () => (recentProjects().length ? openProjects() : void addTab()));
historyBtn.addEventListener("click", () => void openHistory());
// Klik mimo ponuky ju zavrie.
document.addEventListener("mousedown", (event) => {
  const target = event.target as Node;
  const onButton = historyBtn.contains(target) || addBtn.contains(target) || themeBtn.contains(target);
  if (!menuEl.hidden && !menuEl.contains(target) && !onButton) closeMenu();
});

// --- Veľkosť písma: tlačidlá A− / A+ hore, alebo Ctrl a plus/mínus ---

const ZOOM_KEY = "agentbar.zoom";
let zoom = Number(localStorage.getItem(ZOOM_KEY)) || 1;

function setZoom(value: number) {
  zoom = Math.min(1.6, Math.max(0.8, Math.round(value * 10) / 10));
  appEl.style.zoom = String(zoom);
  localStorage.setItem(ZOOM_KEY, String(zoom));
}

document.querySelector("#smaller")!.addEventListener("click", () => setZoom(zoom - 0.1));
document.querySelector("#bigger")!.addEventListener("click", () => setZoom(zoom + 0.1));
window.addEventListener("keydown", (event) => {
  if (!event.ctrlKey) return;
  if (event.key === "+" || event.key === "=") setZoom(zoom + 0.1);
  else if (event.key === "-") setZoom(zoom - 0.1);
  else if (event.key === "0") setZoom(1);
  else return;
  event.preventDefault();
});

settingsBtn.addEventListener("click", () => toggleSettings());
// Klik mimo panela nastavení ho zavrie.
document.addEventListener("mousedown", (event) => {
  const target = event.target as Node;
  if (!settingsPanel.hidden && !settingsPanel.contains(target) && !settingsBtn.contains(target)) {
    toggleSettings(false);
  }
});

// --- Plynulé otváranie a zatváranie ---
// Okno je priehľadné a jeho obsah (#app) má dva stavy: zatvorený (neviditeľný, kúsok nižšie)
// a otvorený (trieda „open“). Prechod medzi nimi robí CSS. Pri zatváraní najprv dobehne
// animácia a až potom sa okno naozaj schová – preto sa pri ďalšom otvorení nič neblysne.

const CLOSE_MS = 180; // sedí s dĺžkou prechodu v styles.css
let closing = 0;

function onFocus() {
  if (!input.disabled) input.focus();
  if (active) clearUnread(active);
}

function openApp() {
  clearTimeout(closing);
  requestAnimationFrame(() => appEl.classList.add("open"));
  onFocus();
}

function closeApp() {
  appEl.classList.remove("open");
  clearTimeout(closing);
  closing = window.setTimeout(() => void getCurrentWindow().hide(), CLOSE_MS);
}

void listen("main-shown", openApp); // Rust okno práve ukázal
void listen("main-hide-request", closeApp); // Rust žiada schovať (klik na izbu, skratka)
// Ak sa stránka načíta, keď je okno už vidno (napr. po úprave kódu), rovno ju otvoríme.
void getCurrentWindow()
  .isVisible()
  .then((visible) => visible && openApp());

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!menuEl.hidden) closeMenu();
  else if (!settingsPanel.hidden) toggleSettings(false);
  else closeApp();
});
setZoom(zoom);
window.addEventListener("focus", onFocus);
document.querySelector("#hide")!.addEventListener("click", closeApp);

// Odkazy v odpovediach by inak otvorili stránku priamo v tomto okne.
panesEl.addEventListener("click", (event) => {
  if ((event.target as HTMLElement).closest("a")) event.preventDefault();
});

// Správy od agentov patria karte s daným číslom relácie.

// Každá správa od agenta nesie meno karty, ktorej patrí.
void listen<TabEvent>("acp-message", ({ payload }) => {
  const tab = tabs.find((t) => t.id === payload.tab);
  const message = payload.message;
  if (!tab) return;

  if (message.method === "quota/status_update") {
    applyQuota(tab, message.params?.pools ?? []);
    return;
  }
  if (message.params?.sessionId !== tab.sessionId) return; // správa zo starej relácie
  if (message.method === "session/update" && message.params?.update) {
    onSessionUpdate(tab, message.params.update);
  } else if (message.method === "session/request_permission") {
    onPermissionRequest(tab, message);
  }
});

void listen<{ tab: string; agent: number }>("acp-closed", ({ payload }) => {
  const tab = tabs.find((t) => t.id === payload.tab && t.agentNumber === payload.agent);
  if (!tab) return; // skončil starý agent, nie niektorý z bežiacich
  tab.sessionId = null;
  tab.agentNumber = null;
  setStatus(tab, "error", "Agent skončil");
  addMessage(tab, "note", "Agent sa ukončil.");
  const again = document.createElement("button");
  again.textContent = "Spustiť znova";
  again.addEventListener("click", () => void startTab(tab));
  append(tab, again);
});

// --- Aktualizácie ---
// Po spustení sa AgentBar pozrie, či na GitHube nevyšla novšia verzia. Ak áno, hore sa ukáže
// tlačidlo; kliknutím sa stiahne, nainštaluje a AgentBar sa spustí znova.

const updateBtn = document.querySelector<HTMLButtonElement>("#update")!;

/** `tab` = pýta sa používateľ príkazom /update, tak mu odpovieme aj vtedy, keď nič nové nie je. */
async function checkUpdate(tab?: Tab) {
  try {
    const version = await invoke<string | null>("check_update");
    updateBtn.hidden = !version;
    updateBtn.textContent = `Aktualizovať na ${version}`;
    if (tab) addMessage(tab, "note", version ? `Je tu verzia ${version} – tlačidlo je hore v lište.` : "Máš najnovšiu verziu.");
  } catch (error) {
    // Bez internetu alebo bez vydanej verzie sa nič nedeje; chybu ukážeme len na vyžiadanie.
    if (tab) addMessage(tab, "note", `Aktualizácie sa nepodarilo overiť: ${String(error)}`);
  }
}

updateBtn.addEventListener("click", async () => {
  updateBtn.disabled = true;
  updateBtn.textContent = "Sťahujem aktualizáciu…";
  try {
    await invoke("install_update"); // po úspechu sa AgentBar sám spustí znova
  } catch (error) {
    updateBtn.disabled = false;
    updateBtn.textContent = "Aktualizácia zlyhala – skúsiť znova";
    updateBtn.title = String(error);
  }
});
void checkUpdate();

// --- Ponuka „Motív“: sada (postavička, izba, farby okna) a dva prepínače ---

function openThemes() {
  if (!menuEl.hidden) return closeMenu();
  menuEl.replaceChildren();
  menuEl.hidden = false;
  const now = currentTheme().id;
  for (const t of THEMES) {
    // Bez postavičky nie je na čo kliknúť, tak rovno povieme, ako sa okno otvára.
    const hint = t.id === "calm" ? "okno potom: Ctrl+Alt+A" : "";
    menuItem(t.name, t.id === now ? "✓" : hint, () => {
      setTheme(t.id);
      if (t.id === "calm" && active) {
        addMessage(active, "note", "Postavička je schovaná. Okno otvoríš skratkou Ctrl+Alt+A alebo ikonou pri hodinách; vrátiš ju v ponuke Motív.");
      }
    });
  }
  menuEl.append(document.createElement("hr"));
  menuItem("Vianočná výzdoba", isFestive() ? "zapnutá" : "vypnutá", () => setFlag(FESTIVE_KEY, !isFestive()));
  menuItem("Hlášky postavičky", isQuiet() ? "vypnuté" : "zapnuté", () => setFlag(QUIET_KEY, !isQuiet()));
  menuEl.append(document.createElement("hr"));
  for (const [kind, name] of Object.entries(BUDDIES) as [Buddy, string][]) {
    menuItem(kind ? `Zvieratko: ${name}` : "Bez zvieratka", kind === currentBuddy() ? "✓" : "", () => setBuddy(kind));
  }
}

applyTheme();
themeBtn.addEventListener("click", openThemes);

// Obrazovka pre stav „žiadna karta“.
const emptyEl = document.createElement("main");
emptyEl.className = "messages";
panesEl.append(emptyEl);
renderEmpty();

// Obnovíme karty z minula. Agent sa spustí len v tej aktívnej, v ostatných až po kliknutí.
type SavedTab = { id: string; cwd: string; provider: Provider; resume?: string | null };
let saved: SavedTab[] = [];
try {
  saved = JSON.parse(localStorage.getItem(TABS_KEY) ?? "[]") as SavedTab[];
} catch {
  // Poškodený zápis – začneme bez kariet, nech okno aspoň nabehne.
}
for (const { id, cwd, provider, resume } of saved) {
  createTab(id, cwd, provider in PROVIDERS ? provider : "claude").resume = resume ?? null;
}
// Najprv zistíme, či je nainštalované všetko potrebné. Ak nie, namiesto kariet sa ukáže sprievodca.
void (async () => {
  try {
    setup = await invoke<SetupStatus>("setup_status");
  } catch {
    // Stav sa nepodarilo zistiť – skúsime bežať normálne, chyba sa ukáže pri spustení agenta.
  }
  if (setupReady()) {
    activate(tabs.find((t) => t.id === localStorage.getItem(ACTIVE_KEY)) ?? tabs[0] ?? null);
    return;
  }
  renderEmpty();
  activate(null);
  // Okno je inak schované; pri prvom spustení ho ukážeme, nech je jasné, čo robiť.
  if (!(await getCurrentWindow().isVisible())) void invoke("toggle_main");
})();
