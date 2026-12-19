// Okno aplikácie – vstupný bod. Rust (src-tauri) spúšťa agentov a prenáša správy;
// moduly v tomto priečinku ich vykresľujú a posielajú späť, čo napíše používateľ.
// Tu sa len všetko zapojí dokopy a obnovia sa karty z minula.

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { addBtn, composer, helpBtn, historyBtn, menuEl, panesEl, settingsBtn, settingsPanel, themeBtn } from "./dom";
import { openHistory } from "./history";
import { closeMenu } from "./menu";
import { sendPrompt, stopPrompt } from "./prompt";
import { toggleSettings } from "./settings-panel";
import { loadSetup, setupReady } from "./setup";
import { ACTIVE_KEY, TABS_KEY, active, tabs } from "./state";
import { restoreSettings } from "./store";
import { activate, addTab, createTab, openProjects, recentProjects, renderEmpty } from "./tabs";
import { PROVIDERS, Provider } from "./types";
import "./events";
import "./commands";
import "./window";
import "./update";
import "./help";
import "./themes";

// --- Zapojenie ---

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  if (active?.busy) stopPrompt();
  else void sendPrompt();
});

addBtn.addEventListener("click", () => (recentProjects().length ? openProjects() : void addTab()));
// Skratky: Ctrl+O vyberie priečinok nového projektu, Ctrl+T ukáže nedávne projekty.
window.addEventListener("keydown", (event) => {
  if (!event.ctrlKey || event.altKey || event.shiftKey) return;
  const key = event.key.toLowerCase();
  if (key !== "o" && key !== "t") return;
  event.preventDefault(); // inak by Ctrl+O otvorilo súbor v prehliadači
  if (key === "o" || !recentProjects().length) void addTab();
  else openProjects();
});
historyBtn.addEventListener("click", () => void openHistory());
// Klik mimo ponuky ju zavrie.
document.addEventListener("mousedown", (event) => {
  const target = event.target as Node;
  const onButton = historyBtn.contains(target) || addBtn.contains(target) || themeBtn.contains(target) || helpBtn.contains(target);
  if (!menuEl.hidden && !menuEl.contains(target) && !onButton) closeMenu();
});

settingsBtn.addEventListener("click", () => toggleSettings());
// Klik mimo panela nastavení ho zavrie.
document.addEventListener("mousedown", (event) => {
  const target = event.target as Node;
  if (!settingsPanel.hidden && !settingsPanel.contains(target) && !settingsBtn.contains(target)) {
    toggleSettings(false);
  }
});

// Odkazy v odpovediach by inak otvorili stránku priamo v tomto okne.
panesEl.addEventListener("click", (event) => {
  if ((event.target as HTMLElement).closest("a")) event.preventDefault();
});

// Obnovíme karty z minula. Agent sa spustí len v tej aktívnej, v ostatných až po kliknutí.
type SavedTab = { id: string; cwd: string; provider: Provider; resume?: string | null };
let saved: SavedTab[] = [];
try {
  saved = JSON.parse(localStorage.getItem(TABS_KEY) ?? "[]") as SavedTab[];
} catch {
  // Poškodený zápis – začneme bez kariet, nech okno aspoň nabehne.
}
for (const { id, cwd, provider, resume } of saved) {
  createTab(id, cwd, provider in PROVIDERS ? provider : "claude").resume = resume ?? null;
}
// Najprv zistíme, či je nainštalované všetko potrebné. Ak nie, namiesto kariet sa ukáže sprievodca.
void (async () => {
  // Po preinštalovaní môže byť pamäť okna prázdna – doplníme ju zo súboru a načítame sa znova,
  // lebo karty, motív aj veľkosť písma sa čítajú hneď pri štarte.
  if (await restoreSettings()) return location.reload();
  await loadSetup();
  if (setupReady()) {
    activate(tabs.find((t) => t.id === localStorage.getItem(ACTIVE_KEY)) ?? tabs[0] ?? null);
    return;
  }
  renderEmpty();
  activate(null);
  // Okno je inak schované; pri prvom spustení ho ukážeme, nech je jasné, čo robiť.
  if (!(await getCurrentWindow().isVisible())) void invoke("toggle_main");
})();
