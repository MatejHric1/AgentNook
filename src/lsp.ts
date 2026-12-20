// The editor's side of the language servers (started by src-tauri/src/lsp.rs): csharp-ls for
// C# and typescript-language-server for TypeScript and JavaScript. A server knows the whole
// project and its libraries, so it can explain `Trim()`, complete members after a dot and
// report errors while typing. We speak the Language Server Protocol with it: requests with an
// `id` get an answer, notifications do not.
//
// One server of each kind runs per project folder. It starts when a file of its language is
// first opened there and stops when the project's tab is closed. Without the C# server (not
// installed, still loading, no answer) the editor falls back on its own simple reading of the
// code (csharp.ts); without the TypeScript one on what Monaco itself knows about a single file.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type * as Monaco from "monaco-editor";

export type LspState = "off" | "missing" | "installing" | "starting" | "ready" | "failed";
export type LspKind = "csharp" | "typescript";
/** Monaco's names of the languages each kind of server looks after. */
const LANGS: Record<LspKind, string[]> = { csharp: ["csharp"], typescript: ["typescript", "javascript"] };
const NAMES: Record<LspKind, string> = { csharp: "C#", typescript: "TypeScript" };
/** Which server a file belongs to, by its extension (null = none). */
export function lspKindOf(path: string): LspKind | null {
  if (/\.cs$/i.test(path)) return "csharp";
  return /\.([cm]?[jt]s|[jt]sx)$/i.test(path) ? "typescript" : null;
}
/** A place in a file of the project; lines and columns from 0. */
export type Place = { path: string; line: number; column: number; endLine: number; endColumn: number };
export type SmartHover = { contents: string[]; range?: Monaco.IRange };

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Client = {
  root: string;
  kind: LspKind;
  ready: boolean;
  nextId: number;
  pending: Map<number, (result: any) => void>; // eslint-disable-line @typescript-eslint/no-explicit-any
  opened: Set<string>; // addresses of the files the server was told about
  refused?: string; // why the server turned the last request down
  pulls: boolean; // the server wants to be asked for errors instead of sending them itself
  timers: Map<string, number>;
};

let monaco: typeof Monaco;
let report: (root: string, kind: LspKind, state: LspState, detail?: string) => void = () => {};
let builtIn: (on: boolean) => void = () => {};
let makeOpen: (root: string, path: string) => Promise<unknown> = async () => {};
const clients = new Map<string, Client>(); // by folder and kind (`keyOf`)
const states = new Map<string, LspState>();
const keyOf = (root: string, kind: LspKind) => `${root}\n${kind}`;

const ANSWER_WAIT = 4000; // longer than this and the editor falls back on its own reading
const ownerOf = (kind: LspKind) => `${kind}-ls`; // whose squiggles are whose

function setState(root: string, kind: LspKind, state: LspState, detail?: string) {
  states.set(keyOf(root, kind), state);
  // Monaco's own (one file at a time) TypeScript help steps aside while a real server is ready.
  if (kind === "typescript") builtIn(![...clients.values()].some((client) => client.kind === "typescript" && client.ready));
  report(root, kind, state, detail);
}
export const lspState = (root: string, kind: LspKind = "csharp"): LspState => states.get(keyOf(root, kind)) ?? "off";

// --- addresses: Monaco writes file:///c%3A/x, the server file:///C:/x; compare them tidied up ---

const tidy = (address: string) => decodeURIComponent(address).replace(/^file:\/\/\/?/i, "").replace(/\\/g, "/");
const addressOf = (model: Monaco.editor.ITextModel) => model.uri.toString(true);
/** Path inside the project (with its own letter case), or null for a file elsewhere (.NET itself). */
function inProject(address: string, root: string): string | null {
  const full = tidy(address);
  const base = tidy(root).replace(/\/$/, "") + "/";
  return full.toLowerCase().startsWith(base.toLowerCase()) ? full.slice(base.length) : null;
}
function clientOf(model: Monaco.editor.ITextModel): Client | null {
  // Only real files: the comparison view and peeks use other address schemes.
  if (model.uri.scheme !== "file") return null;
  const language = model.getLanguageId();
  for (const client of clients.values()) {
    if (LANGS[client.kind].includes(language) && inProject(addressOf(model), client.root) !== null) return client;
  }
  return null;
}
/** The protocol's name of a file's language (React files have names of their own). */
function languageOf(model: Monaco.editor.ITextModel): string {
  if (/\.tsx$/i.test(model.uri.path)) return "typescriptreact";
  if (/\.jsx$/i.test(model.uri.path)) return "javascriptreact";
  return model.getLanguageId();
}

// --- messages ---

function send(client: Client, message: Json) {
  void invoke("lsp_send", { root: client.root, kind: client.kind, message: { jsonrpc: "2.0", ...message } }).catch(() => {});
}
const notify = (client: Client, method: string, params: Json) => send(client, { method, params });
/** Asks the server and waits for the answer; `null` when it does not come in time. */
function request<T = any>(client: Client, method: string, params: Json, wait = ANSWER_WAIT): Promise<T | null> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return new Promise((resolve) => {
    const id = ++client.nextId;
    const timer = window.setTimeout(() => {
      client.pending.delete(id);
      resolve(null);
    }, wait);
    client.pending.set(id, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    send(client, { id, method, params });
  });
}

function received(client: Client, message: Json) {
  if (message.id !== undefined && message.method) {
    // The server asks us something (its settings, permission to show progress…). We have no
    // settings for it; an empty answer keeps it going.
    const result = message.method === "workspace/configuration" ? (message.params?.items ?? []).map(() => null) : null;
    send(client, { id: message.id, result });
  } else if (message.id !== undefined) {
    const done = client.pending.get(message.id);
    client.pending.delete(message.id);
    if (message.error) client.refused = String(message.error.message ?? "");
    done?.(message.error ? null : (message.result ?? null));
  } else if (message.method === "textDocument/publishDiagnostics") {
    showProblems(client, message.params.uri, message.params.diagnostics ?? []);
  }
}

// --- keeping the server's copy of the open files up to date ---

function tell(client: Client, model: Monaco.editor.ITextModel) {
  const uri = addressOf(model);
  if (!client.ready || client.opened.has(uri) || model.isDisposed()) return;
  client.opened.add(uri);
  notify(client, "textDocument/didOpen", { textDocument: { uri, languageId: languageOf(model), version: model.getVersionId(), text: model.getValue() } });
  pullProblems(client, model);
}
function watch(model: Monaco.editor.ITextModel) {
  const client = clientOf(model);
  if (client) tell(client, model);
  model.onDidChangeContent(() => {
    const now = clientOf(model);
    const uri = addressOf(model);
    if (!now?.opened.has(uri)) return;
    // The whole text every time: simple, and code files are small.
    notify(now, "textDocument/didChange", { textDocument: { uri, version: model.getVersionId() }, contentChanges: [{ text: model.getValue() }] });
    pullProblems(now, model);
  });
  model.onWillDispose(() => {
    const now = clientOf(model);
    const uri = addressOf(model);
    if (now?.opened.delete(uri)) notify(now, "textDocument/didClose", { textDocument: { uri } });
  });
}

// --- errors and warnings (squiggles) ---

function showProblems(client: Client, address: string, problems: Json[]) {
  const wanted = tidy(address).toLowerCase();
  const model = monaco.editor.getModels().find((m) => tidy(addressOf(m)).toLowerCase() === wanted);
  if (!model) return;
  const severity = [0, monaco.MarkerSeverity.Error, monaco.MarkerSeverity.Warning, monaco.MarkerSeverity.Info, monaco.MarkerSeverity.Hint];
  monaco.editor.setModelMarkers(model, ownerOf(client.kind), problems.map((p) => ({
    ...toRange(p.range),
    message: String(p.message ?? ""),
    code: p.code === undefined ? undefined : String(p.code),
    severity: severity[p.severity ?? 1] ?? monaco.MarkerSeverity.Error,
    tags: p.tags, // 1 = unnecessary (shown faded), 2 = deprecated (struck through) – the same numbers in Monaco
  })));
}
/** Asks for a file's errors a moment after the last change (for servers that do not send them on their own). */
function pullProblems(client: Client, model: Monaco.editor.ITextModel) {
  if (!client.pulls) return;
  const uri = addressOf(model);
  clearTimeout(client.timers.get(uri));
  client.timers.set(uri, window.setTimeout(async () => {
    if (model.isDisposed() || !client.opened.has(uri)) return;
    const report = await request<Json>(client, "textDocument/diagnostic", { textDocument: { uri } }, 20000);
    if (report?.items) showProblems(client, uri, report.items);
  }, 500));
}

// --- conversions between the protocol (from 0) and Monaco (from 1) ---

const toPosition = (position: Monaco.IPosition) => ({ line: position.lineNumber - 1, character: position.column - 1 });
const toRange = (range: Json): Monaco.IRange => ({
  startLineNumber: range.start.line + 1,
  startColumn: range.start.character + 1,
  endLineNumber: range.end.line + 1,
  endColumn: range.end.character + 1,
});
/** Text of a hover or of documentation: the protocol allows a plain string, a code block or Markdown. */
function markdown(content: unknown): string[] {
  if (!content) return [];
  if (typeof content === "string") return [content];
  if (Array.isArray(content)) return content.flatMap(markdown);
  const part = content as Json;
  if (part.language) return ["```" + part.language + "\n" + part.value + "\n```"];
  return part.value ? [String(part.value)] : [];
}
const doc = (content: unknown) => {
  const text = markdown(content).join("\n\n");
  return text ? { value: text } : undefined;
};

// --- colours: the server says what every word is (a class, a method, a parameter…) ---

// The kinds of words the protocol knows; the theme (monaco.ts) has a colour for the important ones.
const TOKEN_TYPES = [
  "namespace", "type", "class", "enum", "interface", "struct", "typeParameter", "parameter", "variable", "property", "enumMember",
  "event", "function", "method", "macro", "keyword", "modifier", "comment", "string", "number", "regexp", "operator",
];
const TOKEN_MODIFIERS = ["declaration", "definition", "readonly", "static", "deprecated", "abstract", "async", "modification", "documentation", "defaultLibrary"];
const recolour = new Map<LspKind, Monaco.Emitter<void>>();
/** Registers the colouring once per kind, with the server's own list of word kinds (its answers are numbers into that list). */
function colourBy(kind: LspKind, legend?: { tokenTypes: string[]; tokenModifiers: string[] }) {
  if (recolour.has(kind) || !legend) return;
  const changed = new monaco.Emitter<void>();
  recolour.set(kind, changed);
  monaco.languages.registerDocumentSemanticTokensProvider(LANGS[kind], {
    onDidChange: changed.event,
    getLegend: () => legend,
    async provideDocumentSemanticTokens(model) {
      const client = clientOf(model);
      const uri = addressOf(model);
      if (!client?.ready || !client.opened.has(uri)) return null;
      const tokens = await request<Json>(client, "textDocument/semanticTokens/full", { textDocument: { uri } }, 20000);
      return tokens?.data ? { data: new Uint32Array(tokens.data) } : null;
    },
    releaseDocumentSemanticTokens() {},
  });
}

// --- start and stop ---

async function start(root: string, kind: LspKind) {
  const key = keyOf(root, kind);
  const client: Client = { root, kind, ready: false, nextId: 0, pending: new Map(), opened: new Set(), pulls: false, timers: new Map() };
  clients.set(key, client);
  setState(root, kind, "starting");
  try {
    await invoke("lsp_start", { root, kind });
    const rootUri = monaco.Uri.file(root).toString(true);
    const hello = await request<Json>(client, "initialize", {
      processId: null,
      rootUri,
      rootPath: root,
      workspaceFolders: [{ uri: rootUri, name: root.split(/[\\/]/).pop() }],
      // TypeScript: renaming an imported name renames the thing itself everywhere, not just
      // locally as `import { add as sum }`.
      initializationOptions: kind === "typescript" ? { preferences: { providePrefixAndSuffixTextForRename: false } } : undefined,
      capabilities: {
        workspace: { configuration: true, workspaceFolders: true },
        window: { workDoneProgress: true },
        textDocument: {
          synchronization: {},
          hover: { contentFormat: ["markdown", "plaintext"] },
          definition: {},
          references: {},
          rename: {},
          formatting: {},
          publishDiagnostics: { tagSupport: { valueSet: [1, 2] } },
          diagnostic: {},
          semanticTokens: { requests: { full: true }, formats: ["relative"], tokenTypes: TOKEN_TYPES, tokenModifiers: TOKEN_MODIFIERS },
          signatureHelp: { signatureInformation: { documentationFormat: ["markdown", "plaintext"], parameterInformation: { labelOffsetSupport: true } } },
          completion: {
            completionItem: { documentationFormat: ["markdown", "plaintext"], snippetSupport: false, resolveSupport: { properties: ["documentation", "detail"] } },
          },
        },
      },
    }, 120000);
    if (!hello) throw new Error(client.refused || `The ${NAMES[kind]} language server does not answer.`);
    if (clients.get(key) !== client) return; // stopped meanwhile
    client.pulls = !!hello.capabilities?.diagnosticProvider;
    colourBy(kind, hello.capabilities?.semanticTokensProvider?.legend);
    notify(client, "initialized", {});
    client.ready = true;
    for (const model of monaco.editor.getModels()) if (clientOf(model) === client) tell(client, model);
    setState(root, kind, "ready");
    recolour.get(kind)?.fire(); // the open file gets its colours now
  } catch (error) {
    if (clients.get(key) === client) clients.delete(key);
    setState(root, kind, "failed", String(error instanceof Error ? error.message : error));
  }
}

/** Makes sure the project has its server: starts it, or reports that it is not installed yet. */
export async function startLsp(root: string, kind: LspKind = "csharp") {
  if (clients.has(keyOf(root, kind)) || lspState(root, kind) === "installing") return;
  if (await invoke<boolean>("lsp_status", { kind }).catch(() => false)) await start(root, kind);
  else setState(root, kind, "missing");
}

/** Downloads the server (on the user's request) and starts it. */
export async function installLsp(root: string, kind: LspKind = "csharp") {
  setState(root, kind, "installing");
  try {
    await invoke("lsp_install", { kind });
  } catch (error) {
    return setState(root, kind, "failed", String(error));
  }
  await start(root, kind);
}

export function stopLsp(root: string) {
  for (const kind of Object.keys(LANGS) as LspKind[]) {
    clients.delete(keyOf(root, kind));
    states.delete(keyOf(root, kind));
  }
  void invoke("lsp_stop", { root }).catch(() => {});
}

// --- what csharp.ts asks before it falls back on reading the code itself ---

function places(found: unknown, root: string): Place[] {
  const list = Array.isArray(found) ? found : found ? [found] : [];
  return list.flatMap((item: Json) => {
    // A Location has `uri` + `range`, a LocationLink `targetUri` + `targetSelectionRange`.
    const path = inProject(item.uri ?? item.targetUri ?? "", root);
    const range = item.range ?? item.targetSelectionRange;
    if (path === null || !range) return [];
    return [{ path, line: range.start.line, column: range.start.character, endLine: range.end.line, endColumn: range.end.character }];
  });
}
function at(model: Monaco.editor.ITextModel, position: Monaco.IPosition) {
  const client = clientOf(model);
  if (!client?.ready || !client.opened.has(addressOf(model))) return null;
  return { client, params: { textDocument: { uri: addressOf(model) }, position: toPosition(position) } };
}

export async function smartHover(model: Monaco.editor.ITextModel, position: Monaco.IPosition): Promise<SmartHover | null> {
  const here = at(model, position);
  if (!here) return null;
  const hover = await request<Json>(here.client, "textDocument/hover", here.params);
  const contents = markdown(hover?.contents);
  return contents.length ? { contents, range: hover!.range ? toRange(hover!.range) : undefined } : null;
}
export async function smartDefinition(model: Monaco.editor.ITextModel, position: Monaco.IPosition): Promise<Place[] | null> {
  const here = at(model, position);
  if (!here) return null;
  const found = places(await request(here.client, "textDocument/definition", here.params), here.client.root);
  return found.length ? found : null;
}
export async function smartReferences(model: Monaco.editor.ITextModel, position: Monaco.IPosition): Promise<Place[] | null> {
  const here = at(model, position);
  if (!here) return null;
  const params = { ...here.params, context: { includeDeclaration: true } };
  const found = places(await request(here.client, "textDocument/references", params, 15000), here.client.root);
  return found.length ? found : null;
}

// --- completion and parameter help: only the server can do these ---

// The protocol numbers the kinds of completion items from 1 in this order.
const KINDS = [
  "Text", "Method", "Function", "Constructor", "Field", "Variable", "Class", "Interface", "Module", "Property", "Unit", "Value", "Enum",
  "Keyword", "Snippet", "Color", "File", "Reference", "Folder", "EnumMember", "Constant", "Struct", "Event", "Operator", "TypeParameter",
] as const;

/** The file as a Monaco model: the one in memory, or fresh from the disk (to show a place in it). */
async function modelOf(root: string, path: string): Promise<Monaco.editor.ITextModel> {
  const uri = monaco.Uri.file(`${root}/${path}`);
  const known = monaco.editor.getModel(uri);
  if (known) return known;
  const text = await invoke<string>("read_text_file", { root, path });
  return monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, undefined, uri);
}
async function locations(found: Place[] | null, root: string): Promise<Monaco.languages.Location[] | null> {
  if (!found) return null;
  const result: Monaco.languages.Location[] = [];
  for (const place of found.slice(0, 300)) {
    try {
      const { uri } = await modelOf(root, place.path);
      result.push({ uri, range: new monaco.Range(place.line + 1, place.column + 1, place.endLine + 1, place.endColumn + 1) });
    } catch {
      // a file that cannot be read as text (too large) is left out
    }
  }
  return result;
}

/**
 * A change the server wants to make (a rename touches many files) as Monaco wants it. Every
 * touched file is opened in the editor first (`makeOpen`), so the change can be seen, undone and saved.
 */
async function workspaceEdit(edit: Json | null, root: string): Promise<Monaco.languages.WorkspaceEdit | null> {
  if (!edit) return null;
  // Two shapes are allowed: `changes` by address, or `documentChanges` as a list.
  const perFile: [string, Json[]][] = Array.isArray(edit.documentChanges)
    ? edit.documentChanges.filter((change: Json) => change.textDocument && change.edits).map((change: Json) => [change.textDocument.uri, change.edits])
    : Object.entries((edit.changes ?? {}) as Record<string, Json[]>);
  const edits: Monaco.languages.IWorkspaceTextEdit[] = [];
  for (const [address, changes] of perFile) {
    const path = inProject(address, root);
    if (path === null) continue; // never a file outside the project
    await makeOpen(root, path);
    const { uri } = await modelOf(root, path);
    for (const change of changes) edits.push({ resource: uri, versionId: undefined, textEdit: { range: toRange(change.range), text: String(change.newText ?? "") } });
  }
  return { edits };
}

export function setupLsp(lib: typeof Monaco, onState: typeof report, onBuiltIn: typeof builtIn = () => {}, onOpen: typeof makeOpen = async () => {}) {
  monaco = lib;
  report = onState;
  builtIn = onBuiltIn;
  makeOpen = onOpen;

  // F2: the server knows every place the name is used, in all files.
  monaco.languages.registerRenameProvider([...LANGS.csharp, ...LANGS.typescript], {
    async provideRenameEdits(model, position, newName) {
      const here = at(model, position);
      if (!here) return null;
      const edit = await request<Json>(here.client, "textDocument/rename", { ...here.params, newName }, 30000);
      const result = await workspaceEdit(edit, here.client.root);
      return result?.edits.length ? result : { edits: [], rejectReason: here.client.refused || "This cannot be renamed." };
    },
  });
  // Shift+Alt+F for C# (TypeScript and JavaScript are formatted by Monaco itself).
  monaco.languages.registerDocumentFormattingEditProvider(LANGS.csharp, {
    async provideDocumentFormattingEdits(model, options) {
      const client = clientOf(model);
      const uri = addressOf(model);
      if (!client?.ready || !client.opened.has(uri)) return null;
      const edits = await request<Json[]>(client, "textDocument/formatting", { textDocument: { uri }, options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } }, 15000);
      return (edits ?? []).map((edit) => ({ range: toRange(edit.range), text: String(edit.newText ?? "") }));
    },
  });
  void listen<{ root: string; kind: LspKind; message: Json }>("lsp-message", ({ payload }) => {
    const client = clients.get(keyOf(payload.root, payload.kind));
    if (client && payload.message) received(client, payload.message);
  });
  void listen<{ root: string; kind: LspKind }>("lsp-exit", ({ payload }) => {
    const key = keyOf(payload.root, payload.kind);
    if (!clients.has(key)) return;
    clients.delete(key);
    for (const model of monaco.editor.getModels()) if (inProject(addressOf(model), payload.root) !== null) monaco.editor.setModelMarkers(model, ownerOf(payload.kind), []);
    setState(payload.root, payload.kind, "off");
  });

  // C# has these three in csharp.ts (with its own reading of the code as the fallback);
  // for TypeScript and JavaScript the server is the only source.
  monaco.languages.registerHoverProvider(LANGS.typescript, {
    async provideHover(model, position) {
      const smart = await smartHover(model, position);
      return smart ? { contents: smart.contents.map((value) => ({ value })), range: smart.range } : null;
    },
  });
  monaco.languages.registerDefinitionProvider(LANGS.typescript, {
    provideDefinition: async (model, position) => locations(await smartDefinition(model, position), clientOf(model)?.root ?? ""),
  });
  monaco.languages.registerReferenceProvider(LANGS.typescript, {
    provideReferences: async (model, position) => locations(await smartReferences(model, position), clientOf(model)?.root ?? ""),
  });
  for (const model of monaco.editor.getModels()) watch(model);
  monaco.editor.onDidCreateModel(watch);

  const raw = new WeakMap<Monaco.languages.CompletionItem, { client: Client; item: Json }>();
  const completion = (characters: string[]): Monaco.languages.CompletionItemProvider => ({
    triggerCharacters: characters,
    async provideCompletionItems(model, position, context) {
      const here = at(model, position);
      if (!here) return null;
      const answer = await request<Json>(here.client, "textDocument/completion", {
        ...here.params,
        context: { triggerKind: context.triggerCharacter ? 2 : 1, triggerCharacter: context.triggerCharacter },
      });
      const items: Json[] = Array.isArray(answer) ? answer : (answer?.items ?? []);
      const word = model.getWordUntilPosition(position);
      const typed = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column);
      const suggestions = items.map((item) => {
        const edit = item.textEdit;
        const suggestion: Monaco.languages.CompletionItem = {
          label: item.label,
          kind: monaco.languages.CompletionItemKind[KINDS[(item.kind ?? 1) - 1] ?? "Text"],
          insertText: edit?.newText ?? item.insertText ?? item.label,
          insertTextRules: item.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
          range: edit ? toRange(edit.range ?? edit.replace) : typed,
          sortText: item.sortText,
          filterText: item.filterText,
          detail: item.detail,
          documentation: doc(item.documentation),
          preselect: item.preselect,
        };
        raw.set(suggestion, { client: here.client, item });
        return suggestion;
      });
      return { suggestions, incomplete: !!answer?.isIncomplete };
    },
    // The description of an item is fetched only when it is highlighted in the list.
    async resolveCompletionItem(suggestion) {
      const source = raw.get(suggestion);
      if (!source || suggestion.documentation) return suggestion;
      const full = await request<Json>(source.client, "completionItem/resolve", source.item);
      if (full) {
        suggestion.detail = full.detail ?? suggestion.detail;
        suggestion.documentation = doc(full.documentation);
        // Picking a name from another file also writes its `import` line.
        if (Array.isArray(full.additionalTextEdits)) {
          suggestion.additionalTextEdits = full.additionalTextEdits.map((edit: Json) => ({ range: toRange(edit.range), text: String(edit.newText ?? "") }));
        }
      }
      return suggestion;
    },
  });
  monaco.languages.registerCompletionItemProvider(LANGS.csharp, completion(["."]));
  monaco.languages.registerCompletionItemProvider(LANGS.typescript, completion([".", '"', "'", "/", "@", "<"]));

  monaco.languages.registerSignatureHelpProvider([...LANGS.csharp, ...LANGS.typescript], {
    signatureHelpTriggerCharacters: ["(", ","],
    async provideSignatureHelp(model, position) {
      const here = at(model, position);
      if (!here) return null;
      const help = await request<Json>(here.client, "textDocument/signatureHelp", here.params);
      if (!help?.signatures?.length) return null;
      return {
        value: {
          activeSignature: help.activeSignature ?? 0,
          activeParameter: help.activeParameter ?? help.signatures[help.activeSignature ?? 0]?.activeParameter ?? 0,
          signatures: help.signatures.map((signature: Json) => ({
            label: signature.label,
            documentation: doc(signature.documentation),
            parameters: (signature.parameters ?? []).map((parameter: Json) => ({ label: parameter.label, documentation: doc(parameter.documentation) })),
          })),
        },
        dispose() {},
      };
    },
  });
}
