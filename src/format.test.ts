import { afterEach, describe, expect, it, vi } from "vitest";

// Node exposes the system language as navigator.language; pin English so the expected texts
// do not depend on the machine running the tests. (Hoisted above the imports below.)
vi.hoisted(() => vi.stubGlobal("navigator", { language: "en" }));

import { canSleep, dropIndex, elapsed, fuzzyScore, matchesQuery, parseBuildLine, pendingPrefs, pinnedFirst, relativeTo, shortCount, pendingChanges, fileRef, resolveFile, mentionQuery, quoteCode, previewAddress, isWebPage, localUrl } from "./format";
import { buildTrouble, nestedFiles, filterCommands, fixRequest, folderName, mergeSettings, quotaSummary, timeAgo, uniqueMeters } from "./format";

describe("nestedFiles", () => {
  it("tucks a form's files under the form", () => {
    const nested = nestedFiles(["Form1.cs", "Form1.Designer.cs", "Form1.resx", "Form1.sk.resx", "Program.cs", "Other.resx", "appsettings.json", "appsettings.Development.json"]);
    expect(nested.get("Form1.Designer.cs")).toBe("Form1.cs");
    expect(nested.get("Form1.resx")).toBe("Form1.cs");
    expect(nested.get("Form1.sk.resx")).toBe("Form1.cs");
    expect(nested.get("appsettings.Development.json")).toBe("appsettings.json");
    expect(nested.has("Other.resx")).toBe(false);
    expect(nested.has("Program.cs")).toBe(false);
  });
});

describe("folderName", () => {
  it("handles Windows and forward slashes, and a trailing slash", () => {
    expect(folderName("C:\\Projekty\\Kartoteka")).toBe("Kartoteka");
    expect(folderName("C:/Projekty/eshop/")).toBe("eshop");
  });
});

describe("timeAgo", () => {
  afterEach(() => vi.useRealTimers());

  it("says how long ago it was", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-19T12:00:00Z"));
    expect(timeAgo(null)).toBe("");
    expect(timeAgo("2026-12-19T11:59:50Z")).toBe("just now");
    expect(timeAgo("2026-12-19T11:55:00Z")).toBe("5 min ago");
    expect(timeAgo("2026-12-19T09:00:00Z")).toBe("3 h ago");
    expect(timeAgo("2026-12-18T10:00:00Z")).toBe("yesterday");
  });
});

describe("filterCommands", () => {
  const local = [{ name: "usage" }, { name: "model" }, { name: "new" }];
  const agent = [{ name: "compact" }, { name: "model" }, { name: "code-review" }];
  const names = (typed: string) => filterCommands(typed, local, agent).map((c) => c.name);

  it("offers nothing without a slash or with a space", () => {
    expect(names("hello")).toEqual([]);
    expect(names("/model sonnet")).toEqual([]);
  });

  it("a lone slash offers everything, own commands first and without duplicates", () => {
    expect(names("/")).toEqual(["usage", "model", "new", "compact", "code-review"]);
  });

  it("what starts with the text comes before what merely contains it", () => {
    expect(names("/co")).toEqual(["compact", "code-review"]);
    expect(names("/e")).toEqual(["usage", "model", "new", "code-review"]);
  });

  it("ignores case", () => {
    expect(names("/USA")).toEqual(["usage"]);
  });
});

describe("subscription limits", () => {
  const pools = [
    { poolId: "plan", meters: [
      { meterId: "five_hour", label: "5-hour limit", usedPercent: 41.6 },
      { meterId: "seven_day", label: "Weekly limit", usedPercent: 9.2 },
      { meterId: "no_data", label: "Something" },
    ] },
    { poolId: "seven_day_fable", meters: [{ meterId: "seven_day", label: "Weekly limit", usedPercent: 19 }] },
  ];

  it("the short text uses only the plan and known limits", () => {
    expect(quotaSummary(pools)).toBe("5-hour limit 42% · weekly limit 9% · seven_day_fable 19%");
    expect(quotaSummary([])).toBe("");
  });

  it("a limit of one model is kept beside the plan's, under its pool's name", () => {
    const both = [
      { poolId: "plan", label: "Plan usage", meters: [{ meterId: "seven_day", label: "Weekly limit", usedPercent: 28.5 }] },
      { poolId: "seven_day_fable", label: "Fable weekly", meters: [{ meterId: "seven_day", label: "Weekly limit", usedPercent: 56.8 }] },
      { poolId: "extra_usage", label: "Extra usage", meters: [] },
    ];
    expect(uniqueMeters(both).map((m) => `${m.pool ?? "plan"}:${m.usedPercent}`)).toEqual(["plan:28.5", "Fable weekly:56.8"]);
    expect(quotaSummary(both)).toBe("weekly limit 29% · Fable 57%");
  });

  it("the same limit from two pools is kept once and one without data is dropped", () => {
    const twice = [...pools, { poolId: "copy", meters: [{ meterId: "five_hour", label: "5-hour limit", usedPercent: 41.6 }] }];
    expect(uniqueMeters(twice).map((m) => `${m.meterId}:${m.usedPercent}`)).toEqual(["five_hour:41.6", "seven_day:9.2", "seven_day:19"]);
  });
});

describe("problems for the agent", () => {
  it("one problem is a sentence, several are a list that is cut when long", () => {
    const one = { path: "src/a.ts", line: 3, message: "Type 'string' is not\n  assignable", code: "2322", kind: "error" as const };
    expect(fixRequest([one])).toBe("Fix this error and tell me in a sentence what was wrong:\nsrc/a.ts:3 – error 2322: Type 'string' is not assignable");
    const many = fixRequest([one, { ...one, line: 9, kind: "warning", code: undefined }, one], 2);
    expect(many.split("\n")).toEqual(["Fix these problems and tell me briefly what was wrong:", "- src/a.ts:3 – error 2322: Type 'string' is not assignable", "- src/a.ts:9 – warning: Type 'string' is not assignable", "(and 1 more)"]);
  });

  it("a line of build output becomes a problem with a path inside the project", () => {
    const found = buildTrouble("C:\\app", "C:\\app\\Form1.cs(14,5): error CS1002: ; expected [C:\\app\\App.csproj]");
    expect(found).toEqual({ path: "Form1.cs", line: 14, column: 5, kind: "error", code: "CS1002", message: "; expected" });
    expect(buildTrouble("C:\\app", "Build succeeded.")).toBeNull();
  });
});

describe("mergeSettings", () => {
  it("adds only what the window is missing and ignores foreign keys", () => {
    const local = { "agentnook.theme": "rain" };
    const file = { "agentnook.theme": "xmas", "agentnook.zoom": "1.2", "other.setting": "x", "agentnook.bad": 5 };
    expect(mergeSettings(local, file, "agentnook.")).toEqual({ "agentnook.zoom": "1.2" });
  });

  it("adds nothing when the window has everything", () => {
    expect(mergeSettings({ "agentnook.theme": "rain" }, { "agentnook.theme": "xmas" }, "agentnook.")).toEqual({});
  });
});

describe("matchesQuery", () => {
  it("ignores diacritics and case", () => {
    expect(matchesQuery("Oprava blikania izby", "IZBY")).toBe(true);
    expect(matchesQuery("Kartotéka pacientov", "kartoteka")).toBe(true);
  });
  it("wants every word, in any order", () => {
    expect(matchesQuery("Oprava blikania izby", "izby oprava")).toBe(true);
    expect(matchesQuery("Oprava blikania izby", "izby motív")).toBe(false);
  });
  it("an empty query matches everything", () => {
    expect(matchesQuery("čokoľvek", "")).toBe(true);
  });
});

describe("dropIndex", () => {
  it("returns the number of tabs left of the mouse", () => {
    expect(dropIndex([50, 150, 250], 10)).toBe(0);
    expect(dropIndex([50, 150, 250], 160)).toBe(2);
    expect(dropIndex([50, 150, 250], 999)).toBe(3);
  });
});

describe("pinnedFirst", () => {
  it("puts pinned items first and keeps the rest in their original order", () => {
    expect(pinnedFirst(["a", "b", "c", "d"], (x) => x === "c" || x === "d")).toEqual(["c", "d", "a", "b"]);
  });
});

describe("elapsed", () => {
  it("shows seconds, then minutes and seconds", () => {
    expect(elapsed(7.9)).toBe("7 s");
    expect(elapsed(185)).toBe("3 min 05 s");
  });
});

describe("shortCount", () => {
  it("shortens thousands", () => {
    expect(shortCount(950)).toBe("950");
    expect(shortCount(1234)).toBe("1.2k");
    expect(shortCount(34567)).toBe("35k");
  });
});

describe("pendingPrefs", () => {
  const options = [
    { id: "effort", category: "thought_level", currentValue: "default", options: [{ value: "default" }, { value: "high" }] },
    { id: "model", category: "model", currentValue: "fable", options: [{ value: "fable" }, { value: "opus" }] },
  ];
  it("lists the choices that differ, model first", () => {
    expect(pendingPrefs(options, { effort: "high", model: "opus" })).toEqual([
      ["model", "opus"],
      ["effort", "high"],
    ]);
  });
  it("skips what is already set or no longer offered", () => {
    expect(pendingPrefs(options, { model: "fable", effort: "extreme", gone: "x" })).toEqual([]);
  });
});

describe("canSleep", () => {
  const quiet = { started: true, onScreen: false, busy: false, waiting: false, idleMs: 20 * 60_000 };
  const limit = 15 * 60_000;
  it("lets a quiet background tab sleep", () => {
    expect(canSleep(quiet, limit)).toBe(true);
  });
  it("keeps awake the tab on screen, a working one and one waiting for an answer", () => {
    expect(canSleep({ ...quiet, onScreen: true }, limit)).toBe(false);
    expect(canSleep({ ...quiet, busy: true }, limit)).toBe(false);
    expect(canSleep({ ...quiet, waiting: true }, limit)).toBe(false);
  });
  it("waits for the time limit and ignores tabs that never started", () => {
    expect(canSleep({ ...quiet, idleMs: 60_000 }, limit)).toBe(false);
    expect(canSleep({ ...quiet, started: false }, limit)).toBe(false);
  });
});

describe("files view helpers", () => {
  it("reads errors and warnings out of the build output", () => {
    expect(parseBuildLine("C:\\app\\Form1.cs(14,5): error CS1002: ; expected [C:\\app\\app.csproj]")).toEqual({ path: "C:\\app\\Form1.cs", line: 14, column: 5, kind: "error" });
    expect(parseBuildLine("  src/a.cs(3,9,3,12): warning CS0168: unused")).toEqual({ path: "src/a.cs", line: 3, column: 9, kind: "warning" });
    expect(parseBuildLine("Build FAILED.")).toBeNull();
    expect(parseBuildLine("    1 Error(s)")).toBeNull();
  });
  it("turns a full path into one inside the project", () => {
    expect(relativeTo("C:\\App", "c:\\app\\src\\Form1.cs")).toBe("src/Form1.cs");
    expect(relativeTo("C:/App/", "C:/App/a.cs")).toBe("a.cs");
    expect(relativeTo("C:\\App", "C:\\Apple\\a.cs")).toBeNull();
  });
  it("ranks files for go-to-file", () => {
    const score = (path: string) => fuzzyScore(path, "form");
    expect(score("src/Form1.cs")).toBeGreaterThan(score("src/MainForm.cs"));
    expect(score("src/MainForm.cs")).toBeGreaterThan(score("forms/Program.cs"));
    expect(fuzzyScore("src/Form1.Designer.cs", "fdc")).toBeGreaterThan(0);
    expect(fuzzyScore("src/Program.cs", "xyz")).toBe(-1);
    expect(fuzzyScore("anything", "")).toBe(0);
  });
});

import { iconKind } from "./file-icons";
describe("iconKind", () => {
  it("tells a form from plain code", () => {
    const names = ["Form1.cs", "Form1.Designer.cs", "Form1.resx", "Program.cs", "App.csproj"];
    expect(names.map((name) => iconKind(name, false, names))).toEqual(["form", "cs", "resources", "cs", "project"]);
    expect(iconKind("obj", true)).toBe("folder");
    expect(iconKind("notes.unknown", false)).toBe("file");
  });
});

import { isPicturePath, mentionPath } from "./format";
describe("files brought into a message", () => {
  it("tells pictures and quotes paths with spaces", () => {
    expect(isPicturePath("C:/a/Photo.JPG")).toBe(true);
    expect(isPicturePath("notes.pdf")).toBe(false);
    expect(mentionPath("notes.pdf")).toBe("notes.pdf");
    expect(mentionPath("my notes.pdf")).toBe('"my notes.pdf"');
  });
});

import { isChatFolder, transcriptMarkdown } from "./format";
describe("saving a chat", () => {
  it("writes who said what, with tools as quoted lines", () => {
    const text = transcriptMarkdown("Chat – today", "claude", [
      { kind: "user", text: "Hi" },
      { kind: "tool", text: "Read  notes.txt" },
      { kind: "tool", text: "Edit a.cs" },
      { kind: "agent", text: "Done.\n\n- one" },
      { kind: "agent", text: "" },
    ]);
    expect(text).toBe("# Chat – today\n\n## You\n\nHi\n\n> Read notes.txt\n> Edit a.cs\n\n## claude\n\nDone.\n\n- one\n");
  });
  it("knows the folder of a chat without a project", () => {
    expect(isChatFolder("C:\\Users\\x\\AppData\\Roaming\\sk.agentbar.app\\Chat")).toBe(true);
    expect(isChatFolder("C:\\WinformsTest")).toBe(false);
  });
});

describe("pendingChanges", () => {
  const change = (path: string, old: string | null, now: string | null) => ({ path, status: old === null ? "A" : now === null ? "D" : "M", old, new: now, added: 2, removed: 1 });

  it("keeps what nobody decided about", () => {
    expect(pendingChanges([change("a.cs", "1", "2")], {})).toEqual([change("a.cs", "1", "2")]);
  });

  it("drops an accepted change, also an accepted deletion", () => {
    expect(pendingChanges([change("a.cs", "1", "2"), change("b.cs", "5", null)], { "a.cs": "2", "b.cs": "-" })).toEqual([]);
  });

  it("compares a file changed again with the accepted version", () => {
    expect(pendingChanges([change("a.cs", "1", "3")], { "a.cs": "2" })).toEqual([{ path: "a.cs", status: "M", old: "2", new: "3", added: 0, removed: 0 }]);
    expect(pendingChanges([change("b.cs", "5", "6")], { "b.cs": "-" })[0]).toMatchObject({ status: "A", old: null });
    expect(pendingChanges([change("c.cs", "1", null)], { "c.cs": "2" })[0]).toMatchObject({ status: "D", old: "2" });
  });
});

describe("fileRef", () => {
  it("reads a name, a path and a line", () => {
    expect(fileRef("Form1.cs")).toEqual({ path: "Form1.cs" });
    expect(fileRef("src/a.cs:12")).toEqual({ path: "src/a.cs", line: 12 });
    expect(fileRef("src\\a.cs#L7")).toEqual({ path: "src\\a.cs", line: 7 });
    expect(fileRef("C:\\p\\x.designer.cs:3:9")).toEqual({ path: "C:\\p\\x.designer.cs", line: 3 });
  });
  it("refuses what cannot be a file", () => {
    expect(fileRef("int x = 1;")).toBeNull();
    expect(fileRef("dotnet run")).toBeNull();
    expect(fileRef("README")).toBeNull();
  });
});

describe("resolveFile", () => {
  const files = ["Program.cs", "src/Form1.cs", "src/deep/Form1.cs", "docs/read me.txt"];
  it("finds the very path, whatever the slashes and case", () => {
    expect(resolveFile(files, "SRC\\form1.cs")).toBe("src/Form1.cs");
    expect(resolveFile(files, "./Program.cs")).toBe("Program.cs");
  });
  it("finds a bare name, the nearest one first", () => {
    expect(resolveFile(files, "Form1.cs")).toBe("src/Form1.cs");
    expect(resolveFile(files, "Trim.cs")).toBeNull();
    expect(resolveFile(files, "m1.cs")).toBeNull(); // only whole names count
  });
});

describe("mentionQuery", () => {
  it("sees the @word before the cursor", () => {
    expect(mentionQuery("look at @For", 12)).toEqual({ start: 8, query: "For" });
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
  });
  it("ignores e-mail addresses and finished words", () => {
    expect(mentionQuery("mail me@home", 12)).toBeNull();
    expect(mentionQuery("@a.cs and", 9)).toBeNull();
  });
});

describe("quoteCode", () => {
  it("names the file and lines and fences the code", () => {
    expect(quoteCode("src/a.cs", 3, 4, "int a;\nint b;\n")).toBe("src/a.cs (lines 3–4):\n```cs\nint a;\nint b;\n```\n");
    expect(quoteCode("my file.txt", 5, 5, "x")).toBe("\"my file.txt\" (line 5):\n```txt\nx\n```\n");
  });
  it("is just the place when nothing is selected", () => {
    expect(quoteCode("src/a.cs", 12, 12, "")).toBe("src/a.cs:12 ");
  });
});

describe("previewAddress", () => {
  it("completes what was typed", () => {
    expect(previewAddress("localhost:5173")).toBe("http://localhost:5173");
    expect(previewAddress(" 127.0.0.1:8080/app ")).toBe("http://127.0.0.1:8080/app");
    expect(previewAddress("example.com/docs")).toBe("https://example.com/docs");
    expect(previewAddress("http://x.test")).toBe("http://x.test");
  });
  it("lets only web addresses through", () => {
    expect(previewAddress("javascript:alert(1)")).toBeNull();
    expect(previewAddress("file:///C:/x.html")).toBeNull();
    expect(previewAddress("two words")).toBeNull();
    expect(previewAddress("")).toBeNull();
  });
  it("knows pages", () => {
    expect(isWebPage("site/Index.HTML")).toBe(true);
    expect(isWebPage("a.cs")).toBe(false);
  });
});

describe("localUrl", () => {
  it("finds the address a dev server announces", () => {
    expect(localUrl("   - Local:        http://localhost:3000")).toBe("http://localhost:3000");
    expect(localUrl("Now listening on: http://0.0.0.0:5080/api.")).toBe("http://localhost:5080/api");
    expect(localUrl("  ➜  Local:   http://127.0.0.1:5173/")).toBe("http://127.0.0.1:5173/");
  });
  it("leaves other lines alone", () => {
    expect(localUrl("see https://example.com/docs")).toBeNull();
    expect(localUrl("Build succeeded.")).toBeNull();
  });
});

import { formatXml } from "./format";

describe("laying out XML", () => {
  it("puts children under their parent and keeps a short text on the tag's line", () => {
    const xml = `<?xml version="1.0"?><people><person id="1"><name>Anna</name><note/></person><empty></empty><!-- end --></people>`;
    expect(formatXml(xml)).toBe(
      [`<?xml version="1.0"?>`, `<people>`, `  <person id="1">`, `    <name>Anna</name>`, `    <note/>`, `  </person>`, `  <empty></empty>`, `  <!-- end -->`, `</people>`, ``].join("\n"),
    );
  });
  it("is not confused by > inside an attribute and gives the same result twice", () => {
    const once = formatXml(`<a t="x>y"><b>1</b>\n\n   <c>\n text\n more\n</c></a>`);
    expect(once).toBe([`<a t="x>y">`, `  <b>1</b>`, `  <c>`, `    text`, `    more`, `  </c>`, `</a>`, ``].join("\n"));
    expect(formatXml(once)).toBe(once);
  });
  it("leaves alone what it cannot split into tags", () => {
    expect(formatXml("a < b")).toBe("a < b");
  });
});
