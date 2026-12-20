import { describe, expect, it } from "vitest";
import { codeWords, declaredOn, declares, definitions, docAbove, signature } from "./csharp-model";

describe("codeWords", () => {
  it("finds whole words in code only", () => {
    expect(codeWords("name = nameBox.Text; // name", "name")).toEqual([0]);
    expect(codeWords('label.Text = "name";', "name")).toEqual([]);
    expect(codeWords('x = $"Hi, {name}!" + name;', "name")).toEqual([11, 21]);
    expect(codeWords("var c = '\"'; name++;", "name")).toEqual([13]);
  });
});

describe("declares", () => {
  const at = (line: string, name: string) => declares(line, line.indexOf(name), name);
  it("knows declarations", () => {
    expect(at("    private void InitializeComponent()", "InitializeComponent")).toBe("method");
    expect(at("    private void greetButton_Click(object? sender, EventArgs e)", "greetButton_Click")).toBe("method");
    expect(at("public partial class Form1 : Form", "Form1")).toBe("type");
    expect(at("    private System.Windows.Forms.TextBox nameBox;", "nameBox")).toBe("field");
    expect(at("    private int _clicks;", "_clicks")).toBe("field");
    expect(at("    private readonly List<string> names = new();", "names")).toBe("field");
    expect(at("        var name = nameBox.Text.Trim();", "name")).toBe("local");
    expect(at("    private void Click(object? sender, EventArgs e)", "sender")).toBe("local");
    expect(at("        foreach (var item in list)", "item")).toBe("local");
  });
  it("is not fooled by uses", () => {
    expect(at("        InitializeComponent();", "InitializeComponent")).toBeNull();
    expect(at("        return Compute(1);", "Compute")).toBeNull();
    expect(at("        var form = new Form1();", "Form1")).toBeNull();
    expect(at("        _clicks++;", "_clicks")).toBeNull();
    expect(at("        this.nameBox = new TextBox();", "nameBox")).toBeNull();
    expect(at("        Save(name, other);", "other")).toBeNull();
    expect(at("    public Form1()", "Form1")).toBeNull(); // a constructor: the class is the definition
  });
});

describe("declaredOn", () => {
  it("names the method or type of a line", () => {
    expect(declaredOn("    private void Save(string name)")).toMatchObject({ name: "Save", kind: "method" });
    expect(declaredOn("public partial class Form1 : Form")).toMatchObject({ name: "Form1", kind: "type" });
    expect(declaredOn("        Save(name);")).toBeNull();
    expect(declaredOn("    private int count;")).toBeNull();
  });
});

describe("definitions", () => {
  const hits = [
    { path: "Form1.cs", line: 8, column: 8, text: "        InitializeComponent();" },
    { path: "Form1.Designer.cs", line: 20, column: 17, text: "    private void InitializeComponent()" },
  ];
  it("leads from a call to the declaration in another file", () => {
    expect(definitions(hits, "InitializeComponent", "Form1.cs", 8)).toMatchObject([{ path: "Form1.Designer.cs", line: 20 }]);
  });
  it("prefers the closest local variable above the cursor", () => {
    const locals = [
      { path: "A.cs", line: 3, column: 12, text: "        var name = 1;" },
      { path: "A.cs", line: 9, column: 12, text: "        var name = 2;" },
      { path: "B.cs", line: 1, column: 19, text: "    private string name;" },
    ];
    expect(definitions(locals, "name", "A.cs", 10)).toMatchObject([{ line: 9 }]);
    expect(definitions(locals, "name", "C.cs", 10)).toMatchObject([{ path: "B.cs" }]);
  });
});

describe("docAbove and signature", () => {
  it("reads the summary comment", () => {
    const lines = ["/// <summary>", "///  Required method for Designer support.", "/// </summary>", "private void InitializeComponent()"];
    expect(docAbove(lines, 3)).toBe("Required method for Designer support.");
    expect(docAbove(lines, 0)).toBe("");
  });
  it("tidies a declaration", () => {
    expect(signature("    private void  Save(string name) {")).toBe("private void Save(string name)");
    expect(signature("  private int count;")).toBe("private int count");
  });
});
