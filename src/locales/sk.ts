// Slovak dictionary: English text → Slovak text. Split into a few files by area so they
// stay readable; a text missing here is simply shown in English.

import { chat } from "./sk/chat";
import { core } from "./sk/core";
import { room } from "./sk/room";
import { tools } from "./sk/tools";

export const sk: Record<string, string> = {
  ...core,
  ...chat,
  ...tools,
  ...room,
  // Tray menu (src/lang.ts)
  "Show / hide": "Zobraziť / skryť",
  "Bring the room back to the taskbar": "Vrátiť postavičku na panel",
  "Start with Windows": "Spúšťať s Windows",
  "Quit Agent Nook": "Ukončiť Agent Nook",
};
