// Small pure text helpers (no access to the page) – easy to test.

import { lang, t } from "./i18n";
import type { Pools, QuotaMeter, SlashCommand } from "./types";

/** The last part of a path – the project folder's name. */
export const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;

/** "5 min ago", "yesterday", or a date. */
export function timeAgo(iso?: string | null): string {
  if (!iso) return "";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return t("just now");
  if (minutes < 60) return t("{0} min ago", minutes);
  if (minutes < 60 * 24) return t("{0} h ago", Math.round(minutes / 60));
  if (minutes < 60 * 48) return t("yesterday");
  return new Date(iso).toLocaleDateString(lang);
}

/**
 * Which slash commands to offer for what has been typed.
 * Agent Nook's own commands win over the agent's commands of the same name;
 * those that start with the typed text come before those that merely contain it.
 */
export function filterCommands(typed: string, local: SlashCommand[], fromAgent: SlashCommand[], limit = 8): SlashCommand[] {
  if (!typed.startsWith("/") || /\s/.test(typed)) return [];
  const prefix = typed.slice(1).toLowerCase();
  const own = new Set(local.map((c) => c.name));
  return [...local, ...fromAgent.filter((c) => !own.has(c.name))]
    .filter((c) => c.name.toLowerCase().includes(prefix))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(prefix)) - Number(a.name.toLowerCase().startsWith(prefix)))
    .slice(0, limit);
}

/**
 * Dragging a tab with the mouse: which slot among the other tabs it belongs to.
 * `centers` are the centres of the other tabs from left to right, `x` is the mouse position.
 */
export function dropIndex(centers: number[], x: number): number {
  return centers.filter((center) => center < x).length;
}

/** Pinned items go first; otherwise the order stays the same. */
export function pinnedFirst<T>(items: T[], isPinned: (item: T) => boolean): T[] {
  return [...items.filter(isPinned), ...items.filter((item) => !isPinned(item))];
}

/**
 * Which remembered choices still have to be sent to the agent: those it offers and that differ
 * from what it has now. The model goes first, because the list of effort levels depends on it.
 */
export function pendingPrefs(
  options: { id: string; category?: string; currentValue: string; options: { value: string }[] }[],
  wanted: Record<string, string>,
): [id: string, value: string][] {
  return options
    .filter((o) => o.id in wanted && o.currentValue !== wanted[o.id] && o.options.some((x) => x.value === wanted[o.id]))
    .sort((a, b) => Number(b.category === "model") - Number(a.category === "model"))
    .map((o) => [o.id, wanted[o.id]]);
}

/** How long the agent has been working: "42 s", then "3 min 05 s". */
export function elapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return s < 60 ? t("{0} s", s) : t("{0} min {1} s", Math.floor(s / 60), String(s % 60).padStart(2, "0"));
}

/** A token count in short form: 950, "1.2k", "34k". */
export function shortCount(n: number): string {
  if (n < 1000) return String(n);
  return n < 10_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`;
}

/** Text without diacritics and in lower case – for comparing when searching. */
export function plain(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** Searching a list: matches if the text contains every typed word (ignoring diacritics and case). */
export function matchesQuery(text: string, query: string): boolean {
  const where = plain(text);
  return plain(query).split(/\s+/).every((word) => where.includes(word));
}

/** A short text about the subscription limit under the input box, e.g. "weekly limit 8%". */
export function quotaSummary(pools: Pools): string {
  const names: Record<string, string> = { five_hour: t("5-hour"), seven_day: t("weekly") };
  const plan = (pools.find((p) => p.poolId === "plan")?.meters ?? [])
    .filter((m) => m.usedPercent !== undefined && m.meterId in names)
    .map((m) => t("{0} limit {1}%", names[m.meterId], Math.round(m.usedPercent ?? 0)));
  // Limits of their own (one model's weekly share) follow, by their group's name.
  const others = uniqueMeters(pools)
    .filter((m) => m.pool)
    .map((m) => `${m.pool!.replace(/ weekly$/i, "")} ${t("{0}%", Math.round(m.usedPercent ?? 0))}`);
  return [...plan, ...others].join(" · ");
}

/**
 * Limits from all pools. The very same limit can arrive in several pools, so each is kept once;
 * a limit with the same id but other numbers is a different one (a single model's weekly share)
 * and carries its pool's name.
 */
export function uniqueMeters(pools: Pools): QuotaMeter[] {
  const same = (a: QuotaMeter, b: QuotaMeter) => a.meterId === b.meterId && a.usedPercent === b.usedPercent && a.resetsAt === b.resetsAt;
  return pools
    .flatMap((p) => (p.meters ?? []).map((m) => (p.poolId === "plan" ? m : { ...m, pool: p.label ?? p.poolId })))
    .filter((m, i, all) => m.usedPercent !== undefined && all.findIndex((x) => same(x, m)) === i);
}

/**
 * What to fill into the window's storage from the settings file: only keys the window is missing.
 * What the window has is newer, so it is not overwritten. Foreign keys (without the prefix) are ignored.
 */
export function mergeSettings(local: Record<string, string>, file: Record<string, unknown>, prefix: string): Record<string, string> {
  const added: Record<string, string> = {};
  for (const [key, value] of Object.entries(file)) {
    if (key.startsWith(prefix) && typeof value === "string" && !(key in local)) added[key] = value;
  }
  return added;
}

/**
 * Whether a tab's agent may be put to sleep (its process stopped to free memory):
 * it runs, it is not the tab on screen, it is not working or waiting for an answer,
 * and nothing has happened in it for longer than `limitMs`.
 */
export function canSleep(
  tab: { started: boolean; onScreen: boolean; busy: boolean; waiting: boolean; idleMs: number },
  limitMs: number,
): boolean {
  return tab.started && !tab.onScreen && !tab.busy && !tab.waiting && tab.idleMs >= limitMs;
}

// --- The Files view ---

export type Problem = { path: string; line: number; column: number; kind: "error" | "warning" };

/**
 * A line of build output that points into a file – `C:\\app\\Form1.cs(14,5): error CS1002: ; expected` –
 * as the file and the place in it (line and column counted from 1, as the compiler prints them).
 */
export function parseBuildLine(line: string): Problem | null {
  const m = /^\s*(.+?)\((\d+),(\d+)(?:,\d+,\d+)?\)\s*:\s*(error|warning)\b/.exec(line);
  return m ? { path: m[1].trim(), line: Number(m[2]), column: Number(m[3]), kind: m[4] as Problem["kind"] } : null;
}

/** A full path as a path inside `root`, with forward slashes; null when it lies elsewhere. */
export function relativeTo(root: string, path: string): string | null {
  const clean = (text: string) => text.replace(/\\/g, "/").replace(/\/+$/, "");
  const [base, full] = [clean(root), clean(path)];
  // Windows does not care about upper and lower case in paths.
  if (!full.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return null;
  return full.slice(base.length + 1);
}

/** A problem in a file of the project (line and column from 1). */
export type Trouble = { path: string; line: number; column?: number; message: string; code?: string; kind: "error" | "warning" };
/**
 * The message that asks the agent to fix problems. It is for the agent, so it is in English
 * whatever the app's language is. Long lists are cut – the agent sees the rest when it builds.
 */
export function fixRequest(troubles: Trouble[], max = 25): string {
  const line = (one: Trouble) => `${one.path}:${one.line} – ${one.kind}${one.code ? ` ${one.code}` : ""}: ${one.message.replace(/\s*\n\s*/g, " ")}`;
  if (troubles.length === 1) return `Fix this ${troubles[0].kind} and tell me in a sentence what was wrong:\n${line(troubles[0])}`;
  const shown = troubles.slice(0, max).map((one) => `- ${line(one)}`);
  const more = troubles.length > max ? `\n(and ${troubles.length - max} more)` : "";
  return `Fix these problems and tell me briefly what was wrong:\n${shown.join("\n")}${more}`;
}
/** The text of a build problem after "error CS1002:" – for the list handed to the agent. */
export function buildTrouble(root: string, text: string): Trouble | null {
  const problem = parseBuildLine(text);
  if (!problem) return null;
  const m = /:\s*(?:error|warning)\s*([A-Za-z]+\d+)?\s*:\s*(.*?)(?:\s*\[[^\]]*\])?\s*$/.exec(text);
  const path = relativeTo(root, problem.path) ?? problem.path.replace(/\\/g, "/");
  return { path, line: problem.line, column: problem.column, kind: problem.kind, code: m?.[1], message: m?.[2] ?? text.trim() };
}

export type TranscriptEntry = { kind: "user" | "agent" | "tool"; text: string };
/** A conversation as a Markdown document: headings for who speaks, tools as short quoted lines. */
export function transcriptMarkdown(title: string, agent: string, entries: TranscriptEntry[]): string {
  const parts = [`# ${title}`];
  let last = "";
  for (const entry of entries) {
    const text = entry.text.trim();
    if (!text) continue;
    if (entry.kind === "tool") {
      // Tools used in a row make one block of quoted lines.
      if (last === "tool") parts[parts.length - 1] += `\n> ${text.replace(/\s+/g, " ")}`;
      else parts.push(`> ${text.replace(/\s+/g, " ")}`);
    } else if (entry.kind === last) {
      parts.push(text); // the same speaker goes on (after a tool the heading is repeated)
    } else {
      parts.push(`## ${entry.kind === "user" ? "You" : agent}`, text);
    }
    last = entry.kind;
  }
  return parts.join("\n\n") + "\n";
}

/** A chat without a project lives in the app's own "Chat" folder (also the one of the old AgentBar). */
export const isChatFolder = (cwd: string) => /[\\/]sk\.agent(nook|bar)\.app[\\/]Chat$/i.test(cwd);

/** Is this a picture the agents can look at (by the file's ending)? */
/**
 * Which files of a folder belong under another one, the way Visual Studio shows them:
 * `Form1.Designer.cs` and `Form1.resx` (also `Form1.sk.resx`) under `Form1.cs`,
 * `appsettings.Development.json` under `appsettings.json`. Child name → parent name.
 */
export function nestedFiles(names: string[]): Map<string, string> {
  const byLower = new Map(names.map((name) => [name.toLowerCase(), name]));
  const nested = new Map<string, string>();
  for (const name of names) {
    const code = /^(.+)\.designer\.(cs|vb)$/i.exec(name) ?? /^(.+?)(?:\.[a-z]{2}(?:-[a-z]{2,4})?)?\.resx$/i.exec(name);
    const parent = code
      ? (byLower.get(`${code[1]}.cs`.toLowerCase()) ?? byLower.get(`${code[1]}.vb`.toLowerCase()))
      : /^appsettings\..+\.json$/i.test(name) ? byLower.get("appsettings.json") : undefined;
    // Settings.Designer.cs is made from Settings.settings and sits under it.
    const made = code && /\.designer\./i.test(name) ? byLower.get(`${code[1]}.settings`.toLowerCase()) : undefined;
    const owner = made ?? parent;
    if (owner && owner !== name) nested.set(name, owner);
  }
  return nested;
}

export const isPicturePath = (path: string) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(path);

/** A file's path as written into a message: in quotes when it has spaces, so it reads as one thing. */
export const mentionPath = (path: string) => (/\s/.test(path) ? `"${path}"` : path);

/**
 * How well a file matches what was typed in "go to file": the higher the better, -1 = not at all.
 * A hit in the file's name beats one in its folders; the letters may also be spread out ("fdc" finds Form1.Designer.cs).
 */
export function fuzzyScore(path: string, query: string): number {
  const typed = query.toLowerCase().replace(/\s+/g, "");
  if (!typed) return 0;
  const lower = path.toLowerCase();
  const name = lower.slice(lower.lastIndexOf("/") + 1);
  const inName = name.indexOf(typed);
  if (inName >= 0) return 3000 - inName * 20 - name.length;
  const inPath = lower.indexOf(typed);
  if (inPath >= 0) return 2000 - lower.length;
  // Spread out: every typed letter has to appear, in order; the fewer letters skipped, the better.
  let at = -1;
  let skipped = 0;
  for (const letter of typed) {
    const next = name.indexOf(letter, at + 1);
    if (next < 0) return -1;
    skipped += next - at - 1;
    at = next;
  }
  return 1000 - skipped * 5 - name.length;
}

/** A file the agent changed: `old` / `new` name its content before and now (null = no such file). */
export interface FileChange {
  path: string;
  /** "A" added, "M" modified, "D" deleted. */
  status: string;
  old: string | null;
  new: string | null;
  added: number;
  removed: number;
}

/**
 * Leaves out the changes the user already accepted (`accepted`: path → the content that was
 * accepted, "-" for an accepted deletion). A file changed again after that is compared with the
 * accepted version, not with the very first one; its line counts are then unknown (0).
 */
export function pendingChanges(changes: FileChange[], accepted: Record<string, string>): FileChange[] {
  const pending: FileChange[] = [];
  for (const change of changes) {
    const mark = accepted[change.path];
    if (mark === undefined) pending.push(change);
    else if (mark !== (change.new ?? "-")) {
      const old = mark === "-" ? null : mark;
      pending.push({ ...change, old, status: old === null ? "A" : change.new === null ? "D" : "M", added: 0, removed: 0 });
    }
  }
  return pending;
}

/**
 * Does a piece of text look like a file? "Form1.cs", "src/a.cs:12", "src\\a.cs#L12" or a full
 * path – with the line when one is given. (Whether such a file exists is another question.)
 */
export function fileRef(text: string): { path: string; line?: number } | null {
  const match = /^((?:[A-Za-z]:)?[\w.\-/\\@+]+\.[A-Za-z][A-Za-z0-9]{0,7})(?:(?::|#L)(\d+))?(?::\d+)?$/.exec(text);
  if (!match) return null;
  return match[2] ? { path: match[1], line: Number(match[2]) } : { path: match[1] };
}

/**
 * Finds `wanted` among a project's files (paths with forward slashes): the very path, or – for
 * a bare name like "Form1.cs" – the file of that name nearest to the project's top.
 */
export function resolveFile(files: string[], wanted: string): string | null {
  const want = wanted.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  if (!want) return null;
  const hits = files.filter((file) => {
    const lower = file.toLowerCase();
    return lower === want || lower.endsWith(`/${want}`);
  });
  hits.sort((a, b) => a.length - b.length);
  return hits[0] ?? null;
}

/** The "@word" being typed just before the cursor: where it starts and what follows the @. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const match = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  return match ? { start: caret - match[2].length - 1, query: match[2] } : null;
}

/**
 * A piece of code for the agent: which file and lines it is from, then the code in a fence.
 * Without code it is just the place ("src/a.cs:12").
 */
export function quoteCode(path: string, from: number, to: number, code: string): string {
  if (!code.trim()) return `${mentionPath(path)}:${from} `;
  const fence = /```/.test(code) ? "````" : "```";
  const kind = /\.([A-Za-z0-9]+)$/.exec(path)?.[1] ?? "";
  const lines = from === to ? `line ${from}` : `lines ${from}–${to}`;
  return `${mentionPath(path)} (${lines}):\n${fence}${kind}\n${code.replace(/\n$/, "")}\n${fence}\n`;
}

/** Files a browser shows as a page. */
export const isWebPage = (path: string) => /\.(html?|svg)$/i.test(path);

/**
 * What was typed into the preview's address box as a full address: "localhost:5173" and
 * "example.com/x" get "http://" or "https://" in front. Only web addresses are let through.
 */
export function previewAddress(typed: string): string | null {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return null; // file:, javascript: and the like
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|\d+\.\d+\.\d+\.\d+)(:|\/|$)/i.test(text);
  return `${local ? "http" : "https"}://${text}`;
}

/**
 * An address on this computer mentioned in a line of output ("Local: http://localhost:3000") –
 * where a started dev server can be looked at. "0.0.0.0" means "every address", so localhost.
 */
/** 1234567 → "1.2M": how many times a package was downloaded, short. */
export function downloadCount(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

export function localUrl(line: string): string | null {
  const match = /https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(:\d+)?(\/[^\s"'<>)\]]*)?/i.exec(line);
  if (!match) return null;
  return match[0].replace(/\/\/(0\.0\.0\.0|\[::\])/, "//localhost").replace(/[.,;]+$/, "");
}

/**
 * Lays an XML text out the way a browser shows it: one tag on a line, children indented under
 * their parent. An element that holds only a short text stays on one line (`<Name>Anna</Name>`).
 * Comments, CDATA and `<?…?>` are kept as they are. A text that is not well formed enough to be
 * split into tags comes back unchanged.
 */
export function formatXml(text: string, indent = "  "): string {
  const tokens = text.match(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:"[^"]*"|'[^']*'|[^'"<>])*>|[^<]+/g) ?? [];
  if (tokens.join("") !== text) return text;
  const out: string[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token.startsWith("<")) {
      // Text between tags: its own lines, each at the depth of its parent.
      for (const line of token.split("\n")) if (line.trim()) out.push(indent.repeat(depth) + line.trim());
      continue;
    }
    if (token.startsWith("</")) {
      depth = Math.max(0, depth - 1);
      out.push(indent.repeat(depth) + token);
      continue;
    }
    const pad = indent.repeat(depth);
    const opens = /^<[^!?]/.test(token) && !token.endsWith("/>");
    if (!opens) {
      out.push(pad + token);
      continue;
    }
    const [next, after] = [tokens[i + 1], tokens[i + 2]];
    if (next?.startsWith("</")) {
      out.push(pad + token + next); // an empty element
      i += 1;
    } else if (next !== undefined && !next.startsWith("<") && after?.startsWith("</") && !next.trim().includes("\n")) {
      out.push(pad + token + next.trim() + after); // only a text inside
      i += 2;
    } else {
      out.push(pad + token);
      depth++;
    }
  }
  return out.join("\n") + "\n";
}
