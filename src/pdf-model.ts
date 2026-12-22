// The PDF editor's "brain": reading a PDF into pages we can work with and writing it back.
// No page and no Tauri in here, so it can be tested.
//
// A PDF cannot be edited like a text document, so we work in layers. The pages of the file
// stay as they are (the "base"); what the user adds – text, pictures, covering boxes – is a
// layer of items on top. Saving draws the items onto the pages and also stores them, as a
// small note inside the file, so the next time the file is opened here the items can be
// taken off again and moved or rewritten. Another program just sees an ordinary PDF.

import fontkit from "@pdf-lib/fontkit";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, type PDFFont, type PDFPage, decodePDFRawStream, rgb } from "pdf-lib";

export type FontFamily = "sans" | "serif" | "mono";
/** Places and sizes are in points (1/72 inch), measured from the page's top left corner. */
export type TextItem = { kind: "text"; x: number; y: number; w: number; text: string; size: number; bold: boolean; font: FontFamily; color: string };
/** `src` = the picture was cut out of the file's page `from` at that place (in points): the text in it is still known. */
export type ImageItem = { kind: "image"; x: number; y: number; w: number; h: number; data: string; mime: "image/png" | "image/jpeg"; src?: { from: number; x: number; y: number; w: number } };
/** A filled box: white by default, to cover something on the page before writing over it. */
/** `fixed` = it covers the place something was lifted from: it stays there and cannot be grabbed. */
export type BoxItem = { kind: "box"; x: number; y: number; w: number; h: number; color: string; fixed?: boolean };
export type Item = TextItem | ImageItem | BoxItem;

export type Page = {
  /** Which page of the base file it shows; null = an empty page of our own. */
  from: number | null;
  w: number;
  h: number;
  items: Item[];
  /** A page turned on its side in the file: it can be moved and deleted, but nothing is put on it. */
  locked: boolean;
};
export type Opened = { base: Uint8Array | null; pages: Page[] };

export const A4 = { w: 595.28, h: 841.89 };
export const LINE = 1.25; // the height of a line of text, in multiples of its size

/** The font files of Windows we write with: [regular, bold]. They know Slovak letters; PDF's built-in fonts do not. */
export const FONT_FILES: Record<FontFamily, [string, string]> = {
  sans: ["arial.ttf", "arialbd.ttf"],
  serif: ["times.ttf", "timesbd.ttf"],
  mono: ["cour.ttf", "courbd.ttf"],
};

/** What we remember about our drawing on one page, so it can be taken off again. */
type Drawn = { n: number; lead: number; names: Record<string, string[]> };
type Layer = { v: 1; pages: { items: Item[]; drawn: Drawn | null }[] };

const KEY = PDFName.of("AgentNookLayer");
const CONTENTS = PDFName.of("Contents");
const KINDS = ["Font", "XObject", "ExtGState"];

/**
 * Breaks text into lines no wider than `width`; `measure` gives the width of a piece of text.
 * Lines break at spaces; a single word that is too long is cut. A line break in the text stays.
 */
export function wrapText(text: string, width: number, measure: (text: string) => number): string[] {
  const out: string[] = [];
  for (const paragraph of text.replace(/\r/g, "").replace(/\t/g, "    ").split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const longer = line ? `${line} ${word}` : word;
      if (!line || measure(longer) <= width) {
        line = longer;
      } else {
        out.push(line);
        line = word;
      }
      // A word wider than the box: cut it letter by letter.
      while (line.length > 1 && measure(line) > width) {
        let fit = line.length - 1;
        while (fit > 1 && measure(line.slice(0, fit)) > width) fit--;
        out.push(line.slice(0, fit));
        line = line.slice(fit);
      }
    }
    out.push(line);
  }
  return out;
}

/** "#1a2b3c" → the three parts between 0 and 1. */
export function colorParts(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [0, 0, 0];
}

const toBytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** How many drawing streams a page has (they are listed in its `Contents`). */
function contentsOf(page: PDFPage): PDFArray | number {
  const raw = page.node.get(CONTENTS);
  const found = raw ? page.doc.context.lookup(raw) : undefined;
  return found instanceof PDFArray ? found : found ? 1 : 0;
}
const count = (page: PDFPage) => {
  const contents = contentsOf(page);
  return typeof contents === "number" ? contents : contents.size();
};

/** The names of the fonts, pictures… a page can use (the keys of its resource lists). */
function resourceNames(page: PDFPage): Record<string, string[]> {
  const resources = page.node.Resources();
  const out: Record<string, string[]> = {};
  for (const kind of KINDS) out[kind] = resources?.lookupMaybe(PDFName.of(kind), PDFDict)?.keys().map((key) => key.asString()) ?? [];
  return out;
}

/** Takes our drawing off a page again. False when the page is not the way we left it. */
function restore(page: PDFPage, drawn: Drawn): boolean {
  const contents = contentsOf(page);
  if (typeof contents === "number" || contents.size() !== drawn.n + 2 * drawn.lead + 1) return false;
  const kept = Array.from({ length: drawn.n }, (_, i) => contents.get(drawn.lead + i));
  page.node.set(CONTENTS, page.doc.context.obj(kept));
  const resources = page.node.Resources();
  for (const kind of KINDS) {
    const list = resources?.lookupMaybe(PDFName.of(kind), PDFDict);
    for (const name of drawn.names[kind] ?? []) list?.delete(PDFName.of(name.replace(/^\//, "")));
  }
  return true;
}

function readLayer(doc: PDFDocument): Layer | null {
  try {
    const stream = doc.catalog.lookup(KEY);
    if (!(stream instanceof PDFRawStream)) return null;
    const layer = JSON.parse(new TextDecoder().decode(decodePDFRawStream(stream).decode())) as Layer;
    return layer.v === 1 && Array.isArray(layer.pages) ? layer : null;
  } catch {
    return null;
  }
}

/** Reads a PDF: its pages, and the items an earlier save of ours put on them (taken off again). */
export async function openPdf(bytes: Uint8Array): Promise<Opened> {
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  const found = readLayer(doc);
  const layer = found && found.pages.length === pages.length ? found : null;
  doc.catalog.delete(KEY);
  const out: Page[] = pages.map((page, i) => {
    const saved = layer?.pages[i];
    // If the page cannot be put back (another program changed the file), the items stay drawn in.
    const items = saved && (!saved.drawn || restore(page, saved.drawn)) ? saved.items : [];
    const turned = page.getRotation().angle % 360 !== 0;
    const box = page.getCropBox();
    const [w, h] = Math.abs(page.getRotation().angle) % 180 === 90 ? [box.height, box.width] : [box.width, box.height];
    return { from: i, w, h, items: saved?.drawn === null ? [] : items, locked: turned };
  });
  return { base: await doc.save(), pages: out };
}

/**
 * Writes the document: the pages in their order (copied from the base file, or empty), the items
 * drawn on them, and the note that lets us take the items off again. `fontFile` gives the bytes
 * of one of the Windows font files named in FONT_FILES.
 */
export async function writePdf(base: Uint8Array | null, pages: Page[], fontFile: (name: string) => Promise<Uint8Array>): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  out.registerFontkit(fontkit);
  const source = base ? await PDFDocument.load(base) : null;
  const wanted = pages.map((page) => page.from).filter((from): from is number => from !== null);
  const copies = source && wanted.length ? await out.copyPages(source, wanted) : [];
  if (source?.getTitle()) out.setTitle(source.getTitle()!);
  if (source?.getAuthor()) out.setAuthor(source.getAuthor()!);

  const fonts = new Map<string, Promise<PDFFont>>();
  const fontOf = (family: FontFamily, bold: boolean) => {
    const name = (FONT_FILES[family] ?? FONT_FILES.sans)[bold ? 1 : 0];
    // The promise is kept, so a font used on ten pages is read and embedded once.
    if (!fonts.has(name)) fonts.set(name, fontFile(name).then((bytes) => out.embedFont(bytes, { subset: true })));
    return fonts.get(name)!;
  };

  const layer: Layer = { v: 1, pages: [] };
  let next = 0;
  for (const model of pages) {
    const page = model.from !== null ? out.addPage(copies[next++]) : out.addPage([model.w, model.h]);
    const items = model.locked ? [] : model.items;
    if (!items.length) {
      layer.pages.push({ items: [], drawn: null });
      continue;
    }
    const n = count(page);
    const before = resourceNames(page);
    const box = page.getCropBox();
    const top = box.y + box.height;
    for (const item of items) {
      if (item.kind === "box") {
        page.drawRectangle({ x: box.x + item.x, y: top - item.y - item.h, width: item.w, height: item.h, color: rgb(...colorParts(item.color)) });
      } else if (item.kind === "image") {
        const picture = item.mime === "image/png" ? await out.embedPng(toBytes(item.data)) : await out.embedJpg(toBytes(item.data));
        page.drawImage(picture, { x: box.x + item.x, y: top - item.y - item.h, width: item.w, height: item.h });
      } else {
        const font = await fontOf(item.font, item.bold);
        const height = item.size * LINE;
        // Where the letters stand inside a line: the browser centres them in the line's height.
        const letters = font.heightAtSize(item.size);
        const ascent = font.heightAtSize(item.size, { descender: false });
        wrapText(item.text, item.w, (text) => font.widthOfTextAtSize(text, item.size)).forEach((line, i) => {
          if (line) page.drawText(line, { x: box.x + item.x, y: top - item.y - i * height - (height - letters) / 2 - ascent, size: item.size, font, color: rgb(...colorParts(item.color)) });
        });
      }
    }
    const after = resourceNames(page);
    const names: Record<string, string[]> = {};
    for (const kind of KINDS) names[kind] = after[kind].filter((name) => !before[kind].includes(name));
    const lead = (count(page) - n - 1) / 2;
    // `lead` = how many streams the library put in front of the page's own (it wraps them: 1, or 0).
    layer.pages.push({ items, drawn: Number.isInteger(lead) && lead >= 0 ? { n, lead, names } : null });
  }
  // Without a way back for some page the note would only mislead: the items are then simply part of the page.
  if (layer.pages.every((page) => !page.items.length || page.drawn)) {
    out.catalog.set(KEY, out.context.register(out.context.flateStream(new TextEncoder().encode(JSON.stringify(layer)))));
  }
  return out.save();
}

/** A piece of text as it lies on a page of the file: where it starts, its baseline (from the top), letter size and width. */
export type Piece = { text: string; x: number; base: number; size: number; w: number; font: FontFamily; bold: boolean };

/**
 * A PDF stores text in pieces (a word, half a word, one letter). Pieces standing on the same
 * line right after one another are joined, so a click takes the whole line and not three letters.
 */
export function textLines(pieces: Piece[]): Piece[] {
  const sorted = pieces.filter((piece) => piece.text.trim() && piece.size > 1).sort((a, b) => a.base - b.base || a.x - b.x);
  const out: Piece[] = [];
  for (const piece of sorted) {
    const last = out.find((line) => Math.abs(line.base - piece.base) < 1 && Math.abs(line.size - piece.size) < 0.5 && piece.x >= line.x && piece.x - (line.x + line.w) < piece.size * 1.2);
    if (!last) {
      out.push({ ...piece });
      continue;
    }
    // A visible gap between two pieces was a space, even when the file did not write one.
    const gap = piece.x - (last.x + last.w);
    last.text += (gap > piece.size * 0.15 && !/\s$/.test(last.text) && !/^\s/.test(piece.text) ? " " : "") + piece.text;
    last.w = piece.x + piece.w - last.x;
  }
  return out.map((line) => ({ ...line, text: line.text.trim() }));
}

/**
 * Lifts a line of the file's own text off the page: a box in the paper's colour covers the
 * original and a text item with the same words lies exactly over it – that one can be moved
 * and rewritten. The letters are ours (Arial…), so the shape differs a little from the original.
 */
export function liftText(line: Piece, page: { w: number }, paper: string, ink: string): [BoxItem, TextItem] {
  const size = Math.round(line.size * 10) / 10;
  return [
    { kind: "box", x: Math.floor(line.x - 1), y: Math.floor(line.base - size * 0.95), w: Math.ceil(line.w + 3), h: Math.ceil(size * 1.3), color: paper, fixed: true },
    // Our letters may be wider than the original ones: room to spare, so the line does not wrap.
    { kind: "text", x: Math.round(line.x), y: Math.round((line.base - size * 0.97) * 10) / 10, w: Math.round(Math.min(page.w - line.x - 2, line.w * 1.35 + 16)), text: line.text, size, bold: line.bold, font: line.font, color: ink },
  ];
}

/**
 * Finds the thing drawn at a point of a page's picture (`data` = its dots as red, green, blue,
 * alpha): a check box, a line, a logo. The paper is the commonest colour around the point; from
 * the nearest dot of another colour (within `reach` dots) everything touching it is collected.
 * Returns its frame in dots and the paper's colour – or null when there is nothing there, or
 * the thing is most of the page (a background).
 *
 * Inside a big coloured area (a band behind a heading, a tinted box) the colour around the point
 * is the area's own, so nothing is found. For those, pass the `sheet` – the paper of the whole
 * page (`paperOf`): then everything that is not that paper and touches the point is one thing.
 */
export function inkBox(data: Uint8ClampedArray, width: number, height: number, px: number, py: number, reach: number, sheet?: [number, number, number]): { x: number; y: number; w: number; h: number; paper: [number, number, number] } | null {
  px = Math.round(px);
  py = Math.round(py);
  if (px < 0 || py < 0 || px >= width || py >= height) return null;
  let paper = sheet;
  if (!paper) {
    // The paper: sampled on a square around the point, far enough to be outside a small thing.
    const votes = new Votes();
    const ring = reach * 3;
    for (let step = -ring; step <= ring; step += 2) {
      for (const [x, y] of [[px + step, py - ring], [px + step, py + ring], [px - ring, py + step], [px + ring, py + step]]) {
        if (x >= 0 && y >= 0 && x < width && y < height) votes.add(data, (y * width + x) * 4);
      }
    }
    paper = votes.winner();
  }
  // A pale tint (cream on white) is still a thing when the whole page says what paper is.
  const least = sheet ? 36 : 60;
  const ink = (at: number) => Math.abs(data[at * 4] - paper[0]) + Math.abs(data[at * 4 + 1] - paper[1]) + Math.abs(data[at * 4 + 2] - paper[2]) > least;

  // The nearest dot that is not paper.
  let start = -1;
  let near = Infinity;
  for (let y = Math.max(0, py - reach); y <= Math.min(height - 1, py + reach); y++) {
    for (let x = Math.max(0, px - reach); x <= Math.min(width - 1, px + reach); x++) {
      const far = (x - px) ** 2 + (y - py) ** 2;
      if (far < near && ink(y * width + x)) (near = far), (start = y * width + x);
    }
  }
  if (start < 0) return null;

  // Everything that touches it (also by a corner), one dot after another.
  const seen = new Uint8Array(width * height);
  const todo = [start];
  seen[start] = 1;
  let [left, right, up, down, count] = [width, 0, height, 0, 0];
  const most = width * height * (sheet ? 0.6 : 0.3);
  while (todo.length) {
    const at = todo.pop()!;
    const [x, y] = [at % width, Math.floor(at / width)];
    if (++count > most) return null;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < up) up = y;
    if (y > down) down = y;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const [nx, ny] = [x + dx, y + dy];
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (!seen[next] && ink(next)) (seen[next] = 1), todo.push(next);
      }
    }
  }
  return { x: left, y: up, w: right - left + 1, h: down - up + 1, paper };
}

/**
 * Like `inkBox`, for a picture whose letters are still in it: what is found grows sideways over
 * its neighbours (closer than 0.6 of its height), so a click on a word takes the whole line of
 * words and not one letter.
 */
export function inkLine(data: Uint8ClampedArray, width: number, height: number, px: number, py: number, reach: number): { x: number; y: number; w: number; h: number; paper: [number, number, number] } | null {
  const first = inkBox(data, width, height, px, py, reach);
  if (!first) return null;
  const paper = first.paper;
  const ink = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return Math.abs(data[i] - paper[0]) + Math.abs(data[i + 1] - paper[1]) + Math.abs(data[i + 2] - paper[2]) > 60;
  };
  let box = { x: first.x, y: first.y, w: first.w, h: first.h };
  for (let round = 0; round < 300; round++) {
    const gap = Math.max(2, Math.round(box.h * 0.6));
    let hit: [number, number] | null = null;
    for (let step = 1; step <= gap && !hit; step++) {
      for (const x of [box.x + box.w - 1 + step, box.x - step]) {
        if (x < 0 || x >= width) continue;
        for (let y = box.y; y < box.y + box.h && !hit; y++) if (ink(x, y)) hit = [x, y];
      }
    }
    const more = hit && inkBox(data, width, height, hit[0], hit[1], 0, paper);
    if (!more) break;
    const [right, bottom] = [Math.max(box.x + box.w, more.x + more.w), Math.max(box.y + box.h, more.y + more.h)];
    box = { x: Math.min(box.x, more.x), y: Math.min(box.y, more.y), w: 0, h: 0 };
    box.w = right - box.x;
    box.h = bottom - box.y;
  }
  return { ...box, paper };
}

/**
 * Counts colours (in steps of 8, so nearly equal shades count as one) and names the commonest –
 * as the exact colour first seen of that shade, so a cover painted with it cannot be told from the paper.
 */
class Votes {
  private counts = new Map<number, number>();
  private exact = new Map<number, [number, number, number]>();
  add(data: Uint8ClampedArray, i: number) {
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    if (!this.exact.has(key)) this.exact.set(key, [data[i], data[i + 1], data[i + 2]]);
  }
  winner(): [number, number, number] {
    let top = 0;
    let key = -1;
    for (const [colour, count] of this.counts) if (count > top) (top = count), (key = colour);
    return this.exact.get(key) ?? [255, 255, 255]; // white, should there be no votes at all
  }
}

/** The paper of a whole page: the commonest colour of its picture (every 8th dot is looked at). */
export function paperOf(data: Uint8ClampedArray, width: number, height: number): [number, number, number] {
  const votes = new Votes();
  for (let y = 0; y < height; y += 8) for (let x = 0; x < width; x += 8) votes.add(data, (y * width + x) * 4);
  return votes.winner();
}

/** The size a picture gets when it is put on a page: its own, but no more than 60 % of the page. */
export function fitPicture(width: number, height: number, page: { w: number; h: number }): { w: number; h: number } {
  const scale = Math.min(1, (page.w * 0.6) / width, (page.h * 0.6) / height);
  return { w: Math.round(width * scale), h: Math.round(height * scale) };
}
