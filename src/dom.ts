// Page elements used by more than one module.

// --- Page elements ---

export const appEl = document.querySelector<HTMLElement>("#app")!;
export const tabsEl = document.querySelector<HTMLElement>("#tabs")!;
export const addBtn = document.querySelector<HTMLButtonElement>("#add")!;
export const panesEl = document.querySelector<HTMLElement>("#panes")!;
export const statusEl = document.querySelector<HTMLElement>("#status")!;
export const statusTextEl = document.querySelector<HTMLElement>("#status-text")!;
export const settingsBtn = document.querySelector<HTMLButtonElement>("#settings")!;
export const settingsPanel = document.querySelector<HTMLElement>("#settings-panel")!;
export const slashEl = document.querySelector<HTMLElement>("#slash")!;
export const usageEl = document.querySelector<HTMLElement>("#usage")!;
export const historyBtn = document.querySelector<HTMLButtonElement>("#history")!;
export const themeBtn = document.querySelector<HTMLButtonElement>("#theme")!;
export const snipBtn = document.querySelector<HTMLButtonElement>("#snip")!;
export const attachBtn = document.querySelector<HTMLButtonElement>("#attach")!;
export const whereEl = document.querySelector<HTMLElement>("#where")!;
export const helpBtn = document.querySelector<HTMLButtonElement>("#help")!;
export const menuEl = document.querySelector<HTMLElement>("#menu")!;
export const composer = document.querySelector<HTMLFormElement>("#composer")!;
export const input = document.querySelector<HTMLTextAreaElement>("#input")!;
export const sendBtn = document.querySelector<HTMLButtonElement>("#send")!;

// The screen for the "no tab" state.
export const emptyEl = document.createElement("main");
emptyEl.className = "messages";
panesEl.append(emptyEl);
