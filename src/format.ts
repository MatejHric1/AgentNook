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
 * AgentBar's own commands win over the agent's commands of the same name;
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
  return (pools.find((p) => p.poolId === "plan")?.meters ?? [])
    .filter((m) => m.usedPercent !== undefined && m.meterId in names)
    .map((m) => t("{0} limit {1}%", names[m.meterId], Math.round(m.usedPercent ?? 0)))
    .join(" · ");
}

/** Limits from all pools; the same one can arrive several times, so we keep each only once. */
export function uniqueMeters(pools: Pools): QuotaMeter[] {
  return pools
    .flatMap((p) => p.meters ?? [])
    .filter((m, i, all) => m.usedPercent !== undefined && all.findIndex((x) => x.meterId === m.meterId) === i);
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
