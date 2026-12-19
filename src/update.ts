// Aktualizácie aplikácie.

import { invoke } from "@tauri-apps/api/core";
import { addMessage } from "./messages";
import { Tab } from "./types";

// --- Aktualizácie ---
// Po spustení sa AgentBar pozrie, či na GitHube nevyšla novšia verzia. Ak áno, hore sa ukáže
// tlačidlo; kliknutím sa stiahne, nainštaluje a AgentBar sa spustí znova.

export const updateBtn = document.querySelector<HTMLButtonElement>("#update")!;

/** `tab` = pýta sa používateľ príkazom /update, tak mu odpovieme aj vtedy, keď nič nové nie je. */
export async function checkUpdate(tab?: Tab) {
  try {
    const version = await invoke<string | null>("check_update");
    updateBtn.hidden = !version;
    updateBtn.textContent = `Aktualizovať na ${version}`;
    if (tab) addMessage(tab, "note", version ? `Je tu verzia ${version} – tlačidlo je hore v lište.` : "Máš najnovšiu verziu.");
  } catch (error) {
    // Bez internetu alebo bez vydanej verzie sa nič nedeje; chybu ukážeme len na vyžiadanie.
    if (tab) addMessage(tab, "note", `Aktualizácie sa nepodarilo overiť: ${String(error)}`);
  }
}

updateBtn.addEventListener("click", async () => {
  updateBtn.disabled = true;
  updateBtn.textContent = "Sťahujem aktualizáciu…";
  try {
    await invoke("install_update"); // po úspechu sa AgentBar sám spustí znova
  } catch (error) {
    updateBtn.disabled = false;
    updateBtn.textContent = "Aktualizácia zlyhala – skúsiť znova";
    updateBtn.title = String(error);
  }
});
void checkUpdate();
