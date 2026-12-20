// Language switching: the part of i18n that needs Tauri (saving the choice, the tray menu,
// telling the other window). Kept apart from i18n.ts so that one stays pure.

import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { LANG_KEY, Lang, applyDom, lang, t } from "./i18n";
import { remember } from "./store";

/** Saves the language and reloads both windows; texts are translated once, at load. */
export function setLang(next: Lang) {
  if (next === lang) return;
  remember(LANG_KEY, next);
  void emit("lang-changed").then(() => location.reload());
}

/**
 * Call once per window at startup. Translates the static HTML and reloads the window when
 * the language changes elsewhere. The main window (`tray = true`) also labels the tray menu,
 * so the Rust side needs no dictionary of its own.
 */
export function initLang(tray: boolean) {
  document.documentElement.lang = lang;
  applyDom();
  void listen("lang-changed", () => location.reload());
  if (!tray) return;
  void invoke("set_tray_labels", {
    toggle: t("Show / hide"),
    home: t("Bring the room back to the taskbar"),
    autostart: t("Start with Windows"),
    quit: t("Quit Agent Nook"),
  });
}
