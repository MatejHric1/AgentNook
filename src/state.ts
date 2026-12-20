// Shared window state: the open tabs and the one currently in front.

import { Tab } from "./types";

export const TABS_KEY = "agentnook.tabs";
export const ACTIVE_KEY = "agentnook.active";

export const tabs: Tab[] = [];
export let active: Tab | null = null;

/** Changes the active tab. Other modules only read `active`; only this function may change it. */
export function setActive(tab: Tab | null) {
  active = tab;
}
