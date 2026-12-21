import { expect, test } from "vitest";
import { projectProp, readSettings, setProjectProp, settingNameProblem, settingsCode, withSettingsItems, writeSettings } from "./project-model";

const csproj = [
  '<Project Sdk="Microsoft.NET.Sdk">',
  "",
  "  <PropertyGroup Condition=\"'$(Configuration)'=='Release'\">",
  "    <Nullable>disable</Nullable>",
  "  </PropertyGroup>",
  "",
  "  <PropertyGroup>",
  "    <OutputType>WinExe</OutputType>",
  "    <Nullable>enable</Nullable>",
  "  </PropertyGroup>",
  "",
  "</Project>",
  "",
].join("\r\n");

test("a project's properties are read from the group that always holds", () => {
  expect(projectProp(csproj, "OutputType")).toBe("WinExe");
  expect(projectProp(csproj, "Nullable")).toBe("enable");
  expect(projectProp(csproj, "AssemblyName")).toBe("");
});

test("a property is changed, added and removed without disturbing the rest", () => {
  expect(setProjectProp(csproj, "OutputType", "Exe")).toBe(csproj.replace("WinExe", "Exe"));
  const added = setProjectProp(csproj, "AssemblyName", "A&B");
  expect(added).toBe(csproj.replace("    <Nullable>enable</Nullable>\r\n", "    <Nullable>enable</Nullable>\r\n    <AssemblyName>A&amp;B</AssemblyName>\r\n"));
  expect(projectProp(added, "AssemblyName")).toBe("A&B");
  expect(setProjectProp(added, "AssemblyName", "")).toBe(csproj);
  expect(setProjectProp(csproj, "AssemblyName", "")).toBe(csproj);
  expect(setProjectProp('<Project Sdk="x">\n</Project>\n', "Nullable", "enable")).toContain("<PropertyGroup>\n    <Nullable>enable</Nullable>\n  </PropertyGroup>");
});

test("the settings items go into a project once", () => {
  const once = withSettingsItems(csproj);
  expect(once).toContain('<None Update="Properties\\Settings.settings">');
  expect(once.endsWith("  </ItemGroup>\r\n\r\n</Project>\r\n")).toBe(true);
  expect(withSettingsItems(once)).toBe(once);
});

test("settings survive being written and read again", () => {
  const file = {
    namespace: "Demo.Properties",
    className: "Settings",
    items: [
      { name: "Server", type: "System.String", scope: "User" as const, value: 'a<b "c"' },
      { name: "Limit", type: "System.Int32", scope: "Application" as const, value: "5" },
    ],
  };
  expect(readSettings(writeSettings(file))).toEqual(file);
  expect(writeSettings({ ...file, items: [] })).toContain("<Settings />");
  expect(readSettings(writeSettings({ ...file, items: [] })).items).toEqual([]);
});

test("the settings class has a setter only for the user's settings", () => {
  const code = settingsCode({
    namespace: "Demo.Properties",
    className: "Settings",
    items: [
      { name: "Server", type: "System.String", scope: "User", value: 'say "hi"\\' },
      { name: "Back", type: "System.Drawing.Color", scope: "Application", value: "Red" },
    ],
  });
  expect(code).toContain("namespace Demo.Properties {");
  expect(code).toContain('DefaultSettingValueAttribute("say \\"hi\\"\\\\")');
  expect(code).toContain('public string Server {');
  expect(code).toContain('this["Server"] = value;');
  expect(code).toContain('return ((global::System.Drawing.Color)(this["Back"]));');
  expect(code).not.toContain('this["Back"] = value;');
});

test("a setting's name must be a C# name and not taken", () => {
  expect(settingNameProblem("Server", [])).toBe("");
  expect(settingNameProblem("1x", [])).not.toBe("");
  expect(settingNameProblem("my name", [])).not.toBe("");
  expect(settingNameProblem("server", ["Server"])).not.toBe("");
});

test("the target framework keeps its system when the version changes", async () => {
  const { splitFramework, withFramework, withWindows } = await import("./project-model");
  expect(splitFramework("net10.0-windows7.0")).toEqual({ base: "net10.0", os: "-windows7.0" });
  expect(withFramework("net10.0-windows", "net8.0")).toBe("net8.0-windows");
  expect(withFramework("net10.0-windows", "net48")).toBe("net48");
  expect(withWindows("net10.0", true)).toBe("net10.0-windows");
  expect(withWindows("net10.0-windows10.0.19041.0", true)).toBe("net10.0-windows10.0.19041.0");
  expect(withWindows("net10.0-windows7.0", false)).toBe("net10.0");
  expect(withWindows("net48", true)).toBe("net48");
});
