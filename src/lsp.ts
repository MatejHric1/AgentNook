// The editor's side of the C# language server (csharp-ls, started by src-tauri/src/lsp.rs).
// The server knows the whole project and .NET itself, so it can explain `Trim()`, complete
// members after a dot and report errors while typing. We speak the Language Server Protocol
// with it: requests with an `id` get an answer, notifications do not.
//
// One server runs per project folder. It starts when a C# file is first opened there and
// stops when the project's tab is closed. Without the server (not installed, still loading,
// no answer) the editor falls back on its own simple reading of the code (csharp.ts).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type * as Monaco from "monaco-editor";

export type LspState = "off" | "missing" | "installing" | "starting" | "ready" | "failed";
/** A place in a file of the project; lines and columns from 0. */
export type Place = { path: string; line: number; column: number; endLine: number; endColumn: number };
export type SmartHover = { contents: string[]; range?: Monaco.IRange };

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Client = {
  root: string;
  ready: boolean;
  nextId: number;
  pending: Map<number, (result: any) => void>; // eslint-disable-line @typescript-eslint/no-explicit-any
  opened: Set<string>; // addresses of the files the server was told about
  pulls: boolean; // the server wants to be asked for errors instead of sending them itself
  timers: Map<string, number>;
};

let monaco: typeof Monaco;
let report: (root: string, state: LspState, detail?: string) => void = () => {};
const clients = new Map<string, Client>();
const states = new Map<string, LspState>();

const ANSWER_WAIT = 4000; // longer than this and the editor falls back on its own reading
const OWNER = "csharp-ls";

function setState(root: string, state: LspState, detail?: string) {
  states.set(root, state);
  report(root, state, detail);
}
export const lspState = (root: string): LspState => states.get(root) ?? "off";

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
  if (model.getLanguageId() !== "csharp") return null;
  for (const client of clients.values()) if (inProject(addressOf(model), client.root) !== null) return client;
  return null;
}

// --- messages ---

function send(client: Client, message: Json) {
  void invoke("lsp_send", { root: client.root, message: { jsonrpc: "2.0", ...message } }).catch(() => {});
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
    done?.(message.error ? null : (message.result ?? null));
  } else if (message.method === "textDocument/publishDiagnostics") {
    showProblems(message.params.uri, message.params.diagnostics ?? []);
  }
}

// --- keeping the server's copy of the open files up to date ---

function tell(client: Client, model: Monaco.editor.ITextModel) {
  const uri = addressOf(model);
  if (!client.ready || client.opened.has(uri) || model.isDisposed()) return;
  client.opened.add(uri);
  notify(client, "textDocument/didOpen", { textDocument: { uri, languageId: "csharp", version: model.getVersionId(), text: model.getValue() } });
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

function showProblems(address: string, problems: Json[]) {
  const wanted = tidy(address).toLowerCase();
  const model = monaco.editor.getModels().find((m) => tidy(addressOf(m)).toLowerCase() === wanted);
  if (!model) return;
  const severity = [0, monaco.MarkerSeverity.Error, monaco.MarkerSeverity.Warning, monaco.MarkerSeverity.Info, monaco.MarkerSeverity.Hint];
  monaco.editor.setModelMarkers(model, OWNER, problems.map((p) => ({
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
    if (report?.items) showProblems(uri, report.items);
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
let recolour: Monaco.Emitter<void> | null = null;
/** Registers the colouring once, with the server's own list of word kinds (its answers are numbers into that list). */
function colourBy(legend?: { tokenTypes: string[]; tokenModifiers: string[] }) {
  if (recolour || !legend) return;
  recolour = new monaco.Emitter<void>();
  monaco.languages.registerDocumentSemanticTokensProvider("csharp", {
    onDidChange: recolour.event,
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

async function start(root: string) {
  const client: Client = { root, ready: false, nextId: 0, pending: new Map(), opened: new Set(), pulls: false, timers: new Map() };
  clients.set(root, client);
  setState(root, "starting");
  try {
    await invoke("lsp_start", { root });
    const rootUri = monaco.Uri.file(root).toString(true);
    const hello = await request<Json>(client, "initialize", {
      processId: null,
      rootUri,
      rootPath: root,
      workspaceFolders: [{ uri: rootUri, name: root.split(/[\\/]/).pop() }],
      capabilities: {
        workspace: { configuration: true, workspaceFolders: true },
        window: { workDoneProgress: true },
        textDocument: {
          synchronization: {},
          hover: { contentFormat: ["markdown", "plaintext"] },
          definition: {},
          references: {},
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
    if (!hello) throw new Error("The C# language server does not answer.");
    if (clients.get(root) !== client) return; // stopped meanwhile
    client.pulls = !!hello.capabilities?.diagnosticProvider;
    colourBy(hello.capabilities?.semanticTokensProvider?.legend);
    notify(client, "initialized", {});
    client.ready = true;
    for (const model of monaco.editor.getModels()) if (clientOf(model) === client) tell(client, model);
    setState(root, "ready");
    recolour?.fire(); // the open file gets its colours now
  } catch (error) {
    if (clients.get(root) === client) clients.delete(root);
    setState(root, "failed", String(error instanceof Error ? error.message : error));
  }
}

/** Makes sure the project has its server: starts it, or reports that it is not installed yet. */
export async function startLsp(root: string) {
  if (clients.has(root) || lspState(root) === "installing") return;
  if (await invoke<boolean>("lsp_status").catch(() => false)) await start(root);
  else setState(root, "missing");
}

/** Downloads the server (on the user's request) and starts it. */
export async function installLsp(root: string) {
  setState(root, "installing");
  try {
    await invoke("lsp_install");
  } catch (error) {
    return setState(root, "failed", String(error));
  }
  await start(root);
}

export function stopLsp(root: string) {
  clients.delete(root);
  states.delete(root);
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

export function setupLsp(lib: typeof Monaco, onState: typeof report) {
  monaco = lib;
  report = onState;
  void listen<{ root: string; message: Json }>("lsp-message", ({ payload }) => {
    const client = clients.get(payload.root);
    if (client && payload.message) received(client, payload.message);
  });
  void listen<{ root: string }>("lsp-exit", ({ payload }) => {
    const client = clients.get(payload.root);
    if (!client) return;
    clients.delete(payload.root);
    for (const model of monaco.editor.getModels()) if (inProject(addressOf(model), payload.root) !== null) monaco.editor.setModelMarkers(model, OWNER, []);
    setState(payload.root, "off");
  });
  for (const model of monaco.editor.getModels()) watch(model);
  monaco.editor.onDidCreateModel(watch);

  const raw = new WeakMap<Monaco.languages.CompletionItem, { client: Client; item: Json }>();
  monaco.languages.registerCompletionItemProvider("csharp", {
    triggerCharacters: ["."],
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
      }
      return suggestion;
    },
  });

  monaco.languages.registerSignatureHelpProvider("csharp", {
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
