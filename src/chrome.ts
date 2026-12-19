// Lišta, stav a pole na písanie – ukazujú vždy aktívnu kartu.

import { mascotSay } from "./mascot";
import { historyBtn, input, sendBtn, settingsBtn, statusEl, statusTextEl, usageEl, whereEl } from "./dom";
import { folderName } from "./format";
import { active, tabs } from "./state";
import { Status, Tab } from "./types";

// --- Lišta, stav a pole na písanie ukazujú vždy aktívnu kartu ---

export function setStatus(tab: Tab, state: Status, text: string) {
  tab.status = { state, text };
  tab.button.dataset.state = state;
  if (tab === active) renderChrome();
}

export function renderChrome() {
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
  whereEl.textContent = tab?.cwd ?? "";
  whereEl.title = tab?.cwd ?? "";
}

export function autoGrow() {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight + 2}px`;
}

/** Text do bubliny postavičky; pri viacerých kartách s menom projektu, aby bolo jasné, kto hovorí. */
export function petSay(tab: Tab, text: string, sticky = false) {
  mascotSay(tabs.length > 1 && text ? `${folderName(tab.cwd)}: ${text}` : text, sticky);
}
