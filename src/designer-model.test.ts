import { describe, expect, it } from "vitest";
import { type Control, type Form, childrenOf, csString, cssColor, dockOf, formSize, layout, numbers, ownRect, pointExpr, setProp, stringValue } from "./designer-model";

const control = (name: string, kind: string, props: Record<string, string> = {}, parent: string | null = ""): Control => ({
  name,
  kind,
  parent,
  items: [],
  last_line: 9,
  props: Object.entries(props).map(([key, value], i) => ({ name: key, value, line: i, end: i })),
});
const form = (controls: Control[], extra: Partial<Form> = {}): Form => ({
  props: [{ name: "ClientSize", value: "new Size(400, 300)", line: 20, end: 20 }],
  controls,
  uses_this: false,
  qualified: false,
  last_line: 20,
  found: true,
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
