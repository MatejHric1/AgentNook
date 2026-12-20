// The form designer: draws a WinForms form from its *.Designer.cs and lets you move and resize
// the controls with the mouse. Every change is written straight into the code in the editor
// (so Ctrl+Z works and you see exactly what changed); nothing is compiled or started.

import { invoke } from "@tauri-apps/api/core";
import { type Control, type Edit, type Form, type Rect, childrenOf, csString, cssColor, dockOf, formSize, layout, numbers, pointExpr, prop, setProp, sizeExpr, stringValue } from "./designer-model";
import { t } from "./i18n";

/** The text the designer works on – in practice the file open in the code editor. */
export interface Doc {
  text(): string;
  line(index: number): string;
  apply(edits: Edit[]): void;
}

const CONTAINERS = new Set(["Panel", "GroupBox", "FlowLayoutPanel", "TableLayoutPanel", "TabPage", "UserControl"]);
const INPUTS = new Set(["TextBox", "RichTextBox", "MaskedTextBox", "NumericUpDown", "DateTimePicker", "ComboBox"]);
const LISTS = new Set(["ListBox", "ListView", "TreeView", "DataGridView", "CheckedListBox", "PropertyGrid", "WebBrowser", "WebView2"]);
const STRIPS = new Set(["MenuStrip", "ToolStrip", "StatusStrip"]);

export function mountDesigner(host: HTMLElement, doc: Doc) {
  let form: Form | null = null;
  let selected: string | null = null; // a control's name, "" = the form itself
  const rects = new Map<string, Rect>(); // where each control was drawn, inside its parent
  let request = 0;

  host.tabIndex = 0;
  host.replaceChildren();
  const bar = el("div", "design-bar");
  const scroll = el("div", "design-scroll");
  host.append(bar, scroll);

  const who = el("b", "design-who");
  const textInput = field(t("Text"), "text", "design-text");
  const nums = ["X", "Y", "W", "H"].map((label) => field(label, "number", "design-num"));
  bar.append(who, textInput.wrap, ...nums.map((n) => n.wrap));

  const byName = (name: string) => form?.controls.find((c) => c.name === name) ?? null;

  /** Reads the code again and redraws. Called after every change, ours or typed in the editor. */
  async function refresh() {
    const mine = ++request;
    const parsed = await invoke<Form>("parse_designer", { text: doc.text() });
    if (mine !== request) return; // a newer refresh is already on its way
    form = parsed;
    if (selected && !byName(selected)) selected = null;
    draw();
  }

  function draw() {
    scroll.replaceChildren();
    rects.clear();
    if (!form?.found) {
      scroll.append(el("p", "design-note", t("This file has no InitializeComponent – it is not a form.")));
      return renderBar();
    }
    const size = formSize(form);
    const win = el("div", "wf-window");
    win.style.width = `${size.w}px`;
    const title = el("div", "wf-title", stringValue(prop(form.props, "Text")?.value ?? "") ?? "");
    const client = el("div", "wf-client");
    client.style.height = `${size.h}px`;
    client.style.background = cssColor(prop(form.props, "BackColor")?.value) ?? "";
    win.append(title, client);
    fill(client, childrenOf(form, ""), size.w, size.h);

    // The form itself: a click on its empty area selects it, the corner resizes it.
    win.addEventListener("pointerdown", (event) => {
      if (event.target === client || event.target === title) select("");
    });
    const corner = el("i", "wf-corner");
    corner.addEventListener("pointerdown", (event) =>
      drag(event, (dx, dy, done) => {
        const w = Math.max(60, size.w + dx);
        const h = Math.max(40, size.h + dy);
        win.style.width = `${w}px`;
        client.style.height = `${h}px`;
        if (done) commit([setProp(form!, null, "ClientSize", sizeExpr(form!, w, h), doc.line)]);
      }),
    );
    win.append(corner);
    win.toggleAttribute("data-selected", selected === "");
    scroll.append(win);
    renderBar();
  }

  /** Draws `controls` into `parent`, whose inner size is `width` × `height`. */
  function fill(parent: HTMLElement, controls: Control[], width: number, height: number) {
    const placed = layout(controls, width, height);
    // The control added first lies on top, so it has to be drawn last.
    for (const control of [...controls].reverse()) {
      const rect = placed.get(control.name)!;
      rects.set(control.name, rect);
      parent.append(box(control, rect));
    }
  }

  function box(control: Control, rect: Rect): HTMLElement {
    const node = el("div", `wf wf-${control.kind.toLowerCase()}`);
    node.dataset.name = control.name;
    Object.assign(node.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
    const text = stringValue(prop(control.props, "Text")?.value ?? "") ?? "";
    const back = cssColor(prop(control.props, "BackColor")?.value);
    const fore = cssColor(prop(control.props, "ForeColor")?.value);
    if (back) node.style.background = back;
    if (fore) node.style.color = fore;
    const font = prop(control.props, "Font")?.value;
    if (font) {
      const points = numbers(font.replace(/"[^"]*"/, ""))[0];
      if (points) node.style.fontSize = `${Math.round(points * 1.333)}px`;
      if (/FontStyle\.Bold/.test(font)) node.style.fontWeight = "600";
      if (/FontStyle\.Italic/.test(font)) node.style.fontStyle = "italic";
    }
    if (prop(control.props, "Visible")?.value === "false") node.style.opacity = "0.4";

    const kind = control.kind;
    if (kind === "TabControl") {
      const pages = childrenOf(form!, control.name);
      const tabs = el("div", "wf-tabs");
      pages.forEach((page, i) => tabs.append(el("span", i === 0 ? "wf-tab wf-tab-on" : "wf-tab", stringValue(prop(page.props, "Text")?.value ?? "") ?? page.name)));
      const body = el("div", "wf-tabbody");
      node.append(tabs, body);
      // Only the first page is shown; its controls are positioned inside the page.
      if (pages[0]) fill(body, childrenOf(form!, pages[0].name), rect.w - 8, rect.h - 32);
    } else if (kind === "SplitContainer") {
      const horizontal = /Horizontal/.test(prop(control.props, "Orientation")?.value ?? "");
      const total = horizontal ? rect.h : rect.w;
      const distance = Math.min(numbers(prop(control.props, "SplitterDistance")?.value ?? "")[0] ?? total / 2, total);
      const parts = [
        { name: `${control.name}.Panel1`, from: 0, size: distance },
        { name: `${control.name}.Panel2`, from: distance + 4, size: total - distance - 4 },
      ];
      for (const part of parts) {
        const pane = el("div", "wf-pane");
        const w = horizontal ? rect.w : part.size;
        const h = horizontal ? part.size : rect.h;
        Object.assign(pane.style, { left: `${horizontal ? 0 : part.from}px`, top: `${horizontal ? part.from : 0}px`, width: `${w}px`, height: `${h}px` });
        fill(pane, form!.controls.filter((c) => c.parent === part.name), w, h);
        node.append(pane);
      }
    } else if (CONTAINERS.has(kind)) {
      if (kind === "GroupBox") node.append(el("span", "wf-caption", text));
      fill(node, childrenOf(form!, control.name), rect.w, rect.h);
    } else if (STRIPS.has(kind)) {
      for (const name of control.items) {
        const item = byName(name);
        const label = item ? (stringValue(prop(item.props, "Text")?.value ?? "") ?? "") : "";
        node.append(el("span", "wf-item", label.replace("&", "") || name));
      }
    } else if (kind === "CheckBox" || kind === "RadioButton") {
      node.append(el("i", kind === "CheckBox" ? "wf-check" : "wf-radio"), el("span", "", text));
      if (prop(control.props, "Checked")?.value === "true") node.dataset.checked = "";
    } else if (INPUTS.has(kind)) {
      const hint = stringValue(prop(control.props, "PlaceholderText")?.value ?? "") ?? "";
      node.append(el("span", text ? "" : "wf-hint", text || hint));
      if (kind === "ComboBox" || kind === "DateTimePicker" || kind === "NumericUpDown") node.append(el("i", "wf-arrow", "▾"));
    } else if (LISTS.has(kind) || kind === "PictureBox") {
      node.append(el("span", "wf-hint", control.name));
    } else if (kind === "ProgressBar") {
      node.append(el("i", "wf-progress"));
    } else if (kind === "Button" || kind === "Label" || kind === "LinkLabel") {
      node.append(el("span", "", text));
    } else {
      node.append(el("span", "wf-hint", `${control.name} (${kind})`)); // a control we do not know how to draw
    }

    const free = !dockOf(control) && kind !== "TabPage";
    node.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      select(control.name);
      if (!free || event.button !== 0) return;
      drag(event, (dx, dy, done) => {
        const x = rect.x + dx;
        const y = rect.y + dy;
        const live = find(control.name);
        if (live) Object.assign(live.style, { left: `${x}px`, top: `${y}px` });
        if (done && (dx || dy)) commit([setProp(form!, control, "Location", pointExpr(form!, x, y), doc.line)]);
      });
    });
    if (control.name === selected) {
      node.dataset.selected = "";
      if (free) addHandles(node, control, rect);
    }
    return node;
  }

  /** Eight small squares around the selected control; dragging one resizes it. */
  function addHandles(node: HTMLElement, control: Control, rect: Rect) {
    for (const side of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
      const handle = el("i", `wf-handle wf-handle-${side}`);
      handle.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        drag(event, (dx, dy, done) => {
          let { x, y, w, h } = rect;
          if (side.includes("e")) w += dx;
          if (side.includes("s")) h += dy;
          if (side.includes("w")) (x += dx), (w -= dx);
          if (side.includes("n")) (y += dy), (h -= dy);
          w = Math.max(4, w);
          h = Math.max(4, h);
          Object.assign((find(control.name) ?? node).style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
          if (!done) return;
          const edits = [setProp(form!, control, "Size", sizeExpr(form!, w, h), doc.line)];
          if (x !== rect.x || y !== rect.y) edits.push(setProp(form!, control, "Location", pointExpr(form!, x, y), doc.line));
          commit(edits);
        });
      });
      node.append(handle);
    }
  }

  /** Follows the mouse from a press to the release; `move` gets how far it has gone. */
  function drag(event: PointerEvent, move: (dx: number, dy: number, done: boolean) => void) {
    event.preventDefault();
    // Selecting a control redraws the form, so the pressed element may already be gone:
    // listen on the window instead of capturing the pointer on it.
    const target = window;
    const startX = event.clientX;
    const startY = event.clientY;
    const delta = (e: PointerEvent): [number, number] => [Math.round(e.clientX - startX), Math.round(e.clientY - startY)];
    const onMove = (e: PointerEvent) => move(...delta(e), false);
    const onUp = (e: PointerEvent) => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      move(...delta(e), true);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
  }

  /** The element that is drawing this control right now. */
  function find(name: string): HTMLElement | null {
    return host.querySelector<HTMLElement>(`.wf[data-name="${name}"]`);
  }

  function select(name: string | null) {
    if (selected === name) return;
    selected = name;
    draw();
    host.focus({ preventScroll: true });
  }

  function commit(edits: Edit[]) {
    doc.apply(edits);
    void refresh();
  }

  /** The strip above the form: the selected control's name, text, position and size. */
  function renderBar() {
    const control = selected ? byName(selected) : null;
    const isForm = selected === "" && !!form?.found;
    const any = !!control || isForm;
    who.textContent = control ? `${control.name} · ${control.kind}` : isForm ? t("Form") : t("Click a control to select it.");
    const props = control ? control.props : (form?.props ?? []);
    textInput.input.disabled = !any;
    textInput.input.value = any ? (stringValue(prop(props, "Text")?.value ?? "") ?? "") : "";
    const rect = control ? rects.get(control.name) : null;
    const size = form ? formSize(form) : { w: 0, h: 0 };
    const values = control && rect ? [rect.x, rect.y, rect.w, rect.h] : isForm ? [0, 0, size.w, size.h] : [0, 0, 0, 0];
    const movable = !!control && !dockOf(control) && control.kind !== "TabPage";
    nums.forEach((num, i) => {
      num.input.value = any ? String(values[i]) : "";
      num.input.disabled = control ? !movable : !(isForm && i >= 2);
    });
  }

  textInput.input.addEventListener("change", () => {
    if (!form || selected === null) return;
    commit([setProp(form, selected ? byName(selected) : null, "Text", csString(textInput.input.value), doc.line)]);
  });
  nums.forEach((num) =>
    num.input.addEventListener("change", () => {
      if (!form || selected === null) return;
      const [x, y, w, h] = nums.map((n) => Number(n.input.value) || 0);
      const control = selected ? byName(selected) : null;
      if (!control) return commit([setProp(form, null, "ClientSize", sizeExpr(form, w, h), doc.line)]);
      commit([setProp(form, control, "Location", pointExpr(form, x, y), doc.line), setProp(form, control, "Size", sizeExpr(form, w, h), doc.line)]);
    }),
  );

  // Arrow keys nudge the selected control by one point (ten with Shift).
  host.addEventListener("keydown", (event) => {
    const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const move = step[event.key];
    const control = selected ? byName(selected) : null;
    if (!move || !control || !form || event.target !== host || dockOf(control)) return;
    event.preventDefault();
    const rect = rects.get(control.name)!;
    const by = event.shiftKey ? 10 : 1;
    commit([setProp(form, control, "Location", pointExpr(form, rect.x + move[0] * by, rect.y + move[1] * by), doc.line)]);
  });

  return { refresh };
}

function el(tag: string, className: string, text = ""): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function field(label: string, type: string, className: string) {
  const wrap = el("label", `design-field ${className}`);
  const input = document.createElement("input");
  input.type = type;
  input.disabled = true;
  wrap.append(el("span", "", label), input);
  return { wrap, input };
}
