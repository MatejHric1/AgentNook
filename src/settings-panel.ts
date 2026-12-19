// Panel pod poľom na písanie: dodávateľ, model, úsilie, povolenia.

import { invoke } from "@tauri-apps/api/core";
import { settingsBtn, settingsPanel } from "./dom";
import { showError } from "./messages";
import { active } from "./state";
import { rememberChat, startTab } from "./tabs";
import { ConfigOption, Modes, PROVIDERS, Provider, Tab } from "./types";

// --- Panel nastavení rozhovoru ---
// Pod poľom na písanie je jedno tlačidlo s názvom modelu. Otvorí panel, kde sa dá vybrať
// dodávateľ, model, úsilie (posuvník) a režim povolení. Ponuku modelov a úrovní posiela agent.

export const optionOf = (tab: Tab, category: string) => tab.options.find((o) => o.category === category);
export const currentName = (option?: ConfigOption) =>
  option?.options.find((o) => o.value === option.currentValue)?.name ?? "";

/** Nadpis oddielu v paneli. */
export function section(title: string): HTMLElement {
  const box = document.createElement("section");
  const heading = document.createElement("h4");
  heading.textContent = title;
  box.append(heading);
  settingsPanel.append(box);
  return box;
}

/** Tlačidlo-voľba; `on` = práve vybraná. */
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

/** Pošle agentovi zmenu nastavenia a prekreslí panel podľa toho, čo vráti. */
export async function changeOption(tab: Tab, option: ConfigOption, value: string) {
  try {
    const result = await invoke<{ configOptions?: ConfigOption[] }>("set_option", {
      tab: tab.id,
      configId: option.id,
      value,
    });
    // Zmena modelu môže zmeniť aj ponuku úsilia, preto si berieme celý nový zoznam.
    if (result.configOptions) tab.options = result.configOptions;
    else option.currentValue = value;
  } catch (error) {
    showError(tab, error);
  }
  if (tab === active) renderOptions();
}

export function setProvider(tab: Tab, provider: Provider) {
  if (tab.provider === provider) return;
  // Iný dodávateľ = iný agent, takže rozhovor v karte začína odznova.
  tab.provider = provider;
  rememberChat(tab, null); // starý rozhovor patril inému agentovi
  void startTab(tab);
}

/** Prekreslí tlačidlo s modelom a (ak je otvorený) panel nastavení pre aktívnu kartu. */
export function renderOptions() {
  const tab = active;
  const model = tab && optionOf(tab, "model");
  const effort = tab && optionOf(tab, "thought_level");

  // Tlačidlo: „Fable 5.2 · High“, alebo aspoň meno dodávateľa, kým sa agent nepripojil.
  const parts = [currentName(model ?? undefined), effort?.currentValue !== "default" ? currentName(effort ?? undefined) : ""];
  settingsBtn.textContent = parts.filter(Boolean).join(" · ") || (tab ? PROVIDERS[tab.provider] : "Model");
  settingsBtn.disabled = !tab || tab.busy;

  settingsPanel.replaceChildren();
  if (!tab || settingsPanel.hidden) return;

  const providers = section("Kto pracuje");
  providers.classList.add("row");
  for (const [id, name] of Object.entries(PROVIDERS) as [Provider, string][]) {
    choice(providers, name, "", tab.provider === id, () => setProvider(tab, id));
  }
  if (!tab.sessionId) return;

  if (model) {
    const list = section("Model");
    list.classList.add("list");
    for (const o of model.options) {
      choice(list, o.name, o.description ?? "", o.value === model.currentValue, () => void changeOption(tab, model, o.value));
    }
  }

  if (effort && effort.options.length > 1) {
    const box = section("Úsilie");
    const label = document.createElement("output");
    label.textContent = currentName(effort);
    box.querySelector("h4")!.append(label);

    // Posuvník má toľko zarážok, koľko úrovní agent ponúka.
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
    ends.innerHTML = "<span>rýchlejšie</span><span>dôkladnejšie</span>";
    box.append(slider, ends);
  }

  if (tab.modes) {
    const modes = tab.modes;
    const list = section("Povolenia");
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

/** Zapamätá si, čo relácia ponúka (modely, režimy), a prekreslí výbery. */
export function applySession(tab: Tab, session: { modes?: Modes | null; configOptions?: ConfigOption[] | null }) {
  if (session.configOptions) tab.options = session.configOptions;
  if (session.modes) tab.modes = session.modes;
  if (tab === active) renderOptions();
}
