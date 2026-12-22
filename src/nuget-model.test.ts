import { expect, test } from "vitest";
import { compareVersions, compatibility, conflicts, minVersion, offered, parseFramework, parseNuspec } from "./nuget-model";

test("framework names are understood in all their spellings", () => {
  expect(parseFramework("net10.0-windows7.0")).toEqual({ family: "net", version: [10, 0], windows: true });
  expect(parseFramework("net8.0")).toEqual({ family: "net", version: [8, 0], windows: false });
  expect(parseFramework(".NETFramework4.6.2")).toEqual({ family: "netfx", version: [4, 6, 2], windows: true });
  expect(parseFramework("net48")).toEqual({ family: "netfx", version: [4, 8], windows: true });
  expect(parseFramework(".NETStandard2.0").family).toBe("netstandard");
  expect(parseFramework(".NETCoreApp3.1")).toEqual({ family: "netcoreapp", version: [3, 1], windows: false });
});

const nuspec = `<package><metadata><dependencies>
  <group targetFramework="net8.0"><dependency id="A" version="8.0.3" /></group>
  <group targetFramework="net10.0"><dependency id="A" version="[9.0.0, )" /><dependency id="B" version="1.0.0" exclude="Build" /></group>
  <group targetFramework=".NETStandard2.0" />
</dependencies></metadata></package>`;

test("a package's frameworks and dependencies are read from its nuspec", () => {
  const groups = parseNuspec(nuspec);
  expect(groups.map((g) => g.framework)).toEqual(["net8.0", "net10.0", ".NETStandard2.0"]);
  expect(groups[1].deps).toEqual([{ id: "A", range: "[9.0.0, )" }, { id: "B", range: "1.0.0" }]);
  expect(parseNuspec("<package><metadata></metadata></package>")).toEqual([]);
});

test("the nearest framework of a package is the one used", () => {
  const groups = parseNuspec(nuspec);
  expect(compatibility("net10.0-windows", groups)).toMatchObject({ kind: "ok", via: "net10.0" });
  expect(compatibility("net9.0", groups)).toMatchObject({ kind: "ok", via: "net8.0" });
  expect(compatibility("net6.0", groups)).toMatchObject({ kind: "ok", via: ".NETStandard2.0" });
  expect(compatibility("net48", groups)).toMatchObject({ kind: "ok", via: ".NETStandard2.0" });
  expect(compatibility("net10.0", [{ framework: ".NETFramework4.6.2", deps: [] }]).kind).toBe("fallback");
  expect(compatibility("net48", [{ framework: "net8.0", deps: [] }]).kind).toBe("no");
  expect(compatibility("net8.0", [{ framework: "net8.0-windows7.0", deps: [] }]).kind).toBe("no");
  expect(compatibility("net8.0-windows", [{ framework: "net8.0-windows7.0", deps: [] }]).kind).toBe("ok");
  expect(compatibility("net8.0", []).kind).toBe("unknown");
});

test("versions are compared as numbers, a pre-release before its release", () => {
  expect(compareVersions("6.2.4", "6.5.1")).toBeLessThan(0);
  expect(compareVersions("10.0.16", "9.9.9")).toBeGreaterThan(0);
  expect(compareVersions("7.0.0-preview-3", "7.0.0")).toBeLessThan(0);
  expect(compareVersions("1.0", "1.0.0")).toBe(0);
  expect(offered(["1.0.0", "2.0.0-beta", "1.5.0", "2.0.0-rc"], "2.0.0-rc")).toEqual(["2.0.0-rc", "1.5.0", "1.0.0"]);
});

test("a dependency newer than what the project has is a conflict", () => {
  expect(minVersion("[9.0.0, )")).toBe("9.0.0");
  expect(minVersion("8.0.3")).toBe("8.0.3");
  expect(minVersion("(, 2.0]")).toBe("");
  const deps = [{ id: "System.Text.Json", range: "9.0.0" }, { id: "Other", range: "1.0.0" }];
  expect(conflicts(deps, [{ id: "system.text.json", version: "8.0.5" }, { id: "Other", version: "1.0.0" }])).toEqual([{ id: "System.Text.Json", needs: "9.0.0", has: "8.0.5" }]);
});
