import { describe, expect, it } from "vitest";
import { diffLines, stripFence } from "./diff";

/** Zapíše výsledok ako riadky „+ text“, nech sa testy dobre čítajú. */
const show = (oldText: string, newText: string) => diffLines(oldText, newText).map((l) => `${l.sign} ${l.text}`);

describe("diffLines", () => {
  it("zmenený riadok ukáže ako odobratý a pridaný, okolie nechá", () => {
    expect(show("jedna\ndva\ntri", "jedna\nDVA\ntri")).toEqual(["  jedna", "- dva", "+ DVA", "  tri"]);
  });

  it("nový súbor sú samé pridané riadky", () => {
    expect(show("", "a\nb")).toEqual(["+ a", "+ b"]);
  });

  it("zmazaný obsah sú samé odobraté riadky", () => {
    expect(show("a\nb", "")).toEqual(["- a", "- b"]);
  });

  it("rovnaké texty nemajú žiadnu zmenu", () => {
    expect(diffLines("a\nb", "a\nb").every((l) => l.sign === " ")).toBe(true);
  });

  it("vložený riadok uprostred nepokazí riadky okolo", () => {
    expect(show("a\nc", "a\nb\nc")).toEqual(["  a", "+ b", "  c"]);
  });

  it("obrovské texty neporovnáva, len ich vypíše pod seba", () => {
    const big = Array.from({ length: 700 }, (_, i) => `riadok ${i}`).join("\n");
    const lines = diffLines(big, big);
    expect(lines.length).toBe(1400);
    expect(lines[0].sign).toBe("-");
    expect(lines[1399].sign).toBe("+");
  });
});

describe("stripFence", () => {
  it("odstráni obal bloku kódu", () => {
    expect(stripFence("```console\nhotovo\nzima.txt\n```")).toBe("hotovo\nzima.txt");
  });

  it("obyčajný text nechá tak", () => {
    expect(stripFence("len text")).toBe("len text");
  });
});
