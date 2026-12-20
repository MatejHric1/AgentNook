// The link between the main window and the mascot on the taskbar.
// The mascot lives in its own window (pet.html), so its state is sent as an event.

import { emit } from "@tauri-apps/api/event";
import { t } from "./i18n";
import { remember } from "./store";

// Mascot states:
//   idle    – strolling along the taskbar
//   fetch   – running to the computer with your message
//   typing  – sitting at the laptop and typing (the agent is working)
//   deliver – running with a parcel (the reply is ready), then puts it down and cheers
export type MascotState = "idle" | "fetch" | "typing" | "deliver";

/** What is going on behind the room's window. */
export type Weather = "snow" | "petals" | "rain" | "stars" | "";

/** The mascot's remarks. One is picked at random from each list. */
export interface Lines {
  /** Takes your message and runs to the computer with it. */
  fetch: string[];
  /** She sat down and the agent started working. */
  typing: string[];
  /** She brought the reply. */
  delivered: string[];
  /** The reply has been lying unread for a long time. */
  nervous: string[];
  /** Nobody has come to look for a long time. */
  sad: string[];
  /** Now and then she says something while strolling. */
  idle: string[];
}

export interface Theme {
  id: string;
  name: string;
  weather: Weather;
  lines: Lines;
}

const NERVOUS = [t("Hello? Your parcel's waiting!"), t("It's ready, you know!"), t("Knock, knock… still waiting.")];

// A theme is a whole set: the look of the mascot and the room (pet.css under [data-theme="..."]),
// the main window's colours (styles.css, also under [data-theme]) and the remarks here.
// A new theme = an entry here + rules in both files. Feel free to rewrite the remarks your way.
export const THEMES: Theme[] = [
  {
    id: "xmas",
    name: t("Christmas"),
    weather: "snow",
    lines: {
      fetch: [t("Off like a sleigh!"), t("On my way with it!")],
      typing: [t("Wrapping it up…"), t("The elves are hard at work…")],
      delivered: [t("A present for you!"), t("Ho ho, all done!")],
      nervous: [t("Your present's getting cold!"), ...NERVOUS],
      sad: [t("Alone, even at Christmas…")],
      idle: [t("It's snowing outside ❄"), t("Smells like cookies in here.")],
    },
  },
  {
    id: "mascot",
    name: t("Lofi night"),
    weather: "",
    lines: {
      fetch: [t("On it!"), t("Got it!")],
      typing: [t("Hmm, let's see…"), t("Tap tap tap…")],
      delivered: [t("Message delivered!"), t("Done, take a look!")],
      nervous: NERVOUS,
      sad: [t("Nobody's been here for ages…")],
      idle: [t("Nice tune…"), t("One more tea and off we go.")],
    },
  },
  {
    id: "sakura",
    name: t("Sakura"),
    weather: "petals",
    lines: {
      fetch: [t("Running!"), t("Just a sec!")],
      typing: [t("Typing, typing…"), t("Concentrating…")],
      delivered: [t("Here you go ✿"), t("It's here!")],
      nervous: [t("A reply is waiting for you ✿"), ...NERVOUS],
      sad: [t("Petals are falling and nobody's around…")],
      idle: [t("The cherry trees are in bloom ✿"), t("Lovely evening.")],
    },
  },
  {
    id: "rain",
    name: t("Rainy evening"),
    weather: "rain",
    lines: {
      fetch: [t("Quick, in out of the rain!"), t("I'll take it!")],
      typing: [t("Rain is great for writing…"), t("Purr… working.")],
      delivered: [t("Meow, done!"), t("Delivered, and dry!")],
      nervous: [t("Meow? It's waiting!"), ...NERVOUS],
      sad: [t("It's raining and nobody came…")],
      idle: [t("Drip, drip…"), t("Staying in today.")],
    },
  },
  {
    id: "space",
    name: t("Space"),
    weather: "stars",
    lines: {
      fetch: [t("Lifting off!"), t("Roger that, commander!")],
      typing: [t("Plotting the course…"), t("Link established…")],
      delivered: [t("The package has landed!"), t("Mission accomplished!")],
      nervous: [t("Base, do you copy?"), ...NERVOUS],
      sad: [t("Hello, Earth? It's quiet out here…")],
      idle: [t("So many stars…"), t("Zero gravity is nice.")],
    },
  },
  {
    id: "morning",
    name: t("Cosy morning"),
    weather: "",
    lines: {
      fetch: [t("Good morning, on it!"), t("Fresh start, here I go!")],
      typing: [t("Coffee first… typing."), t("Morning focus…")],
      delivered: [t("Fresh from the oven!"), t("Done before lunch!")],
      nervous: [t("Your reply is getting cold!"), ...NERVOUS],
      sad: [t("Such a nice day and nobody came…")],
      idle: [t("What a sunny morning ☀"), t("The plants look happy today.")],
    },
  },
  {
    // The room follows the clock: sunny by day, a sunset in the evening, the moon at night.
    id: "clock",
    name: t("Day and night (by the clock)"),
    weather: "",
    lines: {
      fetch: [t("On it!"), t("Right away!")],
      typing: [t("Hmm, let's see…"), t("Working on it…")],
      delivered: [t("Here it is!"), t("Done, take a look!")],
      nervous: NERVOUS,
      sad: [t("Nobody's been here for ages…")],
      idle: [t("Time flies…"), t("One more tea and off we go.")],
    },
  },
  { id: "calm", name: t("No mascot (icon only)"), weather: "", lines: { fetch: [], typing: [], delivered: [], nervous: [], sad: [], idle: [] } },
];

export const THEME_KEY = "agentnook.theme";

export function currentTheme(): Theme {
  const id = localStorage.getItem(THEME_KEY);
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0];
}

// What the room was last told. The room reloads itself when its size or theme changes and
// would forget what is going on, so the main window can tell it again (`resendToRoom`).
let lastState: MascotState = "idle";
let lastSay = { text: "", sticky: false };
let unread = false;

export function setMascot(state: MascotState) {
  lastState = state;
  if (state === "deliver") unread = true;
  if (state === "fetch") unread = false;
  if (state !== "typing") lastSay = { text: "", sticky: false };
  void emit("pet-state", state);
}

/** The room has just (re)loaded: bring it back to where it was – still working, or a parcel waiting. */
export function resendToRoom() {
  const working = lastState === "fetch" || lastState === "typing";
  if (working) {
    void emit("pet-state", "typing");
    if (lastSay.text) void emit("pet-say", lastSay);
  } else if (unread) {
    void emit("pet-state", "deliver");
  }
}

/** A note in the bubble: what the agent is doing right now, or (with `sticky`) a question waiting for an answer. */
export function mascotSay(text: string, sticky = false) {
  lastSay = { text, sticky };
  if (lastState === "fetch") lastState = "typing";
  void emit("pet-say", { text, sticky });
}

/** The reply has been read – the parcel in the room can disappear. */
export function markSeen() {
  unread = false;
  void emit("pet-seen");
}

// Two extra switches, independent of the theme:
//   festive – Christmas decorations (hat, scarf, tree, fairy lights) in any theme
//   quiet   – the mascot keeps her remarks to herself (she still reports what the agent is doing)
export const FESTIVE_KEY = "agentnook.festive";
export const QUIET_KEY = "agentnook.quiet";
export const isFestive = () => localStorage.getItem(FESTIVE_KEY) === "1";
export const isQuiet = () => localStorage.getItem(QUIET_KEY) === "1";

/** The part of the day the "Day and night" theme shows at the given hour (0–23). */
export function dayPart(hour: number): "day" | "evening" | "night" {
  if (hour >= 6 && hour < 17) return "day";
  if (hour >= 17 && hour < 21) return "evening";
  return "night";
}

/** The pet that keeps the mascot company. */
export const BUDDIES = { "": t("none"), cat: t("cat"), dog: t("dog") } as const;
export type Buddy = keyof typeof BUDDIES;
export const BUDDY_KEY = "agentnook.buddy";
export function currentBuddy(): Buddy {
  const kind = localStorage.getItem(BUDDY_KEY) ?? "";
  return kind in BUDDIES ? (kind as Buddy) : "";
}

export function setBuddy(kind: Buddy) {
  remember(BUDDY_KEY, kind);
  void emit("pet-theme", currentTheme().id);
}

/** Width of the room on the taskbar (in pixels). A smaller one helps when the taskbar is crowded with icons. */
export const PET_SIZES = { 200: t("small"), 340: t("medium"), 480: t("large") } as const;
export const PET_WIDTH_KEY = "agentnook.pet.width";
export const currentPetWidth = () => Number(localStorage.getItem(PET_WIDTH_KEY)) || 340;
export function setPetWidth(width: number) {
  remember(PET_WIDTH_KEY, String(width));
  void emit("pet-size", width);
}

/** Sets the main window's colours from the theme – CSS picks them by data-theme. */
export function applyTheme() {
  document.documentElement.dataset.theme = currentTheme().id;
}

/** Changes the theme and lets the mascot know (she reads the settings from localStorage). */
export function setTheme(id: string) {
  remember(THEME_KEY, id);
  applyTheme();
  void emit("pet-theme", id);
}

/** Turns one of the switches on or off (FESTIVE_KEY, QUIET_KEY). */
export function setFlag(key: string, on: boolean) {
  remember(key, on ? "1" : "0");
  void emit("pet-theme", currentTheme().id);
}
