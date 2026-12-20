// App updates.

import { invoke } from "@tauri-apps/api/core";
import { t } from "./i18n";
import { addMessage } from "./messages";
import { Tab } from "./types";

// --- Updates ---
// After starting, Agent Nook checks GitHub for a newer version. If there is one, a button shows
// up at the top; clicking it downloads and installs the update and restarts Agent Nook.

export const updateBtn = document.querySelector<HTMLButtonElement>("#update")!;

/** `tab` = the user asked with /update, so we answer even when there is nothing new. */
export async function checkUpdate(tab?: Tab) {
  try {
    const version = await invoke<string | null>("check_update");
    updateBtn.hidden = !version;
    updateBtn.textContent = t("Update to {0}", String(version));
    if (tab) addMessage(tab, "note", version ? t("Version {0} is out – the button is up in the title bar.", version) : t("You have the latest version."));
  } catch (error) {
    // Without internet or a published release nothing happens; the error is shown only on request.
    if (tab) addMessage(tab, "note", t("Couldn't check for updates: {0}", String(error)));
  }
}

updateBtn.addEventListener("click", async () => {
  updateBtn.disabled = true;
  updateBtn.textContent = t("Downloading the update…");
  try {
    await invoke("install_update"); // on success Agent Nook restarts itself
  } catch (error) {
    updateBtn.disabled = false;
    updateBtn.textContent = t("Update failed – try again");
    updateBtn.title = String(error);
  }
});
void checkUpdate();
