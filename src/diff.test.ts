import { describe, expect, it } from "vitest";
import { diffLines, stripFence } from "./diff";

/** Writes the result as "+ text" lines, so the tests read well. */
const show = (oldText: string, newText: string) => diffLines(oldText, newText).map((l) => `${l.sign} ${l.text}`);

describe("diffLines", () => {
  it("shows a changed line as removed and added, and keeps the surroundings", () => {
    expect(show("one\ntwo\nthree", "one\nTWO\nthree")).toEqual(["  one", "- two", "+ TWO", "  three"]);
  });

  it("a new file is all added lines", () => {
    expect(show("", "a\nb")).toEqual(["+ a", "+ b"]);
  });

  it("deleted content is all removed lines", () => {
    expect(show("a\nb", "")).toEqual(["- a", "- b"]);
  });

  it("identical texts have no change", () => {
    expect(diffLines("a\nb", "a\nb").every((l) => l.sign === " ")).toBe(true);
  });

  it("a line inserted in the middle leaves the lines around it alone", () => {
    expect(show("a\nc", "a\nb\nc")).toEqual(["  a", "+ b", "  c"]);
  });

  it("does not compare huge texts, just lists them one after the other", () => {
    const big = Array.from({ length: 700 }, (_, i) => `line ${i}`).join("\n");
    const lines = diffLines(big, big);
    expect(lines.length).toBe(1400);
    expect(lines[0].sign).toBe("-");
    expect(lines[1399].sign).toBe("+");
  });
});

describe("stripFence", () => {
  it("strips the code block wrapper", () => {
    expect(stripFence("```console\ndone\nwinter.txt\n```")).toBe("done\nwinter.txt");
  });

  it("leaves plain text alone", () => {
    expect(stripFence("just text")).toBe("just text");
  });
});
