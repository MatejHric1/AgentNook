// Translations. English is the source language: code calls t("English text") and a
// dictionary (src/locales/<lang>.ts) maps that text to another language. A missing entry
// falls back to English, so a new language can be added one sentence at a time.
//
// This module must stay free of Tauri imports so pure helpers (format.ts) and tests can use it.

import { sk } from "./locales/sk";

export type Lang = "en" | "sk";

/** Languages offered in the menu, by their own name. */
export const LANGS: Record<Lang, string> = { en: "English", sk: "Slovenčina" };
export const LANG_KEY = "agentnook.lang";

const DICTIONARIES: Record<Lang, Record<string, string>> = { en: {}, sk };

/** Picks the language: the saved choice wins, otherwise the system language, otherwise English. */
export function detectLang(saved: string | null | undefined, system: string | undefined): Lang {
  if (saved && saved in LANGS) return saved as Lang;
  const code = (system ?? "").toLowerCase().slice(0, 2);
  // Czech speakers read Slovak far more comfortably than English.
  return code === "sk" || code === "cs" ? "sk" : "en";
}

/** Looks `text` up in `dict` and fills in {0}, {1}, … with `args`. */
export function translate(dict: Record<string, string>, text: string, args: (string | number)[] = []): string {
  const found = dict[text] ?? text;
  return args.length ? found.replace(/\{(\d+)\}/g, (whole, n) => String(args[Number(n)] ?? whole)) : found;
}

// Outside a browser window (tests run in Node) there is no saved choice and the machine's
// language must not leak in, so the language is always English there.
const storage = typeof localStorage === "undefined" ? null : localStorage;
export const lang: Lang = storage ? detectLang(storage.getItem(LANG_KEY), navigator.language) : "en";

/** Texts that had no translation in the current language (handy when checking a dictionary). */
export const missing = new Set<string>();

/** Translates an English text into the current language. Placeholders: t("{0} of {1}", a, b). */
export function t(text: string, ...args: (string | number)[]): string {
  const dict = DICTIONARIES[lang];
  if (lang !== "en" && !(text in dict)) missing.add(text);
  return translate(dict, text, args);
}

/**
 * Translates static HTML. Mark an element with `data-i18n` to translate its text, and list
 * attributes to translate in `data-i18n-attrs="title aria-label placeholder"`.
 */
export function applyDom(root: ParentNode = document) {
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n]")) {
    el.textContent = t(el.textContent?.trim() ?? "");
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-attrs]")) {
    for (const name of (el.dataset.i18nAttrs ?? "").split(/\s+/).filter(Boolean)) {
      const value = el.getAttribute(name);
      if (value) el.setAttribute(name, t(value));
    }
  }
}
