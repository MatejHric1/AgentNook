// The window as a whole: text size, window size, pinning, and smooth opening and closing.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { appEl, input, menuEl, settingsPanel } from "./dom";
import { t } from "./i18n";
import { closeMenu } from "./menu";
import { closePopup } from "./popup";
import { toggleSettings } from "./settings-panel";
import { remember } from "./store";
import { active } from "./state";
import { clearUnread } from "./tabs";
import { catchUp } from "./messages";
import { unsaved } from "./unsaved";

// --- Text size: the A− / A+ buttons at the top, or Ctrl with plus/minus ---

export const ZOOM_KEY = "agentnook.zoom";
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

// --- Window size: drag the edge of the card, or maximize with the ▢ button / F11 / a double-click on the title bar ---
// The size (not the maximized one) is remembered and Rust restores it at startup.

export const SIZE_KEY = "agentnook.window.size";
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

// --- Above other programs or not ---
// Off (the default): an ordinary window, a program you click comes in front of it; the room
// on the taskbar or the shortcut brings it back. On: it floats above everything while small.
export const TOP_KEY = "agentnook.window.top";
export const isOnTop = () => localStorage.getItem(TOP_KEY) === "1";
export function setOnTop(on: boolean) {
  remember(TOP_KEY, on ? "1" : "0");
  void invoke("set_on_top", { on });
}
void invoke("set_on_top", { on: isOnTop() });

// --- The pin: a pinned window stays where the user dragged it (and remembers the spot) ---
// An unpinned window grows out of the room and moves with it.

export const PIN_KEY = "agentnook.window.pin";
export const POS_KEY = "agentnook.window.pos";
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

// --- The ✕ button quits all of Agent Nook. The first click only asks, the second (within 3 s) really quits. ---

const quitBtn = document.querySelector<HTMLButtonElement>("#quit")!;
let quitTimer = 0;
quitBtn.addEventListener("click", () => {
  if (quitBtn.classList.contains("asking")) return void invoke("quit_app");
  quitBtn.classList.add("asking");
  quitBtn.textContent = unsaved() ? t("Unsaved files – quit?") : t("Quit?");
  clearTimeout(quitTimer);
  quitTimer = window.setTimeout(() => {
    quitBtn.classList.remove("asking");
    quitBtn.textContent = "✕";
  }, 3000);
});

// --- Smooth opening and closing ---
// The window is transparent and its content (#app) has two states: closed (invisible, slightly lower)
// and open (the "open" class). CSS handles the transition between them. When closing, the animation
// finishes first and only then is the window really hidden – so nothing flashes on the next open.

export const CLOSE_MS = 180; // matches the transition length in styles.css
export let closing = 0;

export function onFocus() {
  if (!input.disabled) input.focus();
  if (active) clearUnread(active);
}

export function openApp() {
  clearTimeout(closing);
  requestAnimationFrame(() => appEl.classList.add("open"));
  onFocus();
  // Opened while the agent is at work: straight to what it is writing now.
  if (active) catchUp(active);
}

export function closeApp() {
  appEl.classList.remove("open");
  clearTimeout(closing);
  closing = window.setTimeout(() => void win.hide(), CLOSE_MS);
}

void listen("main-shown", openApp); // Rust has just shown the window
void listen("main-hide-request", closeApp); // Rust asks to hide it (click on the room, shortcut)
// If the page loads while the window is already visible (e.g. after a code edit), open it right away.
void getCurrentWindow()
  .isVisible()
  .then((visible) => visible && openApp());

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (closePopup()) return;
  if (!menuEl.hidden) closeMenu();
  else if (!settingsPanel.hidden) toggleSettings(false);
  else closeApp();
});
setZoom(zoom);
window.addEventListener("focus", onFocus);
document.querySelector("#hide")!.addEventListener("click", closeApp);
