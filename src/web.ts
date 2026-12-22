// Preview: a web page right beside the code, for trying things out. It shows an HTML file of
// the project (through a small local server on the Rust side, so styles and scripts load), or
// any address you type – typically the project's own dev server, e.g. localhost:5173.
// After a save the page of a project file loads again by itself.

import { invoke } from "@tauri-apps/api/core";
import { currentFile, currentRoot, filesOpen, onFilesChange } from "./files";
import { isWebPage, previewAddress } from "./format";
import { t } from "./i18n";
import { splitter } from "./splitter";
import { remember } from "./store";

const panel = document.querySelector<HTMLElement>("#web")!;
const edge = document.querySelector<HTMLElement>("#web-edge")!;
const frame = document.querySelector<HTMLIFrameElement>("#web-frame")!;
const address = document.querySelector<HTMLInputElement>("#web-address")!;
const railBtn = document.querySelector<HTMLButtonElement>("#rail-web")!;
const pageBtn = document.querySelector<HTMLButtonElement>("#preview-btn")!;
const hint = document.querySelector<HTMLElement>("#web-hint")!;
const note = document.querySelector<HTMLElement>("#web-note")!;
let asked = 0; // the latest question about what an address answers

// The page's console: errors of its scripts, console.error / warn and files that did not load.
// Pages from our own server carry a small script that reports them (preview.rs); other sites
// (a dev server) cannot be looked into.
const consoleEl = document.querySelector<HTMLElement>("#web-console")!;
const consoleList = document.querySelector<HTMLElement>("#web-console-list")!;
const consoleCount = document.querySelector<HTMLElement>("#web-console-count")!;
let problems = 0;
function clearConsole() {
  problems = 0;
  consoleList.replaceChildren();
  consoleEl.hidden = true;
}
window.addEventListener("message", (event) => {
  const data = event.data as { nook?: string; kind?: string; text?: string } | null;
  if (event.source !== frame.contentWindow || data?.nook !== "console" || !own || !own.startsWith(event.origin)) return;
  const line = document.createElement("div");
  line.className = data.kind === "warn" ? "web-warn" : "web-error";
  line.textContent = String(data.text ?? "");
  consoleList.append(line);
  while (consoleList.childElementCount > 200) consoleList.firstElementChild!.remove();
  consoleCount.textContent = t("Console ({0})", String(++problems));
  consoleEl.hidden = false;
  consoleList.scrollTop = consoleList.scrollHeight;
});
document.querySelector("#web-console-clear")!.addEventListener("click", clearConsole);
/** Empties the panel: instead of a white rectangle it says how to get a page here. */
function blank() {
  frame.src = "about:blank";
  frame.hidden = true;
  hint.hidden = false;
  note.hidden = true;
  asked++;
  clearConsole();
}

/**
 * The page itself cannot be looked into (it is another site), so a blank one would stay a
 * riddle. For addresses on this computer Rust asks the server directly and we explain the answer.
 */
async function explain(url: string) {
  const mine = ++asked;
  note.hidden = true;
  if (!/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(`${url}/`) || (own && url.startsWith(own))) return;
  let text = "";
  try {
    const answer = await invoke<{ status: number; empty: boolean }>("preview_probe", { url });
    if (answer.status >= 400 && answer.empty) text = t("This address answers {0} with no page – it looks like an API, not a website. The pages come from the front end: start it with the arrow beside Run.", String(answer.status));
    else if (answer.status >= 400) text = t("This address answers with an error ({0}).", String(answer.status));
    else if (answer.empty) text = t("This address answers, but with an empty page.");
  } catch (error) {
    text = t(String(error));
  }
  if (mine !== asked) return;
  note.textContent = text;
  note.hidden = !text;
}
const OPEN_KEY = "agentnook.web.open";
const LAST_KEY = "agentnook.web.last"; // the address each project showed last (JSON by folder)
const isShown = () => !panel.hidden;
let own = ""; // "http://127.0.0.1:<port>/" of the shown project's own server

function lastAddresses(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

/** Shows an address in the panel (and remembers it for the project). */
function go(url: string) {
  address.value = url;
  frame.hidden = false;
  hint.hidden = true;
  void explain(url);
  clearConsole();
  // Setting \`src\` again loads the page again, also when the address did not change.
  frame.src = url;
  const root = currentRoot();
  if (root) remember(LAST_KEY, JSON.stringify({ ...lastAddresses(), [root]: url }));
}

async function serverOf(root: string): Promise<string> {
  const port = await invoke<number>("preview_serve", { root });
  return `http://127.0.0.1:${port}/`;
}

/** Shows a file of the project as a page. */
async function showPage(path: string) {
  const root = currentRoot();
  if (!root) return;
  show(true, false);
  own = await serverOf(root);
  if (root === currentRoot()) go(own + path.split("/").map(encodeURIComponent).join("/"));
}

/** Opens or closes the panel. Opening it shows what the project showed last, or its open page. */
function show(on: boolean, load = true) {
  if (on && !filesOpen()) return;
  panel.hidden = edge.hidden = !on;
  railBtn.setAttribute("aria-pressed", String(on));
  remember(OPEN_KEY, on ? "1" : "0");
  if (!on) return blank();
  if (load) void restore();
}

async function restore() {
  const root = currentRoot();
  if (!root) return;
  own = await serverOf(root).catch(() => "");
  if (root !== currentRoot()) return;
  const last = lastAddresses()[root];
  const file = currentFile();
  // The local server gets a new port every time the app starts: an old address of it is stale.
  if (last && !/^http:\/\/127\.0\.0\.1:\d+\//.test(last)) {
    // The address stays in the box either way; the page is loaded only when something answers there.
    address.value = last;
    const alive = await answers(last);
    if (root !== currentRoot()) return;
    if (alive) go(last);
    else blank();
  }
  else if (file && isWebPage(file)) go(own + file.split("/").map(encodeURIComponent).join("/"));
  else if (last) go(own + last.replace(/^http:\/\/127\.0\.0\.1:\d+\//, ""));
  else {
    address.value = "";
    blank();
  }
}

// The Files view tells us what goes on: another project, another file, a save.
onFilesChange((what) => {
  const file = currentFile();
  pageBtn.hidden = !file || !isWebPage(file);
  if (what === "project") {
    const on = filesOpen() && localStorage.getItem(OPEN_KEY) === "1";
    panel.hidden = edge.hidden = !on;
    railBtn.setAttribute("aria-pressed", String(on));
    if (on) void restore();
  }
  // A page served from the project's files is stale after a save; a dev server reloads itself.
  if (what === "saved" && isShown() && own && frame.src.startsWith(own)) {
    clearConsole();
    frame.src = address.value;
  }
});

railBtn.addEventListener("click", () => show(!isShown()));
// A click on an address in the Run output ("Local: http://localhost:3000") shows it here.
function preview(event: Event, onlyWhenIdle: boolean) {
  const url = previewAddress((event as CustomEvent<string>).detail);
  if (!url || !filesOpen()) return;
  // A started project shows itself only in an idle panel – it must not replace a page you are looking at.
  if (onlyWhenIdle && isShown() && !frame.hidden) return;
  show(true, false);
  go(url);
}
window.addEventListener("nook-preview", (event) => preview(event, false));
// A link in the conversation to a page of the project (links.ts).
window.addEventListener("nook-page", (event) => void showPage((event as CustomEvent<string>).detail));
window.addEventListener("nook-preview-auto", (event) => preview(event, true));

/** Does anything answer at this address? (A dev server remembered from last time may not be running.) */
async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(2500) });
    return true;
  } catch {
    return false;
  }
}
pageBtn.addEventListener("click", () => {
  const file = currentFile();
  if (file) void showPage(file);
});
document.querySelector("#web-form")!.addEventListener("submit", (event) => {
  event.preventDefault();
  const url = previewAddress(address.value);
  if (url) go(url);
});
document.querySelector("#web-reload")!.addEventListener("click", () => address.value && go(address.value));
document.querySelector("#web-outside")!.addEventListener("click", () => {
  if (/^https?:\/\//i.test(address.value)) void invoke("open_link", { url: address.value }).catch(() => {});
});
document.querySelector("#web-close")!.addEventListener("click", () => show(false));
// Typing an address must not trigger the window's own shortcuts (Esc hides the window, Ctrl+D…).
address.addEventListener("keydown", (event) => event.stopPropagation());
address.placeholder = t("localhost:5173 or an address");

splitter(edge, panel, "agentnook.web.width", { edge: "left", min: 220, max: 1400, initial: 480 });
