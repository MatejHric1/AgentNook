// The app window – entry point. Rust (src-tauri) runs the agents and relays messages;
// the modules in this folder render them and send back what the user types.
// This file only wires everything together and restores the tabs from last time.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { renderChrome } from "./chrome";
import { addBtn, composer, helpBtn, historyBtn, input, menuEl, panesEl, settingsBtn, settingsPanel, themeBtn } from "./dom";
import { openHistory } from "./history";
import { initLang } from "./lang";
import { closeMenu } from "./menu";
import { sendPrompt, stopPrompt } from "./prompt";
import { toggleSettings } from "./settings-panel";
import { loadSetup, setupReady } from "./setup";
import { ACTIVE_KEY, TABS_KEY, active, tabs } from "./state";
import { restoreSettings } from "./store";
import { activate, addTab, createTab, newProject, openProjects, recentProjects, renderEmpty } from "./tabs";
import { PROVIDERS, Provider, Tab } from "./types";
import { listen } from "@tauri-apps/api/event";
import { resendToRoom } from "./mascot";
import "./events";
import "./commands";
import "./window";
import "./update";
import "./help";
import "./themes";
import { restoreFilesView } from "./files";
import "./finder";
import "./drop";
import "./terminal";
import "./links";
import "./mention";
import "./web";
import "./git";
import "./inline";
import "./debug";
import "./nuget";
import { fixWithAgent } from "./problems";
import type { Trouble } from "./format";

// Translate the static HTML and label the tray menu before anything else is rendered.
initLang(true);

// --- Wiring ---

// The room reloads when its size or theme changes; tell it again whether an agent is working.
void listen("pet-ready", resendToRoom);

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  // While the agent works the button stops it – unless something is typed; then it queues that.
  if (active?.busy && !input.value.trim() && !active.pictures.length) stopPrompt();
  else void sendPrompt();
});
input.addEventListener("input", renderChrome); // the button switches between stop and send

addBtn.addEventListener("click", () => (recentProjects().length ? openProjects() : void addTab()));
// Shortcuts: Ctrl+O picks a folder for a new project, Ctrl+T shows recent projects.
window.addEventListener("keydown", (event) => {
  if (!event.ctrlKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (event.shiftKey) {
    // Ctrl+Shift+N: a new project in a new folder.
    if (key !== "n") return;
    event.preventDefault();
    return void newProject();
  }
  if (key !== "o" && key !== "t") return;
  event.preventDefault(); // otherwise Ctrl+O would open a file in the browser
  if (key === "o" || !recentProjects().length) void addTab();
  else openProjects();
});
historyBtn.addEventListener("click", () => void openHistory());
// A click outside the menu closes it.
document.addEventListener("mousedown", (event) => {
  const target = event.target as Node;
  const onButton = historyBtn.contains(target) || addBtn.contains(target) || themeBtn.contains(target) || helpBtn.contains(target);
  if (!menuEl.hidden && !menuEl.contains(target) && !onButton) closeMenu();
});

settingsBtn.addEventListener("click", () => toggleSettings());
// A click outside the settings panel closes it.
document.addEventListener("mousedown", (event) => {
  const target = event.target as Node;
  if (!settingsPanel.hidden && !settingsPanel.contains(target) && !settingsBtn.contains(target)) {
    toggleSettings(false);
  }
});

// Links in replies would otherwise open the page right in this window.
panesEl.addEventListener("click", (event) => {
  if ((event.target as HTMLElement).closest("a")) event.preventDefault();
});

// Restore the tabs from last time. The agent starts only in the active one; the others start on click.
type SavedTab = { id: string; cwd: string; provider: Provider; resume?: string | null; prefs?: Tab["prefs"]; review?: { base: string | null; accepted: Record<string, string> } };
let saved: SavedTab[] = [];
try {
  saved = JSON.parse(localStorage.getItem(TABS_KEY) ?? "[]") as SavedTab[];
} catch {
  // Corrupted entry – start without tabs so the window at least comes up.
}
for (const { id, cwd, provider, resume, prefs, review } of saved) {
  const tab = createTab(id, cwd, provider in PROVIDERS ? provider : "claude");
  tab.resume = resume ?? null;
  if (prefs?.options) tab.prefs = prefs;
  if (review?.base) tab.review = { base: review.base, accepted: review.accepted ?? {}, changes: [] };
}
// First check that everything needed is installed. If not, the setup guide is shown instead of tabs.
void (async () => {
  // After a reinstall the window's storage may be empty – fill it from the file and reload,
  // because tabs, theme and font size are read right at startup.
  if (await restoreSettings()) return location.reload();
  await loadSetup();
  if (setupReady()) {
    activate(tabs.find((t) => t.id === localStorage.getItem(ACTIVE_KEY)) ?? tabs[0] ?? null);
    window.addEventListener("nook-fix", (event) => fixWithAgent((event as CustomEvent<Trouble[]>).detail));
    restoreFilesView(); // the Files view and its open files, as they were left
    // Tidying up, well after the start: snapshot stores nobody has used for weeks are removed.
    window.setTimeout(() => void invoke("checkpoint_tidy", { keep: tabs.map((tab) => tab.cwd) }).catch(() => {}), 30000);
    return;
  }
  renderEmpty();
  activate(null);
  // The window is otherwise hidden; on first run we show it so it is clear what to do.
  if (!(await getCurrentWindow().isVisible())) void invoke("toggle_main");
})();

