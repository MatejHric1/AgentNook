// The form designer's "brain": what Rust read out of a *.Designer.cs file (designer.rs) and
// pure helpers that turn it into rectangles to draw and into new lines of C# to write back.
// No page and no Tauri in here, so everything can be tested.

export type Prop = { name: string; value: string; line: number; end: number };
export type Control = {
  name: string;
  kind: string;
  /** The class as written in the file ("Guna.UI2.WinForms.Guna2Button"). */
  class?: string;
  /** "" = directly on the form, null = not placed anywhere (a timer, a menu item…). */
  parent: string | null;
  props: Prop[];
  items: string[];
  last_line: number;
  events: Prop[];
  /** Every statement of the control: [first line, last line]. */
  lines: [number, number][];
  block_line: number | null;
  add_line: number | null;
  field_line: number | null;
  /** The line of its `Controls.Add`: a smaller one was added earlier and lies on top. */
  z: number;
  /** Where its `Items.AddRange(...)` statement is: [first line, last line]. */
  items_line: [number, number] | null;
};
export type Form = {
  props: Prop[];
  controls: Control[];
  uses_this: boolean;
  qualified: boolean;
  last_line: number;
  found: boolean;
  events: Prop[];
  block_line: number | null;
  add_line: number | null;
  create_after: number;
  field_after: number;
  end_line: number;
  body_line: number;
  has_components: boolean;
};
export type Rect = { x: number; y: number; w: number; h: number };

export const prop = (props: Prop[], name: string): Prop | undefined => props.find((p) => p.name === name);

/** All numbers in an expression: "new Point(12, -3)" → [12, -3]; "new SizeF(8F, 20F)" → [8, 20]. */
export function numbers(value: string): number[] {
  return [...value.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}

/** The text of a C# string literal ("\"a\\nb\"" → a⏎b), or null when the value is something else. */
export function stringValue(value: string): string | null {
  const m = /^"((?:[^"\\]|\\.)*)"$/.exec(value.trim());
  if (!m) return null;
  return m[1].replace(/\\(.)/g, (_, c: string) => (c === "n" ? "\n" : c === "r" ? "" : c === "t" ? "\t" : c));
}

/** Writes text as a C# string literal. */
export function csString(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\r\\n").replace(/\t/g, "\\t")}"`;
}

/** `Color.Red`, `Color.FromArgb(1, 2, 3)`, `SystemColors.Window` → a CSS colour (or null). */
export function cssColor(value: string | undefined): string | null {
  if (!value) return null;
  // Up to the last bracket: older designers write each number as `((int)(((byte)(30))))`.
  const argb = /FromArgb\((.*)\)/.exec(value);
  if (argb) {
    const n = numbers(argb[1]);
    if (n.length === 3) return `rgb(${n[0]}, ${n[1]}, ${n[2]})`;
    if (n.length === 4) return `rgba(${n[1]}, ${n[2]}, ${n[3]}, ${(n[0] / 255).toFixed(2)})`;
    return null;
  }
  const system: Record<string, string> = {
    Control: "#f0f0f0", ControlLight: "#e3e3e3", ControlDark: "#a0a0a0", ControlText: "#000000",
    Window: "#ffffff", WindowText: "#000000", Highlight: "#0078d7", HighlightText: "#ffffff",
    ActiveCaption: "#99b4d1", GrayText: "#6d6d6d", Info: "#ffffe1", ButtonFace: "#f0f0f0", AppWorkspace: "#ababab",
  };
  const sys = /SystemColors\.(\w+)/.exec(value);
  if (sys) return system[sys[1]] ?? null;
  const named = /Color\.(\w+)/.exec(value);
  if (!named || named[1] === "Transparent") return named ? "transparent" : null;
  return named[1].toLowerCase(); // the .NET colour names are the CSS ones
}

/** The kinds of control the designer knows how to draw (the longest names first). */
const DRAWN = [
  "TableLayoutPanel", "FlowLayoutPanel", "DateTimePicker", "CheckedListBox", "MaskedTextBox", "NumericUpDown", "SplitContainer",
  "ToggleSwitch", "DataGridView", "RadioButton", "RichTextBox", "ProgressBar", "TabControl", "PictureBox", "LinkLabel", "Separator",
  "GroupBox", "ComboBox", "CheckBox", "TreeView", "ListView", "TextBox", "ListBox", "TabPage", "Button", "Label", "Panel",
];
/** Kinds the designer handles by their own name although they are not in `DRAWN`. */
const OWN = new Set(["ControlBox", "MenuStrip", "ToolStrip", "StatusStrip", "ContextMenuStrip", "MonthCalendar", "PropertyGrid", "WebBrowser", "WebView2", "UserControl", "DomainUpDown"]);
/** Names that say what the control is in other words (DevExpress, Telerik, Syncfusion…), tried in this order. */
const ALIASES: [RegExp, string][] = [
  [/ControlBox$/, "ControlBox"], // the – ▢ ✕ buttons of a window that draws its own title bar
  [/Switch/, "ToggleSwitch"],
  [/^(Simple|Drop ?Down|Split)Button/, "Button"],
  [/DropDownList|LookUpEdit|ComboBoxEdit|ComboDropDown|AutoComplete|MultiSelect/, "ComboBox"],
  [/CheckEdit/, "CheckBox"],
  [/RadioGroup/, "GroupBox"],
  [/DateEdit|TimeEdit|DateTimeEdit|TimePicker|DatePicker/, "DateTimePicker"],
  [/SpinEdit|SpinEditor|NumericTextBox|NumericUpDown|(Integer|Double|Currency|Percent)TextBox|CalcEdit/, "NumericUpDown"],
  [/MemoEdit|RichEdit|RichText/, "RichTextBox"],
  [/TextEdit|ButtonEdit|MaskedEdit|TextBox|TextInput/, "TextBox"],
  [/DataGrid|GridView|GridControl|PivotGrid|^Grid$|GridGrouping|Spreadsheet/, "DataGridView"],
  [/TreeList|TreeView/, "TreeView"],
  [/ListView|ListControl|ListBox/, "ListBox"],
  [/TabPage|PageViewPage/, "TabPage"],
  [/TabControl|PageView$/, "TabControl"],
  [/GroupControl|GroupBox|CollapsiblePanel/, "GroupBox"],
  [/Panel|ContainerControl|ScrollableControl/, "Panel"],
  [/PictureEdit|PictureBox|ImageBox/, "PictureBox"],
  [/ProgressBar|ProgressIndicator|ProgressBarControl|WaitingBar/, "ProgressBar"],
  [/Separator|^Line$/, "Separator"],
  [/LinkLabel|HyperLink|HyperlinkLabel/, "LinkLabel"],
  [/Label/, "Label"],
];

/**
 * Which standard control a control looks like. Our own kinds stay as they are; a control of
 * a library (Guna, Syncfusion, DevExpress, Telerik, Bunifu, Metro…) or the project's own
 * class is drawn as the standard one its name speaks of: `Guna2GradientButton` → `Button`,
 * `SfDataGrid` → `DataGridView`, `TextBoxExt` → `TextBox`. Names that say nothing are returned unchanged.
 */
export function lookOf(kind: string): string {
  if (DRAWN.includes(kind) || OWN.has(kind) || kind in COMPONENTS || /^ToolStrip|Strip$|Dialog$|Provider$/.test(kind)) return kind;
  for (const [pattern, look] of ALIASES) if (pattern.test(kind)) return look;
  return DRAWN.find((known) => kind.includes(known)) ?? kind;
}

/**
 * A caption as Windows shows it: "&Save" is "Save" with the S underlined (Alt+S presses it),
 * "&&" is a plain "&". `at` is the place of the underlined letter, -1 when there is none.
 */
export function mnemonic(text: string): { text: string; at: number } {
  let out = "";
  let at = -1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "&" || i === text.length - 1) out += text[i];
    else if (text[i + 1] === "&") out += text[++i];
    else if (at < 0) at = out.length;
  }
  return { text: out, at };
}

/** Does the library paint its controls flat, in its own colours (Guna and its twin Siticone)? */
export const paintsItself = (kind: string) => /^(Guna|Siticone)/.test(kind);

/** How big a control is when the file does not say (the toolbox defaults). */
const DEFAULT_SIZE: Record<string, [number, number]> = {
  Button: [94, 29], TextBox: [125, 27], ComboBox: [151, 28], CheckBox: [101, 24], RadioButton: [117, 24],
  Label: [50, 20], Panel: [250, 125], GroupBox: [250, 125], ListBox: [150, 104], DataGridView: [300, 188],
  PictureBox: [125, 62], ProgressBar: [125, 29], TabControl: [250, 125], NumericUpDown: [150, 27],
  DateTimePicker: [250, 27], TreeView: [151, 121], ListView: [151, 121], RichTextBox: [125, 120], LinkLabel: [75, 20],
  CheckedListBox: [150, 114], MaskedTextBox: [125, 27], DomainUpDown: [150, 27], MonthCalendar: [262, 208],
  TrackBar: [130, 56], HScrollBar: [100, 26], VScrollBar: [26, 100], FlowLayoutPanel: [250, 125],
  TableLayoutPanel: [250, 125], SplitContainer: [250, 125], Splitter: [4, 125], PropertyGrid: [163, 163],
  MenuStrip: [800, 28], ToolStrip: [800, 27], StatusStrip: [800, 26], TabPage: [242, 92],
};

/** Controls that stick to an edge of the form even without a `Dock` line. */
const DEFAULT_DOCK: Record<string, string> = { MenuStrip: "Top", ToolStrip: "Top", StatusStrip: "Bottom" };
const STRIP_HEIGHT: Record<string, number> = { MenuStrip: 28, ToolStrip: 27, StatusStrip: 26 };

/** Top, Bottom, Left, Right, Fill, or "" when the control sits freely. */
export function dockOf(control: Control): string {
  const value = prop(control.props, "Dock")?.value;
  const side = value ? /DockStyle\.(\w+)/.exec(value)?.[1] : DEFAULT_DOCK[control.kind];
  return !side || side === "None" ? "" : side;
}

const ONE_LINE = new Set(["TextBox", "MaskedTextBox", "ComboBox", "NumericUpDown", "DateTimePicker", "DomainUpDown"]);
/**
 * One-line inputs do not obey the height written in the file: Windows makes them as tall as
 * their font needs (23 points for the usual 9pt Segoe UI), whatever `Size` says. Null = the
 * control is as tall as written (a multi-line text box, any other control).
 */
export function fixedHeight(control: Control): number | null {
  if (!ONE_LINE.has(control.kind)) return null;
  const value = (name: string) => prop(control.props, name)?.value ?? "";
  if (value("Multiline") === "true" || value("AutoSize") === "false") return null;
  if (control.kind === "ComboBox" && /Simple/.test(value("DropDownStyle"))) return null;
  const points = numbers(value("Font").replace(/"[^"]*"/, ""))[0] ?? 9;
  return Math.round(((points * 96) / 72) * 1.25) + 8;
}

/** Where the text sits in a control: `ContentAlignment.MiddleCenter`, `HorizontalAlignment.Right`… */
export function alignOf(value: string | undefined, fallback: string): { h: "left" | "center" | "right"; v: "top" | "middle" | "bottom" } {
  const name = /Alignment\.(\w+)/.exec(value ?? "")?.[1] ?? fallback;
  return {
    h: /Center$/.test(name) ? "center" : /Right$/.test(name) ? "right" : "left",
    v: /^Middle/.test(name) ? "middle" : /^Bottom/.test(name) ? "bottom" : "top",
  };
}

/** The control's own position and size (before docking), as Windows will really make it. */
export function ownRect(control: Control): Rect {
  const at = numbers(prop(control.props, "Location")?.value ?? "");
  const size = numbers(prop(control.props, "Size")?.value ?? "");
  const [dw, dh] = DEFAULT_SIZE[control.kind] ?? [100, STRIP_HEIGHT[control.kind] ?? 30];
  return { x: at[0] ?? 0, y: at[1] ?? 0, w: size[0] ?? dw, h: fixedHeight(control) ?? size[1] ?? dh };
}

/** The form's inner size (`ClientSize`), or a default. */
export function formSize(form: Form): { w: number; h: number } {
  const size = numbers(prop(form.props, "ClientSize")?.value ?? "");
  return { w: size[0] ?? 800, h: size[1] ?? 450 };
}

/** "splitContainer1.Panel2" → "splitContainer1": the control a `Controls.Add` owner belongs to. */
export const ownerName = (parent: string) => parent.split(".")[0];

/**
 * The controls placed directly inside `parent` ("" = the form), in the order they were added
 * (the order of the `Controls.Add` lines, which is not always the order they were created in).
 */
export function childrenOf(form: Form, parent: string): Control[] {
  return form.controls.filter((c) => c.parent !== null && ownerName(c.parent) === parent).sort((a, b) => a.z - b.z);
}

/**
 * Where the children of one container end up, given the container's inner size.
 * Free controls keep their own rectangle. Docked ones are laid out the way WinForms does it:
 * starting from the control added last, each takes its edge from what is left; Fill gets the rest.
 */
export function layout(children: Control[], width: number, height: number): Map<string, Rect> {
  const out = new Map<string, Rect>();
  const left = { x: 0, y: 0, w: width, h: height };
  for (const control of [...children].reverse()) {
    const own = ownRect(control);
    const dock = dockOf(control);
    let rect = own;
    if (dock === "Top") {
      rect = { x: left.x, y: left.y, w: left.w, h: own.h };
      left.y += own.h;
      left.h -= own.h;
    } else if (dock === "Bottom") {
      rect = { x: left.x, y: left.y + left.h - own.h, w: left.w, h: own.h };
      left.h -= own.h;
    } else if (dock === "Left") {
      rect = { x: left.x, y: left.y, w: own.w, h: left.h };
      left.x += own.w;
      left.w -= own.w;
    } else if (dock === "Right") {
      rect = { x: left.x + left.w - own.w, y: left.y, w: own.w, h: left.h };
      left.w -= own.w;
    } else if (dock === "Fill") {
      rect = { ...left };
    }
    out.set(control.name, { ...rect, w: Math.max(0, rect.w), h: Math.max(0, rect.h) });
  }
  return out;
}

// --- Writing changes back as C# ---

export const pointExpr = (form: Form, x: number, y: number) => `new ${form.qualified ? "System.Drawing." : ""}Point(${Math.round(x)}, ${Math.round(y)})`;
export const sizeExpr = (form: Form, w: number, h: number) => `new ${form.qualified ? "System.Drawing." : ""}Size(${Math.round(w)}, ${Math.round(h)})`;

/**
 * One change to the text: replace a line, add new text after it (`insert`; the text may be
 * several lines), or – with `removeTo` – delete the lines from `line` to `removeTo`
 * (and put `text` in their place when it is not empty).
 */
export type Edit = { line: number; text: string; insert: boolean; removeTo?: number };

/**
 * The edit that sets `name` of a control (or of the form, when `control` is null) to `value`.
 * An existing line keeps its left side; a missing property becomes a new line after the
 * control's last one, indented like it. `lineAt` gives the current text of a line.
 */
export function setProp(form: Form, control: Control | null, name: string, value: string, lineAt: (line: number) => string): Edit {
  const existing = prop(control ? control.props : form.props, name);
  if (existing && existing.line === existing.end) {
    const old = lineAt(existing.line);
    const left = old.slice(0, old.indexOf("=")).trimEnd();
    return { line: existing.line, text: `${left} = ${value};`, insert: false };
  }
  const after = control ? control.last_line : form.last_line;
  const indent = /^\s*/.exec(lineAt(after))![0];
  const owner = `${form.uses_this ? "this." : ""}${control ? `${control.name}.` : ""}`;
  return { line: after, text: `${indent}${owner}${name} = ${value};`, insert: true };
}

/** Removes a property line (the control then has the default again); null when there is none. */
export function removeProp(form: Form, control: Control | null, name: string): Edit | null {
  const existing = prop(control ? control.props : form.props, name);
  return existing ? { line: existing.line, text: "", insert: false, removeTo: existing.end } : null;
}

// --- Adding and deleting controls ---

/** Entries of menus, tool bars and status bars: they live in `Items`, not in `Controls`. */
export const ITEM_KINDS = new Set(["ToolStripMenuItem", "ToolStripStatusLabel", "ToolStripButton", "ToolStripLabel", "ToolStripSeparator", "ToolStripTextBox", "ToolStripComboBox", "ToolStripDropDownButton", "ToolStripSplitButton", "ToolStripProgressBar"]);

/**
 * Things without a place on the form (they sit in the tray below it). `true` = created with
 * `components`, the way Visual Studio does it for these.
 */
export const COMPONENTS: Record<string, boolean> = {
  Timer: true, ToolTip: true, ErrorProvider: true, ImageList: true, NotifyIcon: true, ContextMenuStrip: true, BindingSource: true, HelpProvider: false,
  ColorDialog: false, FontDialog: false, OpenFileDialog: false, SaveFileDialog: false, FolderBrowserDialog: false,
  PrintDialog: false, PrintDocument: false, PrintPreviewDialog: false, PageSetupDialog: false, FileSystemWatcher: false,
};

/** Guna's components: they sit under the form and are created with `components`. */
export const GUNA_COMPONENTS = ["Guna2Elipse", "Guna2BorderlessForm", "Guna2DragControl", "Guna2ShadowForm", "Guna2AnimateWindow"];
for (const kind of GUNA_COMPONENTS) COMPONENTS[kind] = true;
/** Guna's controls the toolbox offers, with the size the library gives a new one. */
export const GUNA_SIZE: Record<string, [number, number]> = {
  Guna2Button: [180, 45], Guna2GradientButton: [180, 45], Guna2CircleButton: [64, 64], Guna2ImageButton: [64, 54],
  Guna2TextBox: [200, 36], Guna2ComboBox: [140, 36], Guna2NumericUpDown: [100, 36], Guna2DateTimePicker: [200, 36],
  Guna2HtmlLabel: [90, 15], Guna2CheckBox: [110, 17], Guna2RadioButton: [110, 17], Guna2ToggleSwitch: [35, 20],
  Guna2Panel: [200, 100], Guna2GradientPanel: [200, 100], Guna2ShadowPanel: [200, 200], Guna2GroupBox: [300, 200],
  Guna2PictureBox: [300, 200], Guna2CirclePictureBox: [64, 64], Guna2ProgressBar: [300, 30], Guna2DataGridView: [240, 150],
  Guna2Separator: [200, 10],
};

/**
 * Syncfusion's common controls, each with the class a new one is created as (their namespaces
 * differ: the older "Windows.Forms" family and the newer "WinForms" one starting with Sf).
 */
export const SYNCFUSION: Record<string, string> = {
  SfButton: "Syncfusion.WinForms.Controls.SfButton",
  ButtonAdv: "Syncfusion.Windows.Forms.ButtonAdv",
  AutoLabel: "Syncfusion.Windows.Forms.Tools.AutoLabel",
  TextBoxExt: "Syncfusion.Windows.Forms.Tools.TextBoxExt",
  MaskedEditBox: "Syncfusion.Windows.Forms.Tools.MaskedEditBox",
  IntegerTextBox: "Syncfusion.Windows.Forms.Tools.IntegerTextBox",
  DoubleTextBox: "Syncfusion.Windows.Forms.Tools.DoubleTextBox",
  CurrencyTextBox: "Syncfusion.Windows.Forms.Tools.CurrencyTextBox",
  NumericUpDownExt: "Syncfusion.Windows.Forms.Tools.NumericUpDownExt",
  CheckBoxAdv: "Syncfusion.Windows.Forms.Tools.CheckBoxAdv",
  RadioButtonAdv: "Syncfusion.Windows.Forms.Tools.RadioButtonAdv",
  ToggleButton: "Syncfusion.Windows.Forms.Tools.ToggleButton",
  ComboBoxAdv: "Syncfusion.Windows.Forms.Tools.ComboBoxAdv",
  SfComboBox: "Syncfusion.WinForms.ListView.SfComboBox",
  DateTimePickerAdv: "Syncfusion.Windows.Forms.Tools.DateTimePickerAdv",
  SfDateTimeEdit: "Syncfusion.WinForms.Input.SfDateTimeEdit",
  ProgressBarAdv: "Syncfusion.Windows.Forms.Tools.ProgressBarAdv",
  GradientPanel: "Syncfusion.Windows.Forms.Tools.GradientPanel",
  TabControlAdv: "Syncfusion.Windows.Forms.Tools.TabControlAdv",
  SplitContainerAdv: "Syncfusion.Windows.Forms.Tools.SplitContainerAdv",
  SfDataGrid: "Syncfusion.WinForms.DataGrid.SfDataGrid",
  GridControl: "Syncfusion.Windows.Forms.Grid.GridControl",
  GridGroupingControl: "Syncfusion.Windows.Forms.Grid.Grouping.GridGroupingControl",
  SfListView: "Syncfusion.WinForms.ListView.SfListView",
  TreeViewAdv: "Syncfusion.Windows.Forms.Tools.TreeViewAdv",
};

/** Classes that need their full name: `Timer` alone could also be System.Threading.Timer. */
const FULL_NAME: Record<string, string> = { Timer: "System.Windows.Forms.Timer", PrintDocument: "System.Drawing.Printing.PrintDocument", FileSystemWatcher: "System.IO.FileSystemWatcher" };

/** What a fresh control gets besides its place: the lines Visual Studio would write too. */
const NEW_PROPS: Record<string, Record<string, string>> = {
  Button: { Text: "$name", UseVisualStyleBackColor: "true" },
  Label: { Text: "$name", AutoSize: "true" },
  LinkLabel: { Text: "$name", AutoSize: "true", TabStop: "true" },
  CheckBox: { Text: "$name", AutoSize: "true", UseVisualStyleBackColor: "true" },
  RadioButton: { Text: "$name", AutoSize: "true", TabStop: "true", UseVisualStyleBackColor: "true" },
  GroupBox: { Text: "$name", TabStop: "false" },
  ComboBox: { FormattingEnabled: "true" },
  ListBox: { FormattingEnabled: "true" },
  CheckedListBox: { FormattingEnabled: "true" },
  PictureBox: { TabStop: "false" },
  TabPage: { Text: "$name", UseVisualStyleBackColor: "true" },
  MenuStrip: { Text: "$name" },
  ToolStrip: { Text: "$name" },
  StatusStrip: { Text: "$name" },
  ToolStripMenuItem: { Text: "$name" },
  ToolStripStatusLabel: { Text: "$name" },
  ToolStripButton: { Text: "$name" },
  ToolStripLabel: { Text: "$name" },
};

/** Controls that stick to an edge by themselves: they get no `Location` of their own. */
const SELF_PLACED = new Set(["MenuStrip", "ToolStrip", "StatusStrip", "TabPage"]);

/** The first free name of the kind: button1, button2… (like Visual Studio names them). */
export function newName(form: Form, kind: string): string {
  const base = kind[0].toLowerCase() + kind.slice(1);
  const taken = new Set(form.controls.map((c) => c.name));
  let n = 1;
  while (taken.has(`${base}${n}`)) n++;
  return `${base}${n}`;
}

const indentOf = (line: string) => /^\s*/.exec(line)![0];

/** Several pieces of text going to the same place become one edit, in the order given. */
function merged(edits: Edit[]): Edit[] {
  const out: Edit[] = [];
  for (const edit of edits) {
    const same = edit.insert ? out.find((e) => e.insert && e.line === edit.line) : undefined;
    if (same) same.text += `\n${edit.text}`;
    else out.push({ ...edit });
  }
  return out;
}

/** Walks up from a line over the comment lines right above it (the "// button1" heading). */
function aboveComments(line: number, lineAt: (line: number) => string): number {
  while (line > 0 && lineAt(line - 1).trim().startsWith("//")) line--;
  return line;
}

/** The menu, tool bar or menu entry that lists `name` among its entries. */
export const itemOwner = (form: Form, name: string): Control | undefined => form.controls.find((c) => c.items.includes(name));

/** What sits in the tray below the form: components and dialogs, not entries of menus. */
export function trayOf(form: Form): Control[] {
  return form.controls.filter((c) => c.parent === null && !ITEM_KINDS.has(c.kind) && !itemOwner(form, c.name));
}

/**
 * The edits that add a new `kind`. A control goes to (x, y) inside `parent` ("" = the form):
 * the line that creates it, its block of properties, the `Controls.Add` and the field.
 * An entry of a menu goes into `parent`'s entries; a component (a timer, a dialog) is only
 * created and declared.
 */
export function addControl(form: Form, kind: string, parent: string, x: number, y: number, lineAt: (line: number) => string): { name: string; edits: Edit[] } {
  const name = newName(form, kind);
  const self = form.uses_this ? "this." : "";
  // A control of a library is created the way the form already writes that class; Guna's
  // namespace we know. Our own kinds get the Windows Forms namespace when the file spells it out.
  const look = lookOf(kind);
  const foreign = look !== kind || !!GUNA_SIZE[kind] || GUNA_COMPONENTS.includes(kind);
  const written = form.controls.find((c) => c.kind === kind)?.class;
  const type = FULL_NAME[kind] ?? (foreign ? (written ?? SYNCFUSION[kind] ?? (/^Guna2/.test(kind) ? `Guna.UI2.WinForms.${kind}` : kind)) : `${form.qualified ? "System.Windows.Forms." : ""}${kind}`);
  const indent = `${indentOf(lineAt(form.end_line))}    `;
  const isItem = ITEM_KINDS.has(kind);
  const isComponent = kind in COMPONENTS;
  const edits: Edit[] = [];

  // The line that creates it (and `components` first, when a timer needs it and it is not there yet).
  if (COMPONENTS[kind] && !form.has_components) {
    edits.push({ line: form.body_line, text: `${indent}${self}components = new System.ComponentModel.Container();`, insert: true });
  }
  edits.push({ line: form.create_after, text: `${indent}${self}${name} = new ${type}(${COMPONENTS[kind] ? `${self}components` : ""});`, insert: true });

  // Its block of properties. The form's own block comes last in the file; new blocks go right above its heading.
  const props: Record<string, string> = {};
  if (!isComponent) props.Name = `"${name}"`;
  if (!isComponent && !isItem) {
    const size = GUNA_SIZE[kind] ?? DEFAULT_SIZE[foreign ? look : kind] ?? [100, 30];
    const tabs = form.controls.map((c) => numbers(prop(c.props, "TabIndex")?.value ?? "")[0] ?? -1);
    if (!SELF_PLACED.has(kind)) props.Location = pointExpr(form, x, y);
    props.Size = sizeExpr(form, size[0], size[1]);
    props.TabIndex = String(Math.max(-1, ...tabs) + 1);
  }
  // A library's control may lack the properties ours start with; a text is all it gets.
  const starts = foreign ? (["Button", "Label", "LinkLabel", "CheckBox", "RadioButton", "GroupBox"].includes(look) ? { Text: "$name" } : {}) : (NEW_PROPS[kind] ?? {});
  for (const [key, value] of Object.entries(starts)) props[key] = value === "$name" ? `"${name}"` : value;
  const formBlock = form.block_line ?? form.end_line;
  if (Object.keys(props).length) {
    const block = ["// ", `// ${name}`, "// ", ...Object.keys(props).sort().map((key) => `${self}${name}.${key} = ${props[key]};`)];
    edits.push({ line: aboveComments(formBlock, lineAt) - 1, text: block.map((line) => indent + line).join("\n"), insert: true });
  }

  // A pane of a split container is written "split1.Panel1": the control behind it is "split1".
  const owner = parent ? form.controls.find((c) => c.name === ownerName(parent)) : null;
  if (isItem && owner) {
    // After the owner's last line, so it also comes after an `Items.AddRange` that is already there.
    const list = STRIP_HEIGHT[owner.kind] || owner.kind === "ContextMenuStrip" ? "Items" : "DropDownItems";
    edits.push({ line: owner.last_line, text: `${indent}${self}${owner.name}.${list}.Add(${self}${name});`, insert: true });
  } else if (!isComponent && !isItem) {
    // A new control lies on top of the others, so its `Controls.Add` comes first.
    const direct = owner?.name === parent;
    const addBefore = owner ? ((direct ? owner.add_line : null) ?? owner.block_line ?? owner.last_line + 1) : (form.add_line ?? formBlock);
    edits.push({ line: addBefore - 1, text: `${indent}${self}${owner ? `${parent}.` : ""}Controls.Add(${self}${name});`, insert: true });
  }

  edits.push({ line: form.field_after, text: `${indentOf(lineAt(form.field_after))}private ${type} ${name};`, insert: true });
  return { name, edits: merged(edits) };
}

/** The control and everything placed inside it (or listed among its entries), however deep. */
export function withDescendants(form: Form, name: string): Control[] {
  const first = form.controls.find((c) => c.name === name);
  if (!first) return [];
  const out = [first];
  for (const child of childrenOf(form, name)) out.push(...withDescendants(form, child.name));
  for (const item of first.items) out.push(...withDescendants(form, item));
  return out;
}

/** The edits that delete a control with all that is inside it: every line that mentions them. */
export function removeControl(form: Form, name: string, lineAt: (line: number) => string): Edit[] {
  const gone = withDescendants(form, name);
  const names = new Set(gone.map((c) => c.name));
  const ranges: [number, number][] = [];
  const edits: Edit[] = [];
  for (const control of gone) {
    ranges.push(...control.lines);
    if (control.field_line !== null) ranges.push([control.field_line, control.field_line]);
    // Its "// name" heading: the comment lines right above the block, if they are about it.
    if (control.block_line !== null) {
      const top = aboveComments(control.block_line, lineAt);
      const heading = Array.from({ length: control.block_line - top }, (_, i) => lineAt(top + i).trim());
      if (heading.includes(`// ${control.name}`)) ranges.push([top, control.block_line - 1]);
    }
  }
  // Lines elsewhere that point at something deleted (`MainMenuStrip = menuStrip1;`) go as well.
  const pointsAtGone = (p: Prop) => names.has(p.value.replace(/^this\./, ""));
  const others = form.controls.filter((c) => !names.has(c.name));
  for (const p of [...form.props, ...others.flatMap((c) => c.props)]) if (pointsAtGone(p)) ranges.push([p.line, p.end]);
  // An entry listed in its owner's `Items.AddRange(new ToolStripItem[] { a, b })` is taken out of the list.
  for (const owner of others) {
    if (!owner.items_line || !owner.items.some((item) => names.has(item))) continue;
    const [from, to] = owner.items_line;
    const keep = owner.items.filter((item) => !names.has(item));
    if (!keep.length) {
      ranges.push([from, to]);
      continue;
    }
    const lines = Array.from({ length: to - from + 1 }, (_, i) => lineAt(from + i));
    const whole = lines.map((line, i) => (i ? line.trim() : line)).join(" ");
    const self = form.uses_this ? "this." : "";
    edits.push({ line: from, text: whole.replace(/\{[^{}]*\}/, `{ ${keep.map((item) => self + item).join(", ")} }`), insert: false, removeTo: to });
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const joined: [number, number][] = [];
  for (const range of ranges) {
    const last = joined[joined.length - 1];
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
    else joined.push([...range]);
  }
  return [...edits, ...joined.map(([from, to]) => ({ line: from, text: "", insert: false, removeTo: to }))];
}

/**
 * Brings a control in front of the others in its container, or sends it behind them: its
 * `Controls.Add` line moves before the first (or after the last) one of its siblings.
 */
export function reorder(form: Form, control: Control, front: boolean, lineAt: (line: number) => string): Edit[] {
  if (control.parent === null) return [];
  const siblings = form.controls.filter((c) => c.parent === control.parent && c !== control && c.z > 0);
  if (!siblings.length || !control.z) return [];
  const target = front ? Math.min(...siblings.map((c) => c.z)) - 1 : Math.max(...siblings.map((c) => c.z));
  if (front ? control.z < target + 1 : control.z > target) return [];
  return [
    { line: control.z, text: "", insert: false, removeTo: control.z },
    { line: target, text: lineAt(control.z), insert: true },
  ];
}

/**
 * Renames a control everywhere in a text (the designer file or the form's code): the variable,
 * its handlers (`button1_Click` → `okButton_Click`) and its `Name = "button1"` line.
 */
export function renamed(text: string, from: string, to: string): string {
  return text
    .replace(new RegExp(`\\b${from}(?=_[A-Z]\\w*\\b)`, "g"), to)
    .replace(new RegExp(`(\\.Name\\s*=\\s*")${from}(")`, "g"), `$1${to}$2`)
    .replace(new RegExp(`(?<![\\w"])${from}(?![\\w"])`, "g"), to);
}

// --- Events ---

/** The parameter type of an event's handler; everything not listed takes plain EventArgs. */
const EVENT_ARGS: Record<string, string> = {
  KeyDown: "KeyEventArgs", KeyUp: "KeyEventArgs", KeyPress: "KeyPressEventArgs", PreviewKeyDown: "PreviewKeyDownEventArgs",
  MouseClick: "MouseEventArgs", MouseDoubleClick: "MouseEventArgs", MouseDown: "MouseEventArgs", MouseUp: "MouseEventArgs", MouseMove: "MouseEventArgs", MouseWheel: "MouseEventArgs",
  FormClosing: "FormClosingEventArgs", FormClosed: "FormClosedEventArgs", Paint: "PaintEventArgs", Layout: "LayoutEventArgs",
  DragDrop: "DragEventArgs", DragEnter: "DragEventArgs", DragOver: "DragEventArgs",
  Validating: "System.ComponentModel.CancelEventArgs", FileOk: "System.ComponentModel.CancelEventArgs",
  LinkClicked: "LinkLabelLinkClickedEventArgs", CellContentClick: "DataGridViewCellEventArgs", CellClick: "DataGridViewCellEventArgs",
  CellDoubleClick: "DataGridViewCellEventArgs", CellValueChanged: "DataGridViewCellEventArgs", ItemCheck: "ItemCheckEventArgs",
  AfterSelect: "TreeViewEventArgs", NodeMouseDoubleClick: "TreeNodeMouseClickEventArgs", DateChanged: "DateRangeEventArgs", DateSelected: "DateRangeEventArgs",
  SplitterMoved: "SplitterEventArgs", Scroll: "ScrollEventArgs", ItemClicked: "ToolStripItemClickedEventArgs", Selecting: "TabControlCancelEventArgs",
  ColumnClick: "ColumnClickEventArgs", ItemSelectionChanged: "ListViewItemSelectionChangedEventArgs",
};
export const eventArgs = (event: string) => EVENT_ARGS[event] ?? "EventArgs";

/** What a double click on a control of this kind creates ("" = the form). */
export function defaultEvent(kind: string): string {
  const special: Record<string, string> = {
    "": "Load", TextBox: "TextChanged", RichTextBox: "TextChanged", MaskedTextBox: "TextChanged",
    CheckBox: "CheckedChanged", RadioButton: "CheckedChanged", ComboBox: "SelectedIndexChanged", ListBox: "SelectedIndexChanged",
    CheckedListBox: "SelectedIndexChanged", ListView: "SelectedIndexChanged", TabControl: "SelectedIndexChanged", DomainUpDown: "SelectedItemChanged",
    NumericUpDown: "ValueChanged", DateTimePicker: "ValueChanged", TrackBar: "ValueChanged", HScrollBar: "ValueChanged", VScrollBar: "ValueChanged",
    DataGridView: "CellContentClick", LinkLabel: "LinkClicked", GroupBox: "Enter", Panel: "Paint", TreeView: "AfterSelect",
    MonthCalendar: "DateChanged", Timer: "Tick", OpenFileDialog: "FileOk", SaveFileDialog: "FileOk", NotifyIcon: "MouseDoubleClick",
    MenuStrip: "ItemClicked", ToolStrip: "ItemClicked", StatusStrip: "ItemClicked", ContextMenuStrip: "Opening", SplitContainer: "SplitterMoved",
    ColorDialog: "HelpRequest", FontDialog: "Apply", FolderBrowserDialog: "HelpRequest", ErrorProvider: "RightToLeftChanged", PictureBox: "Click",
  };
  return special[kind] ?? "Click";
}

/** The edit that hooks `handler` to an event of a control (or of the form). */
export function addEvent(form: Form, control: Control | null, event: string, handler: string, lineAt: (line: number) => string): Edit {
  const after = control ? control.last_line : form.last_line;
  const self = form.uses_this ? "this." : "";
  return { line: after, text: `${indentOf(lineAt(after))}${self}${control ? `${control.name}.` : ""}${event} += ${self}${handler};`, insert: true };
}

/**
 * Where a new handler method goes in the form's code file (Form1.cs): above the closing brace
 * of the class. Returns the line of that brace and the method's text, or null when no class is found.
 */
export function handlerMethod(code: string, handler: string, args: string): { line: number; text: string } | null {
  const lines = code.split(/\r?\n/);
  const braces = lines.map((line, i) => (line.trim() === "}" ? i : -1)).filter((i) => i >= 0);
  // With `namespace X { … }` the last brace closes the namespace and the one before it the class;
  // with `namespace X;` (or none) the last brace is the class.
  const block = /^\s*namespace\s+[\w.]+\s*(\{|$)/m.test(code);
  const line = braces[braces.length - (block ? 2 : 1)];
  if (line === undefined) return null;
  const indent = `${indentOf(lines[line])}    `;
  const blank = lines[line - 1]?.trim() === "{" ? [] : [""];
  const text = [...blank, `${indent}private void ${handler}(object sender, ${args} e)`, `${indent}{`, `${indent}    `, `${indent}}`].join("\n");
  return { line, text };
}

/** The line where `handler` is defined in the code, or -1. */
export function findHandler(code: string, handler: string): number {
  return code.split(/\r?\n/).findIndex((line) => new RegExp(`\\bvoid\\s+${handler}\\s*\\(`).test(line));
}

// --- A new form ---

/** The namespace a C# file declares (`namespace Demo.Forms;` or `namespace Demo.Forms {`), or null. */
export const namespaceOf = (code: string): string | null => /^\s*namespace\s+([\w.]+)/m.exec(code)?.[1] ?? null;

/** The two files of a new, empty form: its code (Name.cs) and its designer part (Name.Designer.cs). */
export function formTemplate(namespace: string, name: string): { code: string; designer: string } {
  const code = `using System;
using System.Windows.Forms;

namespace ${namespace}
{
    public partial class ${name} : Form
    {
        public ${name}()
        {
            InitializeComponent();
        }
    }
}
`;
  const designer = `namespace ${namespace}
{
    partial class ${name}
    {
        /// <summary>
        ///  Required designer variable.
        /// </summary>
        private System.ComponentModel.IContainer components = null;

        /// <summary>
        ///  Clean up any resources being used.
        /// </summary>
        protected override void Dispose(bool disposing)
        {
            if (disposing && (components != null))
            {
                components.Dispose();
            }
            base.Dispose(disposing);
        }

        #region Windows Form Designer generated code

        private void InitializeComponent()
        {
            SuspendLayout();
            // 
            // ${name}
            // 
            AutoScaleDimensions = new System.Drawing.SizeF(8F, 20F);
            AutoScaleMode = System.Windows.Forms.AutoScaleMode.Font;
            ClientSize = new System.Drawing.Size(800, 450);
            Name = "${name}";
            Text = "${name}";
            ResumeLayout(false);
        }

        #endregion
    }
}
`;
  return { code, designer };
}
