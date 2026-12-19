// The title bar, status and input box – they always show the active tab.

import { mascotSay } from "./mascot";
import { attachBtn, snipBtn, historyBtn, input, sendBtn, settingsBtn, settingsPanel, statusEl, statusTextEl, usageEl, whereEl } from "./dom";
import { renderAttachments } from "./attachments";
import { folderName } from "./format";
import { t } from "./i18n";
import { renderOptions } from "./settings-panel";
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
  settingsBtn.disabled = !tab; // the panel can be looked at while the agent works
  if (tab === active && !settingsPanel.hidden) renderOptions(); // lock or unlock its choices

  const ready = !!tab?.sessionId;
  input.disabled = !ready;
  sendBtn.disabled = !ready;
  // While the agent works the button stops it; once you type, it sends (queues) the message.
  const stop = !!tab?.busy && !input.value.trim() && !tab.pictures.length;
  sendBtn.textContent = stop ? "■" : "↑";
  sendBtn.title = stop ? t("Stop") : tab?.busy ? t("Send when the agent finishes (Enter)") : t("Send (Enter)");
  sendBtn.dataset.mode = stop ? "stop" : "send";
  historyBtn.disabled = !ready || !!tab?.busy;
  usageEl.textContent = [tab?.context, tab?.quota].filter(Boolean).join(" · ");
  attachBtn.disabled = !ready;
  snipBtn.disabled = !ready;
  renderAttachments();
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
