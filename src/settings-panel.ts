// The panel under the input box: provider, model, effort, permissions.

import { invoke } from "@tauri-apps/api/core";
import { settingsBtn, settingsPanel } from "./dom";
import { t } from "./i18n";
import { showError } from "./messages";
import { active } from "./state";
import { rememberChat, startTab } from "./tabs";
import { ConfigOption, Modes, PROVIDERS, Provider, Tab } from "./types";

// --- Chat settings panel ---
// Under the input box there is one button showing the model name. It opens a panel for picking
// the provider, model, effort (a slider) and permission mode. The agent sends the list of models and levels.

export const optionOf = (tab: Tab, category: string) => tab.options.find((o) => o.category === category);
export const currentName = (option?: ConfigOption) =>
  option?.options.find((o) => o.value === option.currentValue)?.name ?? "";

/** A section heading in the panel. */
export function section(title: string): HTMLElement {
  const box = document.createElement("section");
  const heading = document.createElement("h4");
  heading.textContent = title;
  box.append(heading);
  settingsPanel.append(box);
  return box;
}

/** A choice button; `on` = currently selected. */
export function choice(parent: HTMLElement, label: string, detail: string, on: boolean, action: () => void) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "choice";
  btn.toggleAttribute("data-on", on);
  const name = document.createElement("span");
  name.textContent = label;
  btn.append(name);
  if (detail) {
    const small = document.createElement("small");
    small.textContent = detail;
    btn.append(small);
  }
  btn.addEventListener("click", action);
  parent.append(btn);
}

/** Sends a setting change to the agent and redraws the panel from what it returns. */
export async function changeOption(tab: Tab, option: ConfigOption, value: string) {
  try {
    const result = await invoke<{ configOptions?: ConfigOption[] }>("set_option", {
      tab: tab.id,
      configId: option.id,
      value,
    });
    // Changing the model can change the effort levels too, so we take the whole new list.
    if (result.configOptions) tab.options = result.configOptions;
    else option.currentValue = value;
  } catch (error) {
    showError(tab, error);
  }
  if (tab === active) renderOptions();
}

export function setProvider(tab: Tab, provider: Provider) {
  if (tab.provider === provider) return;
  // A different provider = a different agent, so the chat in the tab starts over.
  tab.provider = provider;
  rememberChat(tab, null); // the old chat belonged to another agent
  void startTab(tab);
}

/** Redraws the model button and (if open) the settings panel for the active tab. */
export function renderOptions() {
  const tab = active;
  const model = tab && optionOf(tab, "model");
  const effort = tab && optionOf(tab, "thought_level");

  // The button: "Fable 5.2 · High", or at least the provider name until the agent connects.
  const parts = [currentName(model ?? undefined), effort?.currentValue !== "default" ? currentName(effort ?? undefined) : ""];
  settingsBtn.textContent = parts.filter(Boolean).join(" · ") || (tab ? PROVIDERS[tab.provider] : t("Model"));
  settingsBtn.disabled = !tab || tab.busy;

  settingsPanel.replaceChildren();
  if (!tab || settingsPanel.hidden) return;

  const providers = section(t("Who's working"));
  providers.classList.add("row");
  for (const [id, name] of Object.entries(PROVIDERS) as [Provider, string][]) {
    choice(providers, name, "", tab.provider === id, () => setProvider(tab, id));
  }
  if (!tab.sessionId) return;

  if (model) {
    const list = section(t("Model"));
    list.classList.add("list");
    for (const o of model.options) {
      choice(list, o.name, o.description ?? "", o.value === model.currentValue, () => void changeOption(tab, model, o.value));
    }
  }

  if (effort && effort.options.length > 1) {
    const box = section(t("Effort"));
    const label = document.createElement("output");
    label.textContent = currentName(effort);
    box.querySelector("h4")!.append(label);

    // The slider has as many stops as the agent offers levels.
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = String(effort.options.length - 1);
    slider.step = "1";
    slider.value = String(Math.max(0, effort.options.findIndex((o) => o.value === effort.currentValue)));
    const paint = () => slider.style.setProperty("--fill", `${(Number(slider.value) / Number(slider.max)) * 100}%`);
    paint();
    slider.addEventListener("input", () => {
      paint();
      label.textContent = effort.options[Number(slider.value)].name;
    });
    slider.addEventListener("change", () => void changeOption(tab, effort, effort.options[Number(slider.value)].value));

    const ends = document.createElement("div");
    ends.className = "slider-ends";
    for (const text of [t("faster"), t("more thorough")]) {
      const end = document.createElement("span");
      end.textContent = text;
      ends.append(end);
    }
    box.append(slider, ends);
  }

  if (tab.modes) {
    const modes = tab.modes;
    const list = section(t("Permissions"));
    list.classList.add("list");
    for (const m of modes.availableModes) {
      choice(list, m.name, m.description ?? "", m.id === modes.currentModeId, async () => {
        try {
          await invoke("set_mode", { tab: tab.id, modeId: m.id });
          modes.currentModeId = m.id;
        } catch (error) {
          showError(tab, error);
        }
        if (tab === active) renderOptions();
      });
    }
  }
}

export function toggleSettings(show = settingsPanel.hidden) {
  settingsPanel.hidden = !show;
  renderOptions();
}

/** Remembers what the session offers (models, modes) and redraws the pickers. */
export function applySession(tab: Tab, session: { modes?: Modes | null; configOptions?: ConfigOption[] | null }) {
  if (session.configOptions) tab.options = session.configOptions;
  if (session.modes) tab.modes = session.modes;
  if (tab === active) renderOptions();
}
