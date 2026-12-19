// Malé čisté pomôcky na texty (bez prístupu k stránke) – dajú sa ľahko testovať.

import type { Pools, QuotaMeter, SlashCommand } from "./types";

/** Posledná časť cesty – meno priečinka projektu. */
export const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;

/** „pred 5 min“, „včera“, alebo dátum. */
export function timeAgo(iso?: string | null): string {
  if (!iso) return "";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "teraz";
  if (minutes < 60) return `pred ${minutes} min`;
  if (minutes < 60 * 24) return `pred ${Math.round(minutes / 60)} h`;
  if (minutes < 60 * 48) return "včera";
  return new Date(iso).toLocaleDateString("sk");
}

/**
 * Ktoré príkazy s lomkou ponúknuť k tomu, čo je napísané.
 * Vlastné príkazy AgentBaru majú prednosť pred rovnomennými od agenta;
 * tie, čo sa napísaným textom začínajú, idú pred tie, čo ho len obsahujú.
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
 * Ťahanie karty myšou: na ktoré miesto medzi ostatnými kartami patrí.
 * `centers` sú stredy ostatných kariet zľava doprava, `x` je poloha myši.
 */
export function dropIndex(centers: number[], x: number): number {
  return centers.filter((center) => center < x).length;
}

/** Pripnuté položky idú dopredu, inak sa poradie nemení. */
export function pinnedFirst<T>(items: T[], isPinned: (item: T) => boolean): T[] {
  return [...items.filter(isPinned), ...items.filter((item) => !isPinned(item))];
}

/** Text bez diakritiky a malými písmenami – na porovnávanie pri hľadaní. */
export function plain(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** Hľadanie v zozname: sedí, ak text obsahuje každé napísané slovo (bez ohľadu na diakritiku a veľkosť). */
export function matchesQuery(text: string, query: string): boolean {
  const where = plain(text);
  return plain(query).split(/\s+/).every((word) => where.includes(word));
}

/** Krátky text o limite predplatného pod poľom na písanie, napr. „limit týždeň 8 %“. */
export function quotaSummary(pools: Pools): string {
  const names: Record<string, string> = { five_hour: "5 h", seven_day: "týždeň" };
  return (pools.find((p) => p.poolId === "plan")?.meters ?? [])
    .filter((m) => m.usedPercent !== undefined && m.meterId in names)
    .map((m) => `limit ${names[m.meterId]} ${Math.round(m.usedPercent ?? 0)} %`)
    .join(" · ");
}

/** Limity zo všetkých skupín; ten istý môže prísť viackrát, necháme si každý len raz. */
export function uniqueMeters(pools: Pools): QuotaMeter[] {
  return pools
    .flatMap((p) => p.meters ?? [])
    .filter((m, i, all) => m.usedPercent !== undefined && all.findIndex((x) => x.meterId === m.meterId) === i);
}

/**
 * Čo treba doplniť do pamäti okna zo súboru s nastaveniami: len kľúče, ktoré v okne chýbajú.
 * Čo okno má, je novšie, preto sa neprepisuje. Cudzie kľúče (bez predpony) sa ignorujú.
 */
export function mergeSettings(local: Record<string, string>, file: Record<string, unknown>, prefix: string): Record<string, string> {
  const added: Record<string, string> = {};
  for (const [key, value] of Object.entries(file)) {
    if (key.startsWith(prefix) && typeof value === "string" && !(key in local)) added[key] = value;
  }
  return added;
}
