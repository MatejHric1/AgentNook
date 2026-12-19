// Tvary údajov: správy protokolu ACP, karta a jej stav.


// --- Tvary správ protokolu ACP (len to, čo zatiaľ používame) ---

export interface ContentBlock {
  type: string;
  text?: string;
}

/** Čo nástroj ukazuje: zmenu súboru (diff) alebo text (napr. výstup príkazu). */
export interface ToolContent {
  type: string;
  path?: string;
  oldText?: string | null;
  newText?: string;
  content?: ContentBlock;
}

export interface SessionUpdate {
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

export interface SlashCommand {
  name: string;
  description?: string;
}

/** Nastavenie rozhovoru, ktoré agent ponúka ako výber (model, úsilie…). */
export interface ConfigOption {
  id: string;
  name: string;
  category?: string;
  currentValue: string;
  options: { value: string; name: string; description?: string }[];
}

export interface Modes {
  currentModeId: string;
  availableModes: { id: string; name: string; description?: string }[];
}

export interface QuotaMeter {
  meterId: string;
  label: string;
  usedPercent?: number;
  resetsAt?: string;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface AcpMessage {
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
export interface TabEvent {
  tab: string;
  message: AcpMessage;
}

export interface SessionInfo {
  sessionId: string;
  title?: string | null;
  updatedAt?: string | null;
}

export interface AuthMethod {
  id: string;
  name: string;
}

export interface Session {
  sessionId: string;
  modes?: Modes | null;
  configOptions?: ConfigOption[] | null;
}

export interface OpenResult {
  agentNumber: number;
  agentInfo?: { title?: string; name?: string };
  authMethods?: AuthMethod[];
  /** `null` = agent chce najprv prihlásenie. */
  session: Session | null;
}

// --- Dodávatelia a karty ---

export const PROVIDERS = {
  claude: "Claude Code",
  codex: "Codex (ChatGPT)",
} as const;
export type Provider = keyof typeof PROVIDERS;

export type Status = "idle" | "ready" | "busy" | "error";

export interface Tab {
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

/** Skupiny limitov predplatného, ako ich posiela agent. */
export type Pools = { poolId: string; meters?: QuotaMeter[] }[];
