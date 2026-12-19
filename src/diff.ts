// Porovnanie dvoch textov po riadkoch – pre zobrazenie zmien v súboroch.

export type DiffLine = { sign: "+" | "-" | " "; text: string };

/**
 * Porovná dva texty po riadkoch. Hľadá najdlhšiu spoločnú postupnosť riadkov:
 * čo v nej nie je, je buď odobraté (−), alebo pridané (+).
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText ? oldText.split("\n") : [];
  const b = newText ? newText.split("\n") : [];
  // Pri obrovských textoch by tabuľka zabrala priveľa pamäte – ukážeme len staré a nové.
  if (a.length * b.length > 400_000) {
    return [...a.map((text) => ({ sign: "-" as const, text })), ...b.map((text) => ({ sign: "+" as const, text }))];
  }
  // table[i][j] = dĺžka spoločnej postupnosti pre a od riadku i a b od riadku j.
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

/** Výstup príkazu chodí zabalený ako blok kódu v Markdowne – obal dáme preč. */
export const stripFence = (text: string) => text.match(/^```\w*\n([\s\S]*?)\n?```\s*$/)?.[1] ?? text;
