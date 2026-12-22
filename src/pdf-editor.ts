// The PDF editor: a large pop-up showing the pages of a PDF, where you can put text, pictures
// and covering boxes on a page, add, move and delete pages, and save. The rules (what a saved
// file looks like, how the added things are found again) are in pdf-model.ts; pdf.js only
// draws the pages of the file as a background. Loaded on first use – the libraries are big.

import { invoke } from "@tauri-apps/api/core";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { t } from "./i18n";
import { A4, type FontFamily, type Item, type Page, type Piece, type TextItem, fitPicture, inkBox, inkLine, liftText, openPdf, paperOf, textLines, writePdf } from "./pdf-model";
import { closePopup, guardPopup, openPopup } from "./popup";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const FAMILY: Record<FontFamily, string> = { sans: "Arial, sans-serif", serif: '"Times New Roman", serif', mono: '"Courier New", monospace' };
const FONT_NAMES: [FontFamily, string][] = [["sans", "Arial"], ["serif", "Times New Roman"], ["mono", "Courier New"]];

const whole = (root: string, path: string) => `${root}\\${path.replace(/\//g, "\\")}`;
const fontFile = async (name: string) => new Uint8Array(await invoke<ArrayBuffer>("read_font", { name }));

/** Writes the bytes into the project. They travel as the raw body; the place goes in headers (escaped, headers are ASCII only). */
function store(root: string, path: string, bytes: Uint8Array) {
  return invoke("write_bytes", bytes, { headers: { root: encodeURIComponent(root), path: encodeURIComponent(path) } });
}

/** Creates a PDF with one empty A4 page at `path` of the project. */
export async function createPdf(root: string, path: string) {
  await store(root, path, await writePdf(null, [{ from: null, ...A4, items: [], locked: false }], fontFile));
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(label: string, title = "", className = "icon"): HTMLButtonElement {
  const node = el("button", className, label);
  node.type = "button";
  if (title) node.title = title;
  return node;
}

/** Reads a picture file into what a PDF can hold: PNG stays PNG (it may be see-through), the rest becomes JPEG; at most 1600 points wide or high. */
async function readPicture(file: Blob): Promise<{ data: string; mime: "image/png" | "image/jpeg"; w: number; h: number }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = el("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const mime = file.type === "image/png" ? "image/png" : "image/jpeg";
  const url = canvas.toDataURL(mime, 0.9);
  return { data: url.slice(url.indexOf(",") + 1), mime, w: canvas.width, h: canvas.height };
}

/** Opens the editor on a PDF of the project (`path` inside `root`, with forward slashes). */
export async function openPdfEditor(root: string, path: string) {
  const name = path.split("/").pop()!;
  const body = openPopup(name);
  const box = body.parentElement!;
  box.classList.add("document", "pdf-edit");
  const note = el("p", "pdf-note", t("Opening…"));
  body.append(note);

  let base: Uint8Array | null = null;
  let pages: Page[] = [];
  let source: pdfjs.PDFDocumentProxy | null = null;
  try {
    const opened = await openPdf(new Uint8Array(await invoke<ArrayBuffer>("read_picture", { path: whole(root, path) })));
    base = opened.base;
    pages = opened.pages;
    // pdf.js hands the bytes over to its worker, so it gets a copy of its own.
    if (base) source = await pdfjs.getDocument({ data: base.slice() }).promise;
  } catch (error) {
    note.textContent = /encrypt/i.test(String(error)) ? t("This PDF is protected by a password and cannot be edited.") : t("This PDF could not be read.");
    return;
  }
  if (!box.isConnected) return; // closed while it was loading
  body.replaceChildren();

  // --- State ---
  let dirty = false;
  let zoom = 1; // screen points per PDF point
  let magnify = 1; // the reader's own zoom on top of it (Ctrl + mouse wheel)
  let lastDown: { item: Item | null; at: number } = { item: null, at: 0 }; // to tell a double click on an item
  let picked: { page: Page; item: Item } | null = null;
  let editing = false; // the picked text is being typed into
  let placing: "text" | "box" | "cut" | "tick" | null = null;
  // Something of the file itself that a click selected: still part of the page, nothing is
  // changed until it is dragged, deleted or copied. `line` = it is a line of text.
  type Held = { page: Page; x: number; y: number; w: number; h: number; paper: string; line?: Piece };
  let held: Held | null = null;
  let heldAt = 0; // when it was clicked, to tell a double click
  let current = 0; // the page that new pictures and pages go to
  const canvases = new Map<number, HTMLCanvasElement>(); // the drawn pages of the file, by their number in it
  const lines = new Map<number, Piece[]>(); // the lines of text the file has on each of its pages
  const nodes = new WeakMap<Item, HTMLElement>(); // where each item is drawn just now
  const shapes = new Map<number, ImageData>(); // each drawn page without its text: where shapes are looked for
  const papers = new Map<number, [number, number, number]>(); // the paper colour of each drawn page
  type Area = { x: number; y: number; w: number; h: number; paper: [number, number, number] };
  const areas = new Map<number, Area[]>(); // the big coloured areas already found on a page (in dots)

  // --- The bar ---
  const bar = el("div", "pdf-bar");
  const pointer = button(t("Select"), t("The ordinary mouse: pick, move and edit things (Esc)"));
  const addText = button(t("Text"), t("Click on the page where the text should be"));
  const addPicture = button(t("Picture"), t("Put a picture on the page (also Ctrl+V)"));
  const addBox = button(t("Cover"), t("Draw a box over something on the page, to hide it or write over it"));
  const addCut = button(t("Cut out"), t("Draw a frame around something on the page: it becomes a picture you can move"));
  const addTick = button("✓", t("Put a check mark where you click (into a check box)"));
  const addPage = button(t("New page"), t("Add an empty page after this one"));
  const fontPick = el("select", "pdf-font");
  for (const [value, label] of FONT_NAMES) fontPick.append(new Option(label, value));
  const sizeBox = el("input", "pdf-size");
  sizeBox.type = "number";
  sizeBox.min = "4";
  sizeBox.max = "200";
  sizeBox.title = t("Size of the letters");
  const bold = button("B", t("Bold"), "icon pdf-bold");
  const color = el("input", "pdf-color");
  color.type = "color";
  color.title = t("Colour");
  const remove = button(t("Delete"), t("Delete the selected thing (Delete)"));
  const back = button("↶", t("Step back (Ctrl+Z)"));
  const forth = button("↷", t("Step forward (Ctrl+Y)"));
  const copy = button(t("Copy"), t("Make a copy of the selected thing (Ctrl+D)"));
  const hint = el("span", "pdf-hint");
  const save = button(t("Save"), "Ctrl+S", "primary pdf-save");
  const style = el("span", "pdf-style");
  style.append(fontPick, sizeBox, bold, color, copy, remove);
  bar.append(back, forth, pointer, addText, addPicture, addTick, addBox, addCut, addPage, style, hint, save);
  const scroll = el("div", "pdf-scroll");
  body.append(bar, scroll);
  const filePick = el("input");
  filePick.type = "file";
  filePick.accept = "image/png,image/jpeg,image/webp,image/gif,image/bmp";

  const say = (text: string) => (hint.textContent = text);
  // --- Step back and forward ---
  // Every change leaves the state before it on `undone`. A state is a copy of the pages and
  // their items; the long texts in it (pictures) are shared, not copied, so it costs little.
  const snap = (): Page[] => pages.map((page) => ({ ...page, items: page.items.map((item) => ({ ...item })) }));
  let last = snap(); // the state after the latest change
  const undone: Page[][] = [];
  const redone: Page[][] = [];
  const changed = () => {
    dirty = true;
    save.disabled = false;
    undone.push(last);
    if (undone.length > 200) undone.shift();
    redone.length = 0;
    last = snap();
    back.disabled = false;
    forth.disabled = true;
  };
  function travel(from: Page[][], to: Page[][]) {
    if (editing) return; // while typing, Ctrl+Z belongs to the text
    const state = from.pop();
    if (!state) return;
    to.push(last);
    last = state;
    pages = state;
    last = snap(); // `pages` will be changed in place: the kept state must stay its own copy
    picked = null;
    held = null;
    current = Math.min(current, pages.length - 1);
    dirty = true;
    say("");
    render();
    box.focus({ preventScroll: true });
  }

  function renderBar() {
    const item = picked?.item;
    style.hidden = !item && !held;
    for (const node of [fontPick, sizeBox, bold]) node.hidden = item?.kind !== "text";
    color.hidden = !item || item.kind === "image";
    if (item?.kind === "text") {
      fontPick.value = item.font;
      sizeBox.value = String(item.size);
      bold.setAttribute("aria-pressed", String(item.bold));
    }
    if (item && item.kind !== "image") color.value = item.color;
    addText.setAttribute("aria-pressed", String(placing === "text"));
    pointer.setAttribute("aria-pressed", String(!placing));
    addBox.setAttribute("aria-pressed", String(placing === "box"));
    addCut.setAttribute("aria-pressed", String(placing === "cut"));
    addTick.setAttribute("aria-pressed", String(placing === "tick"));
    scroll.toggleAttribute("data-placing", !!placing);
    save.disabled = !dirty;
    back.disabled = !undone.length;
    forth.disabled = !redone.length;
  }

  // --- Drawing the pages ---

  /** The page of the file as a picture behind our layer (drawn once, then kept). */
  function background(page: Page): HTMLCanvasElement | null {
    if (page.from === null || !source) return null;
    const kept = canvases.get(page.from);
    if (kept) return kept;
    const canvas = el("canvas", "pdf-back");
    canvases.set(page.from, canvas);
    void source.getPage(page.from + 1).then(async (shown) => {
      const viewport = shown.getViewport({ scale: zoom * Math.max(1, window.devicePixelRatio) * 1.5 });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await shown.render({ canvas, canvasContext: canvas.getContext("2d")!, viewport }).promise;
      // The text of the page, with places: a double click on a line lifts it off the page.
      const plain = shown.getViewport({ scale: 1 });
      const content = await shown.getTextContent();
      const pieces: Piece[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const at = pdfjs.Util.transform(plain.transform, item.transform);
        if (Math.abs(at[1]) > 0.01 || Math.abs(at[2]) > 0.01) continue; // slanted or turned text stays where it is
        const family = content.styles[item.fontName]?.fontFamily ?? "";
        let name = "";
        try {
          name = String((shown.commonObjs.get(item.fontName) as { name?: string } | null)?.name ?? "");
        } catch {
          // the font is not loaded: its weight stays unknown
        }
        pieces.push({ text: item.str, x: at[4], base: at[5], size: Math.hypot(at[2], at[3]), w: item.width, font: /mono|courier/i.test(family + name) ? "mono" : /sans|arial|helvet/i.test(family + name) ? "sans" : /serif|times/i.test(family + name) ? "serif" : "sans", bold: /bold|black|heavy|semibold|demi/i.test(name) });
      }
      // Is a line bold? The file rarely says so; its width does: it is compared with the same
      // words measured in our regular and in our bold letters.
      const ruler = el("canvas").getContext("2d")!;
      const joined = textLines(pieces);
      for (const line of joined) {
        const wide = (weight: number) => {
          ruler.font = `${weight} ${line.size}px ${FAMILY[line.font]}`;
          return ruler.measureText(line.text).width;
        };
        if (!line.bold && line.text.length > 2) line.bold = Math.abs(wide(700) - line.w) < Math.abs(wide(400) - line.w);
      }
      lines.set(page.from!, joined);
      // For finding shapes the letters are painted over with the colour beside them: a double
      // click next to a word should take the line under it, not one letter.
      const picture = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      const dots = canvas.width / page.w;
      for (const line of joined) {
        const [x0, y0] = [Math.max(0, Math.floor((line.x - 1) * dots)), Math.max(0, Math.floor((line.base - line.size * 0.95) * dots))];
        const [x1, y1] = [Math.min(canvas.width, Math.ceil((line.x + line.w + 1) * dots)), Math.min(canvas.height, Math.ceil((line.base + line.size * 0.35) * dots))];
        const beside = (Math.min(canvas.height - 1, Math.round((y0 + y1) / 2)) * canvas.width + Math.max(0, x0 - 3)) * 4;
        const paper = picture.data.slice(beside, beside + 4);
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) picture.data.set(paper, (y * canvas.width + x) * 4);
      }
      shapes.set(page.from!, picture);
      const layer = canvas.parentElement?.querySelector<HTMLElement>(".pdf-layer");
      if (layer) ghosts(page, layer);
    }).catch(() => {});
    return canvas;
  }

  /** "#rrggbb" of one dot of the drawn page (x, y in page points). */
  function dot(canvas: HTMLCanvasElement, page: Page, x: number, y: number): [number, number, number] {
    const scale = canvas.width / page.w;
    const data = canvas.getContext("2d")!.getImageData(Math.max(0, Math.min(canvas.width - 1, Math.round(x * scale))), Math.max(0, Math.min(canvas.height - 1, Math.round(y * scale))), 1, 1).data;
    return [data[0], data[1], data[2]];
  }
  const hexOf = (rgb: number[]) => `#${rgb.map((part) => part.toString(16).padStart(2, "0")).join("")}`;

  /** The colour of the paper around a rectangle of the page, and of the ink in it (the dot that differs most). */
  function colours(page: Page, x: number, y: number, w: number, h: number): { paper: string; ink: string } {
    const canvas = page.from === null ? null : canvases.get(page.from);
    if (!canvas?.width) return { paper: "#ffffff", ink: "#000000" };
    const paper = dot(canvas, page, x - 1.5, y + h / 2);
    const scale = canvas.width / page.w;
    const [left, top] = [Math.max(0, Math.round(x * scale)), Math.max(0, Math.round(y * scale))];
    const data = canvas.getContext("2d")!.getImageData(left, top, Math.max(1, Math.min(canvas.width - left, Math.round(w * scale))), Math.max(1, Math.min(canvas.height - top, Math.round(h * scale)))).data;
    let ink = paper;
    let far = 60; // closer than this to the paper is not ink
    for (let i = 0; i < data.length; i += 4) {
      const away = Math.abs(data[i] - paper[0]) + Math.abs(data[i + 1] - paper[1]) + Math.abs(data[i + 2] - paper[2]);
      if (away > far) (far = away), (ink = [data[i], data[i + 1], data[i + 2]]);
    }
    return { paper: hexOf(paper), ink: ink === paper ? "#000000" : hexOf(ink) };
  }

  /** The frame of a line of the file's text, as something that can be held. */
  const lineFrame = (page: Page, line: Piece): Held => ({ page, x: line.x - 1, y: line.base - line.size * 0.95, w: line.w + 2, h: line.size * 1.3, paper: "#ffffff", line });

  /** Invisible frames over the file's own lines of text: they light up under the mouse; a click selects the line, a double click lifts it to be rewritten. */
  function ghosts(page: Page, layer: HTMLElement) {
    if (page.from === null || page.locked) return;
    for (const old of layer.querySelectorAll(".pdf-ghost")) old.remove();
    const covers = page.items.filter((item) => item.kind === "box");
    for (const line of lines.get(page.from) ?? []) {
      // A line under a cover is gone from the page (lifted, deleted or moved away with its background).
      const [mx, my] = [line.x + line.w / 2, line.base - line.size * 0.3];
      if (covers.some((item) => mx >= item.x && mx <= item.x + item.w && my >= item.y && my <= item.y + item.h)) continue;
      const ghost = el("i", "pdf-ghost");
      ghost.title = t("Click to select, drag to move, double click to rewrite");
      Object.assign(ghost.style, { left: `${line.x - 1}px`, top: `${line.base - line.size * 0.95}px`, width: `${line.w + 2}px`, height: `${line.size * 1.3}px` });
      ghost.addEventListener("contextmenu", (event) => thingMenu(event, lineFrame(page, line)));
      ghost.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || placing) return;
        event.stopPropagation();
        event.preventDefault();
        grab(event, lineFrame(page, line));
      });
      layer.prepend(ghost);
    }
  }

  /** Cuts a rectangle out of the drawn page: a covering box where it was and a picture of it that can be moved. */
  function cutOut(page: Page, cover: Item & { kind: "box" }, paper?: string): Item | null {
    const canvas = page.from === null ? null : canvases.get(page.from);
    if (!canvas?.width) return null;
    const scale = canvas.width / page.w;
    const piece = el("canvas");
    piece.width = Math.max(1, Math.round(cover.w * scale));
    piece.height = Math.max(1, Math.round(cover.h * scale));
    const pen = piece.getContext("2d")!;
    pen.drawImage(canvas, Math.round(cover.x * scale), Math.round(cover.y * scale), piece.width, piece.height, 0, 0, piece.width, piece.height);
    // What was lifted from here earlier is still in the page's picture, under its cover: the
    // covers come along, or a heading moved away before would be in the cut-out a second time.
    for (const item of page.items) {
      if (item.kind !== "box" || !item.fixed || item === cover) continue;
      pen.fillStyle = item.color;
      pen.fillRect((item.x - cover.x) * scale, (item.y - cover.y) * scale, item.w * scale, item.h * scale);
    }
    const url = piece.toDataURL("image/png");
    cover.color = paper ?? hexOf(dot(canvas, page, cover.x + 1, cover.y + 1));
    return { kind: "image", x: cover.x, y: cover.y, w: cover.w, h: cover.h, data: url.slice(url.indexOf(",") + 1), mime: "image/png", src: { from: page.from!, x: cover.x, y: cover.y, w: cover.w } };
  }

  /** The drawn thing of the file at a point of a page (in points, with one point of room around it), or null. */
  function thingAt(page: Page, x: number, y: number): { x: number; y: number; w: number; h: number; paper: string } | null {
    const picture = page.from === null || page.locked ? null : shapes.get(page.from);
    if (!picture) return null;
    const scale = picture.width / page.w;
    // Something already lifted is not found a second time: its place is covered now.
    const covered = page.items.some((item) => item.kind === "box" && x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h);
    if (covered) return null;
    const [px, py] = [Math.round(x * scale), Math.round(y * scale)];
    let found: Area | null = inkBox(picture.data, picture.width, picture.height, px, py, Math.round(8 * scale));
    const small = !!found;
    if (!found && px >= 0 && py >= 0 && px < picture.width && py < picture.height) {
      // Nothing small here. Then perhaps the point is inside something big: a coloured band, a
      // tinted box. Those are told from the paper of the whole page.
      let sheet = papers.get(page.from!);
      if (!sheet) papers.set(page.from!, (sheet = paperOf(picture.data, picture.width, picture.height)));
      const at = (py * picture.width + px) * 4;
      const tinted = Math.abs(picture.data[at] - sheet[0]) + Math.abs(picture.data[at + 1] - sheet[1]) + Math.abs(picture.data[at + 2] - sheet[2]) > 36;
      if (tinted) {
        // Found once, remembered: the mouse asks again with every move over it.
        const known = areas.get(page.from!) ?? [];
        found = known.find((area) => px >= area.x && py >= area.y && px < area.x + area.w && py < area.y + area.h) ?? null;
        if (!found) {
          found = inkBox(picture.data, picture.width, picture.height, px, py, 1, sheet);
          if (found) areas.set(page.from!, [...known, found]);
        }
      }
    }
    if (!found) return null;
    // Found from beside a cover (the mouse reaches 8 points): the thing under that cover is no longer there.
    const [cx, cy] = [(found.x + found.w / 2) / scale, (found.y + found.h / 2) / scale];
    if (page.items.some((item) => item.kind === "box" && cx >= item.x && cx <= item.x + item.w && cy >= item.y && cy <= item.y + item.h)) return null;
    // Room around it, so the soft edge of the drawing is taken along too (more for a big tinted area, whose edge fades into the paper).
    const room = small ? 1 : 2;
    return { x: Math.floor(found.x / scale - room), y: Math.floor(found.y / scale - room), w: Math.ceil(found.w / scale + room * 2), h: Math.ceil(found.h / scale + room * 2), paper: hexOf(found.paper) };
  }

  /** Shows, while the mouse moves over a page, the frame of the thing a double click would pick up. */
  function hover(event: PointerEvent, page: Page, sheet: HTMLElement) {
    const layer = sheet.querySelector<HTMLElement>(".pdf-layer")!;
    let frame = layer.querySelector<HTMLElement>(".pdf-hover");
    const target = event.target as HTMLElement;
    if (target.closest(".pdf-image")) return; // a picture shows its own frame, of what is inside it
    let found = placing || event.buttons || target.closest(".pdf-item, .pdf-ghost") ? null : thingAt(page, ...pointOn(sheet, event));
    if (found && held && held.page === page && held.x === found.x && held.y === found.y) found = null; // already framed
    if (!found) return void frame?.remove();
    if (!frame) {
      frame = el("i", "pdf-hover");
      layer.append(frame);
    }
    Object.assign(frame.style, { left: `${found.x}px`, top: `${found.y}px`, width: `${found.w}px`, height: `${found.h}px` });
  }

  /** What covers a held thing where it was, and the item that takes its place (a text, or a picture of it). */
  function parts(thing: Held): [Item & { kind: "box" }, Item] | null {
    if (thing.line) {
      const tone = colours(thing.page, thing.x, thing.y, thing.w, thing.h);
      return liftText(thing.line, thing.page, tone.paper, tone.ink) as [Item & { kind: "box" }, Item];
    }
    const cover: Item & { kind: "box" } = { kind: "box", x: thing.x, y: thing.y, w: thing.w, h: thing.h, color: "#ffffff", fixed: true };
    const piece = cutOut(thing.page, cover, thing.paper);
    return piece ? [cover, piece] : null;
  }

  /** Takes the held thing off the page: from now on it is an item of ours, where it was is covered. */
  function lift(thing: Held, write: boolean): Item | null {
    const made = parts(thing);
    if (!made) return null;
    commitText();
    putLifted(thing.page, made[0], made[1]);
    picked = { page: thing.page, item: made[1] };
    editing = write && made[1].kind === "text";
    held = null;
    say(editing ? "" : made[1].kind === "image" && made[1].w > 60 ? t("Drag it where it should be. A double click on something in it (a text, a line) takes that out.") : t("Drag it where it should be; Delete removes it from the page."));
    changed();
    render();
    if (!editing) box.focus({ preventScroll: true });
    return made[1];
  }

  /** Draws the frame of the held thing (without drawing everything again: a double click must still find its target). */
  function showHeld() {
    for (const old of scroll.querySelectorAll(".pdf-held")) old.remove();
    if (!held) return;
    const layer = scroll.querySelectorAll<HTMLElement>(".pdf-layer")[pages.indexOf(held.page)];
    if (!layer) return;
    const frame = el("i", "pdf-held");
    Object.assign(frame.style, { left: `${held.x}px`, top: `${held.y}px`, width: `${held.w}px`, height: `${held.h}px` });
    layer.append(frame);
    layer.querySelector(".pdf-hover")?.remove();
  }

  /**
   * A press on something of the file itself. A click selects it (Delete then removes it, the
   * bar can copy it), dragging takes it off the page and moves it, a second click right after
   * the first lifts it – a text to be rewritten.
   */
  function grab(event: PointerEvent, thing: Held) {
    current = pages.indexOf(thing.page);
    const again = held && held.page === thing.page && held.x === thing.x && held.y === thing.y && performance.now() - heldAt < 450;
    if (again) return void lift(thing, true);
    commitText();
    const redraw = !!picked || editing;
    picked = null;
    editing = false;
    held = thing;
    heldAt = performance.now();
    say(t("Drag it to move it, Delete removes it, \"Copy\" makes another one."));
    if (redraw) render();
    else (showHeld(), renderBar());
    box.focus({ preventScroll: true });
    let item: Item | null = null;
    let move: ((dx: number, dy: number) => void) | null = null;
    let failed = false;
    drag(event, (dx, dy, done) => {
      if (failed) return;
      if (!item) {
        if (Math.hypot(dx, dy) * zoom < 4) return; // a click with a shaky hand is not a drag
        item = lift(thing, false);
        if (!item) return void (failed = true);
        move = mover(thing.page, item);
      }
      move?.(dx, dy);
      if (done) changed();
    });
  }

  /** The dots of a picture item, kept while its picture stays the same (looked into with every move of the mouse). */
  const opened = new WeakMap<Item, { data: string; canvas: HTMLCanvasElement; pen: CanvasRenderingContext2D; picture: ImageData }>();
  function dotsOf(item: Item & { kind: "image" }, node: HTMLElement) {
    const kept = opened.get(item);
    if (kept?.data === item.data) return kept;
    const shown = node.querySelector("img");
    if (!shown?.naturalWidth) return null;
    const canvas = el("canvas");
    canvas.width = shown.naturalWidth;
    canvas.height = shown.naturalHeight;
    const pen = canvas.getContext("2d", { willReadFrequently: true })!;
    pen.drawImage(shown, 0, 0);
    const made = { data: item.data, canvas, pen, picture: pen.getImageData(0, 0, canvas.width, canvas.height) };
    opened.set(item, made);
    return made;
  }

  /**
   * The smaller thing inside a picture item under the mouse: a line of the page's text (a
   * picture cut out of the page still knows where from) or a drawn thing. `x`…`h` is its
   * frame on the page in points, `dots` the same in the picture's own dots.
   */
  function innerAt(page: Page, item: Item & { kind: "image" }, node: HTMLElement, clientX: number, clientY: number) {
    if (item.w <= 30 || item.h <= 30) return null;
    const got = dotsOf(item, node);
    if (!got) return null;
    const { canvas, picture } = got;
    const frame = node.getBoundingClientRect();
    const [sx, sy] = [canvas.width / item.w, canvas.height / item.h]; // dots of the picture per point of the page
    const [px, py] = [(clientX - frame.left) / zoom, (clientY - frame.top) / zoom];
    const found = inkLine(picture.data, canvas.width, canvas.height, px * sx, py * sy, Math.round(6 * sx));
    if (!found || found.w * found.h > canvas.width * canvas.height * 0.8) return null;
    const src = item.src;
    if (src && page.from === src.from) {
      const grown = item.w / src.w;
      const [ox, oy] = [src.x + px / grown, src.y + py / grown];
      const line = (lines.get(src.from) ?? []).find((one) => ox >= one.x - 1 && ox <= one.x + one.w + 1 && oy >= one.base - one.size * 0.95 && oy <= one.base + one.size * 0.35);
      if (line) return { got, sx, sy, line, grown, x: item.x + (line.x - 1 - src.x) * grown, y: item.y + (line.base - line.size * 0.95 - src.y) * grown, w: (line.w + 2) * grown, h: line.size * 1.3 * grown, dots: found, paper: found.paper };
    }
    const [x, y] = [Math.max(0, found.x - 2), Math.max(0, found.y - 2)];
    const dots = { x, y, w: Math.min(canvas.width - x, found.w + 4), h: Math.min(canvas.height - y, found.h + 4) };
    return { got, sx, sy, line: null, grown: 1, x: item.x + dots.x / sx, y: item.y + dots.y / sy, w: dots.w / sx, h: dots.h / sy, dots, paper: found.paper };
  }

  /**
   * A double click inside a picture that was taken off the page: the smaller thing under the
   * mouse comes out of it – a line of text as real text to be rewritten, anything else as a
   * picture of its own – and its place in the bigger picture is painted with the colour around it.
   * What came out lies on the bigger picture, so it still moves along with it.
   */
  function takeOut(page: Page, item: Item & { kind: "image" }, node: HTMLElement, event: MouseEvent) {
    const inner = innerAt(page, item, node, event.clientX, event.clientY);
    if (!inner) return say(t("Nothing smaller to take out of this picture here."));
    const { canvas, pen } = inner.got;
    const tenth = (value: number) => Math.round(value * 10) / 10;
    const keep = () => {
      const whole = canvas.toDataURL("image/png");
      item.data = whole.slice(whole.indexOf(",") + 1);
      item.mime = "image/png";
      opened.set(item, { ...inner.got, data: item.data, picture: pen.getImageData(0, 0, canvas.width, canvas.height) });
    };
    commitText();
    let out: Item;
    if (inner.line && item.src) {
      const [line, src, grown] = [inner.line, item.src, inner.grown];
      const tone = colours(page, line.x - 1, line.base - line.size * 0.95, line.w + 2, line.size * 1.3);
      const [cover, words] = liftText(line, page, tone.paper, tone.ink);
      pen.fillStyle = tone.paper;
      pen.fillRect((cover.x - src.x) * grown * inner.sx, (cover.y - src.y) * grown * inner.sy, cover.w * grown * inner.sx, cover.h * grown * inner.sy);
      Object.assign(words, { x: tenth(item.x + (words.x - src.x) * grown), y: tenth(item.y + (words.y - src.y) * grown), w: Math.round(words.w * grown), size: tenth(words.size * grown) });
      out = words;
    } else {
      const { x, y, w, h } = inner.dots;
      const piece = el("canvas");
      piece.width = w;
      piece.height = h;
      piece.getContext("2d")!.drawImage(canvas, x, y, w, h, 0, 0, w, h);
      pen.fillStyle = hexOf(inner.paper);
      pen.fillRect(x, y, w, h);
      const part = piece.toDataURL("image/png");
      out = { kind: "image", x: tenth(inner.x), y: tenth(inner.y), w: tenth(inner.w), h: tenth(inner.h), data: part.slice(part.indexOf(",") + 1), mime: "image/png" };
    }
    keep();
    page.items.push(out);
    picked = { page, item: out };
    editing = out.kind === "text";
    say(editing ? "" : t("Taken out of the bigger picture: it moves on its own now."));
    changed();
    render();
    if (!editing) box.focus({ preventScroll: true });
  }

  // --- What lies on what ---

  /** A point of an item that says where it lies (near its top left: a text can be much wider than its words). */
  const anchor = (item: Item): [number, number] => (item.kind === "text" ? [item.x + 4, item.y + item.size * 0.6] : [item.x + item.w / 2, item.y + item.h / 2]);
  const fixedBox = (item: Item) => item.kind === "box" && !!item.fixed;
  /** Our things lying on a picture or a box (above it, inside its frame): they move when it moves. */
  function riders(page: Page, item: Item): Item[] {
    if (item.kind === "text" || fixedBox(item)) return [];
    const from = page.items.indexOf(item);
    return page.items.filter((one, i) => {
      if (i <= from || fixedBox(one)) return false;
      const [x, y] = anchor(one);
      return x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h;
    });
  }
  /** Moves an item and what lies on it, from where they are now: returns the function to call with the distance. */
  function mover(page: Page, item: Item) {
    const all = [item, ...riders(page, item)].map((one) => ({ one, x: one.x, y: one.y }));
    return (dx: number, dy: number) => {
      for (const { one, x, y } of all) {
        one.x = Math.round(x + dx);
        one.y = Math.round(y + dy);
        const node = nodes.get(one);
        if (node?.isConnected) Object.assign(node.style, { left: `${one.x}px`, top: `${one.y}px` });
      }
    };
  }
  /**
   * Puts a cover and what was lifted from under it on the page: the cover to the very bottom
   * (it is paper now, it must not hide what was added there), the lifted picture under our
   * things that lie on it (a text written over a band stays visible and moves with the band).
   */
  function putLifted(page: Page, cover: Item, piece: Item | null) {
    const bottom = page.items.reduce((at, one, i) => (fixedBox(one) ? i + 1 : at), 0);
    page.items.splice(bottom, 0, cover);
    if (!piece) return;
    const on = piece.kind === "text" ? -1 : page.items.findIndex((one, i) => {
      if (i <= bottom || fixedBox(one)) return false;
      const [x, y] = anchor(one);
      return x >= piece.x && x <= piece.x + piece.w && y >= piece.y && y <= piece.y + piece.h;
    });
    if (on < 0) page.items.push(piece);
    else page.items.splice(on, 0, piece);
  }

  /** Turns a picture a quarter of a turn (around its middle). */
  function turn(item: Item & { kind: "image" }, node: HTMLElement, right: boolean) {
    const shown = node.querySelector("img");
    if (!shown?.naturalWidth) return;
    const canvas = el("canvas");
    canvas.width = shown.naturalHeight;
    canvas.height = shown.naturalWidth;
    const pen = canvas.getContext("2d")!;
    pen.translate(canvas.width / 2, canvas.height / 2);
    pen.rotate(right ? Math.PI / 2 : -Math.PI / 2);
    pen.drawImage(shown, -shown.naturalWidth / 2, -shown.naturalHeight / 2);
    const url = canvas.toDataURL("image/png");
    const [mx, my] = [item.x + item.w / 2, item.y + item.h / 2];
    Object.assign(item, { data: url.slice(url.indexOf(",") + 1), mime: "image/png", w: item.h, h: item.w, x: Math.round(mx - item.h / 2), y: Math.round(my - item.w / 2) });
    delete item.src; // turned: the page's text no longer lies where the picture shows it
    changed();
    render();
  }

  /** In front of everything, or behind everything of ours (the covers of lifted things stay at the very bottom). */
  function restack(page: Page, item: Item, front: boolean) {
    page.items.splice(page.items.indexOf(item), 1);
    const bottom = page.items.filter((one) => one.kind === "box" && one.fixed).length ? page.items.reduce((at, one, i) => (one.kind === "box" && one.fixed ? i + 1 : at), 0) : 0;
    if (front) page.items.push(item);
    else page.items.splice(bottom, 0, item);
    changed();
    render();
  }

  // --- The menu of the right mouse button (our own: the browser's offers "Save image as") ---
  let menu: HTMLElement | null = null;
  const closeMenu = () => (menu?.remove(), (menu = null));
  function openMenu(event: MouseEvent, entries: [string, () => void][]) {
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
    if (!entries.length) return;
    menu = el("div", "design-menu pdf-menu");
    for (const [label, run] of entries) {
      const entry = button(label, "", "");
      entry.addEventListener("click", () => {
        closeMenu();
        run();
      });
      menu.append(entry);
    }
    const frame = box.getBoundingClientRect();
    Object.assign(menu.style, { left: `${Math.min(event.clientX - frame.left, frame.width - 230)}px`, top: `${Math.min(event.clientY - frame.top, frame.height - entries.length * 30 - 16)}px` });
    box.append(menu);
  }
  box.addEventListener("pointerdown", (event) => {
    if (menu && !menu.contains(event.target as Node)) closeMenu();
  }, true);

  /** The menu of an item of ours. */
  function itemMenu(event: MouseEvent, page: Page, item: Item) {
    if (placing) return event.preventDefault();
    if (picked?.item !== item) {
      commitText();
      held = null;
      picked = { page, item };
      editing = false;
      render();
    }
    const node = scroll.querySelector<HTMLElement>(".pdf-item[data-picked]");
    const entries: [string, () => void][] = [];
    if (item.kind === "text") entries.push([t("Rewrite the text"), () => ((editing = true), render())]);
    if (item.kind === "image" && node) {
      if (item.w > 30 && item.h > 30) entries.push([t("Take out what is under the mouse"), () => takeOut(page, item, node, event)]);
      entries.push([t("Turn right"), () => turn(item, node, true)], [t("Turn left"), () => turn(item, node, false)]);
    }
    entries.push([t("Copy"), duplicate], [t("Bring to front"), () => restack(page, item, true)], [t("Send to back"), () => restack(page, item, false)], [t("Delete"), removePicked]);
    openMenu(event, entries);
    box.focus({ preventScroll: true });
  }

  /** The menu of a thing of the page itself: it is selected first. */
  function thingMenu(event: MouseEvent, thing: Held | null) {
    if (placing || !thing) return event.preventDefault();
    commitText();
    const redraw = !!picked;
    picked = null;
    editing = false;
    held = thing;
    heldAt = 0;
    if (redraw) render();
    else (showHeld(), renderBar());
    box.focus({ preventScroll: true });
    openMenu(event, [
      [thing.line ? t("Rewrite the text") : t("Take it off the page to move it"), () => void lift(thing, true)],
      [t("Copy"), duplicate],
      [t("Delete"), erase],
    ]);
  }

  /** Removes the held thing from the page: all that is added is a cover in the colour of the paper. */
  function erase() {
    if (!held) return;
    const made = parts(held);
    if (!made) return;
    putLifted(held.page, made[0], null);
    held = null;
    say(t("Removed from the page."));
    changed();
    render();
    box.focus({ preventScroll: true });
  }

  /** A copy of what is selected, a little to the side: of an item of ours, or of a thing of the page (which stays where it is). */
  function duplicate() {
    commitText();
    let page: Page;
    let like: Item;
    if (held) {
      const made = parts(held);
      if (!made) return;
      [page, like] = [held.page, made[1]];
    } else if (picked && picked.page.items.includes(picked.item)) {
      [page, like] = [picked.page, picked.item];
    } else return;
    const item: Item = { ...like, x: Math.round(like.x + 12), y: Math.round(like.y + 12) };
    page.items.push(item);
    picked = { page, item };
    editing = false;
    held = null;
    say(t("Drag the copy where it should be."));
    changed();
    render();
    box.focus({ preventScroll: true });
  }

  /** A small picture of a check mark (drawn once), to put into check boxes. */
  let tickData = "";
  function tick(): string {
    if (tickData) return tickData;
    const canvas = el("canvas");
    canvas.width = canvas.height = 96;
    const pen = canvas.getContext("2d")!;
    pen.strokeStyle = "#111111";
    pen.lineWidth = 13;
    pen.lineCap = pen.lineJoin = "round";
    pen.beginPath();
    pen.moveTo(14, 52);
    pen.lineTo(38, 76);
    pen.lineTo(82, 20);
    pen.stroke();
    const url = canvas.toDataURL("image/png");
    return (tickData = url.slice(url.indexOf(",") + 1));
  }

  function render() {
    const keptScroll = scroll.scrollTop;
    // As wide as the window allows, but letters should not get huge on a wide screen.
    const widest = Math.max(...pages.map((page) => page.w), 1);
    zoom = Math.min(1.35, Math.max(0.3, (scroll.clientWidth - 60) / widest)) * magnify;
    scroll.replaceChildren();
    pages.forEach((page, index) => {
      const row = el("div", "pdf-row");
      const head = el("div", "pdf-page-bar");
      const label = el("span", "", t("Page {0} of {1}", String(index + 1), String(pages.length)));
      const up = button("↑", t("Move the page up"));
      const down = button("↓", t("Move the page down"));
      const gone = button("✕", t("Delete the page"));
      up.disabled = index === 0;
      down.disabled = index === pages.length - 1;
      gone.disabled = pages.length === 1;
      const swap = (to: number) => {
        [pages[index], pages[to]] = [pages[to], pages[index]];
        current = to;
        changed();
        render();
      };
      up.addEventListener("click", () => swap(index - 1));
      down.addEventListener("click", () => swap(index + 1));
      gone.addEventListener("click", () => {
        // A page with something on it is deleted on the second click.
        if ((page.from !== null || page.items.length) && !gone.dataset.ask) {
          gone.dataset.ask = "1";
          gone.textContent = t("Really delete?");
          return;
        }
        pages.splice(index, 1);
        if (picked?.page === page) picked = null;
        current = Math.min(current, pages.length - 1);
        changed();
        render();
      });
      head.append(label, up, down, gone);
      if (page.locked) head.append(el("small", "", t("This page is turned in the file: it can be moved or deleted, nothing can be put on it.")));

      const sheet = el("div", "pdf-page");
      sheet.style.width = `${page.w * zoom}px`;
      sheet.style.height = `${page.h * zoom}px`;
      sheet.toggleAttribute("data-current", index === current);
      const back = background(page);
      if (back) sheet.append(back);
      const layer = el("div", "pdf-layer");
      Object.assign(layer.style, { width: `${page.w}px`, height: `${page.h}px`, transform: `scale(${zoom})` });
      ghosts(page, layer);
      for (const item of page.items) layer.append(itemNode(page, item));
      sheet.append(layer);
      sheet.addEventListener("pointerdown", (event) => onPage(event, page, index, sheet));
      sheet.addEventListener("pointermove", (event) => hover(event, page, sheet));
      sheet.addEventListener("pointerleave", () => sheet.querySelector(".pdf-hover")?.remove());
      sheet.addEventListener("contextmenu", (event) => {
        const found = thingAt(page, ...pointOn(sheet, event));
        thingMenu(event, found && { page, ...found });
      });
      row.append(head, sheet);
      scroll.append(row);
    });
    scroll.scrollTop = keptScroll;
    showHeld();
    renderBar();
  }

  /** Where on the page (in its points) the mouse is. */
  function pointOn(sheet: HTMLElement, event: PointerEvent): [number, number] {
    const frame = sheet.getBoundingClientRect();
    return [(event.clientX - frame.left) / zoom, (event.clientY - frame.top) / zoom];
  }

  /** Follows the mouse from a press to the release; `move` gets how far it went, in page points. */
  function drag(event: PointerEvent, move: (dx: number, dy: number, done: boolean) => void) {
    const [startX, startY] = [event.clientX, event.clientY];
    const delta = (e: PointerEvent): [number, number] => [(e.clientX - startX) / zoom, (e.clientY - startY) / zoom];
    const onMove = (e: PointerEvent) => move(...delta(e), false);
    const onUp = (e: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      move(...delta(e), true);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  /** A press on the page itself (not on an item): places what the bar asked for, or drops the selection. */
  function onPage(event: PointerEvent, page: Page, index: number, sheet: HTMLElement) {
    if (event.button !== 0) return;
    const wasCurrent = current === index;
    current = index;
    if (placing && page.locked) return say(t("Nothing can be put on this page."));
    const [x, y] = pointOn(sheet, event);
    if (placing === "tick") {
      // Stays switched on: a form has many boxes to tick. Esc or the button ends it.
      const item: Item = { kind: "image", x: Math.round(x - 6), y: Math.round(y - 7), w: 13, h: 13, data: tick(), mime: "image/png" };
      page.items.push(item);
      picked = { page, item };
      changed();
      return render();
    }
    if (placing === "text") {
      const item: TextItem = { kind: "text", x: Math.round(x), y: Math.round(y - 8), w: Math.round(Math.max(80, Math.min(320, page.w - x - 24))), text: "", size: 12, bold: false, font: "sans", color: "#000000" };
      page.items.push(item);
      placing = null;
      picked = { page, item };
      editing = true;
      say("");
      changed();
      return render();
    }
    if (placing === "cut" && page.from === null) return say(t("There is nothing of the file on this page to cut out."));
    if (placing === "box" || placing === "cut") {
      const cutting = placing === "cut";
      event.preventDefault();
      const item: Item = { kind: "box", x, y, w: 0, h: 0, color: "#ffffff" };
      page.items.push(item);
      const node = itemNode(page, item);
      sheet.querySelector(".pdf-layer")!.append(node);
      return drag(event, (dx, dy, done) => {
        Object.assign(item, { x: Math.round(Math.min(x, x + dx)), y: Math.round(Math.min(y, y + dy)), w: Math.round(Math.abs(dx)), h: Math.round(Math.abs(dy)) });
        Object.assign(node.style, { left: `${item.x}px`, top: `${item.y}px`, width: `${item.w}px`, height: `${item.h}px` });
        if (!done) return;
        placing = null;
        // A plain click: a box of a usual size instead of nothing (and nothing at all when cutting).
        const tiny = item.w < 4 || item.h < 4;
        if (tiny && !cutting) Object.assign(item, { x: Math.round(x), y: Math.round(y), w: 140, h: 22 });
        const piece = cutting && !tiny && item.kind === "box" ? cutOut(page, item) : null;
        if (piece) page.items.push(piece);
        else if (cutting) page.items.splice(page.items.indexOf(item), 1);
        picked = cutting ? (piece ? { page, item: piece } : null) : { page, item };
        say("");
        changed();
        render();
      });
    }
    // Something of the file under the mouse: it is selected, and moved if the mouse drags on.
    const found = placing ? null : thingAt(page, x, y);
    if (found) {
      event.preventDefault();
      return grab(event, { page, ...found });
    }
    if (picked || held || !wasCurrent) {
      commitText();
      picked = null;
      held = null;
      editing = false;
      say("");
      render();
    }
  }

  /** The text being typed goes into its item; an item left empty is removed. */
  function commitText() {
    if (!picked || picked.item.kind !== "text" || !editing) return;
    const node = scroll.querySelector<HTMLElement>(".pdf-item[data-picked]");
    if (node) picked.item.text = node.innerText.replace(/\n$/, "");
    if (!picked.item.text.trim()) picked.page.items.splice(picked.page.items.indexOf(picked.item), 1);
  }

  function itemNode(page: Page, item: Item): HTMLElement {
    const node = el("div", `pdf-item pdf-${item.kind}`);
    nodes.set(item, node);
    if (item.kind === "box" && item.fixed) {
      // The cover of something lifted: part of the paper now. Moving it would show the original again.
      node.classList.add("pdf-fixed");
      Object.assign(node.style, { left: `${item.x}px`, top: `${item.y}px`, width: `${item.w}px`, height: `${item.h}px`, background: item.color });
      return node;
    }
    Object.assign(node.style, { left: `${item.x}px`, top: `${item.y}px`, width: `${item.w}px` });
    if (item.kind !== "text") node.style.height = `${item.h}px`;
    if (item.kind === "text") {
      Object.assign(node.style, { fontSize: `${item.size}px`, fontFamily: FAMILY[item.font], fontWeight: item.bold ? "700" : "400", color: item.color });
      node.textContent = item.text;
    } else if (item.kind === "image") {
      const picture = el("img");
      picture.src = `data:${item.mime};base64,${item.data}`;
      picture.draggable = false;
      // Its dots are read as soon as it is shown: a double click may come before the mouse ever moved over it.
      if (item.w > 30 && item.h > 30) picture.addEventListener("load", () => dotsOf(item, node));
      node.append(picture);
    } else {
      node.style.background = item.color;
    }
    const mine = picked?.item === item;
    if (mine) node.dataset.picked = "";
    if (mine && editing && item.kind === "text") {
      node.contentEditable = "plaintext-only";
      node.dataset.editing = "";
      node.addEventListener("input", () => {
        item.text = node.innerText.replace(/\n$/, "");
        changed();
      });
      // Once it is on the page: put the cursor in it.
      queueMicrotask(() => {
        node.focus({ preventScroll: true });
        const range = document.createRange();
        range.selectNodeContents(node);
        range.collapse(false);
        getSelection()?.removeAllRanges();
        getSelection()?.addRange(range);
      });
    }
    node.addEventListener("contextmenu", (event) => itemMenu(event, page, item));
    if (item.kind === "image") {
      // Over a picture taken off the page: the frame of what a double click would take out of it.
      const inside = (event: PointerEvent) => {
        const layer = node.parentElement;
        if (!layer) return;
        let frame = layer.querySelector<HTMLElement>(".pdf-hover");
        const found = placing || event.buttons ? null : innerAt(page, item, node, event.clientX, event.clientY);
        if (!found) return void frame?.remove();
        if (!frame) layer.append((frame = el("i", "pdf-hover")));
        Object.assign(frame.style, { left: `${found.x}px`, top: `${found.y}px`, width: `${found.w}px`, height: `${found.h}px` });
        node.title = t("Double click takes this out of the picture");
      };
      node.addEventListener("pointermove", inside);
      node.addEventListener("pointerleave", () => node.parentElement?.querySelector(".pdf-hover")?.remove());
    }
    node.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || placing) return;
      event.stopPropagation();
      if (mine && editing) return; // typing: the mouse places the cursor
      event.preventDefault();
      // A double click, told by the clock: the first click draws the page again (to show the
      // selection), so the browser's own "dblclick" would never reach this new node.
      const twice = lastDown.item === item && performance.now() - lastDown.at < 450;
      lastDown = { item, at: twice ? 0 : performance.now() };
      if (twice) {
        if (item.kind === "image" && item.w > 30 && item.h > 30) return takeOut(page, item, node, event);
        if (item.kind === "text") {
          picked = { page, item };
          editing = true;
          return render();
        }
      }
      current = pages.indexOf(page);
      if (!mine) {
        commitText();
        held = null;
        picked = { page, item };
        editing = false;
        render();
        box.focus({ preventScroll: true });
      }
      const move = mover(page, item);
      drag(event, (dx, dy, done) => {
        if (dx || dy) move(dx, dy);
        if (done && (dx || dy)) changed();
      });
    });
    if (mine && !editing) {
      // One handle in the corner: a picture keeps its proportions, a text only gets wider or narrower.
      const handle = el("i", "pdf-handle");
      handle.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        event.preventDefault();
        const [w, h] = [item.w, item.kind === "text" ? 0 : item.h];
        drag(event, (dx, dy, done) => {
          item.w = Math.round(Math.max(12, w + dx));
          if (item.kind === "image") item.h = Math.round((item.w * h) / w);
          else if (item.kind === "box") item.h = Math.round(Math.max(4, h + dy));
          node.style.width = `${item.w}px`;
          if (item.kind !== "text") node.style.height = `${item.h}px`;
          if (done) changed();
        });
      });
      node.append(handle);
    }
    return node;
  }

  // --- The bar's buttons ---

  const place = (what: "text" | "box" | "cut" | "tick", words: string) => {
    commitText();
    editing = false;
    picked = null;
    held = null;
    placing = placing === what ? null : what;
    say(placing ? words : "");
    render();
  };
  addText.addEventListener("click", () => place("text", t("Click on the page where the text should be.")));
  addBox.addEventListener("click", () => place("box", t("Draw the box with the mouse over what it should cover.")));
  addCut.addEventListener("click", () => place("cut", t("Draw a frame around what you want to move.")));
  addTick.addEventListener("click", () => place("tick", t("Click into each box you want ticked; \"Select\" or Esc ends it.")));
  pointer.addEventListener("click", () => {
    commitText();
    placing = null;
    editing = false;
    say("");
    render();
  });
  addPicture.addEventListener("click", () => filePick.click());
  filePick.addEventListener("change", () => {
    const file = filePick.files?.[0];
    filePick.value = "";
    if (file) void putPicture(file);
  });

  async function putPicture(file: Blob) {
    const page = pages[current];
    if (!page || page.locked) return say(t("Nothing can be put on this page."));
    try {
      const read = await readPicture(file);
      // A picture's points on the screen are 96 to an inch, a page's 72.
      const size = fitPicture(read.w * 0.75, read.h * 0.75, page);
      const item: Item = { kind: "image", x: Math.round((page.w - size.w) / 2), y: Math.round(Math.min(page.h - size.h, 60)), ...size, data: read.data, mime: read.mime };
      commitText();
      page.items.push(item);
      picked = { page, item };
      editing = false;
      changed();
      render();
    } catch {
      say(t("This picture could not be read."));
    }
  }

  addPage.addEventListener("click", () => {
    const like = pages[current];
    // The same size as the page it follows (A4 when that one is turned or missing).
    const size = like && !like.locked ? { w: like.w, h: like.h } : A4;
    pages.splice(current + 1, 0, { from: null, ...size, items: [], locked: false });
    current++;
    changed();
    render();
    // Scrolled by hand: `scrollIntoView` would also shift the pop-up itself under its own bar.
    const row = scroll.querySelectorAll(".pdf-row")[current];
    if (row) scroll.scrollTop += row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 10;
  });

  const restyle = (apply: (item: TextItem) => void) => {
    if (picked?.item.kind !== "text") return;
    commitText();
    if (!picked.page.items.includes(picked.item)) return;
    apply(picked.item);
    changed();
    render();
  };
  fontPick.addEventListener("change", () => restyle((item) => (item.font = fontPick.value as FontFamily)));
  sizeBox.addEventListener("change", () => restyle((item) => (item.size = Math.min(200, Math.max(4, Number(sizeBox.value) || 12)))));
  bold.addEventListener("click", () => restyle((item) => (item.bold = !item.bold)));
  color.addEventListener("input", () => {
    const item = picked?.item;
    if (!item || item.kind === "image") return;
    item.color = color.value;
    const node = scroll.querySelector<HTMLElement>(".pdf-item[data-picked]");
    if (node) node.style[item.kind === "text" ? "color" : "background"] = color.value;
    changed();
  });

  function removePicked() {
    if (held) return erase();
    if (!picked) return;
    picked.page.items.splice(picked.page.items.indexOf(picked.item), 1);
    picked = null;
    editing = false;
    changed();
    render();
  }
  remove.addEventListener("click", removePicked);
  copy.addEventListener("click", duplicate);
  back.addEventListener("click", () => travel(undone, redone));
  forth.addEventListener("click", () => travel(redone, undone));

  let saving = false;
  async function saveNow() {
    if (saving || !dirty) return;
    saving = true;
    commitText();
    say(t("Saving…"));
    try {
      await store(root, path, await writePdf(base, pages, fontFile));
      dirty = false;
      say(t("Saved."));
    } catch (error) {
      say(t(String(error)));
    }
    saving = false;
    renderBar();
  }
  save.addEventListener("click", () => void saveNow());

  // Ctrl + wheel: closer or further.
  scroll.addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    const part = scroll.scrollTop / Math.max(1, scroll.scrollHeight);
    magnify = Math.min(2.5, Math.max(0.4, magnify * (event.deltaY < 0 ? 1.1 : 1 / 1.1)));
    render();
    scroll.scrollTop = part * scroll.scrollHeight;
  }, { passive: false });

  // --- Keys, pasting, closing ---

  box.tabIndex = -1;
  box.addEventListener("keydown", (event) => {
    const typing = editing || (event.target instanceof HTMLElement && /^(INPUT|SELECT)$/.test(event.target.tagName));
    if (event.ctrlKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      event.stopPropagation();
      return void saveNow();
    }
    if (event.key === "Escape" && menu) {
      event.stopPropagation();
      return void closeMenu();
    }
    if (event.key === "Escape" && (placing || picked || held)) {
      // Esc first leaves what is going on; only the next one closes the editor.
      event.stopPropagation();
      commitText();
      placing = null;
      editing = false;
      picked = null;
      held = null;
      say("");
      render();
      return box.focus({ preventScroll: true });
    }
    if (!typing && event.ctrlKey && /^[zy]$/i.test(event.key)) {
      event.preventDefault();
      return event.key.toLowerCase() === "y" || event.shiftKey ? travel(redone, undone) : travel(undone, redone);
    }
    if (typing || (!picked && !held)) return;
    if (event.ctrlKey && event.key.toLowerCase() === "d") {
      event.preventDefault();
      return duplicate();
    }
    if (!picked) {
      // A thing of the page is only held: Delete removes it, nothing else applies yet.
      if (event.key === "Delete" || event.key === "Backspace") (event.preventDefault(), erase());
      return;
    }
    const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      removePicked();
    } else if (step[event.key]) {
      event.preventDefault();
      const by = event.shiftKey ? 10 : 1;
      mover(picked.page, picked.item)(step[event.key][0] * by, step[event.key][1] * by);
      changed();
      render();
    } else if (event.key === "Enter" && picked.item.kind === "text") {
      event.preventDefault();
      editing = true;
      render();
    }
  });
  box.addEventListener("paste", (event) => {
    const file = [...(event.clipboardData?.files ?? [])].find((one) => one.type.startsWith("image/"));
    if (!file || editing) return;
    event.preventDefault();
    void putPicture(file);
  });

  // Closing with unsaved changes asks once: the second try closes.
  let warned = false;
  guardPopup(() => {
    commitText();
    if (!dirty || warned) {
      void source?.loadingTask.destroy();
      return true;
    }
    warned = true;
    say(t("Not saved yet – save, or close once more to throw the changes away."));
    setTimeout(() => (warned = false), 4000);
    return false;
  });

  render();
  box.focus({ preventScroll: true });
  if (base && pages.some((page) => page.from !== null)) say(t("Click anything on the page to select it: drag moves it, Delete removes it, a double click rewrites a text."));
}

/** Closes the editor (used by tests and by whoever opens something else in its place). */
export const closePdfEditor = closePopup;
