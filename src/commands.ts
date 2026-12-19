// Príkazy s lomkou a ich ponuka nad poľom na písanie.

import { autoGrow } from "./chrome";
import { input, slashEl } from "./dom";
import { filterCommands } from "./format";
import { askDeleteChat, newChat } from "./history";
import { addMessage, append } from "./messages";
import { sendPrompt } from "./prompt";
import { changeOption, optionOf, toggleSettings } from "./settings-panel";
import { setupCard } from "./setup";
import { active } from "./state";
import { SlashCommand, Tab } from "./types";
import { checkUpdate } from "./update";
import { showUsage } from "./usage";

// --- Príkazy s lomkou ---
// Tieto tri vybavuje AgentBar sám, preto fungujú rovnako pre Claude aj Codex.
// Všetko ostatné, čo sa začína lomkou, ide agentovi (napr. /compact alebo skill z pluginu).

export const LOCAL_COMMANDS: SlashCommand[] = [
  { name: "usage", description: "Spotreba: kontext rozhovoru a limity predplatného" },
  { name: "model", description: "Vybrať model, úsilie a povolenia (alebo rovno: /model sonnet)" },
  { name: "new", description: "Začať nový rozhovor v tomto projekte (Ctrl+N)" },
  { name: "delete", description: "Zmazať tento rozhovor – najprv sa opýta (Ctrl+D)" },
  { name: "update", description: "Pozrieť, či nevyšla novšia verzia AgentBaru" },
  { name: "setup", description: "Skontrolovať a doinštalovať, čo AgentBar potrebuje" },
];

/** Skúsi príkaz vybaviť v AgentBare. Vráti false, ak ho má dostať agent. */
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
    case "setup":
      append(tab, setupCard());
      tab.pane.scrollTop = tab.pane.scrollHeight;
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
        void changeOption(tab, model, wanted.value).then(() => addMessage(tab, "note", `Model: ${wanted.name}`));
      } else {
        if (arg) addMessage(tab, "note", `Model „${arg}“ som v ponuke nenašiel – vyber si zo zoznamu.`);
        toggleSettings(true);
      }
      return true;
    }
    default:
      return false;
  }
}

/** Ponuka príkazov nad poľom na písanie – ukáže sa, keď správa začína lomkou. */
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
    // mousedown, nie click: pole na písanie pri tom nestratí kurzor
    item.addEventListener("mousedown", (event) => {
      event.preventDefault();
      pickSlash(command);
    });
    slashEl.append(item);
  });
}

/** Vybraný príkaz: vlastný sa hneď vykoná, agentov sa doplní do poľa (môže chcieť ešte text). */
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
  // Kým je otvorená ponuka príkazov, šípky v nej vyberajú a Enter/Tab potvrdí.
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
    if (!active?.busy) void sendPrompt();
  }
});
