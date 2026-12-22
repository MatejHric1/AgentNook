// Data shapes: ACP protocol messages, a tab and its state.

// --- ACP protocol message shapes (only what we use so far) ---

export interface ContentBlock {
  type: string;
  text?: string;
}

/** What a tool shows: a file change (diff) or text (e.g. command output). */
export interface ToolContent {
  type: string;
  path?: string;
  oldText?: string | null;
  newText?: string;
  content?: ContentBlock;
}

export interface SessionUpdate {
  sessionUpdate: string;
  /** For text a single chunk, for a tool a list of what it shows. */
  content?: ContentBlock | ToolContent[];
  _meta?: { claudeCode?: { toolName?: string } };
  toolCallId?: string;
  title?: string | null;
  status?: string | null;
  /** Tool kind: read, edit, execute, search… */
  kind?: string | null;
  /** The files a tool works with (and where in them). */
  locations?: { path: string; line?: number | null }[] | null;
  configOptions?: ConfigOption[];
  currentModeId?: string;
  /** Context usage: how many tokens are used out of how many. */
  used?: number;
  size?: number;
  cost?: { amount: number; currency: string } | null;
  /** Slash commands the agent offers (e.g. /compact or skills from plugins). */
  availableCommands?: SlashCommand[];
}

export interface SlashCommand {
  name: string;
  description?: string;
}

/** A chat setting the agent offers as a choice (model, effort…). */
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
  /** Name of the limit group it came from, when that is not the plan itself ("Fable weekly"). */
  pool?: string;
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

/** An event from Rust: a message from the agent and the name of the tab it belongs to. */
export interface TabEvent {
  tab: string;
  message: AcpMessage;
}

export interface SessionInfo {
  sessionId: string;
  title?: string | null;
  updatedAt?: string | null;
  /** The folder the chat belongs to (given when chats of all folders are listed). */
  cwd?: string | null;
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
  /** `null` = the agent wants a sign-in first. */
  session: Session | null;
}

/** An image attached to a message: base64 data for the agent, a data URL for showing it. */
export interface Picture {
  data: string;
  mimeType: string;
  url: string;
}

// --- Providers and tabs ---

export const PROVIDERS = {
  claude: "Claude Code",
  codex: "Codex (ChatGPT)",
  gemini: "Gemini",
} as const;
export type Provider = keyof typeof PROVIDERS;

export type Status = "idle" | "ready" | "busy" | "error";

export interface Tab {
  id: string;
  cwd: string;
  provider: Provider;
  /** Its own message list – switching tabs just shows a different one. */
  pane: HTMLElement;
  button: HTMLButtonElement;
  /** The agent starts when the tab is first opened, not all of them at once at startup. */
  started: boolean;
  sessionId: string | null;
  agentNumber: number | null;
  status: { state: Status; text: string };
  busy: boolean;
  /** The paragraph text chunks are currently streaming into (a reply or a thought). */
  streaming: { kind: string; el: HTMLElement; text: string; started: number } | null;
  /** Tool call rows by their id, so we can update them later. */
  toolRows: Map<string, HTMLElement>;
  /** Open permission requests: a function that cancels each. */
  openPermissions: Set<() => void>;
  /** The message being typed, so it isn't lost when switching tabs. */
  draft: string;
  unread: boolean;
  /** What the agent offers to choose from: model, effort… and the permission mode. */
  options: ConfigOption[];
  modes: Modes | null;
  /** Usage texts: how full the context is and the subscription limit. */
  context: string;
  quota: string;
  /** An older chat is being replayed – we don't bother the mascot with it. */
  replaying: boolean;
  /**
   * What the user picked in this tab (model, effort… by option id, and the permission mode).
   * Every new or reopened chat starts with the agent's defaults, so we set these again.
   */
  prefs: { options: Record<string, string>; mode?: string };
  /** Messages written while the agent was working; each is sent when the previous turn ends. */
  queue: { text: string; el: HTMLElement; pictures: Picture[] }[];
  /** Pictures attached to the message being written. */
  pictures: Picture[];
  /** The id of the chat to continue after a restart (or none). */
  resume: string | null;
  /** Data for /usage and the command menu. */
  usage: { used: number; size: number; cost?: { amount: number; currency: string } | null } | null;
  meters: QuotaMeter[];
  commands: SlashCommand[];
  /**
   * What the agent changed and the user has not decided about yet: `base` is the snapshot of
   * the project the changes are counted from, `accepted` the files already agreed to.
   */
  review: { base: string | null; accepted: Record<string, string>; changes: import("./format").FileChange[] };
}

/** Subscription limit groups, as the agent sends them. */
export type Pools = { poolId: string; label?: string; meters?: QuotaMeter[] }[];
