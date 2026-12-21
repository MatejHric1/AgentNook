// Pure rules behind the project pages (project-view.ts): reading and changing the properties
// of a .csproj, and the application settings (Settings.settings + the C# class made from it).
// No page and no Tauri here, so all of it can be tested.

const unescapeXml = (text: string) =>
  text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (text: string) => escapeXml(text).replace(/"/g, "&quot;");
const eolOf = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");

/** The first <PropertyGroup> without a condition: where a project keeps what holds always. */
function mainGroup(xml: string): { start: number; end: number } | null {
  const groups = /<PropertyGroup(\s[^>]*)?>([\s\S]*?)<\/PropertyGroup>/g;
  for (let found = groups.exec(xml); found; found = groups.exec(xml)) {
    if (/Condition\s*=/.test(found[1] ?? "")) continue;
    return { start: found.index, end: found.index + found[0].length };
  }
  return null;
}

/** The value of a property of the project (`<Nullable>enable</Nullable>`), "" when it is not written. */
export function projectProp(xml: string, name: string): string {
  const group = mainGroup(xml);
  if (!group) return "";
  const found = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml.slice(group.start, group.end));
  return found ? unescapeXml(found[1].trim()) : "";
}

/** The project's text with the property set; an empty value takes its line away. */
export function setProjectProp(xml: string, name: string, value: string): string {
  const eol = eolOf(xml);
  const group = mainGroup(xml);
  if (!group) {
    if (!value) return xml;
    // No group to put it in: a new one right under <Project …>.
    const head = /<Project[^>]*>/.exec(xml);
    if (!head) return xml;
    const at = head.index + head[0].length;
    return `${xml.slice(0, at)}${eol}${eol}  <PropertyGroup>${eol}    <${name}>${escapeXml(value)}</${name}>${eol}  </PropertyGroup>${xml.slice(at)}`;
  }
  const inside = xml.slice(group.start, group.end);
  const line = new RegExp(`(^|\\n)([ \\t]*)<${name}>[\\s\\S]*?</${name}>[ \\t]*(?=\\r?\\n|$)`).exec(inside);
  let next: string;
  if (line) {
    const from = line.index + line[1].length;
    const to = line.index + line[0].length;
    // Removing takes the line break too, so no empty line is left behind.
    next = value ? `${inside.slice(0, from)}${line[2]}<${name}>${escapeXml(value)}</${name}>${inside.slice(to)}` : inside.slice(0, from) + inside.slice(to).replace(/^\r?\n/, "");
  } else if (new RegExp(`<${name}>[\\s\\S]*?</${name}>`).test(inside)) {
    // Written on a line shared with something else: only the value is touched.
    next = inside.replace(new RegExp(`<${name}>[\\s\\S]*?</${name}>`), value ? `<${name}>${escapeXml(value)}</${name}>` : "");
  } else {
    if (!value) return xml;
    // New: before the closing tag, indented like its neighbours.
    const close = inside.lastIndexOf("</PropertyGroup>");
    const before = inside.slice(0, close);
    const indent = /\n([ \t]*)<\w[^\n]*\n[ \t]*$/.exec(before)?.[1] ?? "    ";
    const closing = /\r?\n([ \t]*)$/.exec(before);
    next = closing
      ? `${before.slice(0, closing.index)}${eol}${indent}<${name}>${escapeXml(value)}</${name}>${eol}${closing[1]}${inside.slice(close)}`
      : `${before}${eol}${indent}<${name}>${escapeXml(value)}</${name}>${eol}  ${inside.slice(close)}`;
  }
  return xml.slice(0, group.start) + next + xml.slice(group.end);
}

/**
 * What Visual Studio adds to a project when it gets application settings, so it keeps the
 * class in step with the settings file. Put in once; a project that has it is left alone.
 */
export function withSettingsItems(xml: string): string {
  if (/Settings\.settings/i.test(xml)) return xml;
  const eol = eolOf(xml);
  const close = xml.lastIndexOf("</Project>");
  if (close < 0) return xml;
  const items = [
    "  <ItemGroup>",
    '    <Compile Update="Properties\\Settings.Designer.cs">',
    "      <DesignTimeSharedInput>True</DesignTimeSharedInput>",
    "      <AutoGen>True</AutoGen>",
    "      <DependentUpon>Settings.settings</DependentUpon>",
    "    </Compile>",
    "  </ItemGroup>",
    "",
    "  <ItemGroup>",
    '    <None Update="Properties\\Settings.settings">',
    "      <Generator>SettingsSingleFileGenerator</Generator>",
    "      <LastGenOutput>Settings.Designer.cs</LastGenOutput>",
    "    </None>",
    "  </ItemGroup>",
    "",
  ].join(eol);
  const before = xml.slice(0, close).replace(/[ \t]*$/, "");
  return `${before}${before.endsWith(`${eol}${eol}`) ? "" : eol}${items}${eol}${xml.slice(close)}`;
}

/** A name C# accepts for a namespace, made from the project's name ("My App" → "My_App"). */
export const safeNamespace = (name: string) => name.replace(/[^\p{L}\p{N}_.]/gu, "_").replace(/^(\d)/, "_$1") || "App";

// --- Application settings ---

export type Setting = { name: string; type: string; scope: "User" | "Application"; value: string };
export type SettingsFile = { namespace: string; className: string; items: Setting[] };

/** The types offered for a setting, with the name C# has for each. Others are kept as they are. */
// The same list, in the same order, as Visual Studio's settings table.
export const SETTING_TYPES: [type: string, label: string][] = [
  ["System.Boolean", "bool"],
  ["System.Byte", "byte"],
  ["System.Decimal", "decimal"],
  ["System.Double", "double"],
  ["System.Single", "float"],
  ["System.Char", "char"],
  ["System.Int32", "int"],
  ["System.Int64", "long"],
  ["System.SByte", "sbyte"],
  ["System.Int16", "short"],
  ["System.String", "string"],
  ["System.Collections.Specialized.StringCollection", "System.Collections.Specialized.StringCollection"],
  ["System.DateTime", "System.DateTime"],
  ["System.Drawing.Color", "System.Drawing.Color"],
  ["System.Drawing.Font", "System.Drawing.Font"],
  ["System.Drawing.Point", "System.Drawing.Point"],
  ["System.Drawing.Size", "System.Drawing.Size"],
  ["System.Guid", "System.Guid"],
  ["System.TimeSpan", "System.TimeSpan"],
  ["System.UInt32", "uint"],
  ["System.UInt64", "ulong"],
  ["System.UInt16", "ushort"],
];

// --- Target framework: "net10.0-windows7.0" = the version of .NET + the system it is for ---

/** The versions of .NET offered, newest first: [what is written, what is shown]. */
export const FRAMEWORKS: [value: string, label: string][] = [
  ["net11.0", ".NET 11.0"],
  ["net10.0", ".NET 10.0"],
  ["net9.0", ".NET 9.0"],
  ["net8.0", ".NET 8.0"],
  ["net7.0", ".NET 7.0"],
  ["net6.0", ".NET 6.0"],
  ["net5.0", ".NET 5.0"],
  ["netcoreapp3.1", ".NET Core 3.1"],
  ["netcoreapp3.0", ".NET Core 3.0"],
  ["net48", ".NET Framework 4.8"],
  ["net472", ".NET Framework 4.7.2"],
];

/** Splits a target framework into the version of .NET and the system part ("-windows7.0" or ""). */
export function splitFramework(value: string): { base: string; os: string } {
  const dash = value.indexOf("-");
  return dash < 0 ? { base: value, os: "" } : { base: value.slice(0, dash), os: value.slice(dash) };
}

/** Only .NET 5 and newer name the system in the target framework; older ones are for Windows as they are. */
export const namesSystem = (base: string) => /^net\d+\.\d/.test(base);

/** The target framework after another version of .NET is picked: the system part stays where it can. */
export const withFramework = (value: string, base: string) => base + (namesSystem(base) ? splitFramework(value).os : "");

/** The target framework for Windows (`true`) or for any system. A version of Windows already written is kept. */
export function withWindows(value: string, windows: boolean): string {
  const { base, os } = splitFramework(value);
  if (!base || !namesSystem(base)) return value;
  return windows ? base + (os.startsWith("-windows") ? os : "-windows") : base;
}

const attr = (tag: string, name: string) => unescapeXml(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(tag)?.[1] ?? "");

/** Reads a Settings.settings file. */
export function readSettings(xml: string): SettingsFile {
  const head = /<SettingsFile[^>]*>/.exec(xml)?.[0] ?? "";
  const items: Setting[] = [];
  const each = /<Setting\s([^>]*?)(\/>|>([\s\S]*?)<\/Setting>)/g;
  for (let found = each.exec(xml); found; found = each.exec(xml)) {
    const value = /<Value[^>]*>([\s\S]*?)<\/Value>/.exec(found[3] ?? "")?.[1] ?? "";
    items.push({
      name: attr(found[1], "Name"),
      type: attr(found[1], "Type") || "System.String",
      scope: attr(found[1], "Scope") === "Application" ? "Application" : "User",
      value: unescapeXml(value),
    });
  }
  return { namespace: attr(head, "GeneratedClassNamespace"), className: attr(head, "GeneratedClassName") || "Settings", items };
}

/** Writes a Settings.settings file the way Visual Studio does. */
export function writeSettings(file: SettingsFile): string {
  const lines = [
    "<?xml version='1.0' encoding='utf-8'?>",
    `<SettingsFile xmlns="http://schemas.microsoft.com/VisualStudio/2004/01/settings" CurrentProfile="(Default)" GeneratedClassNamespace="${escapeAttr(file.namespace)}" GeneratedClassName="${escapeAttr(file.className)}">`,
    "  <Profiles />",
  ];
  if (!file.items.length) lines.push("  <Settings />");
  else {
    lines.push("  <Settings>");
    for (const item of file.items) {
      lines.push(`    <Setting Name="${escapeAttr(item.name)}" Type="${escapeAttr(item.type)}" Scope="${item.scope}">`);
      lines.push(`      <Value Profile="(Default)">${escapeXml(item.value)}</Value>`);
      lines.push("    </Setting>");
    }
    lines.push("  </Settings>");
  }
  lines.push("</SettingsFile>", "");
  return lines.join("\r\n");
}

/** Why a setting's name cannot be used, or "" when it can. `others` are the names already taken. */
export function settingNameProblem(name: string, others: string[]): string {
  if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name)) return "A setting's name starts with a letter and has only letters, digits and _.";
  if (others.some((other) => other.toLowerCase() === name.toLowerCase())) return "A setting with this name already exists.";
  return "";
}

const csharpType = (type: string) => SETTING_TYPES.find(([known]) => known === type)?.[1] ?? type;
const csharpString = (text: string) => text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n");

/**
 * The C# class of the settings (Settings.Designer.cs) – the same code Visual Studio's
 * generator writes, so `Properties.Settings.Default.Name` works in the program.
 */
export function settingsCode(file: SettingsFile): string {
  const cls = file.className;
  const out = [
    "//------------------------------------------------------------------------------",
    "// <auto-generated>",
    "//     This code was generated by a tool.",
    "//",
    "//     Changes to this file may cause incorrect behavior and will be lost if",
    "//     the code is regenerated.",
    "// </auto-generated>",
    "//------------------------------------------------------------------------------",
    "",
    `namespace ${file.namespace} {`,
    "    ",
    "    ",
    "    [global::System.Runtime.CompilerServices.CompilerGeneratedAttribute()]",
    '    [global::System.CodeDom.Compiler.GeneratedCodeAttribute("Microsoft.VisualStudio.Editors.SettingsDesigner.SettingsSingleFileGenerator", "17.0.0.0")]',
    `    internal sealed partial class ${cls} : global::System.Configuration.ApplicationSettingsBase {`,
    "        ",
    `        private static ${cls} defaultInstance = ((${cls})(global::System.Configuration.ApplicationSettingsBase.Synchronized(new ${cls}())));`,
    "        ",
    `        public static ${cls} Default {`,
    "            get {",
    "                return defaultInstance;",
    "            }",
    "        }",
  ];
  for (const item of file.items) {
    const short = csharpType(item.type);
    // The short names (string, int) stand alone; a full type is written from the global namespace.
    const type = short.includes(".") ? `global::${short}` : short;
    out.push(
      "        ",
      `        [global::System.Configuration.${item.scope === "User" ? "UserScopedSettingAttribute" : "ApplicationScopedSettingAttribute"}()]`,
      "        [global::System.Diagnostics.DebuggerNonUserCodeAttribute()]",
      `        [global::System.Configuration.DefaultSettingValueAttribute("${csharpString(item.value)}")]`,
      `        public ${type} ${item.name} {`,
      "            get {",
      `                return ((${type})(this["${item.name}"]));`,
      "            }",
    );
    // A setting of the application is the same for everyone and the program only reads it.
    if (item.scope === "User") out.push("            set {", `                this["${item.name}"] = value;`, "            }");
    out.push("        }");
  }
  out.push("    }", "}", "");
  return out.join("\r\n");
}
