// Pure rules for the NuGet pop-up (nuget.ts): which versions are newer, whether a package
// is made for the project's .NET, and whether it asks for a newer version of something the
// project already has. No page and no network here, so all of it can be tested.

export type Dependency = { id: string; range: string };
export type Group = { framework: string; deps: Dependency[] };

/** A framework name taken apart: "net10.0-windows7.0", ".NETFramework4.6.2", "netstandard2.0"… */
export type Framework = { family: "net" | "netcoreapp" | "netstandard" | "netfx" | "other"; version: number[]; windows: boolean };

export function parseFramework(text: string): Framework {
  const name = text.trim().toLowerCase();
  const digits = (part: string) => part.split(".").filter(Boolean).map(Number);
  const long = /^\.net(framework|standard|coreapp)\s*,?\s*(?:version=)?v?([\d.]+)/.exec(name);
  if (long) return { family: long[1] === "framework" ? "netfx" : long[1] === "standard" ? "netstandard" : "netcoreapp", version: digits(long[2]), windows: long[1] === "framework" };
  const standard = /^netstandard([\d.]+)/.exec(name);
  if (standard) return { family: "netstandard", version: digits(standard[1]), windows: false };
  const core = /^netcoreapp([\d.]+)/.exec(name);
  if (core) return { family: "netcoreapp", version: digits(core[1]), windows: false };
  // "net8.0" (with a dot) is modern .NET; "net48" / "net472" (digits only) is .NET Framework.
  const modern = /^net(\d+\.\d+)(-windows)?/.exec(name);
  if (modern) return { family: "net", version: digits(modern[1]), windows: !!modern[2] };
  const old = /^net(\d{2,3})$/.exec(name);
  if (old) return { family: "netfx", version: [...old[1]].map(Number), windows: true };
  return { family: "other", version: [], windows: false };
}

const atMost = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return true;
};

/** Can a project made for `project` use what a package offers for `offered`? */
export function fits(project: Framework, offered: Framework): boolean {
  if (offered.family === "other" || project.family === "other") return false;
  if (project.family === "net") {
    if (offered.family === "net") return atMost(offered.version, project.version) && (!offered.windows || project.windows);
    return offered.family === "netcoreapp" || offered.family === "netstandard";
  }
  if (project.family === "netcoreapp") {
    if (offered.family === "netcoreapp") return atMost(offered.version, project.version);
    return offered.family === "netstandard" && atMost(offered.version, atMost([3, 0], project.version) ? [2, 1] : [2, 0]);
  }
  if (project.family === "netfx") {
    if (offered.family === "netfx") return atMost(offered.version, project.version);
    // .NET Framework 4.6.1 and newer can use .NET Standard up to 2.0.
    return offered.family === "netstandard" && atMost(offered.version, [2, 0]) && atMost([4, 6, 1], project.version);
  }
  return false;
}

export type Verdict = {
  /** ok = made for this .NET; fallback = only for .NET Framework (it installs with a warning and may fail when run); no = not for this project; unknown = the package does not say. */
  kind: "ok" | "fallback" | "no" | "unknown";
  /** The package's framework that would be used. */
  via: string;
  /** What the package needs for that framework. */
  deps: Dependency[];
};

const RANK = { net: 3, netcoreapp: 2, netstandard: 1, netfx: 0, other: -1 };

/** Whether a package (its dependency groups from the .nuspec) is made for the project's framework. */
export function compatibility(projectFramework: string, groups: Group[]): Verdict {
  const project = parseFramework(projectFramework);
  if (!groups.length || project.family === "other") return { kind: "unknown", via: "", deps: [] };
  const usable = groups
    .map((group) => ({ group, framework: parseFramework(group.framework) }))
    .filter(({ framework }) => fits(project, framework))
    // The nearest wins: the same family before an older one, then the highest version.
    .sort((a, b) => RANK[b.framework.family] - RANK[a.framework.family] || (atMost(a.framework.version, b.framework.version) ? 1 : -1));
  if (usable.length) return { kind: "ok", via: usable[0].group.framework, deps: usable[0].group.deps };
  const old = groups.find((group) => parseFramework(group.framework).family === "netfx");
  if (old && project.family !== "netfx") return { kind: "fallback", via: old.framework, deps: old.deps };
  return { kind: "no", via: "", deps: [] };
}

/** Reads what a package's .nuspec says about frameworks and dependencies. */
export function parseNuspec(xml: string): Group[] {
  const section = /<dependencies>([\s\S]*?)<\/dependencies>/.exec(xml)?.[1];
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(tag)?.[1] ?? "";
  const depsOf = (text: string) => [...text.matchAll(/<dependency\s([^>]*?)\/?>/g)].map((found) => ({ id: attr(found[1], "id"), range: attr(found[1], "version") }));
  const groups: Group[] = [];
  for (const found of (section ?? "").matchAll(/<group\b([^>]*?)(\/>|>([\s\S]*?)<\/group>)/g)) {
    groups.push({ framework: attr(found[1], "targetFramework"), deps: depsOf(found[3] ?? "") });
  }
  // Packages that hold files but depend on nothing say their frameworks elsewhere.
  if (!groups.length) {
    for (const found of xml.matchAll(/<(?:frameworkReference|frameworkAssembly)s?\b[^>]*targetFramework\s*=\s*"([^"]+)"/g)) {
      for (const framework of found[1].split(",")) if (!groups.some((g) => g.framework === framework.trim())) groups.push({ framework: framework.trim(), deps: [] });
    }
  }
  return groups.filter((group) => group.framework);
}

/** The lowest version a range allows: "8.0.3" → 8.0.3, "[1.0, 2.0)" → 1.0, "(, 2.0]" → "". */
export const minVersion = (range: string) => (/^[[(]\s*([^,\])\s]*)/.exec(range.trim())?.[1] ?? range.trim());

/** Compares two versions: negative when `a` is older. A pre-release is older than its release. */
export function compareVersions(a: string, b: string): number {
  const [mainA, preA = ""] = a.split("+")[0].split(/-(.*)/);
  const [mainB, preB = ""] = b.split("+")[0].split(/-(.*)/);
  const [numsA, numsB] = [mainA.split(".").map(Number), mainB.split(".").map(Number)];
  for (let i = 0; i < Math.max(numsA.length, numsB.length); i++) {
    const diff = (numsA[i] || 0) - (numsB[i] || 0);
    if (diff) return diff;
  }
  if (!preA || !preB) return preA ? -1 : preB ? 1 : 0;
  return preA.localeCompare(preB, undefined, { numeric: true });
}

/** The versions to offer, newest first: releases only, plus the pre-release in use (if it is one). */
export function offered(versions: string[], current = ""): string[] {
  return versions.filter((version) => !version.includes("-") || version === current).sort((a, b) => compareVersions(b, a));
}

/**
 * What a package needs that the project has in an older version, asked for by the project
 * itself. NuGet refuses such an install ("package downgrade"), so it is better known up front.
 */
export function conflicts(deps: Dependency[], mine: { id: string; version: string }[]): { id: string; needs: string; has: string }[] {
  const out = [];
  for (const dep of deps) {
    const needs = minVersion(dep.range);
    const have = mine.find((pack) => pack.id.toLowerCase() === dep.id.toLowerCase());
    if (needs && have?.version && compareVersions(have.version, needs) < 0) out.push({ id: dep.id, needs, has: have.version });
  }
  return out;
}
