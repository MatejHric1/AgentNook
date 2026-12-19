// Sprievodca inštaláciou: čo AgentBar potrebuje a tlačidlá na doinštalovanie.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// --- Sprievodca inštaláciou ---
// AgentBar potrebuje Node.js a v ňom bežiacich agentov. Čo chýba, vie doinštalovať sám.

export interface SetupStatus {
  /** Verzia Node.js, alebo null, ak nie je nainštalovaný. */
  node: string | null;
  agents: boolean;
}

// Kým sa stav nezistí, predpokladáme, že je všetko v poriadku.
export let setup: SetupStatus = { node: "?", agents: true };
export const setupReady = () => !!setup.node && setup.agents;
/** Riadok, kam sa práve vypisuje priebeh inštalácie (len jeden naraz). */
export let setupLog: HTMLElement | null = null;
void listen<string>("setup-log", ({ payload }) => {
  if (setupLog) setupLog.textContent = payload.slice(0, 160);
});

/** Karta so stavom a tlačidlami. `onReady` sa zavolá, keď je všetko nainštalované. */
export function setupCard(onReady?: () => void): HTMLElement {
  const card = document.createElement("div");
  card.className = "card setup";
  let running = false;

  const run = async (command: string, log: HTMLElement) => {
    running = true;
    render();
    setupLog = log;
    let failed = "";
    try {
      await invoke(command);
    } catch (error) {
      failed = String(error);
    }
    setupLog = null;
    running = false;
    setup = await invoke<SetupStatus>("setup_status");
    render();
    if (failed) card.querySelector(".setup-log")!.textContent = failed;
    else if (setupReady()) onReady?.();
  };

  const render = () => {
    const title = document.createElement("div");
    title.className = "card-title";
    title.textContent = setupReady() ? "Všetko potrebné je nainštalované" : "Ešte treba doinštalovať";
    const log = document.createElement("small");
    log.className = "setup-log";
    log.textContent = running ? "Pracujem… môže to trvať pár minút." : "";

    const row = (name: string, state: string, ok: boolean, button: string, command: string, enabled = true) => {
      const line = document.createElement("div");
      line.className = "setup-row";
      line.toggleAttribute("data-ok", ok);
      const text = document.createElement("div");
      const strong = document.createElement("b");
      strong.textContent = name;
      const small = document.createElement("small");
      small.textContent = state;
      text.append(strong, small);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = button;
      if (!ok) btn.className = "primary";
      btn.disabled = running || !enabled;
      btn.addEventListener("click", () => void run(command, log));
      line.append(text, btn);
      return line;
    };

    card.replaceChildren(
      title,
      row(
        "Node.js",
        setup.node ? `nainštalovaný (${setup.node})` : "chýba – v ňom agenti bežia. Windows sa opýta na povolenie.",
        !!setup.node,
        setup.node ? "Nainštalovať znova" : "Nainštalovať",
        "install_node",
      ),
      row(
        "Agenti Claude Code a Codex",
        setup.agents ? "nainštalovaní" : "chýbajú – stiahne sa niekoľko sto MB",
        setup.agents,
        setup.agents ? "Stiahnuť znova" : "Stiahnuť",
        "install_agents",
        !!setup.node,
      ),
      log,
    );
  };
  render();
  return card;
}

/** Zistí od Rustu, čo je nainštalované. */
export async function loadSetup() {
  try {
    setup = await invoke<SetupStatus>("setup_status");
  } catch {
    // Stav sa nepodarilo zistiť – skúsime bežať normálne, chyba sa ukáže pri spustení agenta.
  }
}
