// Vykresľovanie do karty: správy, úvahy, riadky nástrojov a ich telá.

import DOMPurify from "dompurify";
import { marked } from "marked";
import { diffLines, stripFence } from "./diff";
import { Tab, ToolContent } from "./types";

// --- Vykresľovanie do karty ---

/** Je používateľ odrolovaný (takmer) na konci? Len vtedy rolujeme automaticky. */
export function nearBottom(pane: HTMLElement): boolean {
  return pane.scrollHeight - pane.scrollTop - pane.clientHeight < 60;
}

export function append(tab: Tab, el: HTMLElement) {
  const stick = nearBottom(tab.pane);
  tab.pane.querySelector(".empty")?.remove();
  tab.pane.append(el);
  if (stick) tab.pane.scrollTop = tab.pane.scrollHeight;
}

export function addMessage(tab: Tab, kind: string, text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `msg ${kind}`;
  el.textContent = text;
  append(tab, el);
  return el;
}

/** Prevedie Markdown (tučné, zoznamy, kód…) na HTML. DOMPurify z neho vyhodí všetko nebezpečné. */
export function renderMarkdown(text: string): string {
  const html = marked.parse(text, { async: false, gfm: true, breaks: true });
  return DOMPurify.sanitize(html);
}

/** Úvaha agenta: zbalený riadok „Premýšľal 3 s“, klikom sa rozbalí celý text. */
export function addThought(tab: Tab): HTMLElement {
  const el = document.createElement("details");
  el.className = "msg thought";
  el.append(document.createElement("summary"), document.createElement("div"));
  append(tab, el);
  return el;
}

export function addChunk(tab: Tab, kind: string, text: string) {
  if (tab.streaming?.kind !== kind) {
    const el = kind === "thought" ? addThought(tab) : addMessage(tab, kind, "");
    tab.streaming = { kind, el, text: "", started: Date.now() };
  }
  const stick = nearBottom(tab.pane);
  const { el, started } = tab.streaming;
  tab.streaming.text += text;
  // Odpoveď prichádza po kúskoch, preto ju zakaždým vykreslíme celú odznova.
  if (kind === "agent") {
    el.innerHTML = renderMarkdown(tab.streaming.text);
  } else if (kind === "thought") {
    const seconds = Math.round((Date.now() - started) / 1000);
    // Pri prehrávaní starého rozhovoru nevieme, ako dlho úvaha trvala.
    el.firstElementChild!.textContent = tab.replaying ? "Úvaha" : seconds ? `Premýšľal ${seconds} s` : "Premýšľal chvíľu";
    el.lastElementChild!.textContent = tab.streaming.text;
  } else {
    el.textContent = tab.streaming.text;
  }
  if (stick) tab.pane.scrollTop = tab.pane.scrollHeight;
}

/** Riadok nástroja: prvé slovo (čo robí) tučne, zvyšok (s čím) tlmene – napr. „Read zima.txt“. */
export function setToolTitle(row: HTMLElement, title: string) {
  // Príkaz do terminálu býva dlhý a jeho prvé slovo nič nehovorí („cd“, „$out“),
  // preto dostane vlastnú nálepku a celý text ide do popisu.
  const kind = row.dataset.kind;
  const [name, ...rest] =
    kind === "execute"
      ? ["Príkaz", title]
      : kind === "compact"
        ? ["Zhutňujem rozhovor", "staršie správy sa zhrnú, aby bolo miesto na ďalšie"]
        : title.split(" ");
  const head = row.firstElementChild!;
  head.children[0].textContent = name;
  head.children[1].textContent = rest.join(" ");
  (head.children[1] as HTMLElement).title = title;
}

/** Nový riadok nástroja: hlavička (názov, popis, počty zmien) a telo s podrobnosťami. */
export function createToolRow(): HTMLElement {
  const row = document.createElement("div");
  row.className = "tool";
  row.dataset.status = "pending";
  const head = document.createElement("div");
  head.className = "tool-head";
  head.append(document.createElement("b"), document.createElement("span"), document.createElement("i"));
  // Klik na hlavičku telo zbalí alebo rozbalí.
  head.addEventListener("click", () => row.toggleAttribute("data-closed"));
  const body = document.createElement("div");
  body.className = "tool-body";
  row.append(head, body);
  return row;
}

export const MAX_LINES = 300; // dlhšie zmeny a výstupy skrátime, nech sa okno nezadrháva

/** Vykreslí telo nástroja: zmeny súborov červeno/zeleno, ostatné ako text. */
export function renderToolBody(row: HTMLElement, content: ToolContent[]) {
  const [head, body] = row.children as unknown as [HTMLElement, HTMLElement];
  body.replaceChildren();
  let added = 0;
  let removed = 0;

  for (const item of content) {
    if (item.type === "diff") {
      const lines = diffLines(item.oldText ?? "", item.newText ?? "");
      added += lines.filter((l) => l.sign === "+").length;
      removed += lines.filter((l) => l.sign === "-").length;
      const box = document.createElement("div");
      box.className = "diff";
      for (const line of lines.slice(0, MAX_LINES)) {
        const el = document.createElement("div");
        el.dataset.sign = line.sign;
        el.textContent = line.text || " ";
        box.append(el);
      }
      if (lines.length > MAX_LINES) {
        const more = document.createElement("small");
        more.textContent = `… a ďalších ${lines.length - MAX_LINES} riadkov`;
        box.append(more);
      }
      body.append(box);
    } else if (item.type === "content" && item.content?.text?.trim()) {
      const lines = stripFence(item.content.text).split("\n");
      const out = document.createElement("pre");
      out.textContent = lines.slice(0, MAX_LINES).join("\n") + (lines.length > MAX_LINES ? `\n… a ďalších ${lines.length - MAX_LINES} riadkov` : "");
      body.append(out);
    }
  }

  const stat = head.children[2];
  stat.replaceChildren();
  if (added || removed) {
    const plus = document.createElement("span");
    plus.dataset.sign = "+";
    plus.textContent = `+${added}`;
    const minus = document.createElement("span");
    minus.dataset.sign = "-";
    minus.textContent = `−${removed}`;
    stat.append(plus, minus);
  }
  row.toggleAttribute("data-has-body", body.childElementCount > 0);
  // Zmeny a výstup príkazu sú vidno hneď; prečítané súbory a hľadanie až po kliknutí.
  const kind = row.dataset.kind;
  if (!row.dataset.seen && body.childElementCount) {
    row.dataset.seen = "1";
    row.toggleAttribute("data-closed", kind !== "edit" && kind !== "execute");
  }
}

/** Prázdna karta s textom uprostred a voliteľnými tlačidlami. */
export function showEmpty(
  pane: HTMLElement,
  text: string,
  buttons: { label: string; action: () => void; plain?: boolean }[] = [],
) {
  pane.replaceChildren();
  const box = document.createElement("div");
  box.className = "empty";
  const p = document.createElement("p");
  p.textContent = text;
  box.append(p);
  for (const { label, action, plain } of buttons) {
    const btn = document.createElement("button");
    btn.className = plain ? "wide" : "primary";
    btn.textContent = label;
    btn.addEventListener("click", action);
    box.append(btn);
  }
  pane.append(box);
}

export function showError(tab: Tab, error: unknown) {
  tab.streaming = null;
  addMessage(tab, "error", String(error));
}
