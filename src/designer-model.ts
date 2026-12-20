// The form designer's "brain": what Rust read out of a *.Designer.cs file (designer.rs) and
// pure helpers that turn it into rectangles to draw and into new lines of C# to write back.
// No page and no Tauri in here, so everything can be tested.

export type Prop = { name: string; value: string; line: number; end: number };
export type Control = {
  name: string;
  kind: string;
  /** "" = directly on the form, null = not placed anywhere (a timer, a menu item…). */
  parent: string | null;
  props: Prop[];
  items: string[];
  last_line: number;
};
export type Form = {
  props: Prop[];
  controls: Control[];
  uses_this: boolean;
  qualified: boolean;
  last_line: number;
  found: boolean;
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
  const argb = /FromArgb\(([^)]*)\)/.exec(value);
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

/** How big a control is when the file does not say (the toolbox defaults). */
const DEFAULT_SIZE: Record<string, [number, number]> = {
  Button: [94, 29], TextBox: [125, 27], ComboBox: [151, 28], CheckBox: [101, 24], RadioButton: [117, 24],
  Label: [50, 20], Panel: [250, 125], GroupBox: [250, 125], ListBox: [150, 104], DataGridView: [300, 188],
  PictureBox: [125, 62], ProgressBar: [125, 29], TabControl: [250, 125], NumericUpDown: [150, 27],
  DateTimePicker: [250, 27], TreeView: [151, 121], ListView: [151, 121], RichTextBox: [125, 120],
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

/** The control's own position and size as written in the file (before docking). */
export function ownRect(control: Control): Rect {
  const at = numbers(prop(control.props, "Location")?.value ?? "");
  const size = numbers(prop(control.props, "Size")?.value ?? "");
  const [dw, dh] = DEFAULT_SIZE[control.kind] ?? [100, STRIP_HEIGHT[control.kind] ?? 30];
  return { x: at[0] ?? 0, y: at[1] ?? 0, w: size[0] ?? dw, h: size[1] ?? dh };
}

/** The form's inner size (`ClientSize`), or a default. */
export function formSize(form: Form): { w: number; h: number } {
  const size = numbers(prop(form.props, "ClientSize")?.value ?? "");
  return { w: size[0] ?? 800, h: size[1] ?? 450 };
}

/** "splitContainer1.Panel2" → "splitContainer1": the control a `Controls.Add` owner belongs to. */
export const ownerName = (parent: string) => parent.split(".")[0];

/** The controls placed directly inside `parent` ("" = the form), in the order they were added. */
export function childrenOf(form: Form, parent: string): Control[] {
  return form.controls.filter((c) => c.parent !== null && ownerName(c.parent) === parent);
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

/** One change to the text: replace a line, or add a new one after it. */
export type Edit = { line: number; text: string; insert: boolean };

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
