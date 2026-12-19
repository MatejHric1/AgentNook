// Spoločný stav okna: otvorené karty a tá, ktorá je práve vpredu.

import { Tab } from "./types";

export const TABS_KEY = "agentbar.tabs";
export const ACTIVE_KEY = "agentbar.active";

export const tabs: Tab[] = [];
export let active: Tab | null = null;

/** Zmení aktívnu kartu. Iné moduly `active` len čítajú, meniť ho smie iba táto funkcia. */
export function setActive(tab: Tab | null) {
  active = tab;
}
