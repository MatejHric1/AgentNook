// Line-by-line comparison of two texts – for showing file changes.

export type DiffLine = { sign: "+" | "-" | " "; text: string };

/**
 * Compares two texts line by line. It finds the longest common subsequence of lines:
 * whatever is not in it was either removed (−) or added (+).
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText ? oldText.split("\n") : [];
  const b = newText ? newText.split("\n") : [];
  // For huge texts the table would take too much memory – we just show the old and the new.
  if (a.length * b.length > 400_000) {
    return [...a.map((text) => ({ sign: "-" as const, text })), ...b.map((text) => ({ sign: "+" as const, text }))];
  }
  // table[i][j] = length of the common subsequence of a from line i and b from line j.
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) lines.push({ sign: " ", text: a[i++] }), j++;
    else if (j >= b.length || (i < a.length && table[i + 1][j] >= table[i][j + 1])) lines.push({ sign: "-", text: a[i++] });
    else lines.push({ sign: "+", text: b[j++] });
  }
  return lines;
}

/** Command output arrives wrapped as a Markdown code block – strip the wrapper. */
export const stripFence = (text: string) => text.match(/^```\w*\n([\s\S]*?)\n?```\s*$/)?.[1] ?? text;
