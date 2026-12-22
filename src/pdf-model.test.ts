// @ts-ignore – the project has no Node types; the tests do run in Node
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { A4, type Item, type Page, colorParts, fitPicture, liftText, openPdf, textLines, wrapText, writePdf } from "./pdf-model";

// The fonts of Windows; on another system these tests have nothing to write with and are skipped.
const fonts = "C:/Windows/Fonts";
const fontFile = async (name: string) => new Uint8Array(readFileSync(`${fonts}/${name}`));
let hasFonts = true;
try {
  readFileSync(`${fonts}/arial.ttf`);
} catch {
  hasFonts = false;
}
const withFonts = hasFonts ? it : it.skip;

const blank = (items: Item[] = []): Page => ({ from: null, ...A4, items, locked: false });
const text = (words: string): Item => ({ kind: "text", x: 50, y: 60, w: 200, text: words, size: 12, bold: false, font: "sans", color: "#102030" });
// A 1 × 1 PNG.
const dot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("text in a box", () => {
  const measure = (s: string) => s.length * 10;
  it("breaks at spaces and keeps line breaks", () => {
    expect(wrapText("one two three", 70, measure)).toEqual(["one two", "three"]);
    expect(wrapText("a\n\nb", 100, measure)).toEqual(["a", "", "b"]);
  });
  it("cuts a word that is too long", () => {
    expect(wrapText("abcdefgh", 30, measure)).toEqual(["abc", "def", "gh"]);
  });
  it("reads colours", () => {
    expect(colorParts("#ff0080")).toEqual([1, 0, 128 / 255]);
    expect(colorParts("nonsense")).toEqual([0, 0, 0]);
  });
  it("makes a big picture fit the page", () => {
    expect(fitPicture(3000, 1500, { w: 600, h: 800 })).toEqual({ w: 360, h: 180 });
    expect(fitPicture(100, 50, { w: 600, h: 800 })).toEqual({ w: 100, h: 50 });
  });
});

describe("writing and reading a PDF", () => {
  withFonts("gets the items back and can save again without the file growing", async () => {
    const items: Item[] = [text("Čučoriedka ľúbi ťavu"), { kind: "box", x: 10, y: 10, w: 40, h: 20, color: "#ffffff" }, { kind: "image", x: 100, y: 200, w: 50, h: 50, data: dot, mime: "image/png" }];
    const first = await writePdf(null, [blank(items), blank()], fontFile);
    const opened = await openPdf(first);
    expect(opened.pages.map((p) => p.items.length)).toEqual([3, 0]);
    expect(opened.pages[0].items).toEqual(items);
    expect(Math.round(opened.pages[0].w)).toBe(595);
    // Saving the same thing three more times: the items are not drawn twice, nothing piles up.
    let bytes = first;
    for (let i = 0; i < 3; i++) {
      const again = await openPdf(bytes);
      bytes = await writePdf(again.base, again.pages, fontFile);
    }
    expect(Math.abs(bytes.length - first.length)).toBeLessThan(200);
    expect((await openPdf(bytes)).pages[0].items).toEqual(items);
  });
  withFonts("reorders, deletes and adds pages of an existing file", async () => {
    const source = await PDFDocument.create();
    for (const width of [100, 200, 300]) source.addPage([width, 400]);
    const opened = await openPdf(await source.save());
    expect(opened.pages.map((p) => p.w)).toEqual([100, 200, 300]);
    const [a, , c] = opened.pages;
    c.items.push(text("on the third"));
    const saved = await openPdf(await writePdf(opened.base, [c, blank(), a], fontFile));
    expect(saved.pages.map((p) => Math.round(p.w))).toEqual([300, 595, 100]);
    expect(saved.pages.map((p) => p.items.length)).toEqual([1, 0, 0]);
  });
  withFonts("leaves a page turned on its side alone", async () => {
    const source = await PDFDocument.create();
    source.addPage([100, 400]).setRotation({ type: "degrees", angle: 90 } as never);
    const opened = await openPdf(await source.save());
    expect(opened.pages[0]).toMatchObject({ w: 400, h: 100, locked: true });
  });
});

describe("the file's own text", () => {
  const piece = (text: string, x: number, w: number, base = 100) => ({ text, x, base, size: 10, w, font: "sans" as const, bold: false });
  it("joins the pieces of a line and keeps lines apart", () => {
    const lines = textLines([piece("plán", 131, 20), piece("Denný", 100, 28), piece("Úlohy", 100, 26, 130), piece(" ", 128, 3), piece("ďaleko", 300, 30)]);
    expect(lines.map((line) => line.text)).toEqual(["Denný plán", "ďaleko", "Úlohy"]);
    expect(lines[0]).toMatchObject({ x: 100, w: 51 });
  });
  it("lifts a line: a cover where it was and the same words over it", () => {
    const [cover, words] = liftText(piece("Denný plán", 100, 51), { w: 595 }, "#fefefe", "#112233");
    expect(cover).toEqual({ kind: "box", x: 99, y: 90, w: 54, h: 13, color: "#fefefe" });
    expect(words).toMatchObject({ kind: "text", x: 100, y: 90.3, text: "Denný plán", size: 10, color: "#112233" });
    expect(words.w).toBeGreaterThan(51);
  });
});
