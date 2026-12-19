// Trvalé nastavenia: karty, motív, veľkosť písma, poloha izby…
//
// Živé hodnoty sú v `localStorage` (číta sa hneď a obe okná ho majú spoločný).
// Každá zmena sa navyše zapíše do súboru cez Rust (settings.json). Pri štarte sa
// zo súboru doplní to, čo v `localStorage` chýba – napr. po preinštalovaní.

import { invoke } from "@tauri-apps/api/core";
import { mergeSettings } from "./format";

const PREFIX = "agentbar.";
let timer = 0;

/** Všetko, čo si AgentBar pamätá, ako obyčajný slovník. */
function snapshot(): Record<string, string> {
  const data: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(PREFIX)) data[key] = localStorage.getItem(key) ?? "";
  }
  return data;
}

/** Zápis do súboru chvíľu odložíme, aby sa pri sérii zmien nezapisovalo zakaždým. */
function scheduleSave() {
  clearTimeout(timer);
  timer = window.setTimeout(() => void invoke("save_settings", { data: snapshot() }).catch(() => {}), 400);
}

/** Zapamätá si hodnotu – v okne aj v súbore. */
export function remember(key: string, value: string) {
  localStorage.setItem(key, value);
  scheduleSave();
}

/**
 * Doplní z uloženého súboru to, čo v pamäti okna chýba.
 * Vráti true, ak niečo pribudlo – vtedy sa oplatí stránku načítať znova,
 * lebo časť nastavení sa číta hneď pri štarte.
 */
export async function restoreSettings(): Promise<boolean> {
  try {
    const file = await invoke<Record<string, string>>("load_settings");
    const local = snapshot();
    const added = mergeSettings(local, file, PREFIX);
    for (const [key, value] of Object.entries(added)) localStorage.setItem(key, value);
    // Ak súbor ešte neexistuje (prvé spustenie po tejto zmene), založíme ho z toho, čo máme.
    if (Object.keys(file).length === 0 && Object.keys(local).length > 0) scheduleSave();
    return Object.keys(added).length > 0;
  } catch {
    return false; // bez súboru bežíme ďalej len s pamäťou okna
  }
}
