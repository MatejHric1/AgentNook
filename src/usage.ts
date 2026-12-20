// Usage: subscription limits and the /usage card.

import { invoke } from "@tauri-apps/api/core";
import { renderChrome } from "./chrome";
import { quotaSummary, uniqueMeters } from "./format";
import { lang, t } from "./i18n";
import { openPopup } from "./popup";
import { usageEl } from "./dom";
import { active } from "./state";
import { Pools, PROVIDERS, Tab } from "./types";

export const METER_NAMES: Record<string, string> = {
  five_hour: t("5-hour limit"),
  seven_day: t("Weekly limit"),
  seven_day_overage_included: t("Weekly limit including extra usage"),
};

/** One row of the usage card: name, percentage, bar and a note. */
export function usageRow(card: HTMLElement, label: string, percent: number, note: string) {
  const row = document.createElement("div");
  row.className = "usage-row";
  const head = document.createElement("div");
  const name = document.createElement("span");
  name.textContent = label;
  const value = document.createElement("b");
  value.textContent = t("{0}%", Math.round(percent));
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


/** Remembers the subscription limits the agent sent (on its own or when asked). */
export function applyQuota(tab: Tab, pools: Pools) {
  tab.quota = quotaSummary(pools);
  tab.meters = uniqueMeters(pools);
  if (tab === active) renderChrome();
}

/** Asks for the limits right away, without waiting for the first message. A provider that can't answer is left alone. */
export async function refreshQuota(tab: Tab) {
  try {
    const result = await invoke<{ pools?: Pools }>("quota_status", { tab: tab.id });
    if (result?.pools?.length) applyQuota(tab, result.pools);
  } catch {
    // The agent doesn't know this request – the data arrives (if at all) with the first reply.
  }
}

/** Shows the usage in a pop-up over the chat, so it doesn't clutter the conversation. */
export async function showUsage(tab: Tab) {
  const card = openPopup(t("Usage – {0}", PROVIDERS[tab.provider]));
  card.classList.add("usage-list");
  const wait = document.createElement("small");
  wait.textContent = t("Checking…");
  card.append(wait);
  await refreshQuota(tab); // fresh numbers straight from the agent
  wait.remove();

  if (tab.usage) {
    const { used, size, cost } = tab.usage;
    const tokens = t("{0} of {1} tokens", used.toLocaleString(lang), size.toLocaleString(lang));
    const price = cost ? ` · ${t("estimated cost {0} {1}", cost.amount.toFixed(2), cost.currency)}` : "";
    usageRow(card, t("Context of this chat"), (used / size) * 100, tokens + price);
  }
  for (const meter of tab.meters) {
    const resets = meter.resetsAt
      ? t("resets {0}", new Date(meter.resetsAt).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" }))
      : "";
    usageRow(card, meter.pool ? t(meter.pool) : (METER_NAMES[meter.meterId] ?? meter.label), meter.usedPercent ?? 0, resets);
  }
  if (!tab.usage && !tab.meters.length) {
    const note = document.createElement("small");
    note.textContent = t("The agent hasn't sent any data yet – it shows up after the first message.");
    card.append(note);
  } else if (!tab.usage) {
    const note = document.createElement("small");
    note.textContent = t("The chat context is still empty.");
    card.append(note);
  }
}

// The short usage text under the input box opens the full overview.
usageEl.title = t("Show usage (/usage)");
usageEl.addEventListener("click", () => {
  if (active) void showUsage(active);
});
