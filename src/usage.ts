// Spotreba: limity predplatného a karta /usage.

import { invoke } from "@tauri-apps/api/core";
import { renderChrome } from "./chrome";
import { quotaSummary, uniqueMeters } from "./format";
import { append } from "./messages";
import { active } from "./state";
import { Pools, PROVIDERS, Tab } from "./types";

export const METER_NAMES: Record<string, string> = {
  five_hour: "Limit na 5 hodín",
  seven_day: "Týždenný limit",
  seven_day_overage_included: "Týždenný limit vrátane doplatku",
};

/** Jeden riadok karty spotreby: názov, percentá, pásik a poznámka. */
export function usageRow(card: HTMLElement, label: string, percent: number, note: string) {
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


/** Zapamätá si limity predplatného, ktoré agent poslal (sám od seba alebo na požiadanie). */
export function applyQuota(tab: Tab, pools: Pools) {
  tab.quota = quotaSummary(pools);
  tab.meters = uniqueMeters(pools);
  if (tab === active) renderChrome();
}

/** Vypýta si limity hneď, bez čakania na prvú správu. Kto to nevie (iný dodávateľ), toho necháme. */
export async function refreshQuota(tab: Tab) {
  try {
    const result = await invoke<{ pools?: Pools }>("quota_status", { tab: tab.id });
    if (result?.pools?.length) applyQuota(tab, result.pools);
  } catch {
    // Agent túto otázku nepozná – údaje prídu (ak vôbec) až s prvou odpoveďou.
  }
}

export async function showUsage(tab: Tab) {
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
