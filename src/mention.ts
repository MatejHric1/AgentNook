// "@" in the message box: a small list of the project's files appears, typing narrows it down,
// Enter (or Tab, or a click) writes the chosen file's path into the message.

import { input } from "./dom";
import { fuzzyScore, mentionPath, mentionQuery } from "./format";
import { projectFiles } from "./links";
import { active } from "./state";

const panel = document.querySelector<HTMLElement>("#mention")!;
const MAX = 8;
let shown: string[] = [];
let index = 0;
let request = 0;

function hide() {
  panel.hidden = true;
  shown = [];
}

async function refresh() {
  const tab = active;
  const asked = tab && input.selectionStart === input.selectionEnd ? mentionQuery(input.value, input.selectionStart) : null;
  if (!tab || !asked) return hide();
  const mine = ++request;
  const files = await projectFiles(tab.cwd);
  if (mine !== request) return; // a newer keystroke asked meanwhile
  const depth = (path: string) => path.split("/").length;
  const ranked = asked.query
    ? files.map((path) => ({ path, score: fuzzyScore(path, asked.query) })).filter((x) => x.score >= 0).sort((a, b) => b.score - a.score).map((x) => x.path)
    : [...files].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  shown = ranked.slice(0, MAX);
  index = Math.min(index, Math.max(0, shown.length - 1));
  render();
}

function render() {
  panel.hidden = shown.length === 0;
  panel.replaceChildren();
  shown.forEach((path, i) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "choice";
    item.toggleAttribute("data-on", i === index);
    const slash = path.lastIndexOf("/");
    const name = document.createElement("span");
    name.textContent = path.slice(slash + 1);
    const folder = document.createElement("small");
    folder.textContent = path.slice(0, Math.max(slash, 0));
    item.append(name, folder);
    // mousedown, not click: the input box keeps its cursor
    item.addEventListener("mousedown", (event) => {
      event.preventDefault();
      pick(path);
    });
    panel.append(item);
  });
}

function pick(path: string) {
  const caret = input.selectionStart;
  const asked = mentionQuery(input.value, caret);
  if (!asked) return hide();
  const written = `${mentionPath(path)} `;
  input.value = input.value.slice(0, asked.start) + written + input.value.slice(caret);
  const end = asked.start + written.length;
  input.setSelectionRange(end, end);
  hide();
  input.dispatchEvent(new Event("input")); // the box grows, the send button wakes up
}

input.addEventListener("input", () => {
  index = 0;
  void refresh();
});
input.addEventListener("click", () => void refresh());
input.addEventListener("blur", hide);
// Capture phase, so this runs before the handler that sends the message on Enter.
input.addEventListener(
  "keydown",
  (event) => {
    if (panel.hidden || !shown.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      index = (index + (event.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
      render();
    } else if (event.key === "Enter" || event.key === "Tab") {
      pick(shown[index]);
    } else if (event.key === "Escape") {
      hide();
    } else {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  },
  true,
);
