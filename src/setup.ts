// Setup guide: what Agent Nook needs and buttons to install it.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t } from "./i18n";

// --- Setup guide ---
// Agent Nook needs Node.js and the agents that run in it. It can install whatever is missing.

export interface SetupStatus {
  /** Node.js version, or null if it isn't installed. */
  node: string | null;
  agents: boolean;
  /** Gemini is optional, so it is reported separately. */
  gemini?: boolean;
}

// Until the status is known, we assume everything is fine.
export let setup: SetupStatus = { node: "?", agents: true };
export const setupReady = () => !!setup.node && setup.agents;
/** The line currently showing installation progress (only one at a time). */
export let setupLog: HTMLElement | null = null;
void listen<string>("setup-log", ({ payload }) => {
  if (setupLog) setupLog.textContent = payload.slice(0, 160);
});

/** A card with the status and buttons. `onReady` is called once everything is installed. */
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
    title.textContent = setupReady() ? t("Everything needed is installed") : t("A few things still need installing");
    const log = document.createElement("small");
    log.className = "setup-log";
    log.textContent = running ? t("Working… this can take a few minutes.") : "";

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
        setup.node ? t("installed ({0})", setup.node) : t("missing – the agents run in it. Windows will ask for permission."),
        !!setup.node,
        setup.node ? t("Reinstall") : t("Install"),
        "install_node",
      ),
      row(
        t("Claude Code and Codex agents"),
        setup.agents ? t("installed") : t("missing – a few hundred MB will be downloaded"),
        setup.agents,
        setup.agents ? t("Download again") : t("Download"),
        "install_agents",
        !!setup.node,
      ),
      row(
        t("Gemini (Google's Antigravity CLI)"),
        setup.gemini ? t("installed") : t("optional – about 300 MB, downloaded from Google"),
        !!setup.gemini,
        t("Download"),
        "install_gemini",
        !setup.gemini,
      ),
      log,
    );
  };
  render();
  return card;
}

/** Asks Rust what is installed. */
export async function loadSetup() {
  try {
    setup = await invoke<SetupStatus>("setup_status");
  } catch {
    // Couldn't get the status – we try to run normally; the error shows up when an agent starts.
  }
}
