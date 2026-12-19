// Spojka medzi hlavným oknom a postavičkou na paneli úloh.
// Postavička žije vo vlastnom okne (pet.html), preto jej stav posielame udalosťou.

import { emit } from "@tauri-apps/api/event";
import { remember } from "./store";

// Stavy postavičky:
//   idle    – prechádza sa po paneli úloh
//   fetch   – beží s tvojou správou k počítaču
//   typing  – sedí za notebookom a píše (agent pracuje)
//   deliver – beží s balíčkom (odpoveď je hotová), potom ho položí a zajasá
export type MascotState = "idle" | "fetch" | "typing" | "deliver";

/** Čo sa deje za oknom izby. */
export type Weather = "snow" | "petals" | "rain" | "stars" | "";

/** Hlášky postavičky. Z každého zoznamu si vyberie náhodne jednu. */
export interface Lines {
  /** Berie tvoju správu a beží s ňou k počítaču. */
  fetch: string[];
  /** Sadla si a agent začal pracovať. */
  typing: string[];
  /** Doniesla odpoveď. */
  delivered: string[];
  /** Odpoveď dlho leží neprečítaná. */
  nervous: string[];
  /** Dlho sa nikto neprišiel pozrieť. */
  sad: string[];
  /** Občas niečo povie len tak pri prechádzke. */
  idle: string[];
}

export interface Theme {
  id: string;
  name: string;
  weather: Weather;
  lines: Lines;
}

const NERVOUS = ["Haló? Balíček čaká!", "Už je to hotové!", "Ťuk, ťuk… čakám."];

// Motív je celá sada: vzhľad postavičky a izby (pet.css pod [data-theme="..."]),
// farby hlavného okna (styles.css, tiež pod [data-theme]) a hlášky tu.
// Nový motív = riadok sem + pravidlá v oboch súboroch. Hlášky si pokojne prepíš po svojom.
export const THEMES: Theme[] = [
  {
    id: "xmas",
    name: "Vianoce",
    weather: "snow",
    lines: {
      fetch: ["Letím ako sane!", "Už to nesiem!"],
      typing: ["Balím to…", "Škriatkovia makajú…"],
      delivered: ["Darček pre teba!", "Ho ho, hotovo!"],
      nervous: ["Darček chladne!", ...NERVOUS],
      sad: ["Aj na Vianoce sama…"],
      idle: ["Vonku sneží ❄", "Voňajú tu koláčiky."],
    },
  },
  {
    id: "mascot",
    name: "Lofi noc",
    weather: "",
    lines: {
      fetch: ["Idem na to!", "Mám to!"],
      typing: ["Hmm, pozrime sa…", "Ťuk ťuk ťuk…"],
      delivered: ["Správa doručená!", "Hotovo, pozri!"],
      nervous: NERVOUS,
      sad: ["Dlho tu nikto nebol…"],
      idle: ["Dobrá pesnička…", "Ešte čaj a ideme."],
    },
  },
  {
    id: "sakura",
    name: "Sakura",
    weather: "petals",
    lines: {
      fetch: ["Už bežím!", "Chvíľočku!"],
      typing: ["Píšem, píšem…", "Sústredím sa…"],
      delivered: ["Nech sa páči ✿", "Je to tu!"],
      nervous: ["Čaká ťa odpoveď ✿", ...NERVOUS],
      sad: ["Lupienky padajú a nikde nikto…"],
      idle: ["Kvitnú čerešne ✿", "Krásny večer."],
    },
  },
  {
    id: "rain",
    name: "Daždivý večer",
    weather: "rain",
    lines: {
      fetch: ["Šup do sucha s tým!", "Beriem!"],
      typing: ["Pri daždi sa dobre píše…", "Mrnk… pracujem."],
      delivered: ["Mňau, hotovo!", "Donesené, suché!"],
      nervous: ["Mňau? Čaká to!", ...NERVOUS],
      sad: ["Prší a nik neprišiel…"],
      idle: ["Kvap, kvap…", "Dnes ostávam doma."],
    },
  },
  {
    id: "space",
    name: "Vesmír",
    weather: "stars",
    lines: {
      fetch: ["Štartujem!", "Prijaté, veliteľ!"],
      typing: ["Počítam dráhu…", "Spojenie nadviazané…"],
      delivered: ["Zásielka pristála!", "Misia splnená!"],
      nervous: ["Základňa, ozvite sa!", ...NERVOUS],
      sad: ["Haló, Zem? Je tu ticho…"],
      idle: ["Toľko hviezd…", "Beztiaž je fajn."],
    },
  },
  { id: "calm", name: "Bez postavičky (len ikonka)", weather: "", lines: { fetch: [], typing: [], delivered: [], nervous: [], sad: [], idle: [] } },
];

export const THEME_KEY = "agentbar.theme";

export function currentTheme(): Theme {
  const id = localStorage.getItem(THEME_KEY);
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

export function setMascot(state: MascotState) {
  void emit("pet-state", state);
}

/** Poznámka v bubline: čo agent práve robí, alebo (so `sticky`) otázka, ktorá čaká na odpoveď. */
export function mascotSay(text: string, sticky = false) {
  void emit("pet-say", { text, sticky });
}

/** Odpoveď je prečítaná – balíček v izbe môže zmiznúť. */
export function markSeen() {
  void emit("pet-seen");
}

// Dva prepínače navyše, nezávislé od motívu:
//   festive – vianočná výzdoba (čiapka, šál, stromček, svetielka) v ktoromkoľvek motíve
//   quiet   – postavička nehovorí svoje hlášky (čo agent práve robí, hlási ďalej)
export const FESTIVE_KEY = "agentbar.festive";
export const QUIET_KEY = "agentbar.quiet";
export const isFestive = () => localStorage.getItem(FESTIVE_KEY) === "1";
export const isQuiet = () => localStorage.getItem(QUIET_KEY) === "1";

/** Zvieratko, ktoré robí postavičke spoločnosť. */
export const BUDDIES = { "": "žiadne", cat: "mačka", dog: "pes" } as const;
export type Buddy = keyof typeof BUDDIES;
export const BUDDY_KEY = "agentbar.buddy";
export function currentBuddy(): Buddy {
  const kind = localStorage.getItem(BUDDY_KEY) ?? "";
  return kind in BUDDIES ? (kind as Buddy) : "";
}

export function setBuddy(kind: Buddy) {
  remember(BUDDY_KEY, kind);
  void emit("pet-theme", currentTheme().id);
}

/** Šírka izby na paneli úloh (v bodoch). Menšia sa hodí, keď je na lište veľa ikon. */
export const PET_SIZES = { 200: "malá", 340: "stredná", 480: "veľká" } as const;
export const PET_WIDTH_KEY = "agentbar.pet.width";
export const currentPetWidth = () => Number(localStorage.getItem(PET_WIDTH_KEY)) || 340;
export function setPetWidth(width: number) {
  remember(PET_WIDTH_KEY, String(width));
  void emit("pet-size", width);
}

/** Nastaví farby hlavného okna podľa motívu – CSS si ich vyberie podľa data-theme. */
export function applyTheme() {
  document.documentElement.dataset.theme = currentTheme().id;
}

/** Zmení motív a dá vedieť postavičke (tá si nastavenia prečíta z localStorage). */
export function setTheme(id: string) {
  remember(THEME_KEY, id);
  applyTheme();
  void emit("pet-theme", id);
}

/** Zapne alebo vypne jeden z prepínačov (FESTIVE_KEY, QUIET_KEY). */
export function setFlag(key: string, on: boolean) {
  remember(key, on ? "1" : "0");
  void emit("pet-theme", currentTheme().id);
}
