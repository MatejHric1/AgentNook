import { describe, expect, it } from "vitest";
import { type Control, type Form, addControl, addEvent, childrenOf, csString, cssColor, defaultEvent, dockOf, findHandler, formSize, formTemplate, handlerMethod, namespaceOf, layout, lookOf, newName, numbers, ownRect, pointExpr, removeControl, removeProp, arrange, snap, snippet, pasteControls, renamed, reorder, setProp, stringValue, trayOf } from "./designer-model";

const control = (name: string, kind: string, props: Record<string, string> = {}, parent: string | null = ""): Control => ({
  name,
  kind,
  parent,
  items: [],
  last_line: 9,
  events: [],
  lines: [],
  block_line: null,
  add_line: null,
  field_line: null,
  z: 0,
  items_line: null,
  props: Object.entries(props).map(([key, value], i) => ({ name: key, value, line: i, end: i })),
});
const form = (controls: Control[], extra: Partial<Form> = {}): Form => ({
  props: [{ name: "ClientSize", value: "new Size(400, 300)", line: 20, end: 20 }],
  controls,
  uses_this: false,
  qualified: false,
  last_line: 20,
  found: true,
  events: [],
  block_line: null,
  add_line: null,
  create_after: 0,
  field_after: 0,
  end_line: 0,
  body_line: 0,
  has_components: false,
  ...extra,
});

describe("values", () => {
  it("reads numbers, also negative ones and ones with a suffix", () => {
    expect(numbers("new Point(12, -3)")).toEqual([12, -3]);
    expect(numbers("new SizeF(8F, 20.5F)")).toEqual([8, 20.5]);
  });
  it("reads and writes C# strings", () => {
    expect(stringValue('"a\\"b\\r\\nc"')).toBe('a"b\nc');
    expect(stringValue("resources.GetString(\"x\")")).toBeNull();
    expect(csString('say "hi"\nnow')).toBe('"say \\"hi\\"\\r\\nnow"');
    expect(stringValue(csString("tab\tend \\ ok"))).toBe("tab\tend \\ ok");
  });
  it("turns .NET colours into CSS ones", () => {
    expect(cssColor("Color.FromArgb(10, 20, 30)")).toBe("rgb(10, 20, 30)");
    expect(cssColor("SystemColors.Window")).toBe("#ffffff");
    expect(cssColor("Color.SteelBlue")).toBe("steelblue");
    expect(cssColor(undefined)).toBeNull();
  });
});

describe("colours the old way", () => {
  it("reads numbers wrapped in casts", () => {
    expect(cssColor("System.Drawing.Color.FromArgb(((int)(((byte)(30)))), ((int)(((byte)(41)))), ((int)(((byte)(59)))))")).toBe("rgb(30, 41, 59)");
  });
});

describe("lookOf", () => {
  it("draws a library's control as the standard one its name ends with", () => {
    expect(lookOf("Guna2Button")).toBe("Button");
    expect(lookOf("Guna2GradientButton")).toBe("Button");
    expect(lookOf("Guna2ImageRadioButton")).toBe("RadioButton");
    expect(lookOf("Guna2HtmlLabel")).toBe("Label");
    expect(lookOf("Guna2ShadowPanel")).toBe("Panel");
    expect(lookOf("Guna2ContainerControl")).toBe("Panel");
    expect(lookOf("Guna2ToggleSwitch")).toBe("ToggleSwitch");
    expect(lookOf("BunifuTextBox")).toBe("TextBox");
  });
  it("understands Syncfusion, DevExpress and Telerik names", () => {
    expect(lookOf("SfButton")).toBe("Button");
    expect(lookOf("ButtonAdv")).toBe("Button");
    expect(lookOf("TextBoxExt")).toBe("TextBox");
    expect(lookOf("SfDataGrid")).toBe("DataGridView");
    expect(lookOf("ComboBoxAdv")).toBe("ComboBox");
    expect(lookOf("SfComboBox")).toBe("ComboBox");
    expect(lookOf("AutoLabel")).toBe("Label");
    expect(lookOf("GradientPanel")).toBe("Panel");
    expect(lookOf("TabControlAdv")).toBe("TabControl");
    expect(lookOf("TabPageAdv")).toBe("TabPage");
    expect(lookOf("IntegerTextBox")).toBe("NumericUpDown");
    expect(lookOf("CheckBoxAdv")).toBe("CheckBox");
    expect(lookOf("RadioButtonAdv")).toBe("RadioButton");
    expect(lookOf("SfDateTimeEdit")).toBe("DateTimePicker");
    expect(lookOf("SimpleButton")).toBe("Button");
    expect(lookOf("LabelControl")).toBe("Label");
    expect(lookOf("RadGridView")).toBe("DataGridView");
    expect(lookOf("RadDropDownList")).toBe("ComboBox");
    expect(lookOf("MyButton")).toBe("Button"); // the project's own class
  });
  it("leaves the standard and the unknown alone", () => {
    expect(lookOf("Button")).toBe("Button");
    expect(lookOf("ToolStripTextBox")).toBe("ToolStripTextBox");
    expect(lookOf("Timer")).toBe("Timer");
    expect(lookOf("MetroCalendarThing")).toBe("MetroCalendarThing");
  });
});

describe("layout", () => {
  it("uses the written rectangle, or the default size when none is written", () => {
    expect(ownRect(control("b", "Button", { Location: "new Point(5, 6)", Size: "new Size(70, 20)" }))).toEqual({ x: 5, y: 6, w: 70, h: 20 });
    expect(ownRect(control("b", "Button"))).toEqual({ x: 0, y: 0, w: 94, h: 29 });
    expect(formSize(form([]))).toEqual({ w: 400, h: 300 });
  });
  it("docks from the control added last, and Fill takes what is left", () => {
    const menu = control("menu", "MenuStrip"); // docks to the top by default
    const status = control("status", "StatusStrip");
    const side = control("side", "Panel", { Dock: "DockStyle.Left", Size: "new Size(100, 50)" });
    const main = control("main", "Panel", { Dock: "DockStyle.Fill" });
    const free = control("ok", "Button", { Location: "new Point(7, 8)" });
    expect(dockOf(menu)).toBe("Top");
    // Added order: main first (so it is laid out last), the strips last (laid out first).
    const rects = layout([main, free, side, status, menu], 400, 300);
    expect(rects.get("menu")).toEqual({ x: 0, y: 0, w: 400, h: 28 });
    expect(rects.get("status")).toEqual({ x: 0, y: 274, w: 400, h: 26 });
    expect(rects.get("side")).toEqual({ x: 0, y: 28, w: 100, h: 246 });
    expect(rects.get("main")).toEqual({ x: 100, y: 28, w: 300, h: 246 });
    expect(rects.get("ok")).toEqual({ x: 7, y: 8, w: 94, h: 29 });
  });
  it("finds children, also those added to a part of a split container", () => {
    const f = form([control("split", "SplitContainer"), control("a", "Button", {}, "split.Panel2"), control("t", "Timer", {}, null)]);
    expect(childrenOf(f, "split").map((c) => c.name)).toEqual(["a"]);
    expect(childrenOf(f, "").map((c) => c.name)).toEqual(["split"]);
  });
});

describe("setProp", () => {
  const lines = ["            button1.Location = new Point(1, 2);", "", "", "", "", "", "", "", "", "            button1.Text = \"x\";"];
  const lineAt = (line: number) => lines[line] ?? "            ClientSize = new Size(400, 300);";
  it("rewrites an existing line and keeps its left side", () => {
    const b = control("button1", "Button", { Location: "new Point(1, 2)" });
    const f = form([b]);
    expect(setProp(f, b, "Location", pointExpr(f, 30.4, 40), lineAt)).toEqual({ line: 0, text: "            button1.Location = new Point(30, 40);", insert: false });
  });
  it("adds a missing property after the control's last line, in the file's own style", () => {
    const b = control("button1", "Button");
    const f = form([b], { uses_this: true, qualified: true });
    expect(setProp(f, b, "Location", pointExpr(f, 3, 4), lineAt)).toEqual({ line: 9, text: "            this.button1.Location = new System.Drawing.Point(3, 4);", insert: true });
    expect(setProp(f, null, "Text", csString("Hi"), lineAt)).toEqual({ line: 20, text: '            this.Text = "Hi";', insert: true });
  });
});

// A small designer file, and the form as Rust would read it out of it.
const FILE = [
  "void InitializeComponent()", // 0
  "{", // 1
  "    panel1 = new Panel();", // 2
  "    button1 = new Button();", // 3
  "    panel1.SuspendLayout();", // 4
  "    // ", // 5
  "    // panel1", // 6
  "    // ", // 7
  "    panel1.Controls.Add(button1);", // 8
  "    panel1.Name = \"panel1\";", // 9
  "    // ", // 10
  "    // button1", // 11
  "    // ", // 12
  "    button1.TabIndex = 4;", // 13
  "    button1.Click += button1_Click;", // 14
  "    // ", // 15
  "    // Form1", // 16
  "    // ", // 17
  "    ClientSize = new Size(400, 300);", // 18
  "    Controls.Add(panel1);", // 19
  "    panel1.ResumeLayout(false);", // 20
  "}", // 21
  "", // 22
  "private Panel panel1;", // 23
  "private Button button1;", // 24
];
const lineAt = (line: number) => FILE[line];
const parsed = (): Form => {
  const panel: Control = { ...control("panel1", "Panel"), props: [{ name: "Name", value: '"panel1"', line: 9, end: 9 }], last_line: 9, lines: [[2, 2], [4, 4], [9, 9], [19, 19], [20, 20]], block_line: 8, add_line: 8, field_line: 23 };
  const button: Control = {
    ...control("button1", "Button", {}, "panel1"),
    props: [{ name: "TabIndex", value: "4", line: 13, end: 13 }],
    events: [{ name: "Click", value: "button1_Click", line: 14, end: 14 }],
    last_line: 13, lines: [[3, 3], [8, 8], [13, 13], [14, 14]], block_line: 13, field_line: 24, z: 8,
  };
  panel.z = 19;
  return form([panel, button], { props: [{ name: "ClientSize", value: "new Size(400, 300)", line: 18, end: 18 }], last_line: 18, block_line: 18, add_line: 19, create_after: 3, field_after: 24, end_line: 21, body_line: 1 });
};
/** Applies edits the way the editor does: all of them against the original lines. */
function applied(edits: ReturnType<typeof removeControl>): string[] {
  const out: string[] = [];
  FILE.forEach((line, i) => {
    const removal = edits.find((e) => e.removeTo !== undefined && i >= e.line && i <= e.removeTo);
    const replace = edits.find((e) => !e.insert && e.removeTo === undefined && e.line === i);
    if (!removal) out.push(replace ? replace.text : line);
    else if (removal.text && i === removal.line) out.push(...removal.text.split("\n"));
    for (const e of edits) if (e.insert && e.line === i) out.push(...e.text.split("\n"));
  });
  return out;
}

describe("adding and deleting controls", () => {
  it("names a new control after its kind", () => {
    expect(newName(parsed(), "Button")).toBe("button2");
    expect(newName(parsed(), "CheckBox")).toBe("checkBox1");
  });
  it("adds a control to the form: created, described, added first, declared", () => {
    const { name, edits } = addControl(parsed(), "Button", "", 30, 40, lineAt);
    const out = applied(edits);
    expect(name).toBe("button2");
    expect(out[4]).toBe("    button2 = new Button();");
    const heading = out.indexOf("    // button2");
    expect(heading).toBeLessThan(out.indexOf("    // Form1"));
    expect(heading).toBeGreaterThan(out.indexOf("    button1.Click += button1_Click;"));
    expect(out).toContain("    button2.Location = new Point(30, 40);");
    expect(out).toContain("    button2.TabIndex = 5;");
    expect(out).toContain('    button2.Text = "button2";');
    expect(out.indexOf("    Controls.Add(button2);")).toBe(out.indexOf("    Controls.Add(panel1);") - 1);
    expect(out[out.length - 1]).toBe("private Button button2;");
  });
  it("adds a control of a library with its own namespace, size and no foreign properties", () => {
    const { name, edits } = addControl(parsed(), "Guna2Button", "", 10, 20, lineAt);
    const out = applied(edits);
    expect(name).toBe("guna2Button1");
    expect(out).toContain("    guna2Button1 = new Guna.UI2.WinForms.Guna2Button();");
    expect(out).toContain("    guna2Button1.Size = new Size(180, 45);");
    expect(out).toContain('    guna2Button1.Text = "guna2Button1";');
    expect(out.some((line) => line.includes("UseVisualStyleBackColor") && line.includes("guna2"))).toBe(false);
    expect(out).toContain("private Guna.UI2.WinForms.Guna2Button guna2Button1;");
    const round = applied(addControl(parsed(), "Guna2Elipse", "", 0, 0, lineAt).edits);
    expect(round).toContain("    guna2Elipse1 = new Guna.UI2.WinForms.Guna2Elipse(components);");
  });
  it("adds a control into a container, in the old style when the file uses it", () => {
    const { edits } = addControl({ ...parsed(), uses_this: true, qualified: true }, "Label", "panel1", 1, 2, lineAt);
    const out = applied(edits);
    expect(out).toContain("    this.label1 = new System.Windows.Forms.Label();");
    expect(out.indexOf("    this.panel1.Controls.Add(this.label1);")).toBe(out.indexOf("    panel1.Controls.Add(button1);") - 1);
    expect(out).toContain("    this.label1.Location = new System.Drawing.Point(1, 2);");
    expect(out).toContain("private System.Windows.Forms.Label label1;");
  });
  it("deletes a container with everything inside it", () => {
    const out = applied(removeControl(parsed(), "panel1", lineAt));
    expect(out).toEqual(["void InitializeComponent()", "{", "    // ", "    // Form1", "    // ", "    ClientSize = new Size(400, 300);", "}", ""]);
  });
  it("deletes one control and leaves the rest alone", () => {
    const out = applied(removeControl(parsed(), "button1", lineAt));
    expect(out.join("\n")).not.toContain("button1");
    expect(out).toContain('    panel1.Name = "panel1";');
    expect(out).toContain("    // panel1");
  });
  it("removes a property line", () => {
    const f = parsed();
    expect(removeProp(f, f.controls[1], "TabIndex")).toEqual({ line: 13, text: "", insert: false, removeTo: 13 });
    expect(removeProp(f, f.controls[1], "Text")).toBeNull();
  });
});

describe("components, menus and order", () => {
  it("creates a timer with components, and components itself when missing", () => {
    const out = applied(addControl(parsed(), "Timer", "", 0, 0, lineAt).edits);
    expect(out[2]).toBe("    components = new System.ComponentModel.Container();");
    expect(out).toContain("    timer1 = new System.Windows.Forms.Timer(components);");
    expect(out).toContain("private System.Windows.Forms.Timer timer1;");
    expect(out.join("\n")).not.toContain("Controls.Add(timer1)");
    expect(out.join("\n")).not.toContain("timer1.Location");
    const has = applied(addControl({ ...parsed(), has_components: true }, "OpenFileDialog", "", 0, 0, lineAt).edits);
    expect(has).toContain("    openFileDialog1 = new OpenFileDialog();");
    expect(has.join("\n")).not.toContain("Container()");
  });
  it("adds an entry to a menu and a sub-entry to an entry", () => {
    const f = parsed();
    f.controls[0].kind = "MenuStrip";
    const out = applied(addControl(f, "ToolStripMenuItem", "panel1", 0, 0, lineAt).edits);
    expect(out.indexOf("    panel1.Items.Add(toolStripMenuItem1);")).toBe(out.indexOf('    panel1.Name = "panel1";') + 1);
    expect(out).toContain('    toolStripMenuItem1.Text = "toolStripMenuItem1";');
    f.controls[0].kind = "ToolStripMenuItem";
    expect(applied(addControl(f, "ToolStripMenuItem", "panel1", 0, 0, lineAt).edits)).toContain("    panel1.DropDownItems.Add(toolStripMenuItem1);");
  });
  it("takes a deleted entry out of the owner's list and drops lines pointing at it", () => {
    const f = parsed();
    const [panel, button] = f.controls;
    panel.items = ["button1", "other"];
    panel.items_line = [9, 9];
    button.parent = null;
    button.lines = [[3, 3], [13, 13], [14, 14]];
    FILE[9] = "    panel1.Items.AddRange(new ToolStripItem[] { button1, other });";
    f.props.push({ name: "AcceptButton", value: "button1", line: 18, end: 18 });
    const out = applied(removeControl(f, "button1", lineAt));
    FILE[9] = '    panel1.Name = "panel1";';
    expect(out).toContain("    panel1.Items.AddRange(new ToolStripItem[] { other });");
    expect(out.join("\n")).not.toContain("ClientSize"); // line 18 stood in for `AcceptButton = button1`
  });
  it("lists what belongs in the tray", () => {
    const f = parsed();
    f.controls.push({ ...control("timer1", "Timer", {}, null) }, { ...control("item1", "ToolStripMenuItem", {}, null) });
    expect(trayOf(f).map((c) => c.name)).toEqual(["timer1"]);
  });
  it("moves a control to the front or to the back", () => {
    const f = parsed();
    const extra: Control = { ...control("label1", "Label", {}, "panel1"), z: 9 };
    f.controls.push(extra);
    expect(reorder(f, extra, true, lineAt)).toEqual([
      { line: 9, text: "", insert: false, removeTo: 9 },
      { line: 7, text: FILE[9], insert: true },
    ]);
    expect(reorder(f, f.controls[1], true, lineAt)).toEqual([]); // already in front
    expect(reorder(f, f.controls[1], false, lineAt)[1].line).toBe(9);
  });
  it("renames a control with its handlers, leaving look-alikes alone", () => {
    const code = 'button1.Name = "button1";\nbutton1.Click += button1_Click;\nbutton10.Text = "button1";\nmybutton1 = 2;';
    expect(renamed(code, "button1", "okButton")).toBe('okButton.Name = "okButton";\nokButton.Click += okButton_Click;\nbutton10.Text = "button1";\nmybutton1 = 2;');
  });
});

describe("events", () => {
  it("knows what a double click means for each kind", () => {
    expect(defaultEvent("Button")).toBe("Click");
    expect(defaultEvent("CheckBox")).toBe("CheckedChanged");
    expect(defaultEvent("")).toBe("Load");
  });
  it("hooks a handler after the control's last property", () => {
    const f = parsed();
    expect(addEvent(f, f.controls[0], "Paint", "panel1_Paint", lineAt)).toEqual({ line: 9, text: "    panel1.Paint += panel1_Paint;", insert: true });
    expect(addEvent({ ...f, uses_this: true }, null, "Load", "Form1_Load", lineAt).text).toBe("    this.Load += this.Form1_Load;");
  });
  it("puts a new handler at the end of the class, in both namespace styles", () => {
    const modern = "namespace Demo;\n\npublic partial class Form1 : Form\n{\n    public Form1()\n    {\n    }\n}\n";
    const m = handlerMethod(modern, "button1_Click", "EventArgs")!;
    expect(m.line).toBe(7);
    expect(m.text).toBe("\n    private void button1_Click(object sender, EventArgs e)\n    {\n        \n    }");
    const old = "namespace Demo\n{\n    public partial class Form1 : Form\n    {\n    }\n}\n";
    const o = handlerMethod(old, "x", "KeyEventArgs")!;
    expect(o.line).toBe(4);
    expect(o.text.split("\n")[0]).toBe("        private void x(object sender, KeyEventArgs e)");
    expect(handlerMethod("no class here", "x", "EventArgs")).toBeNull();
  });
  it("finds an existing handler", () => {
    expect(findHandler("class A\n{\n    private void button1_Click(object sender, EventArgs e)\n", "button1_Click")).toBe(2);
    expect(findHandler("button1_Click();", "button1_Click")).toBe(-1);
  });
});

describe("a new form", () => {
  it("finds the namespace in both styles", () => {
    expect(namespaceOf("using System;\n\nnamespace Demo.Forms;\n")).toBe("Demo.Forms");
    expect(namespaceOf("namespace Demo\n{\n}")).toBe("Demo");
    expect(namespaceOf("class A {}")).toBeNull();
  });
  it("writes a form the designer can read", () => {
    const { code, designer } = formTemplate("Demo", "LoginForm");
    expect(code).toContain("public partial class LoginForm : Form");
    expect(designer).toContain("partial class LoginForm");
    expect(designer).toContain('Text = "LoginForm";');
    expect(namespaceOf(designer)).toBe("Demo");
  });
});

import { alignOf, fixedHeight, ownRect as realRect } from "./designer-model";
describe("how Windows really sizes and aligns", () => {
  const control = (kind: string, props: Record<string, string>) =>
    ({ name: "x", kind, parent: "", props: Object.entries(props).map(([name, value]) => ({ name, value, line: 0, end: 0 })), items: [] }) as never;
  it("keeps one-line inputs at the height of their font", () => {
    expect(realRect(control("TextBox", { Size: "new Size(230, 37)" })).h).toBe(23);
    expect(realRect(control("TextBox", { Size: "new Size(230, 37)", Multiline: "true" })).h).toBe(37);
    expect(fixedHeight(control("ComboBox", { Font: 'new Font("Segoe UI", 12F)' }))).toBe(28);
    expect(fixedHeight(control("Button", {}))).toBeNull();
  });
  it("reads TextAlign", () => {
    expect(alignOf("ContentAlignment.MiddleCenter", "TopLeft")).toEqual({ h: "center", v: "middle" });
    expect(alignOf(undefined, "TopLeft")).toEqual({ h: "left", v: "top" });
    expect(alignOf("HorizontalAlignment.Right", "MiddleLeft")).toEqual({ h: "right", v: "top" });
  });
});

it("an ampersand marks the access key of a caption", async () => {
  const { mnemonic, lookOf } = await import("./designer-model");
  expect(mnemonic("&Heslá")).toEqual({ text: "Heslá", at: 0 });
  expect(mnemonic("Koniec (&esc)")).toEqual({ text: "Koniec (esc)", at: 8 });
  expect(mnemonic("A && B")).toEqual({ text: "A & B", at: -1 });
  expect(mnemonic("plain")).toEqual({ text: "plain", at: -1 });
  expect(lookOf("Guna2ControlBox")).toBe("ControlBox");
});

describe("several controls at once", () => {
  const a = { x: 10, y: 10, w: 100, h: 20 };
  const b = { x: 40, y: 50, w: 60, h: 30 };
  const c = { x: 200, y: 90, w: 40, h: 10 };
  it("lines the others up to the first one", () => {
    expect(arrange("left", [a, b])[1]).toEqual({ ...b, x: 10 });
    expect(arrange("right", [a, b])[1]).toEqual({ ...b, x: 50 });
    expect(arrange("center", [a, b])[1].x).toBe(30);
    expect(arrange("bottom", [a, b])[1].y).toBe(0);
    expect(arrange("size", [a, b])[1]).toEqual({ ...b, w: 100, h: 20 });
    expect(arrange("left", [a, b])[0]).toEqual(a);
  });
  it("gives equal gaps and keeps the outermost ones", () => {
    const out = arrange("across", [c, a, b]);
    expect(out[0]).toEqual(c);
    expect(out[1]).toEqual(a);
    expect(out[2].x).toBe(125); // 10..110, gap 15, 125..185, gap 15, 200
  });
  it("deletes several controls in one go", () => {
    const out = applied(removeControl(parsed(), ["button1", "panel1"], lineAt));
    expect(out).toEqual(["void InitializeComponent()", "{", "    // ", "    // Form1", "    // ", "    ClientSize = new Size(400, 300);", "}", ""]);
  });
});

describe("snap lines", () => {
  const box = { w: 400, h: 300 };
  const other = { x: 100, y: 100, w: 80, h: 24 };
  it("catches a neighbour's edge and shows the line", () => {
    const { rect, guides } = snap({ x: 103, y: 160, w: 50, h: 24 }, [other], box);
    expect(rect.x).toBe(100);
    expect(rect.y).toBe(160);
    expect(guides).toEqual([{ x1: 100, y1: 100, x2: 100, y2: 184 }]);
  });
  it("keeps the usual gap beside a neighbour and the margin from the edge", () => {
    expect(snap({ x: 184, y: 102, w: 50, h: 24 }, [other], box).rect).toEqual({ x: 186, y: 100, w: 50, h: 24 });
    expect(snap({ x: 14, y: 200, w: 50, h: 24 }, [other], box).rect.x).toBe(12);
    expect(snap({ x: 300, y: 266, w: 50, h: 24 }, [other], box).rect.y).toBe(264);
  });
  it("leaves alone what is far from every line", () => {
    const far = { x: 240, y: 200, w: 33, h: 24 };
    expect(snap(far, [other], box)).toEqual({ rect: far, guides: [] });
  });
  it("moves only the dragged edge when resizing", () => {
    const { rect } = snap({ x: 100, y: 160, w: 77, h: 24 }, [other], box, { r: true });
    expect(rect).toEqual({ x: 100, y: 160, w: 80, h: 24 });
    expect(snap({ x: 97, y: 160, w: 60, h: 24 }, [other], box, { l: true }).rect).toEqual({ x: 100, y: 160, w: 57, h: 24 });
  });
});

describe("copy and paste", () => {
  it("writes a copy of a container with what is inside, under new names", () => {
    const from = parsed();
    from.controls[0].props.push({ name: "Location", value: "new Point(10, 20)", line: 9, end: 9 });
    from.controls[1].props.push({ name: "Text", value: '"button1"', line: 13, end: 13 }, { name: "Tag", value: "panel1", line: 13, end: 13 });
    const { names, edits } = pasteControls(from, [snippet(from, from.controls[0])], "", 16, 16, lineAt);
    const out = applied(edits);
    expect(names).toEqual(["panel2"]);
    expect(out).toContain("    panel2 = new Panel();");
    expect(out).toContain("    button2 = new Button();");
    expect(out).toContain("    panel2.Controls.Add(button2);");
    expect(out).toContain('    panel2.Name = "panel2";');
    expect(out).toContain("    panel2.Location = new Point(26, 36);");
    expect(out).toContain("    button2.TabIndex = 5;");
    expect(out).toContain('    button2.Text = "button1";'); // the text stays, only the names move on
    expect(out).toContain("    button2.Tag = panel2;");
    expect(out.some((line) => line.includes("button2.Click"))).toBe(false);
    expect(out.indexOf("    Controls.Add(panel2);")).toBe(out.indexOf("    Controls.Add(panel1);") - 1);
    expect(out.slice(-2)).toEqual(["private Panel panel2;", "private Button button2;"]);
  });
  it("pastes into a container, in the old style when the file uses it", () => {
    const from = parsed();
    const out = applied(pasteControls({ ...from, uses_this: true, qualified: true }, [snippet(from, from.controls[1])], "panel1", 0, 0, lineAt).edits);
    expect(out).toContain("    this.button2 = new System.Windows.Forms.Button();");
    expect(out.indexOf("    this.panel1.Controls.Add(this.button2);")).toBe(out.indexOf("    panel1.Controls.Add(button1);") - 1);
  });
});
