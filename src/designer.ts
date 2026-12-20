// The form designer: draws a WinForms form from its *.Designer.cs and lets you move and resize
// the controls with the mouse. Every change is written straight into the code in the editor
// (so Ctrl+Z works and you see exactly what changed); nothing is compiled or started.
// Around the form: a toolbox of controls to add (left) and the selected control's properties
// and events (right). A double click on a control takes you to its handler in the code.

import { invoke } from "@tauri-apps/api/core";
import { type Control, type Edit, type Form, type Rect, addControl, addEvent, childrenOf, csString, cssColor, defaultEvent, dockOf, eventArgs, formSize, layout, numbers, ownerName, pointExpr, prop, removeControl, removeProp, setProp, sizeExpr, stringValue } from "./designer-model";
import { HIDDEN, SIDES, type Spec, anchorExpr, colorExpr, enumExpr, enumOption, eventsFor, fontExpr, parseAnchor, parseFont, specsFor } from "./designer-props";
import { t } from "./i18n";

/** The text the designer works on – in practice the file open in the code editor. */
export interface Doc {
  text(): string;
  line(index: number): string;
  apply(edits: Edit[]): void;
  /** The form's class name ("Form1"), used to name the form's own handlers. */
  name: string;
  /** Opens the form's code file at `handler`, writing an empty method first if there is none. */
  openHandler(handler: string, args: string): void;
  /** Switches to the code of the designer file itself, at the given line. */
  showCode(line: number): void;
}

/** What the toolbox offers, in the order people reach for them. */
const TOOLBOX = ["Button", "Label", "TextBox", "CheckBox", "RadioButton", "ComboBox", "ListBox", "GroupBox", "Panel", "PictureBox", "ProgressBar", "NumericUpDown", "DateTimePicker", "RichTextBox", "LinkLabel", "DataGridView", "TreeView", "ListView"];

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
  const body = el("div", "design-body");
  const tools = el("div", "design-tools");
  const scroll = el("div", "design-scroll");
  const props = el("div", "design-props");
  body.append(tools, scroll, props);
  host.append(bar, body);
  let menu: HTMLElement | null = null;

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
    client.dataset.container = ""; // a control dropped here goes directly onto the form
    win.addEventListener("contextmenu", (event) => {
      if (event.target === client || event.target === title) openMenu(event, "");
    });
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
      if (pages[0]) body.dataset.container = pages[0].name;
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
        pane.dataset.container = part.name;
        const w = horizontal ? rect.w : part.size;
        const h = horizontal ? part.size : rect.h;
        Object.assign(pane.style, { left: `${horizontal ? 0 : part.from}px`, top: `${horizontal ? part.from : 0}px`, width: `${w}px`, height: `${h}px` });
        fill(pane, form!.controls.filter((c) => c.parent === part.name).sort((a, b) => a.z - b.z), w, h);
        node.append(pane);
      }
    } else if (CONTAINERS.has(kind)) {
      if (kind === "GroupBox") node.append(el("span", "wf-caption", text));
      node.dataset.container = control.name;
      fill(node, childrenOf(form!, control.name), rect.w, rect.h);
    } else if (STRIPS.has(kind)) {
      for (const name of control.items) {
        const item = byName(name);
        const label = item ? (stringValue(prop(item.props, "Text")?.value ?? "") ?? "") : "";
        const entry = el("span", "wf-item", label.replace("&", "") || name);
        entry.dataset.item = name;
        node.append(entry);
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
    node.addEventListener("contextmenu", (event) => openMenu(event, control.name));
    node.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      if (event.button === 2) return; // the right button only opens the menu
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
    renderProps();
  }

  // --- The toolbox: click adds the control, dragging it onto the form puts it where you let go ---

  tools.append(el("h4", "prop-head", t("Toolbox")));
  for (const kind of TOOLBOX) {
    const tool = el("button", "design-tool", kind) as HTMLButtonElement;
    tool.type = "button";
    tool.addEventListener("pointerdown", (event) => startTool(event, kind));
    tools.append(tool);
  }

  function startTool(event: PointerEvent, kind: string) {
    if (event.button !== 0 || !form?.found) return;
    event.preventDefault();
    const [startX, startY] = [event.clientX, event.clientY];
    let ghost: HTMLElement | null = null; // the little label that follows the mouse
    const onMove = (e: PointerEvent) => {
      if (!ghost && Math.hypot(e.clientX - startX, e.clientY - startY) > 4) {
        ghost = el("div", "design-ghost", kind);
        host.append(ghost);
      }
      const frame = host.getBoundingClientRect();
      if (ghost) Object.assign(ghost.style, { left: `${e.clientX - frame.left + 10}px`, top: `${e.clientY - frame.top + 10}px` });
    };
    const onUp = (e: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (!ghost) return placeDefault(kind);
      ghost.remove();
      const under = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-container]");
      if (!under || !scroll.contains(under)) return; // let go outside the form: nothing happens
      const frame = under.getBoundingClientRect();
      place(kind, under.dataset.container!, e.clientX - frame.left, e.clientY - frame.top);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function place(kind: string, parent: string, x: number, y: number) {
    if (!form) return;
    const added = addControl(form, kind, parent, Math.max(0, Math.round(x)), Math.max(0, Math.round(y)), doc.line);
    selected = added.name;
    commit(added.edits);
    host.focus({ preventScroll: true });
  }

  /** A plain click in the toolbox: into the selected container (or next to the selected control). */
  function placeDefault(kind: string) {
    if (!form) return;
    const control = selected ? byName(selected) : null;
    const parent = control && CONTAINERS.has(control.kind) ? control.name : (control?.parent ?? "");
    const step = (childrenOf(form, ownerName(parent)).length % 8) * 14;
    place(kind, parent, 16 + step, 24 + step);
  }

  function remove(name: string) {
    const control = byName(name);
    if (!form || !control || control.parent === null) return;
    selected = null;
    commit(removeControl(form, name, doc.line));
  }

  // --- Events: a double click (or the menu) leads to the handler in the code ---

  function goHandler(control: Control | null, event: string) {
    if (!form) return;
    const existing = prop(control ? control.events : form.events, event);
    if (existing && !/^\w+$/.test(existing.value)) return doc.showCode(existing.line); // a lambda or such
    const handler = existing?.value ?? `${control ? control.name : doc.name}_${event}`;
    if (!existing) doc.apply([addEvent(form, control, event, handler, doc.line)]);
    doc.openHandler(handler, eventArgs(event));
  }

  scroll.addEventListener("dblclick", (event) => {
    const target = event.target as HTMLElement;
    const item = target.closest<HTMLElement>("[data-item]")?.dataset.item;
    const name = item ?? target.closest<HTMLElement>(".wf")?.dataset.name;
    const control = name ? byName(name) : null;
    if (control) goHandler(control, defaultEvent(control.kind));
    else if (target.closest(".wf-window")) goHandler(null, defaultEvent(""));
  });

  function closeMenu() {
    menu?.remove();
    menu = null;
  }

  /** The right-click menu of a control ("" = the form). */
  function openMenu(event: MouseEvent, name: string) {
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
    select(name);
    if (!form) return;
    const control = name ? byName(name) : null;
    const usual = defaultEvent(control?.kind ?? "");
    const entries: [string, () => void][] = [
      [t("Go to code: {0}", usual), () => goHandler(control, usual)],
      [t("Show in the designer code"), () => doc.showCode(control ? (control.block_line ?? control.last_line) : (form!.block_line ?? form!.last_line))],
    ];
    if (control && control.parent !== null) entries.push([t("Delete"), () => remove(control.name)]);
    menu = el("div", "design-menu");
    for (const [label, run] of entries) {
      const item = el("button", "", label) as HTMLButtonElement;
      item.type = "button";
      item.addEventListener("click", () => {
        closeMenu();
        run();
      });
      menu.append(item);
    }
    const frame = host.getBoundingClientRect();
    Object.assign(menu.style, { left: `${event.clientX - frame.left}px`, top: `${event.clientY - frame.top}px` });
    host.append(menu);
  }
  window.addEventListener("pointerdown", (event) => {
    if (menu && !menu.contains(event.target as Node)) closeMenu();
  }, true);

  // --- The property panel ---

  function renderProps() {
    props.replaceChildren();
    const control = selected ? byName(selected) : null;
    const isForm = selected === "" && !!form?.found;
    if (!form || (!control && !isForm)) {
      props.append(el("p", "design-note", t("Select a control to see its properties.")));
      return;
    }
    const kind = control ? control.kind : "";
    const own = control ? control.props : form.props;
    const set = (name: string, value: string | null) => {
      const edit = value === null ? removeProp(form!, control, name) : setProp(form!, control, name, value, doc.line);
      if (edit) commit([edit]);
    };

    props.append(el("h4", "prop-head", t("Properties")));
    const specs = specsFor(kind);
    for (const spec of specs) props.append(propRow(spec, prop(own, spec.name)?.value, (value) => set(spec.name, value)));

    // Whatever else the file sets is shown as it is written, and anything can be added by name.
    props.append(el("h4", "prop-head", t("Other")));
    const known = new Set(specs.map((spec) => spec.name));
    for (const other of own.filter((p) => !known.has(p.name) && !HIDDEN.has(p.name))) {
      const input = inputBox(other.value);
      input.disabled = other.line !== other.end; // a value over several lines is edited in the code
      input.addEventListener("change", () => set(other.name, input.value.trim() || null));
      props.append(row(other.name, input));
    }
    const newName = inputBox("");
    const newValue = inputBox("");
    newName.placeholder = t("property");
    newValue.placeholder = t("value (C#)");
    const add = () => {
      if (/^\w+$/.test(newName.value.trim()) && newValue.value.trim()) set(newName.value.trim(), newValue.value.trim());
    };
    newValue.addEventListener("change", add);
    const adder = el("div", "prop-row prop-add");
    adder.append(newName, newValue);
    props.append(adder);

    props.append(el("h4", "prop-head", t("Events")));
    const hooked = control ? control.events : form.events;
    for (const name of new Set([...eventsFor(kind, defaultEvent(kind)), ...hooked.map((e) => e.name)])) {
      const handler = prop(hooked, name)?.value;
      const go = el("button", handler ? "prop-event prop-event-on" : "prop-event", handler ?? "+") as HTMLButtonElement;
      go.type = "button";
      go.title = handler ? t("Go to the handler in the code") : t("Create a handler and go to it");
      go.addEventListener("click", () => goHandler(control, name));
      props.append(row(name, go));
    }
  }

  /** One line of the panel: the editor that fits the property. `set(null)` removes the line. */
  function propRow(spec: Spec, value: string | undefined, set: (value: string | null) => void): HTMLElement {
    if (spec.editor === "bool") {
      const box = checkbox((value ?? spec.def) === "true");
      box.addEventListener("change", () => set(String(box.checked)));
      return row(spec.name, box);
    }
    if (spec.editor === "number") {
      const input = inputBox(value ? String(numbers(value)[0] ?? "") : "", "number");
      input.placeholder = spec.def ?? "";
      input.addEventListener("change", () => set(input.value === "" ? null : String(Math.round(Number(input.value)))));
      return row(spec.name, input);
    }
    if (spec.editor === "text") {
      const input = inputBox(stringValue(value ?? "") ?? "");
      input.addEventListener("change", () => set(input.value ? csString(input.value) : null));
      return row(spec.name, input);
    }
    if (spec.editor === "enum") {
      const select = document.createElement("select");
      const current = value ? enumOption(value) : spec.def;
      for (const option of spec.options ?? []) select.append(new Option(option, option, false, option === current));
      select.addEventListener("change", () => set(enumExpr(form!, spec, select.value)));
      return row(spec.name, select);
    }
    if (spec.editor === "color") {
      const picker = inputBox(hex(cssColor(value)) ?? (spec.name === "ForeColor" ? "#000000" : "#f0f0f0"), "color");
      const raw = inputBox(value ?? "");
      raw.placeholder = "Color.Red";
      picker.addEventListener("change", () => set(colorExpr(form!, picker.value)));
      raw.addEventListener("change", () => set(raw.value.trim() || null));
      return row(spec.name, picker, raw);
    }
    if (spec.editor === "font") {
      const font = parseFont(value);
      const family = inputBox(font.family);
      family.className = "prop-wide";
      const size = inputBox(String(font.size), "number");
      const bold = checkbox(font.bold);
      const italic = checkbox(font.italic);
      size.className = "prop-small";
      const write = () => set(fontExpr(form!, { family: family.value.trim() || "Segoe UI", size: Number(size.value) || 9, bold: bold.checked, italic: italic.checked }));
      for (const input of [family, size, bold, italic]) input.addEventListener("change", write);
      return row(spec.name, family, size, tagged("B", bold), tagged("I", italic));
    }
    // Anchor: the sides the control keeps its distance to when the form is resized.
    const sides = parseAnchor(value);
    const boxes = SIDES.map((side) => checkbox(sides.includes(side)));
    for (const box of boxes) box.addEventListener("change", () => set(anchorExpr(form!, SIDES.filter((_, i) => boxes[i].checked))));
    return row(spec.name, ...boxes.map((box, i) => tagged(SIDES[i][0], box, SIDES[i])));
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
    if (event.key === "Escape") closeMenu();
    if (event.key === "Delete" && control && event.target === host) {
      event.preventDefault();
      return remove(control.name);
    }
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

function inputBox(value: string, type = "text"): HTMLInputElement {
  const input = document.createElement("input");
  input.type = type;
  input.value = value;
  return input;
}

function checkbox(checked: boolean): HTMLInputElement {
  const input = inputBox("", "checkbox");
  input.checked = checked;
  return input;
}

/** A checkbox with a one-letter label (B, I, or a side of the anchor). */
function tagged(letter: string, box: HTMLInputElement, title = ""): HTMLElement {
  const wrap = el("label", "prop-tag");
  wrap.title = title;
  wrap.append(box, el("span", "", letter));
  return wrap;
}

function row(label: string, ...editors: HTMLElement[]): HTMLElement {
  const line = el("div", "prop-row");
  const name = el("span", "prop-name", label);
  name.title = label;
  const value = el("div", "prop-value");
  value.append(...editors);
  line.append(name, value);
  return line;
}

const painter = document.createElement("canvas").getContext("2d");
/** Any CSS colour ("steelblue", "rgb(1, 2, 3)") as #rrggbb – what a colour picker wants. */
function hex(css: string | null): string | null {
  if (!css || !painter) return null;
  painter.fillStyle = "#000000";
  painter.fillStyle = css;
  return /^#[0-9a-f]{6}$/i.test(painter.fillStyle) ? painter.fillStyle : null;
}
