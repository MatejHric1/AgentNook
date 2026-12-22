// The code editor itself: Monaco, the editor part of VS Code (MIT licence).
// It is large, so this module is loaded only when the Files view is first opened (see files.ts).

import * as monaco from "monaco-editor";
import { formatXml } from "./format";
import { remember } from "./store";
import editorWorker from "monaco-editor/editor/editor.worker?worker";
import cssWorker from "monaco-editor/language/css/css.worker?worker";
import htmlWorker from "monaco-editor/language/html/html.worker?worker";
import jsonWorker from "monaco-editor/language/json/json.worker?worker";
import tsWorker from "monaco-editor/language/typescript/ts.worker?worker";

// Monaco checks code in background workers; this tells it which worker serves which language.
self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === "json") return new jsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new cssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new htmlWorker();
    if (label === "typescript" || label === "javascript") return new tsWorker();
    return new editorWorker();
  },
};

// The editor sees one file at a time, not the whole project, so "cannot find module" and similar
// errors would be false alarms. Typos in the syntax are still underlined.
// (The place of these settings moved between Monaco versions, hence the careful lookup.)
type TsDefaults = {
  setDiagnosticsOptions(options: { noSemanticValidation: boolean; noSyntaxValidation: boolean }): void;
  setModeConfiguration(options: Record<string, boolean>): void;
};
const anyMonaco = monaco as unknown as Record<string, Record<string, TsDefaults> | undefined>;
const ts = anyMonaco.typescript ?? (anyMonaco.languages as unknown as Record<string, Record<string, TsDefaults>>)?.typescript;
for (const defaults of [ts?.typescriptDefaults, ts?.javascriptDefaults]) {
  defaults?.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
}

/**
 * Monaco's own help for TypeScript and JavaScript (hovers, completion, errors – all from the one
 * open file) on or off. It is switched off while the real language server is ready (lsp.ts),
 * otherwise everything would show twice.
 */
export function builtInTs(on: boolean) {
  for (const defaults of [ts?.typescriptDefaults, ts?.javascriptDefaults]) {
    defaults?.setModeConfiguration({
      completionItems: on, hovers: on, definitions: on, references: on, diagnostics: on, signatureHelp: on,
      rename: on, codeActions: on, inlayHints: on,
      documentSymbols: true, documentHighlights: true, documentRangeFormattingEdits: true, onTypeFormattingEdits: true,
    });
  }
}

/** Takes the editor's colours from the window's theme, so it does not look like a foreign body. */
export function applyEditorTheme() {
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  monaco.editor.defineTheme("nook", {
    base: dark ? "vs-dark" : "vs",
    inherit: true,
    // Colours for what the C# language server tells us about each word (lsp.ts) – the ones
    // Visual Studio users know: types green-blue, methods sand, variables light blue.
    rules: (dark
      ? [["class", "4EC9B0"], ["struct", "86C691"], ["interface", "B8D7A3"], ["enum", "B8D7A3"], ["type", "4EC9B0"], ["typeParameter", "B8D7A3"],
         ["method", "DCDCAA"], ["function", "DCDCAA"], ["parameter", "9CDCFE"], ["variable", "9CDCFE"], ["enumMember", "D4D4D4"],
         ["property", "D4D4D4"], ["event", "D4D4D4"], ["namespace", "D4D4D4"]]
      : [["class", "2B91AF"], ["struct", "2B91AF"], ["interface", "2B91AF"], ["enum", "2B91AF"], ["type", "2B91AF"], ["typeParameter", "2B91AF"],
         ["method", "74531F"], ["function", "74531F"], ["parameter", "1F377F"], ["variable", "1F377F"], ["enumMember", "000000"],
         ["property", "000000"], ["event", "000000"], ["namespace", "000000"]]
    ).map(([token, foreground]) => ({ token, foreground })),
    colors: {
      "editor.background": color("--bg"),
      "editorGutter.background": color("--bg"),
      "editor.lineHighlightBackground": color("--raised"),
      "editorLineNumber.foreground": color("--muted"),
      "editorWidget.background": color("--surface"),
      "editorWidget.border": color("--line"),
      "focusBorder": color("--accent"),
    },
  });
  monaco.editor.setTheme("nook");
}

// XML has colours in Monaco but no "Format Document": ours lays it out like a browser shows it.
monaco.languages.registerDocumentFormattingEditProvider("xml", {
  provideDocumentFormattingEdits(model, options) {
    const text = formatXml(model.getValue().replace(/\r\n/g, "\n"), options.insertSpaces ? " ".repeat(options.tabSize) : "\t");
    return [{ range: model.getFullModelRange(), text }];
  },
});

const FONT_KEY = "agentnook.editor.font";

/**
 * Makes a code editor in `host`. Ctrl + mouse wheel makes its letters bigger or smaller – only
 * in this editor (Monaco's own wheel zoom changes every editor at once). Without `size` it is the
 * main editor: its size is kept for next time; otherwise `onSize` hears about each change.
 */
export function createEditor(host: HTMLElement, size?: number, onSize?: (size: number) => void): monaco.editor.IStandaloneCodeEditor {
  applyEditorTheme();
  const main = size === undefined;
  let now = Math.min(40, Math.max(8, size ?? (Number(localStorage.getItem(FONT_KEY)) || 13)));
  const made = build(host, now);
  host.addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    now = Math.min(40, Math.max(8, now + (event.deltaY < 0 ? 1 : -1)));
    made.updateOptions({ fontSize: now });
    if (main) remember(FONT_KEY, String(now));
    onSize?.(now);
  }, { capture: true, passive: false });
  return made;
}

function build(host: HTMLElement, fontSize: number): monaco.editor.IStandaloneCodeEditor {
  return monaco.editor.create(host, {
    model: null,
    automaticLayout: true, // follows the window when it is resized
    fontSize,
    minimap: { enabled: false }, // the window is narrow; the minimap would take a fifth of it
    scrollBeyondLastLine: false,
    renderWhitespace: "selection",
    tabSize: 2,
    "semanticHighlighting.enabled": true, // colours from the language server, where there is one
  });
}

export { monaco };
