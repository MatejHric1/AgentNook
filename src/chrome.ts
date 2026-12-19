// The title bar, status and input box – they always show the active tab.

import { mascotSay } from "./mascot";
import { historyBtn, input, sendBtn, settingsBtn, statusEl, statusTextEl, usageEl, whereEl } from "./dom";
import { folderName } from "./format";
import { t } from "./i18n";
import { active, tabs } from "./state";
import { Status, Tab } from "./types";

// --- The title bar, status and input box always show the active tab ---

export function setStatus(tab: Tab, state: Status, text: string) {
  tab.status = { state, text };
  tab.button.dataset.state = state;
  if (tab === active) renderChrome();
}

export function renderChrome() {
  const tab = active;
  statusEl.dataset.state = tab?.status.state ?? "idle";
  statusTextEl.textContent = tab?.status.text ?? t("No project");
  settingsBtn.disabled = !tab || tab.busy;

  const ready = !!tab?.sessionId;
  input.disabled = !ready;
  sendBtn.disabled = !ready;
  sendBtn.textContent = tab?.busy ? "■" : "↑";
  sendBtn.title = tab?.busy ? t("Stop") : t("Send (Enter)");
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

/** Text for the mascot's speech bubble; with several tabs it carries the project name, so it's clear who is talking. */
export function petSay(tab: Tab, text: string, sticky = false) {
  mascotSay(tabs.length > 1 && text ? `${folderName(tab.cwd)}: ${text}` : text, sticky);
}
