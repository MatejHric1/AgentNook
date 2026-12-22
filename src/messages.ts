// Rendering into a tab: messages, thoughts, tool rows and their bodies.

import { invoke } from "@tauri-apps/api/core";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { diffLines, stripFence } from "./diff";
import { elapsed, shortCount } from "./format";
import { t } from "./i18n";
import { Tab, ToolContent } from "./types";

// --- Rendering into a tab ---

/** Is the user scrolled (almost) to the end? Only then do we scroll automatically. */
export function nearBottom(pane: HTMLElement): boolean {
  // A pane that is not on the screen (another tab is shown) cannot be measured or scrolled:
  // it keeps what held when it was last seen, and `catchUp` scrolls it once it is back.
  if (!pane.clientHeight) return pane.dataset.away !== "1";
  const near = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 60;
  pane.dataset.away = near ? "0" : "1";
  return near;
}

/** A tab came back to the screen: go to the end if it was there before, or if the agent is at work. */
export function catchUp(tab: Tab) {
  if (tab.busy || tab.pane.dataset.away !== "1") {
    tab.pane.scrollTop = tab.pane.scrollHeight;
    tab.pane.dataset.away = "0";
  }
}

export function append(tab: Tab, el: HTMLElement) {
  const stick = nearBottom(tab.pane);
  tab.pane.querySelector(".empty")?.remove();
  // The end of the transcript is reserved: first the messages waiting in the queue, then the
  // "working" row. New content goes above them; a queued message goes above the row only.
  const tail = el.classList.contains("queued") ? ":scope > .working" : ":scope > .queued, :scope > .working";
  const before = tab.pane.querySelector(tail);
  if (before && before !== el) before.before(el);
  else if (!before) tab.pane.append(el);
  if (stick) tab.pane.scrollTop = tab.pane.scrollHeight;
}

export function addMessage(tab: Tab, kind: string, text: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `msg ${kind}`;
  el.textContent = text;
  append(tab, el);
  return el;
}

// --- The "working" row: animated dots, what the agent is doing, and for how long ---

const workingTimers = new WeakMap<Tab, number>();

/** Shows the row at the end of the transcript and keeps its clock running until `hideWorking`. */
export function showWorking(tab: Tab) {
  hideWorking(tab);
  const row = document.createElement("div");
  row.className = "working";
  row.innerHTML = `<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="what"></span><span class="time"></span>`;
  row.querySelector(".what")!.textContent = t("Working…");
  const stick = nearBottom(tab.pane);
  tab.pane.append(row);
  if (stick) tab.pane.scrollTop = tab.pane.scrollHeight;

  const started = Date.now();
  const tokensAtStart = tab.usage?.used;
  const tick = () => {
    const parts = [elapsed((Date.now() - started) / 1000)];
    // Tokens added to the context during this turn, when the agent reports them.
    const added = tab.usage && tokensAtStart !== undefined ? tab.usage.used - tokensAtStart : 0;
    if (added > 0) parts.push(t("{0} tokens", shortCount(added)));
    row.querySelector(".time")!.textContent = parts.join(" · ");
  };
  tick();
  workingTimers.set(tab, window.setInterval(tick, 1000));
}

/** Changes the text of the row, e.g. "Thinking…" or the name of the running tool. */
export function setWorking(tab: Tab, text: string) {
  const what = tab.pane.querySelector(":scope > .working .what");
  if (what && what.textContent !== text) what.textContent = text;
}

export function hideWorking(tab: Tab) {
  clearInterval(workingTimers.get(tab));
  workingTimers.delete(tab);
  tab.pane.querySelector(":scope > .working")?.remove();
}

/** Converts Markdown (bold, lists, code…) to HTML. DOMPurify strips anything dangerous from it. */
export function renderMarkdown(text: string): string {
  const html = marked.parse(text, { async: false, gfm: true, breaks: true });
  // Links to files ("C:/project/report.html", file://…) are kept too: the stock rule would drop
  // them and leave a link that does nothing. No link is ever followed by the page itself –
  // every click is caught below and in links.ts.
  return DOMPurify.sanitize(html, { ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|file):|[a-z]:[\\/]|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i });
}

// Links in the chat open in the browser. Left alone, a click would load the page inside
// this window and replace the whole app with it.
document.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest?.("a[href]");
  if (!link) return;
  event.preventDefault();
  const url = link.getAttribute("href") ?? "";
  if (/^https?:\/\//i.test(url)) void invoke("open_link", { url }).catch(() => {});
});

/** An agent's thought: a collapsed row "Thought for 3 s"; a click expands the full text. */
export function addThought(tab: Tab): HTMLElement {
  const el = document.createElement("details");
  el.className = "msg thought";
  el.append(document.createElement("summary"), document.createElement("div"));
  append(tab, el);
  return el;
}

/** The agent's answers as it wrote them (Markdown) – the page keeps only the drawn form. For saving the chat. */
export const rawText = new WeakMap<HTMLElement, string>();

export function addChunk(tab: Tab, kind: string, text: string) {
  if (tab.streaming?.kind !== kind) {
    const el = kind === "thought" ? addThought(tab) : addMessage(tab, kind, "");
    tab.streaming = { kind, el, text: "", started: Date.now() };
  }
  const stick = nearBottom(tab.pane);
  const { el, started } = tab.streaming;
  tab.streaming.text += text;
  // The reply arrives in chunks, so we re-render all of it every time.
  if (kind === "agent") {
    el.innerHTML = renderMarkdown(tab.streaming.text);
    rawText.set(el, tab.streaming.text);
  } else if (kind === "thought") {
    const seconds = Math.round((Date.now() - started) / 1000);
    // When replaying an old chat we don't know how long the thought took.
    el.firstElementChild!.textContent = tab.replaying ? t("Thought") : seconds ? t("Thought for {0} s", seconds) : t("Thought for a moment");
    el.lastElementChild!.textContent = tab.streaming.text;
  } else {
    // Thumbnails of the message's pictures (a replayed chat) stay under the text.
    const thumbs = [...el.children].filter((child) => child.classList.contains("thumbs"));
    el.textContent = tab.streaming.text;
    el.append(...thumbs);
  }
  if (stick) tab.pane.scrollTop = tab.pane.scrollHeight;
}

/** A tool row: the first word (what it does) in bold, the rest (on what) muted – e.g. "Read notes.txt". */
export function setToolTitle(row: HTMLElement, title: string) {
  // A terminal command tends to be long and its first word says nothing ("cd", "$out"),
  // so it gets its own label and the whole text goes into the description.
  const kind = row.dataset.kind;
  const [name, ...rest] =
    kind === "execute"
      ? [t("Command"), title]
      : kind === "compact"
        ? [t("Compacting chat"), t("older messages are summarised to make room for more")]
        : title.split(" ");
  const head = row.firstElementChild!;
  head.children[0].textContent = name;
  head.children[1].textContent = rest.join(" ");
  (head.children[1] as HTMLElement).title = title;
}

/** A new tool row: a header (name, description, change counts) and a body with details. */
export function createToolRow(): HTMLElement {
  const row = document.createElement("div");
  row.className = "tool";
  row.dataset.status = "pending";
  const head = document.createElement("div");
  head.className = "tool-head";
  head.append(document.createElement("b"), document.createElement("span"), document.createElement("i"));
  // A click on the header collapses or expands the body.
  head.addEventListener("click", () => row.toggleAttribute("data-closed"));
  const body = document.createElement("div");
  body.className = "tool-body";
  row.append(head, body);
  return row;
}

export const MAX_LINES = 300; // longer diffs and outputs are cut short so the window doesn't stutter

/** Renders a tool's body: file changes in red/green, everything else as text. */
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
        more.textContent = t("… and {0} more lines", lines.length - MAX_LINES);
        box.append(more);
      }
      body.append(box);
    } else if (item.type === "content" && item.content?.text?.trim()) {
      const lines = stripFence(item.content.text).split("\n");
      const out = document.createElement("pre");
      out.textContent = lines.slice(0, MAX_LINES).join("\n") + (lines.length > MAX_LINES ? "\n" + t("… and {0} more lines", lines.length - MAX_LINES) : "");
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
  // Changes and command output show right away; read files and searches only after a click.
  const kind = row.dataset.kind;
  if (!row.dataset.seen && body.childElementCount) {
    row.dataset.seen = "1";
    row.toggleAttribute("data-closed", kind !== "edit" && kind !== "execute");
  }
}

/** An empty tab with text in the middle and optional buttons. */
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
  // Fixed error texts from the Rust side get translated when they are in a dictionary.
  addMessage(tab, "error", t(String(error)));
}
