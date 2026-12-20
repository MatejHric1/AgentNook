// Slash commands and their menu above the input box.

import { autoGrow } from "./chrome";
import { input, slashEl } from "./dom";
import { filterCommands } from "./format";
import { askDeleteChat, newChat } from "./history";
import { t } from "./i18n";
import { addMessage } from "./messages";
import { openPopup } from "./popup";
import { sendPrompt } from "./prompt";
import { changeOption, optionOf, toggleSettings } from "./settings-panel";
import { setupCard } from "./setup";
import { active } from "./state";
import { SlashCommand, Tab } from "./types";
import { checkUpdate } from "./update";
import { showUsage } from "./usage";
import { saveChat } from "./export";

// --- Slash commands ---
// Agent Nook handles these itself, so they work the same for Claude and Codex.
// Anything else starting with a slash goes to the agent (e.g. /compact or a plugin skill).

export const LOCAL_COMMANDS: SlashCommand[] = [
  { name: "usage", description: t("Usage: chat context and subscription limits") },
  { name: "model", description: t("Pick the model, effort and permissions (or directly: /model sonnet)") },
  { name: "new", description: t("Start a new chat in this project (Ctrl+N)") },
  { name: "save", description: t("Save this chat as a file (Ctrl+Shift+S)") },
  { name: "delete", description: t("Delete this chat – asks first (Ctrl+D)") },
  { name: "update", description: t("Check whether a newer version of Agent Nook is out") },
  { name: "setup", description: t("Check and install what Agent Nook needs") },
];

/** Tries to handle the command inside Agent Nook. Returns false if the agent should get it. */
export function runLocalCommand(tab: Tab, text: string): boolean {
  const [command, ...rest] = text.slice(1).split(/\s+/);
  const arg = rest.join(" ").toLowerCase();
  switch (command.toLowerCase()) {
    case "update":
      void checkUpdate(tab);
      return true;
    case "delete":
      askDeleteChat(tab);
      return true;
    case "save":
      void saveChat(tab);
      return true;
    case "setup":
      openPopup(t("Setup")).append(setupCard());
      return true;
    case "usage":
      void showUsage(tab);
      return true;
    case "new":
    case "clear":
      void newChat(tab);
      return true;
    case "model": {
      const model = optionOf(tab, "model");
      const wanted = arg && model?.options.find((o) => o.value.toLowerCase() === arg || o.name.toLowerCase().includes(arg));
      if (model && wanted) {
        void changeOption(tab, model, wanted.value).then(() => addMessage(tab, "note", t("Model: {0}", wanted.name)));
      } else {
        if (arg) addMessage(tab, "note", t("Couldn't find the model “{0}” – pick one from the list.", arg));
        toggleSettings(true);
      }
      return true;
    }
    default:
      return false;
  }
}

/** The command menu above the input box – shown when the message starts with a slash. */
export let slashIndex = 0;

export function slashMatches(): SlashCommand[] {
  return active ? filterCommands(input.value, LOCAL_COMMANDS, active.commands) : [];
}

export function renderSlash() {
  const matches = slashMatches();
  slashEl.hidden = matches.length === 0;
  slashEl.replaceChildren();
  slashIndex = Math.min(slashIndex, Math.max(0, matches.length - 1));
  matches.forEach((command, i) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "choice";
    item.toggleAttribute("data-on", i === slashIndex);
    const name = document.createElement("span");
    name.textContent = `/${command.name}`;
    const detail = document.createElement("small");
    detail.textContent = command.description ?? "";
    item.append(name, detail);
    // mousedown, not click: the input box keeps its cursor
    item.addEventListener("mousedown", (event) => {
      event.preventDefault();
      pickSlash(command);
    });
    slashEl.append(item);
  });
}

/** A picked command: our own runs right away, the agent's is filled into the box (it may want more text). */
export function pickSlash(command: SlashCommand) {
  const isLocal = LOCAL_COMMANDS.some((c) => c.name === command.name);
  input.value = isLocal ? `/${command.name}` : `/${command.name} `;
  autoGrow();
  renderSlash();
  if (isLocal) void sendPrompt();
  else input.focus();
}

input.addEventListener("input", () => {
  autoGrow();
  slashIndex = 0;
  renderSlash();
});
input.addEventListener("blur", () => (slashEl.hidden = true));
input.addEventListener("keydown", (event) => {
  // While the command menu is open, the arrows move through it and Enter/Tab confirms.
  const matches = slashEl.hidden ? [] : slashMatches();
  if (matches.length) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      slashIndex = (slashIndex + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
      return renderSlash();
    }
    const exact = matches[slashIndex].name === input.value.slice(1);
    if (event.key === "Tab" || (event.key === "Enter" && !exact)) {
      event.preventDefault();
      return pickSlash(matches[slashIndex]);
    }
    if (event.key === "Escape") {
      event.stopPropagation();
      return void (slashEl.hidden = true);
    }
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void sendPrompt(); // queues the message if the agent is still working
  }
});
