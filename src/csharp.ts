// What the editor knows about C# code without a language server: F12 / Ctrl+click goes to
// the definition (also into another file, e.g. InitializeComponent → Form1.Designer.cs),
// hovering shows the declaration with its /// comment, Shift+F12 lists the references and
// a small "N references" note sits above every method and type – as in Visual Studio.
// It works by name over the project's .cs files (see csharp-model.ts), so two things with
// the same name are not told apart; a real language server would be the next step.

import { invoke } from "@tauri-apps/api/core";
import type * as Monaco from "monaco-editor";
import { t } from "./i18n";
import { smartDefinition, smartHover, smartReferences, type Place } from "./lsp";
import { codeWords, declaredOn, declares, definitions, docAbove, signature, type Hit } from "./csharp-model";

type Host = {
  /** Folder of the project shown in the editor. */
  root(): string;
  /** Is this file open in the editor (so its text there, maybe unsaved, counts and not the disk)? */
  isOpen(path: string): boolean;
  /** Shows a file at a place (line from 0, column from 1). */
  open(path: string, line: number, column: number): void;
};

const MAX_PEEKED = 40; // files opened in memory for one list of references
const REFERENCES = "agentnook.references";

export function registerCSharp(monaco: typeof Monaco, host: Host) {
  const slashes = (path: string) => path.replace(/\\/g, "/");
  const uriOf = (path: string) => monaco.Uri.file(`${host.root()}/${path}`);
  /** Path of a model's file inside the project, or null for a file of another project. */
  function relative(uri: Monaco.Uri): string | null {
    const full = uri.path.replace(/^\//, "");
    const root = slashes(host.root()).replace(/\/$/, "") + "/";
    return full.toLowerCase().startsWith(root.toLowerCase()) ? full.slice(root.length) : null;
  }

  /** The file as a Monaco model: the open one as it is, any other fresh from the disk. */
  async function modelOf(path: string): Promise<Monaco.editor.ITextModel> {
    const uri = uriOf(path);
    const known = monaco.editor.getModel(uri);
    if (known && host.isOpen(path)) return known;
    const text = await invoke<string>("read_text_file", { root: host.root(), path });
    if (!known) return monaco.editor.createModel(text, undefined, uri);
    if (known.getValue() !== text) known.setValue(text);
    return known;
  }

  // Hover, the notes above methods and F12 often ask about the same name within a moment.
  const recent = new Map<string, { at: number; hits: Promise<Hit[]> }>();
  /** Every place in the project's code where the name stands (each with its whole line). */
  function occurrences(name: string): Promise<Hit[]> {
    const key = `${host.root()}|${name}`;
    const cached = recent.get(key);
    if (cached && Date.now() - cached.at < 2000) return cached.hits;
    const hits = find(name);
    recent.set(key, { at: Date.now(), hits });
    if (recent.size > 200) recent.clear();
    return hits;
  }
  async function find(name: string): Promise<Hit[]> {
    const root = host.root();
    // Files open in the editor are read from the editor (they may have unsaved changes), the rest from disk.
    const open = new Map<string, Monaco.editor.ITextModel>();
    for (const model of monaco.editor.getModels()) {
      const path = relative(model.uri);
      if (path && /\.cs$/i.test(path) && host.isOpen(path)) open.set(path.toLowerCase(), model);
    }
    const disk = await invoke<Hit[]>("search_text", { root, query: name, matchCase: true, wholeWord: true, ext: "cs", full: true });
    const lines = disk.filter((hit) => !open.has(hit.path.toLowerCase()));
    for (const model of open.values()) {
      const path = relative(model.uri)!;
      for (let i = 1; i <= model.getLineCount(); i++) {
        const text = model.getLineContent(i);
        if (text.includes(name)) lines.push({ path, line: i - 1, column: 0, text });
      }
    }
    // A line may hold the name several times; a name in a comment or a string does not count.
    return lines.flatMap((hit) => codeWords(hit.text, name).map((column) => ({ ...hit, column })));
  }

  const rangeOf = (hit: Hit, name: string) => new monaco.Range(hit.line + 1, hit.column + 1, hit.line + 1, hit.column + 1 + name.length);
  async function locations(hits: Hit[], name: string): Promise<Monaco.languages.Location[]> {
    const paths = [...new Set(hits.map((hit) => hit.path))].slice(0, MAX_PEEKED);
    const uris = new Map<string, Monaco.Uri>();
    for (const path of paths) uris.set(path, (await modelOf(path)).uri);
    return hits.flatMap((hit) => (uris.has(hit.path) ? [{ uri: uris.get(hit.path)!, range: rangeOf(hit, name) }] : []));
  }
  /** Places found by the language server, as Monaco wants them. */
  async function smartLocations(found: Place[]): Promise<Monaco.languages.Location[]> {
    const result: Monaco.languages.Location[] = [];
    for (const place of found.slice(0, 500)) {
      const known = result.find((other) => other.uri.toString() === uriOf(place.path).toString());
      const uri = known?.uri ?? (await modelOf(place.path)).uri;
      result.push({ uri, range: new monaco.Range(place.line + 1, place.column + 1, place.endLine + 1, place.endColumn + 1) });
    }
    return result;
  }
  async function definitionsAt(model: Monaco.editor.ITextModel, position: Monaco.Position) {
    const word = model.getWordAtPosition(position)?.word;
    const path = relative(model.uri);
    if (!word || !path) return null;
    return { name: word, path, found: definitions(await occurrences(word), word, path, position.lineNumber - 1) };
  }

  monaco.languages.registerDefinitionProvider("csharp", {
    async provideDefinition(model, position) {
      // The language server knows exactly; our own reading of the code is the fallback.
      const smart = await smartDefinition(model, position);
      if (smart) return smartLocations(smart);
      const at = await definitionsAt(model, position);
      return at ? locations(at.found, at.name) : null;
    },
  });

  monaco.languages.registerHoverProvider("csharp", {
    async provideHover(model, position) {
      const smart = await smartHover(model, position);
      if (smart) return { contents: smart.contents.map((value) => ({ value })), range: smart.range };
      const at = await definitionsAt(model, position);
      const first = at?.found[0];
      if (!at || !first) return null;
      const contents = [{ value: "```csharp\n" + signature(first.text) + "\n```" }];
      const lines = (await modelOf(first.path)).getLinesContent();
      const doc = docAbove(lines, first.line);
      if (doc) contents.push({ value: doc.replace(/[\\`*_{}[\]<>]/g, "\\$&") });
      if (first.path !== at.path) contents.push({ value: `*${first.path}:${first.line + 1}*` });
      return { contents };
    },
  });

  monaco.languages.registerReferenceProvider("csharp", {
    async provideReferences(model, position) {
      const smart = await smartReferences(model, position);
      if (smart) return smartLocations(smart);
      const word = model.getWordAtPosition(position)?.word;
      if (!word || !relative(model.uri)) return null;
      return locations(await occurrences(word), word);
    },
  });

  // Clicking "N references" puts the cursor on the name and opens the list of references there.
  monaco.editor.registerCommand(REFERENCES, (_accessor, uri: string, line: number, column: number) => {
    const editor = monaco.editor.getEditors().find((e) => e.getModel()?.uri.toString() === uri);
    if (!editor) return;
    editor.setPosition({ lineNumber: line, column });
    editor.focus();
    editor.trigger("references", "editor.action.referenceSearch.trigger", null);
  });
  monaco.languages.registerCodeLensProvider("csharp", {
    provideCodeLenses(model) {
      const lenses: Monaco.languages.CodeLens[] = [];
      if (!relative(model.uri)) return { lenses, dispose() {} };
      for (let i = 1; i <= model.getLineCount(); i++) {
        const found = declaredOn(model.getLineContent(i));
        if (found) lenses.push({ range: new monaco.Range(i, found.column + 1, i, found.column + 1 + found.name.length) });
      }
      return { lenses, dispose() {} };
    },
    // Counting means a search through the project, so it is done only for the notes in view.
    async resolveCodeLens(model, lens) {
      const name = model.getValueInRange(lens.range);
      const uses = (await occurrences(name)).filter((hit) => {
        const kind = declares(hit.text, hit.column, name);
        return kind !== "method" && kind !== "type";
      });
      lens.command = {
        id: REFERENCES,
        title: uses.length === 1 ? t("1 reference") : t("{0} references", uses.length),
        arguments: [model.uri.toString(), lens.range.startLineNumber, lens.range.startColumn],
      };
      return lens;
    },
  });

  // Monaco alone shows one file; a definition in another file is opened by the Files view (with its tab).
  monaco.editor.registerEditorOpener({
    openCodeEditor(source, resource, place) {
      if (source.getModel()?.uri.toString() === resource.toString()) return false; // same file: Monaco scrolls there itself
      const path = relative(resource);
      if (!path) return false;
      const line = place ? ("startLineNumber" in place ? place.startLineNumber : place.lineNumber) : 1;
      const column = place ? ("startColumn" in place ? place.startColumn : place.column) : 1;
      host.open(path, line - 1, column);
      return true;
    },
  });
}
