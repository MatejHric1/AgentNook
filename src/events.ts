// Events from the agent: text, tools, usage, permission requests.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { showPictures } from "./attachments";
import { refreshChangesSoon } from "./changes";
import { petSay, renderChrome, setStatus } from "./chrome";
import { t } from "./i18n";
import { addChunk, addMessage, append, createToolRow, nearBottom, renderToolBody, setToolTitle, setWorking, showError } from "./messages";
import { applySession, renderOptions } from "./settings-panel";
import { active, tabs } from "./state";
import { startTab } from "./tabs";
import { AcpMessage, SessionUpdate, Tab, TabEvent } from "./types";
import { applyQuota } from "./usage";

// --- Events from the agent ---

/** The text of a message chunk (tools have a list in `content`, which doesn't belong here). */
export const chunkText = (update: SessionUpdate) => (Array.isArray(update.content) ? undefined : update.content?.text);

export function onSessionUpdate(tab: Tab, update: SessionUpdate) {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      if (chunkText(update)) addChunk(tab, "agent", chunkText(update)!);
      setWorking(tab, t("Writing…"));
      break;
    case "agent_thought_chunk":
      if (chunkText(update)) addChunk(tab, "thought", chunkText(update)!);
      setWorking(tab, t("Thinking…"));
      break;
    case "user_message_chunk":
      // Arrives only when replaying an older chat – live messages we draw ourselves.
      if (chunkText(update)) addChunk(tab, "user", chunkText(update)!);
      else {
        // A picture the message was sent with: back into its bubble as a thumbnail.
        const block = Array.isArray(update.content) ? undefined : (update.content as { type?: string; data?: string; mimeType?: string } | undefined);
        if (block?.type === "image" && block.data) {
          addChunk(tab, "user", ""); // makes the bubble when the picture comes before the text
          const mimeType = block.mimeType || "image/png";
          const picture = { data: block.data, mimeType, url: `data:${mimeType};base64,${block.data}` };
          showPictures(tab.streaming!.el, [picture]);
          // A plain chat keeps its pictures in its folder; ones sent before that are added now.
          window.dispatchEvent(new CustomEvent("nook-pictures", { detail: { tab, pictures: [picture], replayed: true } }));
        }
      }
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
        tab.context = t("context {0}%", Math.round((update.used / update.size) * 100));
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
        setToolTitle(row, t("Tool"));
        tab.toolRows.set(update.toolCallId, row);
        append(tab, row);
      }
      // When the chat gets too long, the agent summarises it. It reports that as a tool named "compact".
      const compact = update._meta?.claudeCode?.toolName === "compact";
      if (compact) row.dataset.kind = "compact";
      else if (update.kind) row.dataset.kind = update.kind;
      if (update.title) {
        setToolTitle(row, update.title);
        // The room shows what the agent is doing right now (not while replaying an old chat).
        const say = compact ? t("Tidying up memory…") : row.dataset.kind === "execute" ? t("Running a command…") : update.title;
        if (!tab.replaying) petSay(tab, say);
        setWorking(tab, say);
      }
      if (update.status) row.dataset.status = update.status;
      // The file the tool works with: a click on its name in the row opens it in the editor (links.ts).
      const place = update.locations?.[0];
      if (place?.path) {
        row.dataset.path = place.path;
        if (place.line) row.dataset.line = String(place.line);
      }
      // A finished tool may have changed files: the list of changes follows the work as it goes.
      if ((update.status === "completed" || update.status === "failed") && !tab.replaying) refreshChangesSoon(tab);
      if (Array.isArray(update.content)) {
        const stick = nearBottom(tab.pane);
        renderToolBody(row, update.content);
        if (stick) tab.pane.scrollTop = tab.pane.scrollHeight;
      }
      break;
    }
    // Other kinds (plan, command list, usage…) will be handled later.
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
  title.textContent = t("The agent asks for permission");

  const what = document.createElement("div");
  what.className = "permission-what";
  what.textContent = message.params?.toolCall?.title ?? t("unknown action");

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
  const cancel = () => finish(null, t("Request cancelled"));
  tab.openPermissions.add(cancel);

  for (const option of options) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = option.name;
    if (option.kind.startsWith("allow")) btn.className = "primary";
    btn.addEventListener("click", () => finish(option.optionId, t("Selected: {0}", option.name)));
    buttons.append(btn);
  }

  card.append(title, what, buttons);
  append(tab, card);
  petSay(tab, t("May I? Take a look…"), true);
  if (tab !== active) tab.button.setAttribute("data-unread", "");
}

// Messages from agents belong to the tab with the matching session id.

// Every message from an agent carries the name of the tab it belongs to.
void listen<TabEvent>("acp-message", ({ payload }) => {
  const tab = tabs.find((x) => x.id === payload.tab);
  const message = payload.message;
  if (!tab) return;

  if (message.method === "quota/status_update") {
    applyQuota(tab, message.params?.pools ?? []);
    return;
  }
  if (message.params?.sessionId !== tab.sessionId) return; // a message from an old session
  if (message.method === "session/update" && message.params?.update) {
    onSessionUpdate(tab, message.params.update);
  } else if (message.method === "session/request_permission") {
    onPermissionRequest(tab, message);
  }
});

void listen<{ tab: string; agent: number }>("acp-closed", ({ payload }) => {
  const tab = tabs.find((x) => x.id === payload.tab && x.agentNumber === payload.agent);
  if (!tab) return; // an old agent exited, not one of the running ones
  tab.sessionId = null;
  tab.agentNumber = null;
  setStatus(tab, "error", t("Agent exited"));
  addMessage(tab, "note", t("The agent has exited."));
  const again = document.createElement("button");
  again.textContent = t("Start again");
  again.addEventListener("click", () => void startTab(tab));
  append(tab, again);
});
