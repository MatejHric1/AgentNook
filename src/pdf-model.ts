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
export type ImageItem = { kind: "image"; x: number; y: number; w: number; h: number; data: string; mime: "image/png" | "image/jpeg" };
/** A filled box: white by default, to cover something on the page before writing over it. */
export type BoxItem = { kind: "box"; x: number; y: number; w: number; h: number; color: string };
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

/** The size a picture gets when it is put on a page: its own, but no more than 60 % of the page. */
export function fitPicture(width: number, height: number, page: { w: number; h: number }): { w: number; h: number } {
  const scale = Math.min(1, (page.w * 0.6) / width, (page.h * 0.6) / height);
  return { w: Math.round(width * scale), h: Math.round(height * scale) };
}
