// @ts-ignore – the project has no Node types; the tests do run in Node
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { A4, type Item, type Page, colorParts, fitPicture, inkBox, inkLine, liftText, openPdf, paperOf, textLines, wrapText, writePdf } from "./pdf-model";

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
    expect(cover).toEqual({ kind: "box", x: 99, y: 90, w: 54, h: 13, color: "#fefefe", fixed: true });
    expect(words).toMatchObject({ kind: "text", x: 100, y: 90.3, text: "Denný plán", size: 10, color: "#112233" });
    expect(words.w).toBeGreaterThan(51);
  });
});

describe("picking a drawn thing out of a page's picture", () => {
  // A 60 × 40 white picture with the outline of a box at (10..20, 10..20) and a line far to the right.
  const [width, height] = [60, 40];
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const paint = (px: number, py: number) => data.set([20, 60, 50, 255], (py * width + px) * 4);
  for (let i = 10; i <= 20; i++) [[i, 10], [i, 20], [10, i], [20, i]].forEach(([px, py]) => paint(px, py));
  for (let px = 35; px < 58; px++) paint(px, 30);
  it("finds the box from a click inside it, near its edge", () => {
    expect(inkBox(data, width, height, 12, 15, 3)).toMatchObject({ x: 10, y: 10, w: 11, h: 11 });
  });
  it("finds a line and knows the paper is white", () => {
    const found = inkBox(data, width, height, 40, 31, 3)!;
    expect(found).toMatchObject({ x: 35, y: 30, w: 23, h: 1 });
    expect(found.paper.every((part) => part > 245)).toBe(true);
  });
  it("finds nothing on empty paper", () => {
    expect(inkBox(data, width, height, 30, 5, 3)).toBeNull();
  });
  it("takes a row of letters in a picture as one thing", () => {
    // Three "letters" 4 dots tall, 1 dot apart, and another thing far to the right.
    const [w, h] = [120, 40];
    const row = new Uint8ClampedArray(w * h * 4).fill(255);
    const blot = (x0: number, x1: number) => { for (let y = 10; y < 14; y++) for (let x = x0; x < x1; x++) row.set([0, 0, 0, 255], (y * w + x) * 4); };
    blot(20, 23), blot(24, 27), blot(28, 31), blot(80, 84);
    expect(inkLine(row, w, h, 26, 12, 2)).toMatchObject({ x: 20, y: 10, w: 11, h: 4 });
  });
  it("takes a big tinted area as one thing once it knows the paper of the page", () => {
    // 200 × 200, white, with a cream box at (40..119, 50..99) and a dark line inside it.
    const [w, h] = [200, 200];
    const big = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 50; y < 100; y++) for (let x = 40; x < 120; x++) big.set([253, 236, 208, 255], (y * w + x) * 4);
    for (let x = 50; x < 110; x++) big.set([30, 30, 30, 255], (80 * w + x) * 4);
    // In the middle of the cream there is only cream around: nothing to find.
    expect(inkBox(big, w, h, 80, 62, 3)).toBeNull();
    const sheet = paperOf(big, w, h);
    expect(sheet.every((part) => part > 245)).toBe(true);
    expect(inkBox(big, w, h, 80, 62, 1, sheet)).toMatchObject({ x: 40, y: 50, w: 80, h: 50 });
    // The line inside it is still found on its own.
    expect(inkBox(big, w, h, 80, 79, 3)).toMatchObject({ x: 50, y: 80, w: 60, h: 1 });
    // And white paper is nothing, whichever way it is asked.
    expect(inkBox(big, w, h, 150, 150, 1, sheet)).toBeNull();
  });
});
