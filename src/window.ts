// Okno ako celok: veľkosť písma a plynulé otváranie a zatváranie.

import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { appEl, input, menuEl, settingsPanel } from "./dom";
import { closeMenu } from "./menu";
import { toggleSettings } from "./settings-panel";
import { remember } from "./store";
import { active } from "./state";
import { clearUnread } from "./tabs";

// --- Veľkosť písma: tlačidlá A− / A+ hore, alebo Ctrl a plus/mínus ---

export const ZOOM_KEY = "agentbar.zoom";
export let zoom = Number(localStorage.getItem(ZOOM_KEY)) || 1;

export function setZoom(value: number) {
  zoom = Math.min(1.6, Math.max(0.8, Math.round(value * 10) / 10));
  appEl.style.zoom = String(zoom);
  remember(ZOOM_KEY, String(zoom));
}

document.querySelector("#smaller")!.addEventListener("click", () => setZoom(zoom - 0.1));
document.querySelector("#bigger")!.addEventListener("click", () => setZoom(zoom + 0.1));
window.addEventListener("keydown", (event) => {
  if (!event.ctrlKey) return;
  if (event.key === "+" || event.key === "=") setZoom(zoom + 0.1);
  else if (event.key === "-") setZoom(zoom - 0.1);
  else if (event.key === "0") setZoom(1);
  else return;
  event.preventDefault();
});

// --- Plynulé otváranie a zatváranie ---
// Okno je priehľadné a jeho obsah (#app) má dva stavy: zatvorený (neviditeľný, kúsok nižšie)
// a otvorený (trieda „open“). Prechod medzi nimi robí CSS. Pri zatváraní najprv dobehne
// animácia a až potom sa okno naozaj schová – preto sa pri ďalšom otvorení nič neblysne.

export const CLOSE_MS = 180; // sedí s dĺžkou prechodu v styles.css
export let closing = 0;

export function onFocus() {
  if (!input.disabled) input.focus();
  if (active) clearUnread(active);
}

export function openApp() {
  clearTimeout(closing);
  requestAnimationFrame(() => appEl.classList.add("open"));
  onFocus();
}

export function closeApp() {
  appEl.classList.remove("open");
  clearTimeout(closing);
  closing = window.setTimeout(() => void getCurrentWindow().hide(), CLOSE_MS);
}

void listen("main-shown", openApp); // Rust okno práve ukázal
void listen("main-hide-request", closeApp); // Rust žiada schovať (klik na izbu, skratka)
// Ak sa stránka načíta, keď je okno už vidno (napr. po úprave kódu), rovno ju otvoríme.
void getCurrentWindow()
  .isVisible()
  .then((visible) => visible && openApp());

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!menuEl.hidden) closeMenu();
  else if (!settingsPanel.hidden) toggleSettings(false);
  else closeApp();
});
setZoom(zoom);
window.addEventListener("focus", onFocus);
document.querySelector("#hide")!.addEventListener("click", closeApp);
