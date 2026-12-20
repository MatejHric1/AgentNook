// The form designer's property panel: which properties each kind of control offers, how each
// is edited, and how the chosen value is written as C#. Pure helpers, no page in here.

import { type Form, numbers } from "./designer-model";

export type Spec = {
  name: string;
  editor: "text" | "bool" | "number" | "color" | "font" | "anchor" | "enum";
  /** For enums: the .NET type (`DockStyle`) and its values. */
  type?: string;
  options?: string[];
  /** Enums from System.Drawing (the rest live in System.Windows.Forms). */
  drawing?: boolean;
  /** What the control has when the file says nothing. */
  def?: string;
};

const bool = (name: string, def = false): Spec => ({ name, editor: "bool", def: String(def) });
const num = (name: string, def = "0"): Spec => ({ name, editor: "number", def });
const text = (name: string): Spec => ({ name, editor: "text" });
const choice = (name: string, type: string, options: string[], def: string, drawing = false): Spec => ({ name, editor: "enum", type, options, def, drawing });

const CONTENT = ["TopLeft", "TopCenter", "TopRight", "MiddleLeft", "MiddleCenter", "MiddleRight", "BottomLeft", "BottomCenter", "BottomRight"];
const BORDER = choice("BorderStyle", "BorderStyle", ["None", "FixedSingle", "Fixed3D"], "None");

const LOOK: Spec[] = [
  { name: "BackColor", editor: "color" },
  { name: "ForeColor", editor: "color" },
  { name: "Font", editor: "font" },
];
const COMMON: Spec[] = [
  ...LOOK,
  bool("Enabled", true),
  bool("Visible", true),
  choice("Dock", "DockStyle", ["None", "Top", "Bottom", "Left", "Right", "Fill"], "None"),
  { name: "Anchor", editor: "anchor" },
  num("TabIndex"),
];

const BY_KIND: Record<string, Spec[]> = {
  Button: [choice("TextAlign", "ContentAlignment", CONTENT, "MiddleCenter", true), bool("AutoSize")],
  Label: [choice("TextAlign", "ContentAlignment", CONTENT, "TopLeft", true), bool("AutoSize"), BORDER],
  LinkLabel: [bool("AutoSize")],
  TextBox: [
    text("PlaceholderText"),
    bool("Multiline"),
    bool("ReadOnly"),
    bool("UseSystemPasswordChar"),
    num("MaxLength", "32767"),
    choice("TextAlign", "HorizontalAlignment", ["Left", "Right", "Center"], "Left"),
    choice("ScrollBars", "ScrollBars", ["None", "Horizontal", "Vertical", "Both"], "None"),
    { ...BORDER, def: "Fixed3D" },
  ],
  RichTextBox: [bool("ReadOnly"), bool("WordWrap", true)],
  CheckBox: [bool("Checked"), bool("AutoSize")],
  RadioButton: [bool("Checked"), bool("AutoSize")],
  ComboBox: [choice("DropDownStyle", "ComboBoxStyle", ["Simple", "DropDown", "DropDownList"], "DropDown"), bool("Sorted")],
  ListBox: [choice("SelectionMode", "SelectionMode", ["None", "One", "MultiSimple", "MultiExtended"], "One"), bool("Sorted")],
  PictureBox: [choice("SizeMode", "PictureBoxSizeMode", ["Normal", "StretchImage", "AutoSize", "CenterImage", "Zoom"], "Normal"), BORDER],
  ProgressBar: [num("Minimum"), num("Maximum", "100"), num("Value")],
  Panel: [BORDER, bool("AutoScroll")],
  DataGridView: [bool("ReadOnly"), bool("AllowUserToAddRows", true), bool("AllowUserToDeleteRows", true), bool("MultiSelect", true)],
  DateTimePicker: [choice("Format", "DateTimePickerFormat", ["Long", "Short", "Time", "Custom"], "Long"), bool("ShowCheckBox")],
};

const FORM: Spec[] = [
  ...LOOK,
  choice("StartPosition", "FormStartPosition", ["Manual", "CenterScreen", "WindowsDefaultLocation", "WindowsDefaultBounds", "CenterParent"], "WindowsDefaultLocation"),
  choice("FormBorderStyle", "FormBorderStyle", ["None", "FixedSingle", "Fixed3D", "FixedDialog", "Sizable", "FixedToolWindow", "SizableToolWindow"], "Sizable"),
  choice("WindowState", "FormWindowState", ["Normal", "Minimized", "Maximized"], "Normal"),
  bool("MaximizeBox", true),
  bool("MinimizeBox", true),
  bool("ShowInTaskbar", true),
  bool("TopMost"),
  bool("KeyPreview"),
];

/** The properties offered for a control of `kind` ("" = the form itself). */
export function specsFor(kind: string): Spec[] {
  return kind === "" ? FORM : [...(BY_KIND[kind] ?? []), ...COMMON];
}

/** Properties shown elsewhere (the strip above the form) or better left alone. */
export const HIDDEN = new Set(["Name", "Text", "Location", "Size", "ClientSize", "AutoScaleDimensions", "AutoScaleMode"]);

const EVENTS = ["Click", "DoubleClick", "TextChanged", "Enter", "Leave", "KeyDown", "KeyPress", "MouseClick", "MouseMove", "Paint"];
const FORM_EVENTS = ["Load", "Shown", "FormClosing", "FormClosed", "Resize", "KeyDown", "Click", "Paint"];

/** The events listed for a kind: its usual one first, then the common ones. */
export function eventsFor(kind: string, usual: string): string[] {
  return [...new Set([usual, ...(kind === "" ? FORM_EVENTS : EVENTS)])];
}

// --- Reading and writing the values ---

const forms = (form: Form) => (form.qualified ? "System.Windows.Forms." : "");
const drawing = (form: Form) => (form.qualified ? "System.Drawing." : "");

/** `DockStyle.Fill` → "Fill" (the last name of the expression). */
export const enumOption = (value: string) => /(\w+)\s*$/.exec(value)?.[1] ?? "";

export const enumExpr = (form: Form, spec: Spec, option: string) => `${spec.drawing ? drawing(form) : forms(form)}${spec.type}.${option}`;

/** "#3b82f6" → `Color.FromArgb(59, 130, 246)`. */
export function colorExpr(form: Form, hex: string): string {
  const n = parseInt(hex.replace("#", ""), 16);
  return `${drawing(form)}Color.FromArgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

export type FontValue = { family: string; size: number; bold: boolean; italic: boolean };

/** `new Font("Segoe UI", 12F, FontStyle.Bold)` → its parts (defaults when there is no value). */
export function parseFont(value: string | undefined): FontValue {
  const family = /"([^"]*)"/.exec(value ?? "")?.[1] ?? "Segoe UI";
  const size = numbers((value ?? "").replace(/"[^"]*"/, ""))[0] ?? 9;
  return { family, size, bold: /FontStyle\.Bold/.test(value ?? ""), italic: /FontStyle\.Italic/.test(value ?? "") };
}

export function fontExpr(form: Form, font: FontValue): string {
  const styles = [font.bold && "Bold", font.italic && "Italic"].filter(Boolean).map((style) => `${drawing(form)}FontStyle.${style}`);
  return `new ${drawing(form)}Font("${font.family.replace(/["\\]/g, "")}", ${font.size}F${styles.length ? `, ${styles.join(" | ")}` : ""})`;
}

export const SIDES = ["Top", "Bottom", "Left", "Right"];

/** The sides a control is anchored to; without a value WinForms uses Top and Left. */
export function parseAnchor(value: string | undefined): string[] {
  if (!value) return ["Top", "Left"];
  return SIDES.filter((side) => new RegExp(`AnchorStyles\\.${side}\\b`).test(value));
}

export function anchorExpr(form: Form, sides: string[]): string {
  const picked = SIDES.filter((side) => sides.includes(side));
  return (picked.length ? picked : ["None"]).map((side) => `${forms(form)}AnchorStyles.${side}`).join(" | ");
}
