// The code editor itself: Monaco, the editor part of VS Code (MIT licence).
// It is large, so this module is loaded only when the Files view is first opened (see files.ts).

import * as monaco from "monaco-editor";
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
type TsDefaults = { setDiagnosticsOptions(options: { noSemanticValidation: boolean; noSyntaxValidation: boolean }): void };
const anyMonaco = monaco as unknown as Record<string, Record<string, TsDefaults> | undefined>;
const ts = anyMonaco.typescript ?? (anyMonaco.languages as unknown as Record<string, Record<string, TsDefaults>>)?.typescript;
for (const defaults of [ts?.typescriptDefaults, ts?.javascriptDefaults]) {
  defaults?.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
}

/** Takes the editor's colours from the window's theme, so it does not look like a foreign body. */
export function applyEditorTheme() {
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  monaco.editor.defineTheme("nook", {
    base: dark ? "vs-dark" : "vs",
    inherit: true,
    rules: [],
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

export function createEditor(host: HTMLElement): monaco.editor.IStandaloneCodeEditor {
  applyEditorTheme();
  return monaco.editor.create(host, {
    model: null,
    automaticLayout: true, // follows the window when it is resized
    fontSize: 13,
    minimap: { enabled: false }, // the window is narrow; the minimap would take a fifth of it
    scrollBeyondLastLine: false,
    renderWhitespace: "selection",
    tabSize: 2,
  });
}

export { monaco };
