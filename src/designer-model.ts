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
  events: Prop[];
  /** Every statement of the control: [first line, last line]. */
  lines: [number, number][];
  block_line: number | null;
  add_line: number | null;
  field_line: number | null;
  /** The line of its `Controls.Add`: a smaller one was added earlier and lies on top. */
  z: number;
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
 * several lines), or delete the lines from `line` to `removeTo`.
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
  PictureBox: { TabStop: "false" },
};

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

/**
 * The edits that put a new control of `kind` at (x, y) inside `parent` ("" = the form):
 * the line that creates it, its block of properties, the `Controls.Add` and the field.
 */
export function addControl(form: Form, kind: string, parent: string, x: number, y: number, lineAt: (line: number) => string): { name: string; edits: Edit[] } {
  const name = newName(form, kind);
  const self = form.uses_this ? "this." : "";
  const type = `${form.qualified ? "System.Windows.Forms." : ""}${kind}`;
  const indent = `${indentOf(lineAt(form.end_line))}    `;
  const size = DEFAULT_SIZE[kind] ?? [100, 30];
  const tabs = form.controls.map((c) => numbers(prop(c.props, "TabIndex")?.value ?? "")[0] ?? -1);

  const props: Record<string, string> = {
    Location: pointExpr(form, x, y),
    Name: `"${name}"`,
    Size: sizeExpr(form, size[0], size[1]),
    TabIndex: String(Math.max(-1, ...tabs) + 1),
  };
  for (const [key, value] of Object.entries(NEW_PROPS[kind] ?? {})) props[key] = value === "$name" ? `"${name}"` : value;
  const block = ["// ", `// ${name}`, "// ", ...Object.keys(props).sort().map((key) => `${self}${name}.${key} = ${props[key]};`)];

  // A pane of a split container is written "split1.Panel1": the control behind it is "split1".
  const owner = parent ? form.controls.find((c) => c.name === ownerName(parent)) : null;
  const direct = owner?.name === parent;
  // The form's own block comes last in the file; new blocks go right above its heading.
  const formBlock = form.block_line ?? form.end_line;
  const blockAt = aboveComments(formBlock, lineAt) - 1;
  // A new control lies on top of the others, so its `Controls.Add` comes first.
  const addBefore = owner ? ((direct ? owner.add_line : null) ?? owner.block_line ?? owner.last_line + 1) : (form.add_line ?? formBlock);
  const field = indentOf(lineAt(form.field_after));

  return {
    name,
    edits: merged([
      { line: form.create_after, text: `${indent}${self}${name} = new ${type}();`, insert: true },
      { line: blockAt, text: block.map((line) => indent + line).join("\n"), insert: true },
      { line: addBefore - 1, text: `${indent}${self}${owner ? `${parent}.` : ""}Controls.Add(${self}${name});`, insert: true },
      { line: form.field_after, text: `${field}private ${type} ${name};`, insert: true },
    ]),
  };
}

/** The control and everything placed inside it, however deep. */
export function withDescendants(form: Form, name: string): Control[] {
  const first = form.controls.find((c) => c.name === name);
  if (!first) return [];
  const out = [first];
  for (const child of childrenOf(form, name)) out.push(...withDescendants(form, child.name));
  return out;
}

/** The edits that delete a control with all that is inside it: every line that mentions them. */
export function removeControl(form: Form, name: string, lineAt: (line: number) => string): Edit[] {
  const ranges: [number, number][] = [];
  for (const control of withDescendants(form, name)) {
    ranges.push(...control.lines);
    if (control.field_line !== null) ranges.push([control.field_line, control.field_line]);
    // Its "// name" heading: the comment lines right above the block, if they are about it.
    if (control.block_line !== null) {
      const top = aboveComments(control.block_line, lineAt);
      const heading = Array.from({ length: control.block_line - top }, (_, i) => lineAt(top + i).trim());
      if (heading.includes(`// ${control.name}`)) ranges.push([top, control.block_line - 1]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const joined: [number, number][] = [];
  for (const range of ranges) {
    const last = joined[joined.length - 1];
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
    else joined.push([...range]);
  }
  return joined.map(([from, to]) => ({ line: from, text: "", insert: false, removeTo: to }));
}

// --- Events ---

/** The parameter type of an event's handler; everything not listed takes plain EventArgs. */
const EVENT_ARGS: Record<string, string> = {
  KeyDown: "KeyEventArgs", KeyUp: "KeyEventArgs", KeyPress: "KeyPressEventArgs",
  MouseClick: "MouseEventArgs", MouseDoubleClick: "MouseEventArgs", MouseDown: "MouseEventArgs", MouseUp: "MouseEventArgs", MouseMove: "MouseEventArgs",
  FormClosing: "FormClosingEventArgs", FormClosed: "FormClosedEventArgs", Paint: "PaintEventArgs",
};
export const eventArgs = (event: string) => EVENT_ARGS[event] ?? "EventArgs";

/** What a double click on a control of this kind creates ("" = the form). */
export function defaultEvent(kind: string): string {
  const special: Record<string, string> = {
    "": "Load", TextBox: "TextChanged", RichTextBox: "TextChanged", MaskedTextBox: "TextChanged",
    CheckBox: "CheckedChanged", RadioButton: "CheckedChanged", ComboBox: "SelectedIndexChanged", ListBox: "SelectedIndexChanged",
    NumericUpDown: "ValueChanged", DateTimePicker: "ValueChanged", DataGridView: "CellContentClick", LinkLabel: "LinkClicked", GroupBox: "Enter", Panel: "Paint",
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
