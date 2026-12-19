// Okno ako celok: veľkosť písma a plynulé otváranie a zatváranie.

import { invoke } from "@tauri-apps/api/core";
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

// --- Veľkosť okna: ťahaním za okraj karty, alebo naplno tlačidlom ▢ / F11 / dvojklikom na lištu ---
// Veľkosť (nie tú roztiahnutú naplno) si pamätáme a po štarte ju Rust vráti.

export const SIZE_KEY = "agentbar.window.size";
const win = getCurrentWindow();
type Grip = "North" | "West" | "East" | "NorthWest" | "NorthEast";

for (const grip of document.querySelectorAll<HTMLElement>(".grip")) {
  grip.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    void win.startResizeDragging(grip.dataset.grip as Grip);
  });
}

export function toggleMax() {
  void win.toggleMaximize();
}
document.querySelector("#max")!.addEventListener("click", toggleMax);
window.addEventListener("keydown", (event) => {
  if (event.key !== "F11") return;
  event.preventDefault();
  toggleMax();
});

let sizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(sizeTimer);
  sizeTimer = window.setTimeout(async () => {
    const max = await win.isMaximized();
    document.documentElement.toggleAttribute("data-max", max);
    if (!max) remember(SIZE_KEY, `${window.innerWidth}x${window.innerHeight}`);
  }, 200);
});

const [savedW, savedH] = (localStorage.getItem(SIZE_KEY) ?? "").split("x").map(Number);
if (savedW && savedH) void invoke("resize_main", { width: savedW, height: savedH });
void win.isMaximized().then((max) => document.documentElement.toggleAttribute("data-max", max));

// --- Pripináčik: pripnuté okno ostáva tam, kam ho používateľ potiahol (a pamätá si to) ---
// Odopnuté okno vyrastá z izby a chodí s ňou.

export const PIN_KEY = "agentbar.window.pin";
export const POS_KEY = "agentbar.window.pos";
const pinBtn = document.querySelector<HTMLButtonElement>("#pin")!;
let pinned = localStorage.getItem(PIN_KEY) === "1";

function applyPin(restore: boolean) {
  pinBtn.setAttribute("aria-pressed", String(pinned));
  const [x, y] = (localStorage.getItem(POS_KEY) ?? "").split(",").map(Number);
  const known = restore && Number.isFinite(x) && Number.isFinite(y);
  void invoke("pin_main", { pinned, x: known ? x : null, y: known ? y : null });
}

pinBtn.addEventListener("click", async () => {
  pinned = !pinned;
  remember(PIN_KEY, pinned ? "1" : "0");
  if (pinned) {
    const pos = await win.outerPosition();
    remember(POS_KEY, `${pos.x},${pos.y}`);
  }
  applyPin(false);
});

void win.onMoved(async ({ payload }) => {
  if (!pinned || (await win.isMaximized())) return;
  remember(POS_KEY, `${payload.x},${payload.y}`);
});
applyPin(true);

// --- Krížik: ukončí celý AgentBar. Prvý klik sa len opýta, druhý (do 3 s) naozaj ukončí. ---

const quitBtn = document.querySelector<HTMLButtonElement>("#quit")!;
let quitTimer = 0;
quitBtn.addEventListener("click", () => {
  if (quitBtn.classList.contains("asking")) return void invoke("quit_app");
  quitBtn.classList.add("asking");
  quitBtn.textContent = "Ukončiť?";
  clearTimeout(quitTimer);
  quitTimer = window.setTimeout(() => {
    quitBtn.classList.remove("asking");
    quitBtn.textContent = "✕";
  }, 3000);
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
  closing = window.setTimeout(() => void win.hide(), CLOSE_MS);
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
