// The form designer: draws a WinForms form from its *.Designer.cs and lets you build it with
// the mouse. Every change is written straight into the code in the editor (so Ctrl+Z works and
// you see exactly what changed); nothing is compiled or started.
// Around the form: a toolbox of controls to add (left) and the selected control's properties
// and events (right); both can be resized and hidden. Below the form is the tray of things
// without a place on it (timers, dialogs). A double click leads to the handler in the code.

import { invoke } from "@tauri-apps/api/core";
import {
  COMPONENTS,
  type Control,
  type Edit,
  type Form,
  type Rect,
  type Arrange,
  type Guide,
  type Snippet,
  addControl,
  arrange,
  pasteControls,
  snap,
  snippet,
  addEvent,
  childrenOf,
  csString,
  cssColor,
  defaultEvent,
  dockOf,
  eventArgs,
  formSize,
  itemOwner,
  layout,
  GUNA_COMPONENTS,
  GUNA_SIZE,
  SYNCFUSION,
  ITEM_KINDS,
  lookOf,
  mnemonic,
  paintsItself,
  numbers,
  ownerName,
  pointExpr,
  prop,
  removeControl,
  removeProp,
  reorder,
  setProp,
  sizeExpr,
  stringValue,
  trayOf,
  alignOf,
} from "./designer-model";
import { CATEGORIES, HIDDEN, SIDES, type Spec, anchorExpr, colorExpr, enumExpr, enumOption, eventsFor, fontExpr, paddingExpr, pairExpr, parseAnchor, parseFont, shownNumbers, specsFor } from "./designer-props";
import { t } from "./i18n";
import { splitter } from "./splitter";
import { remember } from "./store";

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
  /** Is this text written in a project file of the project (`Guna.UI2` = the package is referenced)? */
  references?(text: string): Promise<boolean>;
  /** Renames a control in the designer file and in the form's code file. */
  rename(from: string, to: string): void;
}

/** What the toolbox offers, grouped; within a group in the order people reach for them. */
const TOOLBOX: [string, string[]][] = [
  ["Common controls", ["Button", "Label", "TextBox", "CheckBox", "RadioButton", "ComboBox", "ListBox", "LinkLabel", "PictureBox", "ProgressBar", "NumericUpDown", "DateTimePicker", "RichTextBox", "MaskedTextBox", "CheckedListBox", "DomainUpDown", "MonthCalendar", "TrackBar", "HScrollBar", "VScrollBar"]],
  ["Containers", ["GroupBox", "Panel", "TabControl", "SplitContainer", "FlowLayoutPanel", "TableLayoutPanel", "Splitter"]],
  ["Data", ["DataGridView", "ListView", "TreeView", "PropertyGrid", "BindingSource"]],
  ["Menus & toolbars", ["MenuStrip", "ToolStrip", "StatusStrip", "ContextMenuStrip"]],
  ["Components", ["Timer", "ToolTip", "ErrorProvider", "NotifyIcon", "ImageList", "HelpProvider", "FileSystemWatcher"]],
  ["Dialogs", ["OpenFileDialog", "SaveFileDialog", "FolderBrowserDialog", "ColorDialog", "FontDialog", "PrintDialog", "PrintPreviewDialog", "PageSetupDialog", "PrintDocument"]],
];

const CONTAINERS = new Set(["Panel", "GroupBox", "FlowLayoutPanel", "TableLayoutPanel", "TabPage", "UserControl"]);
const INPUTS = new Set(["TextBox", "RichTextBox", "MaskedTextBox", "NumericUpDown", "DateTimePicker", "ComboBox", "DomainUpDown"]);
const LISTS = new Set(["ListBox", "ListView", "TreeView", "DataGridView", "CheckedListBox", "PropertyGrid", "WebBrowser", "WebView2", "MonthCalendar"]);
const STRIPS = new Set(["MenuStrip", "ToolStrip", "StatusStrip"]);
/** What the "+" at the end of each kind of bar adds. */
const STRIP_ENTRY: Record<string, string> = { MenuStrip: "ToolStripMenuItem", ToolStrip: "ToolStripButton", StatusStrip: "ToolStripStatusLabel", ContextMenuStrip: "ToolStripMenuItem" };

// Remembered while the app runs: which groups of the panels are folded, and the open tab.
const folded = new Set<string>();
let panelTab: "props" | "events" = "props";
// What Ctrl+C took: kept while the app runs, so it can be pasted into another form too.
let copied: { snippets: Snippet[]; names: string[]; pastes: number; last: string[] } | null = null;

/** The pictures on the buttons that line controls up (16 × 16, drawn with the text colour). */
const ARRANGE: [Arrange, string, string, number][] = [
  ["left", "Align left edges", '<path d="M2 1v14"/><rect x="4" y="3" width="9" height="3"/><rect x="4" y="10" width="5" height="3"/>', 2],
  ["center", "Align centres (left to right)", '<path d="M8 1v14"/><rect x="3" y="3" width="10" height="3"/><rect x="5" y="10" width="6" height="3"/>', 2],
  ["right", "Align right edges", '<path d="M14 1v14"/><rect x="3" y="3" width="9" height="3"/><rect x="7" y="10" width="5" height="3"/>', 2],
  ["top", "Align top edges", '<path d="M1 2h14"/><rect x="3" y="4" width="3" height="9"/><rect x="10" y="4" width="3" height="5"/>', 2],
  ["middle", "Align middles (top to bottom)", '<path d="M1 8h14"/><rect x="3" y="3" width="3" height="10"/><rect x="10" y="5" width="3" height="6"/>', 2],
  ["bottom", "Align bottom edges", '<path d="M1 14h14"/><rect x="3" y="3" width="3" height="9"/><rect x="10" y="7" width="3" height="5"/>', 2],
  ["width", "Make the same width", '<path d="M2 8h12M4.5 5.5 2 8l2.5 2.5M11.5 5.5 14 8l-2.5 2.5"/>', 2],
  ["height", "Make the same height", '<path d="M8 2v12M5.5 4.5 8 2l2.5 2.5M5.5 11.5 8 14l2.5-2.5"/>', 2],
  ["size", "Make the same size", '<rect x="2" y="2" width="12" height="12"/><rect x="5.5" y="5.5" width="5" height="5"/>', 2],
  ["across", "Equal gaps left to right", '<path d="M2 1v14M14 1v14"/><rect x="4.5" y="4" width="2.5" height="8"/><rect x="9" y="4" width="2.5" height="8"/>', 3],
  ["down", "Equal gaps top to bottom", '<path d="M1 2h14M1 14h14"/><rect x="4" y="4.5" width="8" height="2.5"/><rect x="4" y="9" width="8" height="2.5"/>', 3],
];

/** The buttons on the edges of the Files view that show and hide the two side panels. */
export type Rails = { tools: HTMLButtonElement; props: HTMLButtonElement };

export function mountDesigner(host: HTMLElement, doc: Doc, rails: Rails) {
  let form: Form | null = null;
  let selected: string | null = null; // a control's name, "" = the form itself
  // The other controls selected along with it (Ctrl+click, a frame drawn with the mouse). They
  // share its container; `selected` is the one the panels show and the others line up to.
  const more = new Set<string>();
  const rects = new Map<string, Rect>(); // where each control was drawn, inside its parent
  const shownPage = new Map<string, string>(); // tab control → the page it is showing
  let request = 0;
  let menu: HTMLElement | null = null;
  let propFilter = "";
  let propList: HTMLElement | null = null;

  host.tabIndex = 0;
  host.replaceChildren();
  const bar = el("div", "design-bar");
  const body = el("div", "design-body");
  const tools = el("div", "design-tools");
  const toolsEdge = el("div", "");
  const scroll = el("div", "design-scroll");
  const propsEdge = el("div", "");
  const props = el("div", "design-props");
  body.append(tools, toolsEdge, scroll, propsEdge, props);
  host.append(bar, body);
  splitter(toolsEdge, tools, "agentnook.design.tools", { edge: "right", min: 90, max: 420, initial: 150 });
  splitter(propsEdge, props, "agentnook.design.props", { edge: "left", min: 170, max: 640, initial: 270 });

  const who = el("b", "design-who");
  const textField = field(t("Text"), "text", "design-text");
  const nums = ["X", "Y", "W", "H"].map((label) => field(label, "number", "design-num"));
  bar.append(who, textField.wrap, ...nums.map((n) => n.wrap));
  const arrangers = ARRANGE.map(([how, title, picture, least]) => {
    const button = el("button", "design-arrange") as HTMLButtonElement;
    button.type = "button";
    button.title = t(title);
    button.setAttribute("aria-label", t(title));
    button.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${picture}</svg>`;
    button.addEventListener("click", () => lineUp(how));
    return { button, least };
  });
  const arrangeBox = el("span", "design-arrangers");
  arrangeBox.append(...arrangers.map((a) => a.button));
  bar.append(arrangeBox);
  panelToggle(rails.tools, "agentnook.design.tools.hidden", tools, toolsEdge);
  panelToggle(rails.props, "agentnook.design.props.hidden", props, propsEdge);

  const byName = (name: string) => form?.controls.find((c) => c.name === name) ?? null;
  /** Everything selected, the main one first. */
  const picked = (): Control[] => [selected, ...more].map((name) => (name ? byName(name) : null)).filter((c): c is Control => !!c);
  /** Can it be moved with the mouse? Not when it is docked, a tab's page, or not drawn right now. */
  const movable = (control: Control) => !dockOf(control) && control.kind !== "TabPage" && control.parent !== null && rects.has(control.name);
  const textOf = (control: Control | null) => (control ? (stringValue(prop(control.props, "Text")?.value ?? "") ?? "") : "");

  /** Makes an icon on the edge show or hide one of the side panels (a hidden panel leaves only its icon). */
  function panelToggle(button: HTMLButtonElement, key: string, panel: HTMLElement, edge: HTMLElement) {
    const show = (on: boolean) => {
      panel.hidden = edge.hidden = !on;
      button.setAttribute("aria-pressed", String(on));
    };
    show(localStorage.getItem(key) !== "1");
    // `onclick` (not addEventListener): the designer is mounted anew for every form, the icon stays.
    button.onclick = () => {
      const on = !!panel.hidden;
      show(on);
      remember(key, on ? "0" : "1");
    };
  }

  /** Reads the code again and redraws. Called after every change, ours or typed in the editor. */
  async function refresh() {
    const mine = ++request;
    const parsed = await invoke<Form>("parse_designer", { text: doc.text() });
    if (mine !== request) return; // a newer refresh is already on its way
    form = parsed;
    if (libraryKey() !== toolsFor) renderTools(); // the form started (or stopped) using a library
    if (selected && !byName(selected)) selected = null;
    for (const name of [...more]) if (!byName(name) || name === selected) more.delete(name);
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
    // The window's frame as Windows draws it: icon, title, and the buttons the form really has.
    const flag = (name: string) => prop(form!.props, name)?.value !== "false";
    const border = /FormBorderStyle\.(\w+)/.exec(prop(form.props, "FormBorderStyle")?.value ?? "")?.[1] ?? "Sizable";
    const toolWindow = /ToolWindow/.test(border);
    const title = el("div", "wf-title");
    title.hidden = border === "None";
    if (flag("ShowIcon") && flag("ControlBox") && !toolWindow) title.append(el("i", "wf-title-icon"));
    title.append(el("span", "wf-title-text", stringValue(prop(form.props, "Text")?.value ?? "") ?? ""));
    if (flag("ControlBox")) {
      const buttons = el("span", "wf-title-buttons");
      // Minimise and maximise are shown while at least one of them is allowed; the other one is greyed.
      if (!toolWindow && (flag("MinimizeBox") || flag("MaximizeBox"))) {
        for (const [name, sign] of [["MinimizeBox", "wf-min"], ["MaximizeBox", "wf-max"]]) {
          const button = el("i", sign);
          button.toggleAttribute("data-off", !flag(name));
          buttons.append(button);
        }
      }
      buttons.append(el("i", "wf-close"));
      title.append(buttons);
    }
    const client = el("div", "wf-client");
    client.style.height = `${size.h}px`;
    client.style.background = cssColor(prop(form.props, "BackColor")?.value) ?? "";
    client.dataset.container = ""; // a control dropped here goes directly onto the form
    win.append(title, client);
    fill(client, childrenOf(form, ""), size.w, size.h);

    // The form itself: a click on its empty area selects it, the corner resizes it.
    win.addEventListener("pointerdown", (event) => {
      if (event.target !== client && !title.contains(event.target as Node)) return;
      select("");
      // Dragging over the form's empty area draws a frame: what it touches gets selected.
      if (event.target === client && event.button === 0) band(event, "");
    });
    win.addEventListener("contextmenu", (event) => {
      if (event.target === client || title.contains(event.target as Node)) openMenu(event, "");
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
    drawDropdowns(win);

    // The tray: timers, dialogs and other things that are part of the form but not drawn on it.
    const tray = trayOf(form);
    if (tray.length) {
      const row = el("div", "wf-tray");
      for (const component of tray) {
        const chip = el("button", "wf-chip", component.name) as HTMLButtonElement;
        chip.type = "button";
        chip.title = component.kind;
        chip.dataset.name = component.name;
        chip.toggleAttribute("data-selected", component.name === selected);
        chip.addEventListener("pointerdown", (event) => event.button === 0 && select(component.name));
        chip.addEventListener("contextmenu", (event) => openMenu(event, component.name));
        row.append(chip);
      }
      scroll.append(row);
    }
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

  /** One entry of a menu, a tool bar or a status bar: a click selects it. */
  function entryNode(name: string, className = "wf-item"): HTMLElement {
    const item = byName(name);
    const label = item?.kind === "ToolStripSeparator" ? "│" : textOf(item).replace("&", "") || name;
    const entry = el("span", className, label);
    entry.dataset.item = name;
    entry.toggleAttribute("data-selected", name === selected);
    entry.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      if (event.button === 0) select(name);
    });
    entry.addEventListener("contextmenu", (event) => openMenu(event, name));
    return entry;
  }

  /** The "+" that adds a new entry to a bar or to a menu. */
  function plusNode(kind: string, owner: string, className = "wf-item wf-plus"): HTMLElement {
    const plus = el("span", className, "+");
    plus.title = t("Add an entry");
    plus.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      if (event.button === 0) place(kind, owner, 0, 0);
    });
    return plus;
  }

  /** The opened menus: from the selected entry up to the bar, each level's entries are listed. */
  function drawDropdowns(win: HTMLElement) {
    if (!form || !selected) return;
    const chain: string[] = [];
    for (let name = selected, owner = itemOwner(form, name); owner; name = owner.name, owner = itemOwner(form, name)) chain.unshift(name);
    let anchor = chain.length ? win.querySelector<HTMLElement>(`[data-item="${chain[0]}"]`) : null;
    const frame = win.getBoundingClientRect();
    for (let level = 0; anchor && level < chain.length; level++) {
      const item = byName(chain[level]);
      if (!item || item.kind !== "ToolStripMenuItem") break;
      const drop = el("div", "wf-drop");
      for (const child of item.items) drop.append(entryNode(child, "wf-drop-item"));
      drop.append(plusNode("ToolStripMenuItem", item.name, "wf-drop-item wf-plus"));
      const at = anchor.getBoundingClientRect();
      // The first menu drops down from the bar, the deeper ones open to the right.
      Object.assign(drop.style, level === 0 ? { left: `${at.left - frame.left}px`, top: `${at.bottom - frame.top}px` } : { left: `${at.right - frame.left}px`, top: `${at.top - frame.top}px` });
      win.append(drop);
      anchor = drop.querySelector<HTMLElement>(`[data-item="${chain[level + 1]}"]`);
    }
  }

  function box(control: Control, rect: Rect): HTMLElement {
    // A control of a library (Guna2Button…) is drawn as the standard control it resembles.
    const kind = lookOf(control.kind);
    const vendor = kind !== control.kind;
    const node = el("div", `wf wf-${kind.toLowerCase()}`);
    node.dataset.name = control.name;
    Object.assign(node.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
    const text = textOf(control);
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
    // Where the text sits (TextAlign); each kind of control has its own default.
    const ALIGNED: Record<string, string> = { Label: "TopLeft", LinkLabel: "TopLeft", Button: "MiddleCenter", CheckBox: "MiddleLeft", RadioButton: "MiddleLeft", TextBox: "MiddleLeft" };
    if (ALIGNED[kind]) {
      const align = alignOf(prop(control.props, "TextAlign")?.value, ALIGNED[kind]);
      node.style.display = "flex";
      node.style.justifyContent = { left: "flex-start", center: "center", right: "flex-end" }[align.h];
      if (kind !== "TextBox") node.style.alignItems = { top: "flex-start", middle: "center", bottom: "flex-end" }[align.v];
      // Their buttons know only left / centre / right; the text is always in the middle of the height.
      if (paintsItself(control.kind) && kind === "Button") node.style.alignItems = "center";
      node.style.textAlign = align.h;
      // A label with a fixed size wraps its text; an AutoSize one grows instead.
      if (/Label$/.test(kind) && prop(control.props, "AutoSize")?.value !== "true") node.style.whiteSpace = "normal";
    }
    if (vendor) {
      // Libraries paint themselves: a fill colour (one or a gradient of two), rounded corners, their own border.
      if (paintsItself(control.kind)) node.classList.add("wf-vendor");
      if (/Circle/.test(control.kind)) node.style.borderRadius = "50%";
      const fill = cssColor(prop(control.props, "FillColor")?.value);
      const fill2 = cssColor(prop(control.props, "FillColor2")?.value);
      if (fill && fill2) node.style.background = `linear-gradient(90deg, ${fill}, ${fill2})`;
      else if (fill) node.style.background = fill;
      if (fill && fill !== "transparent") node.style.outline = "none"; // a painted panel needs no dashed outline
      const radius = numbers(prop(control.props, "BorderRadius")?.value ?? "")[0];
      if (radius) node.style.borderRadius = `${radius}px`;
      const edge = cssColor(prop(control.props, "BorderColor")?.value);
      const thick = numbers(prop(control.props, "BorderThickness")?.value ?? "")[0];
      if (edge) node.style.borderColor = edge;
      if (thick !== undefined) node.style.borderWidth = `${thick}px`;
      if (thick) node.style.borderStyle = "solid";
    }

    if (kind === "TabControl") {
      const pages = childrenOf(form!, control.name);
      // Selecting a page (or something just added to the control) brings that page up.
      const picked = pages.find((page) => page.name === selected);
      if (picked) shownPage.set(control.name, picked.name);
      const shown = pages.find((page) => page.name === shownPage.get(control.name)) ?? pages[0];
      const tabs = el("div", "wf-tabs");
      // Guna draws flat, wide tabs (ItemSize, 180 × 40 unless written); on the left unless Alignment says Top.
      const flat = paintsItself(control.kind);
      const [itemW, itemH] = flat ? [numbers(prop(control.props, "ItemSize")?.value ?? "")[0] ?? 180, numbers(prop(control.props, "ItemSize")?.value ?? "")[1] ?? 40] : [0, 24];
      const aside = flat && !/Top|Bottom/.test(prop(control.props, "Alignment")?.value ?? "");
      if (flat) {
        node.classList.add("wf-tabs-flat");
        node.toggleAttribute("data-aside", aside);
        node.style.setProperty("--tab-w", `${itemW}px`);
        node.style.setProperty("--tab-h", `${itemH}px`);
      }
      for (const page of pages) {
        const tab = el("span", page === shown ? "wf-tab wf-tab-on" : "wf-tab");
        tab.append(caption(textOf(page) || page.name));
        tab.toggleAttribute("data-selected", page.name === selected);
        tab.addEventListener("pointerdown", (event) => {
          event.stopPropagation();
          if (event.button !== 0) return;
          shownPage.set(control.name, page.name);
          selected = page.name;
          draw();
          host.focus({ preventScroll: true });
        });
        tab.addEventListener("contextmenu", (event) => openMenu(event, page.name));
        tabs.append(tab);
      }
      const pane = el("div", "wf-tabbody");
      node.append(tabs, pane);
      if (shown) {
        pane.dataset.container = shown.name;
        if (flat) fill(pane, childrenOf(form!, shown.name), aside ? rect.w - itemW : rect.w, aside ? rect.h : rect.h - itemH);
        else fill(pane, childrenOf(form!, shown.name), rect.w - 8, rect.h - 32);
      }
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
      if (kind === "GroupBox") {
        const head = el("span", "wf-caption");
        head.append(caption(text));
        // Guna's group box has a filled header strip (40 high) with the text in it.
        if (paintsItself(control.kind)) {
          node.classList.add("wf-group-flat");
          const strip = cssColor(prop(control.props, "CustomBorderColor")?.value);
          if (strip) head.style.background = strip;
          head.style.justifyContent = { left: "flex-start", center: "center", right: "flex-end" }[alignOf(prop(control.props, "TextAlign")?.value, "MiddleLeft").h];
        }
        node.append(head);
      }
      node.dataset.container = control.name;
      fill(node, childrenOf(form!, control.name), rect.w, rect.h);
    } else if (STRIPS.has(kind)) {
      for (const name of control.items) node.append(entryNode(name));
      node.append(plusNode(STRIP_ENTRY[kind], control.name));
    } else if (kind === "ToggleSwitch") {
      node.append(el("i", "wf-knob"));
      if (prop(control.props, "Checked")?.value === "true") node.dataset.checked = "";
    } else if (kind === "Separator") {
      node.append(el("i", "wf-line"));
    } else if (kind === "ControlBox") {
      // Which of the three window buttons it is (Guna: ControlBoxType; the close button when not said).
      const type = prop(control.props, "ControlBoxType")?.value ?? "";
      node.append(el("i", /Minimi[sz]e/.test(type) ? "wf-min" : /Maximi[sz]e/.test(type) ? "wf-max" : "wf-close"));
    } else if (kind === "CheckBox" || kind === "RadioButton") {
      const label = el("span", "");
      label.append(caption(text));
      node.append(el("i", kind === "CheckBox" ? "wf-check" : "wf-radio"), label);
      if (prop(control.props, "Checked")?.value === "true") node.dataset.checked = "";
    } else if (INPUTS.has(kind)) {
      const hint = stringValue(prop(control.props, "PlaceholderText")?.value ?? "") ?? "";
      node.append(el("span", text ? "" : "wf-hint", text || hint));
      if (kind !== "TextBox" && kind !== "RichTextBox" && kind !== "MaskedTextBox") node.append(el("i", "wf-arrow", "▾"));
    } else if (LISTS.has(kind) || kind === "PictureBox") {
      node.append(el("span", "wf-hint", control.name));
    } else if (kind === "ProgressBar") {
      // As full as the file says (Value between Minimum and Maximum); an untouched bar is empty.
      const number = (name: string, fallback: number) => numbers(prop(control.props, name)?.value ?? "")[0] ?? fallback;
      const [from, to] = [number("Minimum", 0), number("Maximum", 100)];
      const bar = el("i", "wf-progress");
      bar.style.width = `${to > from ? Math.min(100, Math.max(0, ((number("Value", 0) - from) / (to - from)) * 100)) : 0}%`;
      const shade = cssColor(prop(control.props, "ProgressColor")?.value);
      const shade2 = cssColor(prop(control.props, "ProgressColor2")?.value);
      if (shade) bar.style.background = shade2 ? `linear-gradient(90deg, ${shade}, ${shade2})` : shade;
      node.append(bar);
    } else if (kind === "Button" || kind === "Label" || kind === "LinkLabel") {
      const label = el("span", "");
      label.append(caption(text, prop(control.props, "UseMnemonic")?.value !== "false"));
      // A picture on the control (it lives in the .resx, which we do not read): a small sign that one is there.
      if (prop(control.props, "Image") || /Image(Button)?$/.test(control.kind)) node.append(el("i", "wf-image"));
      if (text || !node.querySelector(".wf-image")) node.append(label);
      // A button's text wraps when it does not fit on one line.
      if (kind === "Button") node.style.whiteSpace = "normal";
    } else {
      node.classList.add("wf-other"); // a control we do not know how to draw
      node.append(el("span", "wf-hint", `${control.name} (${kind})`));
    }
    node.title = vendor ? control.kind : "";

    const free = !dockOf(control) && kind !== "TabPage";
    node.addEventListener("contextmenu", (event) => openMenu(event, control.name));
    node.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      if (event.button === 2) return; // the right button only opens the menu
      const adding = event.ctrlKey || event.shiftKey;
      const was = control.name === selected || more.has(control.name);
      // Its empty inside: on something that cannot be dragged (a docked panel, a tab's page, a
      // pane) – or with Shift on any container – the mouse draws a selection frame in there.
      const inside = (event.target as HTMLElement).closest<HTMLElement>("[data-container]");
      const inner = inside && node.contains(inside) ? inside.dataset.container! : null;
      if (event.button === 0 && inner !== null && (!free || inner !== control.name || event.shiftKey)) {
        select(control.name);
        return band(event, inner);
      }
      if (adding && event.button === 0) {
        if (!was) toggle(control.name); // one already selected is dropped on release, unless it gets dragged
      } else if (!was) select(control.name);
      else if (control.name !== selected) lead(control.name);
      if (!free || event.button !== 0) return;
      move(event, control, rect, adding && was);
    });
    if (more.has(control.name)) node.dataset.also = "";
    if (control.name === selected) {
      node.dataset.selected = "";
      if (free && !more.size) addHandles(node, control, rect);
    }
    return node;
  }

  /** The controls beside this one (same container, not selected, drawn): what a dragged one can line up with. */
  function neighbours(control: Control, skip: Set<string>): Rect[] {
    return form!.controls.filter((c) => c.parent === control.parent && !skip.has(c.name) && rects.has(c.name)).map((c) => rects.get(c.name)!);
  }

  /** Shows the snap lines in the container of `name` (none = takes them away). */
  function showGuides(name: string, guides: Guide[]) {
    for (const old of host.querySelectorAll(".wf-guide")) old.remove();
    const into = find(name)?.parentElement;
    if (!into) return;
    for (const guide of guides) {
      const line = el("i", "wf-guide");
      Object.assign(line.style, { left: `${guide.x1}px`, top: `${guide.y1}px`, width: `${Math.max(1, guide.x2 - guide.x1)}px`, height: `${Math.max(1, guide.y2 - guide.y1)}px` });
      into.append(line);
    }
  }

  /**
   * Dragging a control moves everything selected with it. On the way it catches the lines of its
   * neighbours (Alt switches that off); letting go with Ctrl held leaves a copy there instead.
   */
  function move(event: PointerEvent, control: Control, rect: Rect, dropOnClick: boolean) {
    const group = picked().filter(movable);
    if (!group.includes(control)) group.unshift(control);
    const starts = group.map((c) => ({ control: c, rect: rects.get(c.name) ?? rect }));
    const others = neighbours(control, new Set(group.map((c) => c.name)));
    const into = find(control.name)?.parentElement;
    const box = { w: into?.clientWidth ?? 0, h: into?.clientHeight ?? 0 };
    drag(event, (dx, dy, done, e) => {
      let to = { ...rect, x: rect.x + dx, y: rect.y + dy };
      let guides: Guide[] = [];
      if ((dx || dy) && !e.altKey) ({ rect: to, guides } = snap(to, others, box));
      const [mx, my] = [to.x - rect.x, to.y - rect.y];
      for (const start of starts) {
        const live = find(start.control.name);
        if (live) Object.assign(live.style, { left: `${start.rect.x + mx}px`, top: `${start.rect.y + my}px` });
      }
      showGuides(control.name, done ? [] : guides);
      if (!done) return;
      if (!mx && !my) return dropOnClick ? toggle(control.name) : undefined;
      if (e.ctrlKey) return duplicate(group, control.parent ?? "", mx, my);
      commit(starts.map((start) => setProp(form!, start.control, "Location", pointExpr(form!, start.rect.x + mx, start.rect.y + my), doc.line)));
    });
  }

  /** The frame drawn with the mouse over the empty inside of a container: selects what it touches. */
  function band(event: PointerEvent, container: string) {
    const home = () => [...host.querySelectorAll<HTMLElement>("[data-container]")].find((node) => node.dataset.container === container);
    const first = home();
    if (!first) return;
    const frame = first.getBoundingClientRect();
    const [sx, sy] = [event.clientX - frame.left - first.clientLeft, event.clientY - frame.top - first.clientTop];
    let lasso: HTMLElement | null = null;
    drag(event, (dx, dy, done) => {
      const area = { x: Math.min(sx, sx + dx), y: Math.min(sy, sy + dy), w: Math.abs(dx), h: Math.abs(dy) };
      if (!lasso && Math.hypot(dx, dy) > 3) {
        lasso = el("i", "wf-lasso");
        home()?.append(lasso);
      }
      if (lasso) Object.assign(lasso.style, { left: `${area.x}px`, top: `${area.y}px`, width: `${area.w}px`, height: `${area.h}px` });
      if (!done || !lasso) return;
      lasso.remove();
      const touched = form!.controls.filter((c) => {
        const r = c.parent === container ? rects.get(c.name) : undefined;
        return !!r && r.x < area.x + area.w && area.x < r.x + r.w && r.y < area.y + area.h && area.y < r.y + r.h;
      });
      if (touched.length) pick(touched.map((c) => c.name));
    });
  }

  /** Selects these controls; the first one becomes the main one. */
  function pick(names: string[]) {
    selected = names[0] ?? null;
    more.clear();
    for (const name of names.slice(1)) more.add(name);
    draw();
    host.focus({ preventScroll: true });
  }

  /** Ctrl+click: adds a control to the selection, or takes it out again. */
  function toggle(name: string) {
    const main = selected ? byName(selected) : null;
    const control = byName(name);
    // Only controls of one container go together: lining up a button with one in another panel means nothing.
    if (!main || !control || main.parent !== control.parent || control.parent === null) return select(name);
    const names = [selected!, ...more];
    pick(names.includes(name) ? names.filter((n) => n !== name) : [name, ...names]);
  }

  /** Makes another control of the selection the main one (the model the others line up to). */
  function lead(name: string) {
    pick([name, ...[selected!, ...more].filter((n) => n !== name)]);
  }

  /** Lines the selected controls up to the main one, or gives them its size, or equal gaps. */
  function lineUp(how: Arrange) {
    if (!form) return;
    const group = picked().filter(movable);
    const before = group.map((c) => rects.get(c.name)!);
    const edits: Edit[] = [];
    arrange(how, before).forEach((after, i) => {
      if (after.x !== before[i].x || after.y !== before[i].y) edits.push(setProp(form!, group[i], "Location", pointExpr(form!, after.x, after.y), doc.line));
      if (after.w !== before[i].w || after.h !== before[i].h) edits.push(setProp(form!, group[i], "Size", sizeExpr(form!, after.w, after.h), doc.line));
    });
    commit(edits);
  }

  // --- Copy, cut, paste ---

  /** The selected controls as they are written, the topmost first (so the copies keep their order). */
  const snippets = (group: Control[]) => [...group].sort((a, b) => a.z - b.z).map((c) => snippet(form!, c));
  const copyable = () => picked().filter((c) => !ITEM_KINDS.has(c.kind));

  function copy() {
    const group = copyable();
    if (!form || !group.length) return false;
    copied = { snippets: snippets(group), names: group.map((c) => c.name), pastes: 0, last: [] };
    return true;
  }

  /** Writes copies of `group` into `parent`, moved by (dx, dy), and selects them. */
  function duplicate(group: Control[], parent: string, dx: number, dy: number) {
    if (!form) return;
    const added = pasteControls(form, snippets(group), parent, dx, dy, doc.line);
    selected = added.names[0] ?? null;
    more.clear();
    for (const name of added.names.slice(1)) more.add(name);
    commit(added.edits);
  }

  /**
   * Ctrl+V. With the copied controls still selected the copies land a step beside them; with a
   * container selected they go into it; otherwise next to the selected control (or onto the form).
   */
  function paste() {
    if (!form?.found || !copied) return;
    const main = selected ? byName(selected) : null;
    const names = new Set(picked().map((c) => c.name));
    // "The same" = the originals, or the copies the last paste made: pasting again steps on from them.
    const exactly = (list: string[]) => list.length === names.size && list.every((name) => names.has(name));
    const same = !!main && (exactly(copied.names) || exactly(copied.last));
    let parent = main?.parent ?? "";
    if (main && !same && CONTAINERS.has(lookOf(main.kind))) parent = main.name;
    if (main && !same && lookOf(main.kind) === "TabControl") parent = shownPage.get(main.name) ?? childrenOf(form, main.name)[0]?.name ?? "";
    const step = 16 * ++copied.pastes;
    // Beside the originals keeps their places (plus a step); anywhere else starts near the corner.
    const placed = copied.snippets.map((s) => numbers(s.props.find(([key]) => key === "Location")?.[1] ?? ""));
    const [left, top] = [Math.min(...placed.map((p) => p[0] ?? 0)), Math.min(...placed.map((p) => p[1] ?? 0))];
    const [dx, dy] = same ? [step, step] : [step - left, step + 8 - top];
    const added = pasteControls(form, copied.snippets, parent, dx, dy, doc.line);
    copied.last = added.names;
    selected = added.names[0] ?? null;
    more.clear();
    for (const name of added.names.slice(1)) more.add(name);
    commit(added.edits);
    host.focus({ preventScroll: true });
  }

  /** Eight small squares around the selected control; dragging one resizes it. */
  function addHandles(node: HTMLElement, control: Control, rect: Rect) {
    for (const side of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
      const handle = el("i", `wf-handle wf-handle-${side}`);
      handle.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        const others = neighbours(control, new Set([control.name]));
        const into = node.parentElement;
        const box = { w: into?.clientWidth ?? 0, h: into?.clientHeight ?? 0 };
        drag(event, (dx, dy, done, e) => {
          let { x, y, w, h } = rect;
          if (side.includes("e")) w += dx;
          if (side.includes("s")) h += dy;
          if (side.includes("w")) (x += dx), (w -= dx);
          if (side.includes("n")) (y += dy), (h -= dy);
          // The dragged edge catches the neighbours' lines too (not with Alt).
          let guides: Guide[] = [];
          if (!e.altKey) {
            const caught = snap({ x, y, w, h }, others, box, { l: side.includes("w"), r: side.includes("e"), t: side.includes("n"), b: side.includes("s") });
            ({ x, y, w, h } = caught.rect);
            guides = caught.guides;
          }
          showGuides(control.name, done ? [] : guides);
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
  function drag(event: PointerEvent, move: (dx: number, dy: number, done: boolean, at: PointerEvent) => void) {
    event.preventDefault();
    // Selecting a control redraws the form, so the pressed element may already be gone:
    // listen on the window instead of capturing the pointer on it.
    const target = window;
    const startX = event.clientX;
    const startY = event.clientY;
    const delta = (e: PointerEvent): [number, number] => [Math.round(e.clientX - startX), Math.round(e.clientY - startY)];
    const onMove = (e: PointerEvent) => move(...delta(e), false, e);
    const onUp = (e: PointerEvent) => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      move(...delta(e), true, e);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
  }

  /** The element that is drawing this control right now. */
  function find(name: string): HTMLElement | null {
    return host.querySelector<HTMLElement>(`.wf[data-name="${name}"]`);
  }

  function select(name: string | null) {
    if (selected === name && !more.size) return;
    selected = name;
    more.clear();
    draw();
    host.focus({ preventScroll: true });
  }

  function commit(edits: Edit[]) {
    if (!edits.length) return;
    doc.apply(edits);
    void refresh();
  }

  /** The strip above the form: the selected control's name, text, position and size. */
  function renderBar() {
    const control = selected ? byName(selected) : null;
    const isForm = selected === "" && !!form?.found;
    const any = !!control || isForm;
    const group = picked().filter(movable).length;
    for (const { button, least } of arrangers) button.disabled = group < least;
    arrangeBox.hidden = group < 2;
    who.textContent = control && more.size ? t("{0} and {1} more", control.name, String(more.size)) : control ? `${control.name} · ${control.kind}` : isForm ? t("Form") : t("Click a control to select it.");
    const own = control ? control.props : (form?.props ?? []);
    textField.input.disabled = !any;
    textField.input.value = any ? (stringValue(prop(own, "Text")?.value ?? "") ?? "") : "";
    const rect = control ? rects.get(control.name) : null;
    const size = form ? formSize(form) : { w: 0, h: 0 };
    const values = control && rect ? [rect.x, rect.y, rect.w, rect.h] : isForm ? [0, 0, size.w, size.h] : null;
    const canMove = !!control && !!rect && !dockOf(control) && control.kind !== "TabPage";
    nums.forEach((num, i) => {
      num.input.value = values ? String(values[i]) : "";
      num.input.disabled = control ? !canMove : !(isForm && i >= 2);
    });
    renderProps();
  }

  // --- The toolbox: click adds the control, dragging it onto the form puts it where you let go ---

  const toolSearch = inputBox("", "search");
  toolSearch.className = "design-search";
  toolSearch.placeholder = t("Search the toolbox");
  const toolList = el("div", "design-list");
  tools.append(toolSearch, toolList);
  toolSearch.addEventListener("input", renderTools);

  // Does the project reference Guna? Asked once; a form that already uses it needs no asking.
  let gunaInProject = false;
  void doc.references?.("Guna.UI2").then((yes) => {
    gunaInProject = yes;
    if (libraryKey() !== toolsFor) renderTools();
  }).catch(() => {});
  // The same for Syncfusion (its packages are all named Syncfusion.…).
  let syncfusionInProject = false;
  void doc.references?.("Syncfusion.").then((yes) => {
    syncfusionInProject = yes;
    if (libraryKey() !== toolsFor) renderTools();
  }).catch(() => {});
  const standard = new Set(TOOLBOX.flatMap(([, kinds]) => kinds));
  /** The groups for controls of libraries: Guna's own list, and whatever else this form already uses. */
  function libraryGroups(): [string, string[]][] {
    const groups: [string, string[]][] = [];
    const used = [...new Set((form?.controls ?? []).map((c) => c.kind))];
    if (gunaInProject || used.some((kind) => /^Guna2/.test(kind))) groups.push(["Guna", [...Object.keys(GUNA_SIZE), ...GUNA_COMPONENTS]]);
    const syncfusion = Object.keys(SYNCFUSION);
    const usesSyncfusion = (form?.controls ?? []).some((c) => /^Syncfusion\./.test(c.class ?? ""));
    if (syncfusionInProject || usesSyncfusion) groups.push(["Syncfusion", syncfusion]);
    const listed = new Set(groups.flatMap(([, kinds]) => kinds));
    const others = used.filter((kind) => !standard.has(kind) && !ITEM_KINDS.has(kind) && kind !== "TabPage" && !/^Guna2/.test(kind) && !listed.has(kind)).sort();
    if (others.length) groups.push(["Used in this form", others]);
    return groups;
  }
  const libraryKey = () => JSON.stringify(libraryGroups());
  let toolsFor = "";

  function renderTools() {
    toolList.replaceChildren();
    const query = toolSearch.value.trim().toLowerCase();
    const libraries = libraryGroups();
    toolsFor = JSON.stringify(libraries);
    for (const [group, kinds] of [...libraries, ...TOOLBOX]) {
      const match = kinds.filter((kind) => kind.toLowerCase().includes(query));
      if (!match.length) continue;
      const key = `tool:${group}`;
      toolList.append(groupHead(t(group), key, renderTools));
      if (folded.has(key) && !query) continue;
      for (const kind of match) {
        const tool = el("button", "design-tool", kind) as HTMLButtonElement;
        tool.type = "button";
        tool.addEventListener("pointerdown", (event) => startTool(event, kind));
        toolList.append(tool);
      }
    }
  }
  renderTools();

  /** The heading of a group in a side panel; a click folds or unfolds it. */
  function groupHead(label: string, key: string, redraw: () => void): HTMLElement {
    const head = el("button", "prop-head", label) as HTMLButtonElement;
    head.type = "button";
    head.toggleAttribute("data-folded", folded.has(key));
    head.addEventListener("click", () => {
      if (!folded.delete(key)) folded.add(key);
      redraw();
    });
    return head;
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
      const under = document.elementFromPoint(e.clientX, e.clientY);
      if (!under || !scroll.contains(under)) return; // let go outside the designer: nothing happens
      const container = under.closest<HTMLElement>("[data-container]");
      if (!container) return kind in COMPONENTS ? place(kind, "", 0, 0) : undefined;
      const frame = container.getBoundingClientRect();
      place(kind, container.dataset.container!, e.clientX - frame.left, e.clientY - frame.top);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function place(kind: string, parent: string, x: number, y: number) {
    if (!form) return;
    // Menus and bars dock to the form's edge; they do not go inside a panel.
    const into = STRIPS.has(kind) ? "" : parent;
    const added = addControl(form, kind, into, Math.max(0, Math.round(x)), Math.max(0, Math.round(y)), doc.line);
    selected = added.name;
    commit(added.edits);
    host.focus({ preventScroll: true });
  }

  /** A plain click in the toolbox: into the selected container (or next to the selected control). */
  function placeDefault(kind: string) {
    if (!form) return;
    const control = selected ? byName(selected) : null;
    let parent = control?.parent ?? "";
    if (control && CONTAINERS.has(lookOf(control.kind))) parent = control.name;
    if (control && lookOf(control.kind) === "TabControl") parent = shownPage.get(control.name) ?? childrenOf(form, control.name)[0]?.name ?? "";
    const step = (childrenOf(form, ownerName(parent)).length % 8) * 14;
    place(kind, parent, 16 + step, 24 + step);
  }

  /** Deletes a control – and with it the rest of the selection, when it is one of several selected. */
  function remove(name: string) {
    if (!form || !byName(name)) return;
    const names = name === selected || more.has(name) ? picked().map((c) => c.name) : [name];
    selected = null;
    more.clear();
    commit(removeControl(form, names, doc.line));
  }

  function rename(control: Control, next: string) {
    if (!/^[A-Za-z_]\w*$/.test(next) || byName(next)) return renderProps(); // not a name, or taken: put the old one back
    selected = next;
    doc.rename(control.name, next);
  }

  // --- Events: a double click (or the menu) leads to the handler in the code ---

  /** Goes to the handler of an event, hooking one up first (named `named`, or the usual way). */
  function goHandler(control: Control | null, event: string, named?: string) {
    if (!form) return;
    const existing = prop(control ? control.events : form.events, event);
    if (existing && !/^\w+$/.test(existing.value)) return doc.showCode(existing.line); // a lambda or such
    const handler = existing?.value ?? named ?? `${control ? control.name : doc.name}_${event}`;
    if (!existing) doc.apply([addEvent(form, control, event, handler, doc.line)]);
    doc.openHandler(handler, eventArgs(event));
  }

  scroll.addEventListener("dblclick", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest(".wf-plus")) return;
    const name = target.closest<HTMLElement>("[data-item]")?.dataset.item ?? target.closest<HTMLElement>("[data-name]")?.dataset.name;
    const control = name ? byName(name) : null;
    if (control) goHandler(control, defaultEvent(lookOf(control.kind)));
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
    if (name !== selected && !more.has(name)) select(name); // a right click on one of several keeps them all
    if (!form) return;
    const control = name ? byName(name) : null;
    const kind = control?.kind ?? "";
    const usual = defaultEvent(kind);
    const entries: [string, () => void][] = [
      [t("Go to code: {0}", usual), () => goHandler(control, usual)],
      [t("Show in the designer code"), () => doc.showCode(control ? (control.block_line ?? control.last_line) : (form!.block_line ?? form!.last_line))],
    ];
    if (control) {
      if (kind === "TabControl") entries.push([t("Add a tab"), () => place("TabPage", control.name, 0, 0)]);
      if (STRIP_ENTRY[kind]) entries.push([t("Add an entry"), () => place(STRIP_ENTRY[kind], control.name, 0, 0)]);
      if (kind === "ToolStripMenuItem") entries.push([t("Add a sub-entry"), () => place("ToolStripMenuItem", control.name, 0, 0)]);
      if (control.parent !== null && kind !== "TabPage") {
        entries.push([t("Bring to front"), () => commit(reorder(form!, control, true, doc.line))]);
        entries.push([t("Send to back"), () => commit(reorder(form!, control, false, doc.line))]);
      }
      if (!ITEM_KINDS.has(kind)) {
        entries.push([t("Copy"), () => void copy()]);
        entries.push([t("Cut"), () => copy() && remove(control.name)]);
      }
    }
    if (copied) entries.push([t("Paste"), paste]);
    if (control) entries.push([t("Delete"), () => remove(control.name)]);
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
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (menu && !menu.contains(event.target as Node)) closeMenu();
    },
    true,
  );

  // --- The property panel: the selected control's name, then its properties or its events ---

  function renderProps() {
    const keptScroll = propList?.scrollTop ?? 0;
    props.replaceChildren();
    propList = null;
    const control = selected ? byName(selected) : null;
    const isForm = selected === "" && !!form?.found;
    if (!form || (!control && !isForm)) {
      props.append(el("p", "design-note", t("Select a control to see its properties.")));
      return;
    }

    const top = el("div", "prop-top");
    const id = inputBox(control ? control.name : doc.name);
    id.className = "prop-id";
    id.disabled = !control;
    id.title = t("Name – type a new one to rename");
    id.addEventListener("change", () => control && rename(control, id.value.trim()));
    top.append(id, el("span", "prop-kind", control ? control.kind : t("Form")));

    const tabs = el("div", "prop-tabs");
    for (const [key, label] of [["props", t("Properties")], ["events", t("Events")]] as const) {
      const tab = el("button", "prop-tab", label) as HTMLButtonElement;
      tab.type = "button";
      tab.setAttribute("aria-pressed", String(panelTab === key));
      tab.addEventListener("click", () => {
        panelTab = key;
        renderProps();
      });
      tabs.append(tab);
    }
    const search = inputBox(propFilter, "search");
    search.className = "design-search";
    search.placeholder = t("Filter");
    const list = el("div", "design-list");
    propList = list;
    // Typing in the filter redraws only the list, so the field keeps the keyboard.
    search.addEventListener("input", () => {
      propFilter = search.value;
      fillList(list, control);
    });
    props.append(top, tabs, search, list);
    fillList(list, control);
    list.scrollTop = keptScroll;
  }

  function fillList(list: HTMLElement, control: Control | null) {
    if (!form) return;
    list.replaceChildren();
    const kind = control ? lookOf(control.kind) : "";
    const query = propFilter.trim().toLowerCase();
    const matches = (name: string) => name.toLowerCase().includes(query);
    const redraw = () => fillList(list, control);
    /** Adds a group's heading; false when the group is folded and its rows should be skipped. */
    const open = (group: string) => {
      const key = `${panelTab}:${group}`;
      list.append(groupHead(t(group), key, redraw));
      return !folded.has(key) || !!query;
    };

    if (panelTab === "events") {
      const hooked = control ? control.events : form.events;
      const groups = eventsFor(kind);
      const listed = new Set(groups.flatMap(([, names]) => names));
      const extra = hooked.map((e) => e.name).filter((name) => !listed.has(name));
      for (const [group, names] of [...groups, ["Other", extra] as [string, string[]]]) {
        const shown = [...new Set(names)].filter(matches);
        if (!shown.length || !open(group)) continue;
        for (const name of shown) list.append(eventRow(control, name, prop(hooked, name)));
      }
      return;
    }

    const own = control ? control.props : form.props;
    const set = (name: string, value: string | null) => {
      const edit = value === null ? removeProp(form!, control, name) : setProp(form!, control, name, value, doc.line);
      if (edit) commit([edit]);
    };
    const specs = specsFor(kind);
    for (const group of CATEGORIES) {
      const shown = specs.filter((spec) => spec.cat === group && matches(spec.name)).sort((a, b) => a.name.localeCompare(b.name));
      if (!shown.length || !open(group)) continue;
      for (const spec of shown) {
        const written = prop(own, spec.name);
        const line = propRow(spec, written?.value, (value) => set(spec.name, value));
        line.toggleAttribute("data-set", !!written); // written in the file = not the default
        // A value that runs over several lines is edited in the code.
        if (written && written.line !== written.end) for (const input of line.querySelectorAll<HTMLInputElement>("input, select")) input.disabled = true;
        list.append(line);
      }
    }

    // Whatever else the file sets is shown as it is written, and anything can be added by name.
    const known = new Set(specs.map((spec) => spec.name));
    const others = own.filter((p) => !known.has(p.name) && !HIDDEN.has(p.name) && matches(p.name));
    if (!open("Other")) return;
    for (const other of others) {
      const input = inputBox(other.value);
      input.disabled = other.line !== other.end;
      input.addEventListener("change", () => set(other.name, input.value.trim() || null));
      const line = row(other.name, input);
      line.dataset.set = "";
      list.append(line);
    }
    const newName = inputBox("");
    const newValue = inputBox("");
    newName.placeholder = t("property");
    newValue.placeholder = t("value (C#)");
    newValue.addEventListener("change", () => {
      if (/^\w+$/.test(newName.value.trim()) && newValue.value.trim()) set(newName.value.trim(), newValue.value.trim());
    });
    const adder = el("div", "prop-row prop-add");
    adder.append(newName, newValue);
    list.append(adder);
  }

  /**
   * One event, as in Visual Studio: the field holds the handler's name. Typing a name and Enter
   * creates the handler (or renames the existing one, in the code too); emptying it unhooks it.
   * The arrow – or a double click – goes to the handler, creating one with the usual name if needed.
   */
  function eventRow(control: Control | null, name: string, hooked: ReturnType<typeof prop>): HTMLElement {
    const input = inputBox(hooked?.value ?? "");
    input.className = "prop-handler";
    input.title = t("Handler name – Enter creates or renames it");
    input.disabled = !!hooked && !/^\w+$/.test(hooked.value); // a lambda: edit it in the code
    const unhook = () => hooked && commit([{ line: hooked.line, text: "", insert: false, removeTo: hooked.end }]);
    input.addEventListener("change", () => {
      const typed = input.value.trim();
      if (!typed) return unhook();
      if (!/^[A-Za-z_]\w*$/.test(typed)) return void (input.value = hooked?.value ?? ""); // not a name: put the old one back
      if (!hooked) goHandler(control, name, typed);
      else if (typed !== hooked.value) doc.rename(hooked.value, typed);
    });
    input.addEventListener("dblclick", () => goHandler(control, name));
    const go = el("button", "prop-off", "→") as HTMLButtonElement;
    go.type = "button";
    go.title = hooked ? t("Go to the handler in the code") : t("Create a handler and go to it");
    go.addEventListener("click", () => goHandler(control, name));
    const line = row(name, input, go);
    if (hooked) {
      line.dataset.set = "";
      const off = el("button", "prop-off", "×") as HTMLButtonElement;
      off.type = "button";
      off.title = t("Unhook the handler (its code stays)");
      off.addEventListener("click", unhook);
      line.lastElementChild!.append(off);
    }
    return line;
  }

  /** One line of the panel: the editor that fits the property. `set(null)` removes the line. */
  function propRow(spec: Spec, value: string | undefined, set: (value: string | null) => void): HTMLElement {
    if (spec.editor === "bool") {
      const check = checkbox((value ?? spec.def) === "true");
      check.addEventListener("change", () => set(String(check.checked)));
      return row(spec.name, check, el("span", "prop-bool", check.checked ? "True" : "False"));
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
    if (spec.editor === "raw") {
      const input = inputBox(value ?? "");
      input.placeholder = spec.def ?? "";
      input.addEventListener("change", () => set(input.value.trim() || null));
      return row(spec.name, input);
    }
    if (spec.editor === "pair" || spec.editor === "padding") {
      const shown = shownNumbers(spec, value);
      const input = inputBox(value ? shown : "");
      input.placeholder = shown;
      input.addEventListener("change", () => {
        const typed = input.value.trim();
        const written = spec.editor === "pair" ? pairExpr(form!, spec, typed) : paddingExpr(form!, typed);
        if (written) set(written);
        else if (!typed) set(null);
        else input.value = value ? shown : ""; // not numbers we understand: put the old value back
      });
      return row(spec.name, input);
    }
    if (spec.editor === "enum") {
      const select = document.createElement("select");
      const current = value ? enumOption(value) : spec.def;
      const options = spec.options ?? [];
      // A value we do not list (written by hand) still has to show up.
      for (const option of current && !options.includes(current) ? [current, ...options] : options) select.append(new Option(option, option, false, option === current));
      select.addEventListener("change", () => set(enumExpr(form!, spec, select.value)));
      return row(spec.name, select);
    }
    if (spec.editor === "color") {
      const picker = inputBox(hex(cssColor(value)) ?? (spec.name === "ForeColor" ? "#000000" : "#f0f0f0"), "color");
      const written = inputBox(value ?? "");
      written.placeholder = "Color.Red";
      picker.addEventListener("change", () => set(colorExpr(form!, picker.value)));
      written.addEventListener("change", () => set(written.value.trim() || null));
      return row(spec.name, picker, written);
    }
    if (spec.editor === "font") {
      const font = parseFont(value);
      const family = inputBox(font.family);
      const size = inputBox(String(font.size), "number");
      const bold = checkbox(font.bold);
      const italic = checkbox(font.italic);
      family.className = "prop-wide";
      size.className = "prop-small";
      const write = () => set(fontExpr(form!, { family: family.value.trim() || "Segoe UI", size: Number(size.value) || 9, bold: bold.checked, italic: italic.checked }));
      for (const input of [family, size, bold, italic]) input.addEventListener("change", write);
      return row(spec.name, family, size, tagged("B", bold), tagged("I", italic));
    }
    // Anchor: the sides the control keeps its distance to when the form is resized.
    const sides = parseAnchor(value);
    const boxes = SIDES.map((side) => checkbox(sides.includes(side)));
    for (const check of boxes) check.addEventListener("change", () => set(anchorExpr(form!, SIDES.filter((_, i) => boxes[i].checked))));
    return row(spec.name, ...boxes.map((check, i) => tagged(SIDES[i][0], check, SIDES[i])));
  }

  textField.input.addEventListener("change", () => {
    if (!form || selected === null) return;
    commit([setProp(form, selected ? byName(selected) : null, "Text", csString(textField.input.value), doc.line)]);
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

  // Arrow keys nudge the selected control by one point (ten with Shift); Delete removes it.
  host.addEventListener("keydown", (event) => {
    const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const move = step[event.key];
    const control = selected ? byName(selected) : null;
    if (event.key === "Escape") closeMenu();
    if (event.target !== host || !form?.found) return;
    if (event.key === "Delete" && control) {
      event.preventDefault();
      return remove(control.name);
    }
    // Ctrl+C / X / V work on the controls, Ctrl+A selects everything beside the selected one.
    if (event.ctrlKey && !event.shiftKey && !event.altKey && "cxva".includes(event.key.toLowerCase())) {
      const key = event.key.toLowerCase();
      event.preventDefault();
      if (key === "v") return paste();
      if (key === "a") {
        const inside = control?.parent ?? "";
        const all = form.controls.filter((c) => c.parent === inside && rects.has(c.name)).map((c) => c.name);
        return all.length ? pick(control && all.includes(control.name) ? [control.name, ...all.filter((n) => n !== control.name)] : all) : undefined;
      }
      if (copy() && key === "x" && control) remove(control.name);
      return;
    }
    const group = picked().filter(movable);
    if (!move || !group.length) return;
    event.preventDefault();
    const by = event.shiftKey ? 10 : 1;
    commit(group.map((c) => {
      const rect = rects.get(c.name)!;
      return setProp(form!, c, "Location", pointExpr(form!, rect.x + move[0] * by, rect.y + move[1] * by), doc.line);
    }));
  });

  return { refresh };
}

/** A caption with its access key underlined ("&Save" → S̲ave). */
function caption(text: string, keys = true): DocumentFragment {
  const out = document.createDocumentFragment();
  const { text: shown, at } = keys ? mnemonic(text) : { text, at: -1 };
  if (at < 0) out.append(shown);
  else out.append(shown.slice(0, at), el("u", "", shown[at]), shown.slice(at + 1));
  return out;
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
  input.spellcheck = false;
  return input;
}

function checkbox(checked: boolean): HTMLInputElement {
  const input = inputBox("", "checkbox");
  input.checked = checked;
  return input;
}

/** A checkbox with a one-letter label (B, I, or a side of the anchor). */
function tagged(letter: string, check: HTMLInputElement, title = ""): HTMLElement {
  const wrap = el("label", "prop-tag");
  wrap.title = title;
  wrap.append(check, el("span", "", letter));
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
