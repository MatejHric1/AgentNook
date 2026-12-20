// Persistent settings: tabs, theme, text size, room position…
//
// The live values are in `localStorage` (read instantly and shared by both windows).
// Every change is also written to a file through Rust (settings.json). At startup,
// whatever is missing in `localStorage` is filled in from the file – e.g. after a reinstall.

import { invoke } from "@tauri-apps/api/core";
import { mergeSettings } from "./format";

const PREFIX = "agentnook.";
let timer = 0;

/** Everything Agent Nook remembers, as a plain dictionary. */
function snapshot(): Record<string, string> {
  const data: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(PREFIX)) data[key] = localStorage.getItem(key) ?? "";
  }
  return data;
}

/** The write to the file is delayed a little, so a burst of changes doesn't write every time. */
function scheduleSave() {
  clearTimeout(timer);
  timer = window.setTimeout(() => void invoke("save_settings", { data: snapshot() }).catch(() => {}), 400);
}

/** Remembers a value – in the window and in the file. */
export function remember(key: string, value: string) {
  localStorage.setItem(key, value);
  scheduleSave();
}

/**
 * Fills in from the saved file whatever is missing in the window's storage.
 * Returns true if anything was added – then the page is worth reloading,
 * because some settings are read right at startup.
 */
export async function restoreSettings(): Promise<boolean> {
  try {
    const file = await invoke<Record<string, string>>("load_settings");
    const local = snapshot();
    const added = mergeSettings(local, file, PREFIX);
    for (const [key, value] of Object.entries(added)) localStorage.setItem(key, value);
    // If the file doesn't exist yet (first run after this change), create it from what we have.
    if (Object.keys(file).length === 0 && Object.keys(local).length > 0) scheduleSave();
    return Object.keys(added).length > 0;
  } catch {
    return false; // without the file we carry on with the window's storage only
  }
}
