// Udalosti od agenta: text, nástroje, spotreba, žiadosti o povolenie.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { petSay, renderChrome, setStatus } from "./chrome";
import { addChunk, addMessage, append, createToolRow, nearBottom, renderToolBody, setToolTitle, showError } from "./messages";
import { applySession, renderOptions } from "./settings-panel";
import { active, tabs } from "./state";
import { startTab } from "./tabs";
import { AcpMessage, SessionUpdate, Tab, TabEvent } from "./types";
import { applyQuota } from "./usage";

// --- Udalosti od agenta ---

/** Text z kúska správy (nástroje majú v `content` zoznam, ten sem nepatrí). */
export const chunkText = (update: SessionUpdate) => (Array.isArray(update.content) ? undefined : update.content?.text);

export function onSessionUpdate(tab: Tab, update: SessionUpdate) {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      if (chunkText(update)) addChunk(tab, "agent", chunkText(update)!);
      break;
    case "agent_thought_chunk":
      if (chunkText(update)) addChunk(tab, "thought", chunkText(update)!);
      break;
    case "user_message_chunk":
      // Chodí len pri prehrávaní staršieho rozhovoru – živé správy si kreslíme sami.
      if (chunkText(update)) addChunk(tab, "user", chunkText(update)!);
      break;
    case "config_option_update":
      if (update.configOptions) applySession(tab, { configOptions: update.configOptions });
      break;
    case "current_mode_update":
      if (tab.modes && update.currentModeId) {
        tab.modes.currentModeId = update.currentModeId;
        if (tab === active) renderOptions();
      }
      break;
    case "available_commands_update":
      tab.commands = update.availableCommands ?? [];
      break;
    case "usage_update":
      if (update.used !== undefined && update.size) {
        tab.usage = { used: update.used, size: update.size, cost: update.cost ?? tab.usage?.cost };
        tab.context = `kontext ${Math.round((update.used / update.size) * 100)} %`;
        if (tab === active) renderChrome();
      }
      break;
    case "tool_call":
    case "tool_call_update": {
      if (!update.toolCallId) break;
      tab.streaming = null;
      let row = tab.toolRows.get(update.toolCallId);
      if (!row) {
        row = createToolRow();
        setToolTitle(row, "Nástroj");
        tab.toolRows.set(update.toolCallId, row);
        append(tab, row);
      }
      // Keď je rozhovor pridlhý, agent si ho zhrnie. Hlási to ako nástroj s menom „compact“.
      const compact = update._meta?.claudeCode?.toolName === "compact";
      if (compact) row.dataset.kind = "compact";
      else if (update.kind) row.dataset.kind = update.kind;
      if (update.title) {
        setToolTitle(row, update.title);
        // V izbe vidno, čo agent práve robí (pri prehrávaní starého rozhovoru nie).
        const say = compact ? "Upratuje si pamäť…" : row.dataset.kind === "execute" ? "Spúšťa príkaz…" : update.title;
        if (!tab.replaying) petSay(tab, say);
      }
      if (update.status) row.dataset.status = update.status;
      if (Array.isArray(update.content)) {
        const stick = nearBottom(tab.pane);
        renderToolBody(row, update.content);
        if (stick) tab.pane.scrollTop = tab.pane.scrollHeight;
      }
      break;
    }
    // Ostatné druhy (plán, zoznam príkazov, spotreba…) príde na rad neskôr.
  }
}

export function onPermissionRequest(tab: Tab, message: AcpMessage) {
  const requestId = message.id!;
  const options = message.params?.options ?? [];
  tab.streaming = null;

  const card = document.createElement("div");
  card.className = "permission";

  const title = document.createElement("div");
  title.className = "permission-title";
  title.textContent = "Agent žiada o povolenie";

  const what = document.createElement("div");
  what.className = "permission-what";
  what.textContent = message.params?.toolCall?.title ?? "neznáma akcia";

  const buttons = document.createElement("div");
  buttons.className = "permission-options";

  const finish = (optionId: string | null, label: string) => {
    tab.openPermissions.delete(cancel);
    card.dataset.done = "";
    buttons.remove();
    title.textContent = label;
    invoke("respond_permission", { tab: tab.id, requestId, optionId }).catch((e) => showError(tab, e));
    petSay(tab, "");
  };
  const cancel = () => finish(null, "Žiadosť zrušená");
  tab.openPermissions.add(cancel);

  for (const option of options) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = option.name;
    if (option.kind.startsWith("allow")) btn.className = "primary";
    btn.addEventListener("click", () => finish(option.optionId, `Vybrané: ${option.name}`));
    buttons.append(btn);
  }

  card.append(title, what, buttons);
  append(tab, card);
  petSay(tab, "Môžem? Pozri sa…", true);
  if (tab !== active) tab.button.setAttribute("data-unread", "");
}

// Správy od agentov patria karte s daným číslom relácie.

// Každá správa od agenta nesie meno karty, ktorej patrí.
void listen<TabEvent>("acp-message", ({ payload }) => {
  const tab = tabs.find((t) => t.id === payload.tab);
  const message = payload.message;
  if (!tab) return;

  if (message.method === "quota/status_update") {
    applyQuota(tab, message.params?.pools ?? []);
    return;
  }
  if (message.params?.sessionId !== tab.sessionId) return; // správa zo starej relácie
  if (message.method === "session/update" && message.params?.update) {
    onSessionUpdate(tab, message.params.update);
  } else if (message.method === "session/request_permission") {
    onPermissionRequest(tab, message);
  }
});

void listen<{ tab: string; agent: number }>("acp-closed", ({ payload }) => {
  const tab = tabs.find((t) => t.id === payload.tab && t.agentNumber === payload.agent);
  if (!tab) return; // skončil starý agent, nie niektorý z bežiacich
  tab.sessionId = null;
  tab.agentNumber = null;
  setStatus(tab, "error", "Agent skončil");
  addMessage(tab, "note", "Agent sa ukončil.");
  const again = document.createElement("button");
  again.textContent = "Spustiť znova";
  again.addEventListener("click", () => void startTab(tab));
  append(tab, again);
});
