// A small understanding of C# code, enough for "go to definition", the hover note and
// "N references" – without a language server. It reads lines, not the whole grammar: it knows
// what a declaration looks like, and that comments and strings are not code.
// Pure functions (no page, no editor), tested in csharp-model.test.ts.

/** What kind of thing a line declares. */
export type Declared = "type" | "method" | "field" | "local";

/** Columns (from 0) where `name` stands as a whole word in the code of a line – not in a comment or a string. */
export function codeWords(line: string, name: string): number[] {
  const found: number[] = [];
  if (!name) return found;
  const part = (c: string | undefined) => !!c && /[\w]/.test(c);
  // `holes` = how deep we are in the {…} of an interpolated string: that is code again.
  let inString = false, interpolated = false, verbatim = false, holes = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inString && holes === 0) {
      if (c === "\\" && !verbatim) i++;
      else if (c === '"') {
        if (verbatim && line[i + 1] === '"') i++;
        else inString = false;
      } else if (c === "{" && interpolated) {
        if (line[i + 1] === "{") i++;
        else holes = 1;
      }
      continue;
    }
    if (inString) {
      // inside a hole of $"…{here}…"
      if (c === "{") holes++;
      else if (c === "}") holes--;
      if (holes === 0) continue;
    } else {
      if (c === "/" && line[i + 1] === "/") break;
      if (c === '"') {
        const prefix = line.slice(Math.max(0, i - 2), i);
        interpolated = prefix.includes("$");
        verbatim = prefix.includes("@");
        inString = true;
        continue;
      }
      if (c === "'") {
        // a character: 'a' or '\n'
        i += line[i + 1] === "\\" ? 3 : 2;
        continue;
      }
    }
    if (line.startsWith(name, i) && !part(line[i - 1]) && !part(line[i + name.length])) {
      found.push(i);
      i += name.length - 1;
    }
  }
  return found;
}

const MODIFIERS = "public|private|protected|internal|static|virtual|override|async|partial|sealed|abstract|extern|unsafe|new|readonly|const|volatile|required|event";
// Words that may stand before a name without being its type.
const NOT_TYPES = new Set([
  "return", "new", "await", "throw", "using", "else", "case", "goto", "in", "is", "as", "typeof", "yield", "namespace",
  "class", "struct", "interface", "enum", "record", "if", "while", "for", "foreach", "switch", "lock", "do", "try",
  "catch", "finally", "nameof", "sizeof", "default", "not", "and", "or", "when", "where", "get", "set", "this", "base",
  ...MODIFIERS.split("|"),
]);
const TYPE = String.raw`([A-Za-z_][\w.]*)(?:<[\w.,\s<>\[\]?()]+>)?(?:\[[,\s]*\])*\??`;
const WITH_MODIFIERS = new RegExp(String.raw`^((?:(?:${MODIFIERS})\s+)*)${TYPE}$`);
const PLAIN = new RegExp(String.raw`^(?:(?:out|ref|in|params|this|using|await)\s+)*${TYPE}$`);

/** Does the line declare `name` at this column? (`int count;`, `void Save()`, `class Form1`, a parameter…) */
export function declares(line: string, column: number, name: string): Declared | null {
  const before = line.slice(0, column).trim();
  const after = line.slice(column + name.length).trimStart();
  if (before.endsWith(".")) return null; // a member of something: `this.nameBox = …`
  if (/(^|\s)(class|struct|interface|enum|record)$/.test(before)) return "type";

  const whole = WITH_MODIFIERS.exec(before);
  if (whole && !NOT_TYPES.has(whole[2])) {
    if (after.startsWith("(") || after.startsWith("<")) return "method";
    if (/^(;|=(?!=)|,|\{|$)/.test(after)) return whole[1] ? "field" : "local";
    return null;
  }
  // A parameter or a variable inside brackets: `(object? sender, EventArgs e)`, `foreach (var item in list)`.
  const cut = Math.max(before.lastIndexOf("("), before.lastIndexOf(","));
  if (cut < 0) return null;
  const inner = PLAIN.exec(before.slice(cut + 1).trim());
  if (!inner || NOT_TYPES.has(inner[1])) return null;
  return /^(,|\)|=(?!=)|in\s|;)/.test(after) ? "local" : null;
}

/** The method or type a line declares (the first one), for the "N references" note above it. */
export function declaredOn(line: string): { name: string; column: number; kind: Declared } | null {
  for (const match of line.matchAll(/[A-Za-z_]\w*/g)) {
    const name = match[0];
    if (NOT_TYPES.has(name)) continue;
    // Only real code counts (not a name inside a comment or a string).
    if (!codeWords(line, name).includes(match.index)) continue;
    const kind = declares(line, match.index, name);
    if (kind === "method" || kind === "type") return { name, column: match.index, kind };
  }
  return null;
}

export type Hit = { path: string; line: number; column: number; text: string };

/**
 * Picks where "go to definition" should lead, out of all the places a name stands in.
 * A local variable counts only in the file we are in, and only when declared above the cursor;
 * the closest one wins. Otherwise every declaration in the project (a partial class has several).
 */
export function definitions(hits: Hit[], name: string, path: string, line: number): (Hit & { kind: Declared })[] {
  const all = hits.flatMap((hit) => {
    const kind = declares(hit.text, hit.column, name);
    return kind ? [{ ...hit, kind }] : [];
  });
  const locals = all.filter((d) => d.kind === "local" && d.path === path && d.line <= line);
  if (locals.length) return [locals.reduce((best, d) => (d.line > best.line ? d : best))];
  return all.filter((d) => d.kind !== "local");
}

/** The words of the `///` comment above a declaration, without the XML tags. */
export function docAbove(lines: string[], line: number): string {
  const doc: string[] = [];
  for (let i = line - 1; i >= 0; i--) {
    const text = lines[i].trim();
    if (text.startsWith("[")) continue; // an attribute between the comment and the declaration
    if (!text.startsWith("///")) break;
    doc.unshift(text.slice(3));
  }
  return doc.join(" ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** A declaration as shown in the hover note: one tidy line without the opening brace. */
export function signature(text: string): string {
  return text.trim().replace(/\s*[{;]?\s*$/, "").replace(/\s*=>.*$/, "").replace(/\s+/g, " ");
}
