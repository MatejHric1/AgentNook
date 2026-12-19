// Okno s postavičkou: malá útulná izba vysoká ako panel úloh.
// Dá sa myšou potiahnuť inam; kliknutie naň ukáže alebo skryje AgentBar.
// Scéna je nakreslená pre výšku 62 bodov a zmenší sa podľa skutočnej výšky okna.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { remember, restoreSettings } from "./store";
import { currentPetWidth } from "./mascot";
import { currentBuddy, currentTheme, isFestive, isQuiet, THEMES, type Lines, type MascotState, type Theme, type Weather } from "./mascot";

const DESIGN_HEIGHT = 62;
const POSITION_KEY = "agentbar.pet.position";
const HERO_W = 36;
const DESK_W = 67;

/** Obálka (bežný štýl) aj darček (Vianoce) – CSS ukáže len jedno z nich. */
const CARGO = `
  <g class="cargo-letter">
    <rect x="-13" y="-9" width="26" height="18" rx="2.5" fill="#fffdf6" stroke="#8a8676" stroke-width="1.5"/>
    <path d="M-12 -8 L0 2 L12 -8" fill="none" stroke="#8a8676" stroke-width="1.5" stroke-linejoin="round"/>
  </g>
  <g class="cargo-gift">
    <rect x="-12" y="-7" width="24" height="16" rx="2" fill="#d6453d"/>
    <rect x="-13.5" y="-10" width="27" height="6" rx="2" fill="#e8574e"/>
    <rect x="-2.5" y="-10" width="5" height="19" fill="#f6cf5a"/>
    <path d="M0 -10 C-9 -19 -12 -9 0 -10 C12 -9 9 -19 0 -10 Z" fill="#f6cf5a"/>
  </g>`;

const HERO = `
<svg viewBox="0 -22 64 102">
  <g class="cargo">${CARGO}</g>
  <rect class="leg leg-l" x="24" y="62" width="6.5" height="13" rx="3.2"/>
  <rect class="leg leg-r" x="33.5" y="62" width="6.5" height="13" rx="3.2"/>
  <path class="hair" d="M11 27 C8 5 56 5 53 27 L55 45 C50 50 46 45 46 40 L18 40 C18 45 14 50 9 45 Z"/>
  <rect class="arm" x="14" y="44" width="7" height="16" rx="3.5"/>
  <rect class="arm" x="43" y="44" width="7" height="16" rx="3.5"/>
  <rect class="outfit" x="20" y="41" width="24" height="25" rx="8"/>
  <rect class="trim" x="20" y="58" width="24" height="5"/>
  <g class="scarf">
    <rect x="19" y="40" width="26" height="6.5" rx="3.2"/>
    <rect x="36" y="43" width="6" height="12" rx="3"/>
  </g>
  <circle class="skin" cx="32" cy="26" r="19"/>
  <g class="ears">
    <path class="hair" d="M13 16 L15 -2 L28 8 Z"/>
    <path class="hair" d="M51 16 L49 -2 L36 8 Z"/>
    <path d="M16.5 10 L17.5 2.5 L23 7 Z M47.5 10 L46.5 2.5 L41 7 Z" fill="#ffb3c7"/>
  </g>
  <path class="hair" d="M13 25 C13 6 51 6 51 25 C46 21 42 17 38 15 C37 19 30 22 24 21 C20 22 16 23 13 25 Z"/>
  <path class="hair ahoge" d="M31 9 C27 0 36 -6 41 -1 C36 -1 34 3 35 9 Z"/>
  <g class="eyes">
    <ellipse class="eye" cx="23.5" cy="30" rx="4" ry="5.5"/>
    <ellipse class="eye" cx="40.5" cy="30" rx="4" ry="5.5"/>
    <circle cx="25" cy="28" r="1.6" fill="#fff"/>
    <circle cx="42" cy="28" r="1.6" fill="#fff"/>
    <circle cx="22.5" cy="32.5" r="0.9" fill="#fff" opacity=".8"/>
    <circle cx="39.5" cy="32.5" r="0.9" fill="#fff" opacity=".8"/>
  </g>
  <ellipse class="blush" cx="17.5" cy="36" rx="3.5" ry="2"/>
  <ellipse class="blush" cx="46.5" cy="36" rx="3.5" ry="2"/>
  <path class="mouth mouth-happy" d="M29 38.5 Q32 41.5 35 38.5"/>
  <path class="mouth mouth-flat" d="M29.5 39.5 L34.5 39.5"/>
  <path class="mouth mouth-sad" d="M29 40.5 Q32 37.5 35 40.5"/>
  <path class="brow" d="M19 22.5 L27 24.5 M45 22.5 L37 24.5"/>
  <ellipse class="tear" cx="19" cy="37" rx="1.5" ry="2.2"/>
  <g class="phones">
    <path d="M12 25 C10 0 54 0 52 25" fill="none" stroke="#f4f1ea" stroke-width="3" stroke-linecap="round"/>
    <rect x="7.5" y="21" width="7.5" height="13" rx="3.5" fill="#f08a6b"/>
    <rect x="49" y="21" width="7.5" height="13" rx="3.5" fill="#f08a6b"/>
  </g>
  <g class="flower">
    <circle cx="46" cy="9.5" r="2.7"/><circle cx="49.6" cy="12.2" r="2.7"/><circle cx="48.2" cy="16.4" r="2.7"/>
    <circle cx="43.8" cy="16.4" r="2.7"/><circle cx="42.4" cy="12.2" r="2.7"/>
    <circle cx="46" cy="13.3" r="2" fill="#ffd76a"/>
  </g>
  <g class="helmet">
    <circle cx="32" cy="25" r="24" fill="rgba(170, 215, 255, 0.16)" stroke="#e6edf7" stroke-width="1.6"/>
    <path d="M15 14 C19 7 25 4 30 3" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".7"/>
  </g>
  <g class="hat">
    <path d="M13 17 C17 -5 45 -7 51 15 Z" fill="#d6453d"/>
    <path d="M36 -2 L53 3 L51 15 L38 13 Z" fill="#d6453d"/>
    <path d="M37 3 C50 -5 60 4 57 15" fill="none" stroke="#d6453d" stroke-width="7" stroke-linecap="round"/>
    <circle cx="57" cy="18" r="4.5" fill="#fff"/>
    <rect x="10" y="12" width="44" height="8.5" rx="4.2" fill="#fff"/>
  </g>
</svg>`;


const DESK = `
<svg viewBox="0 -10 110 66">
  <defs>
    <radialGradient id="lamp-light">
      <stop offset="0"/>
      <stop offset="1" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <circle class="glow" cx="17" cy="12" r="46" fill="url(#lamp-light)"/>
  <g class="lamp">
    <rect x="11" y="24" width="12" height="3" rx="1.5" fill="#5b5560"/>
    <path d="M17 24 L17 9" stroke="#5b5560" stroke-width="2"/>
    <path class="shade" d="M8 10 L26 10 L22 0 L12 0 Z"/>
  </g>
  <g class="tree">
    <rect x="92" y="20" width="4" height="7" fill="#8a5a3c"/>
    <path d="M94 -2 L103 12 L98 12 L105 22 L83 22 L90 12 L85 12 Z" fill="#3f8f63"/>
    <circle class="bulb" cx="91" cy="17" r="1.8" fill="#f6cf5a"/>
    <circle class="bulb" cx="98" cy="19" r="1.8" fill="#e8574e"/>
    <circle class="bulb" cx="95" cy="9" r="1.8" fill="#7fc8f0"/>
    <path d="M94 -8 l1.6 3.4 3.7.4 -2.8 2.5.8 3.7 -3.3-1.9 -3.3 1.9.8-3.7 -2.8-2.5 3.7-.4z" fill="#f6cf5a"/>
  </g>
  <g class="mug">
    <rect x="88" y="16" width="10" height="11" rx="2"/>
    <path d="M98 19 q5 0 5 3.5 q0 3.5 -5 3.5" fill="none" stroke-width="2"/>
    <path class="steam" d="M91 12 q2 -3 0 -6 M95 12 q2 -3 0 -6" fill="none" stroke-width="1.3" stroke-linecap="round"/>
  </g>
  <rect class="lid" x="36" y="5" width="38" height="22" rx="3.5"/>
  <circle class="lid-logo" cx="55" cy="16" r="3.2"/>
  <circle class="hand hand-l" cx="45" cy="5" r="3.6"/>
  <circle class="hand hand-r" cx="65" cy="5" r="3.6"/>
  <rect class="lid" x="31" y="25" width="48" height="3" rx="1.5"/>
  <rect class="wood" x="2" y="27" width="106" height="5" rx="2"/>
  <rect class="wood" x="9" y="32" width="4" height="24"/>
  <rect class="wood" x="97" y="32" width="4" height="24"/>
</svg>`;

/** Zvieratko: mačka alebo pes. Kreslené hlavou doľava; pri chôdzi doprava sa zrkadlovo otočí. */
const BUDDY_ART = {
  cat: `
<svg viewBox="0 0 46 32">
  <path class="b-tail" d="M33 25 C43 25 43 12 38 10" fill="none" stroke="var(--fur)" stroke-width="3.6" stroke-linecap="round"/>
  <ellipse cx="24" cy="23" rx="11.5" ry="7.5" fill="var(--fur)"/>
  <rect class="b-paw" x="15" y="26" width="4.5" height="5.5" rx="2.2" fill="var(--fur)"/>
  <rect class="b-paw b-paw-2" x="28" y="26" width="4.5" height="5.5" rx="2.2" fill="var(--fur)"/>
  <g class="b-head">
    <path d="M4.5 10 L6 0 L13 5 Z M23.5 10 L22 0 L15 5 Z" fill="var(--fur)"/>
    <path d="M6.6 7 L7.2 3 L10 5 Z M21.4 7 L20.8 3 L18 5 Z" fill="#f4a9b8"/>
    <circle cx="14" cy="13.5" r="9.5" fill="var(--fur)"/>
    <ellipse cx="14" cy="17" rx="5" ry="3.6" fill="var(--fur-light)"/>
    <g class="b-eyes"><circle cx="10.3" cy="13" r="1.6"/><circle cx="17.7" cy="13" r="1.6"/></g>
    <path class="b-closed" d="M8.6 13.2 q1.7 1.6 3.4 0 M16 13.2 q1.7 1.6 3.4 0"/>
    <path d="M12.9 15.8 h2.2 l-1.1 1.3 z" fill="#e5788f"/>
  </g>
</svg>`,
  dog: `
<svg viewBox="0 0 46 32">
  <path class="b-tail" d="M34 21 C38 18 40 14 39 10" fill="none" stroke="var(--fur)" stroke-width="3.6" stroke-linecap="round"/>
  <ellipse cx="24" cy="23" rx="11.5" ry="7.5" fill="var(--fur)"/>
  <rect class="b-paw" x="15" y="26" width="4.5" height="5.5" rx="2.2" fill="var(--fur)"/>
  <rect class="b-paw b-paw-2" x="28" y="26" width="4.5" height="5.5" rx="2.2" fill="var(--fur)"/>
  <g class="b-head">
    <circle cx="14" cy="13" r="9.5" fill="var(--fur)"/>
    <ellipse cx="4.6" cy="13" rx="3.2" ry="6.5" fill="var(--fur-dark)" transform="rotate(8 4.6 13)"/>
    <ellipse cx="23.4" cy="13" rx="3.2" ry="6.5" fill="var(--fur-dark)" transform="rotate(-8 23.4 13)"/>
    <ellipse cx="14" cy="17" rx="5.4" ry="4" fill="var(--fur-light)"/>
    <g class="b-eyes"><circle cx="10.3" cy="12" r="1.6"/><circle cx="17.7" cy="12" r="1.6"/></g>
    <path class="b-closed" d="M8.6 12.2 q1.7 1.6 3.4 0 M16 12.2 q1.7 1.6 3.4 0"/>
    <ellipse cx="14" cy="15.4" rx="1.7" ry="1.2" fill="#3a2c2c"/>
    <rect class="b-tongue" x="12.9" y="17.6" width="2.2" height="3.2" rx="1.1" fill="#f2798e"/>
  </g>
</svg>`,
};

/** Polička s knihami a malým kaktusom. */
const SHELF = `
<svg viewBox="0 0 64 26">
  <rect x="3" y="6" width="5" height="14" rx="1" fill="#d98b6a"/>
  <rect x="9" y="3" width="6" height="17" rx="1" fill="#7fa7c9"/>
  <rect x="16" y="8" width="4" height="12" rx="1" fill="#e8c46a"/>
  <rect x="21" y="5" width="6" height="15" rx="1" fill="#8fbf9a"/>
  <path d="M29 20 L34 5 L39 6.5 L34.5 20 Z" fill="#c58fc9"/>
  <rect x="48" y="14" width="9" height="6" rx="1.5" fill="#c9785a"/>
  <ellipse cx="52.5" cy="10" rx="3.2" ry="5" fill="#6fae7c"/>
  <rect class="wood" x="0" y="20" width="64" height="3.5" rx="1.5"/>
</svg>`;

/** Kvetináč na zemi. */
const PLANT = `
<svg viewBox="0 0 26 40">
  <ellipse cx="7" cy="16" rx="5" ry="10" fill="#5f9e6e" transform="rotate(-24 7 16)"/>
  <ellipse cx="19" cy="15" rx="5" ry="10" fill="#6fae7c" transform="rotate(22 19 15)"/>
  <ellipse cx="13" cy="12" rx="5" ry="11" fill="#7fbd8a"/>
  <path d="M5 26 L21 26 L19 39 L7 39 Z" fill="#c9785a"/>
  <rect x="4" y="24" width="18" height="4" rx="1.5" fill="#d98b6a"/>
</svg>`;

const world = document.querySelector<HTMLElement>("#world")!;
const strip = document.querySelector<HTMLElement>("#strip")!;
const bubble = document.querySelector<HTMLElement>("#bubble")!;

// Izba: vzadu okno, polička a kvet, vpredu stolík s lampou. Postavička chodí medzi nimi.
strip.innerHTML = `
  <div class="lights"></div>
  <div class="window"><div class="moon"></div><div class="snowbox"></div><i class="bar-v"></i><i class="bar-h"></i></div>
  <div class="shelf">${SHELF}</div>
  <div class="plant">${PLANT}</div>
  <div class="desk">${DESK}</div>
  <div class="bed"></div>
  <div class="buddy" hidden></div>
  <div class="bed-front"></div>
  <div class="hero"><div class="hero-body">${HERO}</div></div>
  <div class="parcel"><svg viewBox="-16 -22 32 34">${CARGO}</svg><b class="badge"></b></div>`;

const hero = strip.querySelector<HTMLElement>(".hero")!;
const buddy = strip.querySelector<HTMLElement>(".buddy")!;
const BUDDY_W = 26;
const BED_W = 36;
const parcel = strip.querySelector<HTMLElement>(".parcel")!;
const snowbox = strip.querySelector<HTMLElement>(".snowbox")!;

// Scénu zmenšíme tak, aby sa na výšku zmestila do sveta. Šírka je potom v „kreslených“ bodoch.
const scale = world.clientHeight / DESIGN_HEIGHT;
strip.style.zoom = String(scale);
const width = world.clientWidth / scale;
strip.style.width = `${width}px`;
strip.style.height = `${DESIGN_HEIGHT}px`;

// Kde sa čo deje: stolík stojí vľavo (jeho miesto je aj v pet.css), prechádzka je napravo od neho.
const DESK_LEFT = 30;
const DESK_X = DESK_LEFT + (DESK_W - HERO_W) / 2;
const ZONE_FROM = DESK_LEFT + DESK_W + 6;
const ZONE_TO = width - HERO_W - 34;
const DROP_X = width * 0.5;
const BED_X = width - 30 - BED_W; // pelech stojí vpravo, hneď pri kvetináči

let theme: Theme = currentTheme();
/** Poradie zmeny stavu – rozbehnutý dej podľa neho zistí, že ho medzitým nahradil iný. */
let step = 0;
let bubbleTimer = 0;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const random = (from: number, to: number) => from + Math.random() * (to - from);

/** Náhodná hláška z motívu pre danú chvíľu (alebo nič, ak motív žiadnu nemá). */
function line(kind: keyof Lines): string {
  if (isQuiet()) return ""; // hlášky sú vypnuté v ponuke „Motív“
  const list = theme.lines[kind];
  return list[Math.floor(Math.random() * list.length)] ?? "";
}

/** Ukáže bublinu. `sticky` = ostane, kým ju niečo neprepíše; inak po chvíli zmizne. */
function say(text: string, sticky = false) {
  clearTimeout(bubbleTimer);
  if (text) bubble.textContent = text; // pri skrývaní text necháme, nech pekne dohasne
  bubble.toggleAttribute("data-show", text !== "");
  placeBubble();
  if (text && !sticky) bubbleTimer = window.setTimeout(() => say(""), 3000);
}

/** Postaví bublinu vedľa postavičky – na tú stranu, kde je viac miesta, aby jej nezakryla tvár.
 *  Bublina sa nezmenšuje so scénou (text by nebolo vidno), preto rátame v skutočných bodoch. */
function placeBubble() {
  const heroLeft = hero.offsetLeft * scale;
  const heroRight = heroLeft + HERO_W * scale;
  const roomLeft = heroLeft - 6;
  const roomRight = world.clientWidth - heroRight - 6;
  const onRight = roomRight >= roomLeft;
  bubble.style.maxWidth = `${Math.max(60, onRight ? roomRight : roomLeft)}px`;
  bubble.toggleAttribute("data-left", !onRight);
  bubble.style.left = onRight ? `${heroRight + 1}px` : `${Math.max(3, heroLeft - bubble.offsetWidth - 1)}px`;
}
// Postavička chodí, tak bublinu priebežne posúvame za ňou.
setInterval(() => bubble.hasAttribute("data-show") && placeBubble(), 120);

/** Presunie postavičku na miesto `target`. `speed` je v bodoch za sekundu. */
async function walkTo(target: number, speed: number, maxMs = Infinity) {
  const distance = Math.abs(target - hero.offsetLeft);
  const ms = Math.min((distance / speed) * 1000, maxMs);
  hero.dataset.moving = "";
  hero.style.transitionDuration = `${ms}ms`;
  hero.style.left = `${target}px`;
  await sleep(ms);
}

/** Vykoná stav. Po každom čakaní overí, či ešte platí (`mine === step`). */
async function run(state: MascotState) {
  const mine = ++step;
  const stale = () => mine !== step;
  strip.dataset.state = state;
  strip.toggleAttribute("data-carry", state === "fetch" || state === "deliver");
  say("");
  if (state !== "idle") setMood(""); // pri práci na náladu nie je čas

  switch (state) {
    case "idle":
      delete hero.dataset.moving;
      while (!stale()) {
        await sleep(random(1500, 6000));
        if (stale()) return;
        if (mood === "sad") continue; // smutná len stojí
        // Nervózna sa drží pri balíčku, inak sa prechádza po izbe.
        const target = mood === "nervous" ? DROP_X : random(ZONE_FROM, ZONE_TO);
        if (Math.abs(target - hero.offsetLeft) < 3) continue;
        await walkTo(target, mood === "nervous" ? 60 : 24);
        if (stale()) return;
        delete hero.dataset.moving;
        // Občas si niečo povie len tak.
        if (!mood && Math.random() < 0.12) say(line("idle"));
      }
      break;

    case "fetch":
      strip.removeAttribute("data-unread"); // starý balíček si berie späť
      say(line("fetch"));
      await walkTo(DESK_X, 170, 900);
      if (!stale()) void run("typing");
      break;

    case "typing":
      hero.style.transitionDuration = "0ms";
      hero.style.left = `${DESK_X}px`;
      delete hero.dataset.moving;
      say(line("typing")); // o chvíľu ju prepíše to, čo agent naozaj robí
      break;

    case "deliver":
      // Balíček ostane ležať s červenou bodkou, kým si odpoveď neprečítaš
      // (hlavné okno pošle „pet-seen“, keď je otvorené a aktívne).
      strip.setAttribute("data-unread", "");
      unreadSince = Date.now();
      await walkTo(DROP_X, 170, 900);
      if (stale()) return;
      delete hero.dataset.moving;
      strip.removeAttribute("data-carry");
      strip.dataset.state = "arrived";
      buddy.removeAttribute("data-sleep"); // balíček zobudí aj zvieratko
      awakeUntil = Date.now() + 20_000;
      parcel.style.left = `${DROP_X + HERO_W + 2}px`;
      say(line("delivered"), true);
      await sleep(2800);
      if (!stale()) void run("idle");
      break;
  }
}

// --- Nálady ---
// Keď balíček dlho leží neprečítaný, postavička znervóznie (klope nohou a pripomína sa).
// Keď sa do okna dlho nikto nepozrel, zosmutnie. Stačí otvoriť chat a je zas veselá.

type Mood = "" | "nervous" | "sad";
const NERVOUS_AFTER = 60_000; // minúta s neprečítanou odpoveďou
const SAD_AFTER = 30 * 60_000; // pol hodiny bez návštevy

let mood: Mood = "";
let unreadSince = 0;
let lastVisit = Date.now();

function setMood(next: Mood) {
  if (next === mood) return;
  mood = next;
  strip.dataset.mood = next;
  if (next === "nervous") say(line("nervous"));
  if (next === "sad") say(line("sad"));
}

function updateMood() {
  if (strip.dataset.state !== "idle") return;
  const now = Date.now();
  if (strip.hasAttribute("data-unread") && now - unreadSince > NERVOUS_AFTER) {
    // Občas sa pripomenie znova.
    if (mood === "nervous" && Math.random() < 0.2) say(line("nervous"));
    setMood("nervous");
  } else if (now - lastVisit > SAD_AFTER) {
    setMood("sad");
  } else {
    setMood("");
  }
}
setInterval(updateMood, 5000);

/** Niekto sa prišiel pozrieť (otvoril chat, klikol na izbu, poslal správu). */
function visited() {
  lastVisit = Date.now();
  updateMood();
}

// Počasie za oknom izby: koľko čiastočiek, aké veľké a ako rýchlo padajú (alebo blikajú).
const WEATHER: Record<Exclude<Weather, "">, { count: number; size: [number, number]; speed: [number, number] }> = {
  snow: { count: 12, size: [1.5, 3], speed: [3, 7] },
  petals: { count: 7, size: [3, 4.5], speed: [5, 9] },
  rain: { count: 14, size: [5, 8], speed: [0.45, 0.9] },
  stars: { count: 13, size: [1, 2.2], speed: [1.5, 4] },
};

/** Vonku sneží, prší, padajú lupienky alebo svietia hviezdy – všetko len v okne izby. */
function buildWeather(kind: Weather) {
  snowbox.replaceChildren();
  snowbox.dataset.weather = kind;
  if (!kind) return;
  const { count, size, speed } = WEATHER[kind];
  for (let i = 0; i < count; i++) {
    const bit = document.createElement("i");
    const fall = random(...speed);
    bit.style.left = `${random(0, 100)}%`;
    // Ako sa čiastočka hýbe, určí CSS; tu jej len dáme vlastné čísla, nech nie sú všetky rovnaké.
    bit.style.setProperty("--top", `${random(4, 80)}%`);
    bit.style.setProperty("--size", `${random(...size)}px`);
    bit.style.setProperty("--alpha", String(random(0.5, 1)));
    bit.style.setProperty("--fall", `${fall}s`);
    bit.style.setProperty("--sway", `${random(2, 4)}s`);
    bit.style.setProperty("--delay", `${-random(0, fall)}s`);
    snowbox.append(bit);
  }
}

// --- Zvieratko ---
// Býva v pelechu pri kvetináči: väčšinu času spí (pri práci vždy, nech neruší),
// občas sa zobudí a pozerá, a keď príde balíček, zaraduje sa (to robí CSS podľa stavu izby).

function buildBuddy() {
  const kind = currentBuddy();
  if (buddy.dataset.kind === kind) return;
  buddy.dataset.kind = kind;
  buddy.innerHTML = kind ? `${BUDDY_ART[kind]}<div class="zzz"><i>z</i><i>z</i><i>z</i></div>` : "";
  buddy.hidden = !kind;
  strip.toggleAttribute("data-buddy", !!kind); // s ním sa ukáže aj pelech
  buddy.removeAttribute("data-sleep");
  buddy.style.left = `${BED_X + (BED_W - BUDDY_W) / 2}px`;
}

/** Do kedy je zvieratko hore (inak spí). */
let awakeUntil = 0;

async function buddyLife() {
  for (const bed of strip.querySelectorAll<HTMLElement>(".bed, .bed-front")) bed.style.left = `${BED_X}px`;
  for (;;) {
    await sleep(1500);
    if (buddy.hidden) continue;
    const state = strip.dataset.state;
    const working = state === "typing" || state === "fetch";
    if (state === "arrived") awakeUntil = Date.now() + 20_000; // balíček ho zobudí
    else if (!working && Date.now() > awakeUntil && Math.random() < 0.03) awakeUntil = Date.now() + random(8000, 25_000);
    buddy.toggleAttribute("data-sleep", working || Date.now() > awakeUntil);
  }
}
void buddyLife();

const petWindow = getCurrentWindow();

function applyTheme(id: string) {
  theme = THEMES.find((t) => t.id === id) ?? THEMES[0];
  document.documentElement.dataset.theme = theme.id;
  // Vianočná výzdoba patrí k Vianociam vždy, k ostatným motívom sa dá zapnúť.
  document.documentElement.toggleAttribute("data-festive", theme.id === "xmas" || isFestive());
  buildWeather(theme.weather);
  buildBuddy();
  // Pri „Bez postavičky“ z izby ostane len malá ikonka (pet.css) – okno sa neschováva,
  // aby bolo stále kam kliknúť.
  void petWindow.show();
}

const ICON_WIDTH = 44;
/** Aké široké má okno byť: izba podľa nastavenia, alebo len ikonka. */
const wantedWidth = () => (currentTheme().id === "calm" ? ICON_WIDTH : currentPetWidth());

/**
 * Ak má okno inú šírku, než treba, zmení ju a načíta stránku znova – rozmery scény sa
 * rátajú hneď pri načítaní. Vráti true, ak sa stránka práve načítava nanovo.
 */
async function fitWindow(): Promise<boolean> {
  const wanted = wantedWidth();
  if (Math.abs(window.innerWidth - wanted) <= 2) return false;
  if (sessionStorage.getItem("resized") === String(wanted)) return false; // poistka proti načítavaniu dookola
  sessionStorage.setItem("resized", String(wanted));
  await invoke("resize_pet", { width: wanted });
  location.reload();
  return true;
}

// --- Ťahanie myšou a kliknutie ---

let pressed: { x: number; y: number } | null = null;

world.addEventListener("mousedown", (event) => {
  if (event.button === 0) pressed = { x: event.screenX, y: event.screenY };
});
world.addEventListener("mousemove", (event) => {
  if (!pressed) return;
  const moved = Math.abs(event.screenX - pressed.x) + Math.abs(event.screenY - pressed.y);
  if (moved > 4) {
    pressed = null;
    void petWindow.startDragging(); // odteraz okno ťahá Windows
  }
});
world.addEventListener("mouseup", () => {
  if (!pressed) return;
  pressed = null;
  void invoke("toggle_main"); // bol to klik, nie ťahanie: okno vyrastie zo sveta
});

// Kam si svet odtiahneš, tam ho nájdeš aj nabudúce.
void petWindow.onMoved(({ payload }) => {
  remember(POSITION_KEY, JSON.stringify({ x: payload.x, y: payload.y }));
});

async function start() {
  // Po preinštalovaní môže byť pamäť okna prázdna – doplníme ju zo súboru a načítame sa znova.
  if (await restoreSettings()) return location.reload();
  if (await fitWindow()) return;
  const saved = localStorage.getItem(POSITION_KEY);
  if (saved) {
    const { x, y } = JSON.parse(saved) as { x: number; y: number };
    await petWindow.setPosition(new PhysicalPosition(x, y));
  }
  hero.style.left = `${random(ZONE_FROM, ZONE_TO)}px`;
  applyTheme(theme.id);
  void run("idle");
}
void start();

void listen<MascotState>("pet-state", ({ payload }) => {
  if (payload === "fetch") visited();
  void run(payload);
});
// Na skúšanie: vynúti náladu (o chvíľu ju prepíše bežné pravidlo).
void listen<Mood>("pet-mood", ({ payload }) => setMood(payload));
// Zmena veľkosti izby v ponuke „Motív“: zmeníme okno a scénu postavíme nanovo.
void listen<number>("pet-size", () => {
  sessionStorage.removeItem("resized");
  void fitWindow();
});
// Zmena motívu: medzi izbou a ikonkou sa mení aj šírka okna.
void listen<string>("pet-theme", async ({ payload }) => {
  sessionStorage.removeItem("resized");
  if (!(await fitWindow())) applyTheme(payload);
});
void listen<{ text: string; sticky: boolean }>("pet-say", ({ payload }) => say(payload.text, payload.sticky));
void listen("pet-seen", () => {
  strip.removeAttribute("data-unread");
  visited();
  if (strip.dataset.state === "arrived") say("");
});
