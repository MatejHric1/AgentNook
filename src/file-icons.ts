// Small pictures beside the names in the project tree, so a form, its code and a project file
// are told apart at a glance. Own drawings (plain SVG), with colours that read on light and dark.

const svg = (body: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${body}</svg>`)}")`;
/** A short label as the icon: "C#", "{}", "TS"… */
const badge = (text: string, color: string) =>
  svg(`<text x="8" y="12.5" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="700" font-size="${text.length > 2 ? 7.5 : 11}" fill="${color}">${text}</text>`);
const GREY = "#8a93a3";
const sheet = (inner = "") =>
  svg(`<path d="M4 1.5h5.5L13 5v9.5H4z" fill="none" stroke="${GREY}" stroke-width="1.1" stroke-linejoin="round"/><path d="M9.5 1.5V5H13" fill="none" stroke="${GREY}" stroke-width="1.1" stroke-linejoin="round"/>${inner}`);

const ICONS = {
  folder: svg(`<path d="M1.5 4a1 1 0 0 1 1-1h3.3l1.4 1.5h6.3a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" fill="#d9a441"/>`),
  form: svg(`<rect x="1.5" y="2.5" width="13" height="11" rx="1.3" fill="none" stroke="#4b9fe0" stroke-width="1.2"/><path d="M1.5 5.5h13" stroke="#4b9fe0" stroke-width="1.2"/><rect x="8.5" y="9" width="4" height="2.4" rx=".6" fill="#4b9fe0"/>`),
  cs: badge("C#", "#3fa652"),
  project: svg(`<rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="#9b6fd6" stroke-width="1.2"/><text x="8" y="11.3" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-weight="700" font-size="7" fill="#9b6fd6">C#</text>`),
  solution: badge("SLN", "#9b6fd6"),
  resources: sheet(`<path d="M6 8h5M6 10h5M6 12h3" stroke="${GREY}" stroke-width="1"/>`),
  json: badge("{}", "#c9973a"),
  markup: badge("<>", "#d0763c"),
  css: badge("#", "#4b9fe0"),
  js: badge("JS", "#c9a62e"),
  ts: badge("TS", "#3b82c4"),
  rust: badge("RS", "#c7693c"),
  python: badge("PY", "#3b82c4"),
  markdown: badge("M↓", GREY),
  image: svg(`<rect x="2" y="3" width="12" height="10" rx="1.3" fill="none" stroke="#3fa652" stroke-width="1.1"/><circle cx="5.5" cy="6.5" r="1.1" fill="#3fa652"/><path d="M2.5 12l3.5-3.5 2.5 2.5 2-2 3 3" fill="none" stroke="#3fa652" stroke-width="1.1"/>`),
  settings: sheet(`<circle cx="8.5" cy="10" r="1.7" fill="none" stroke="${GREY}" stroke-width="1"/>`),
  file: sheet(),
};
export type IconKind = keyof typeof ICONS;

const BY_ENDING: Record<string, IconKind> = {
  cs: "cs", csproj: "project", vbproj: "project", fsproj: "project", sln: "solution", slnx: "solution", resx: "resources",
  json: "json", xml: "markup", xaml: "markup", html: "markup", htm: "markup", svg: "image", config: "settings",
  css: "css", scss: "css", less: "css", js: "js", mjs: "js", cjs: "js", jsx: "js", ts: "ts", tsx: "ts", rs: "rust", py: "python",
  md: "markdown", png: "image", jpg: "image", jpeg: "image", gif: "image", ico: "image", bmp: "image", webp: "image",
  user: "settings", editorconfig: "settings", gitignore: "settings", toml: "settings", yml: "settings", yaml: "settings", ini: "settings",
};

/**
 * Which picture a tree entry gets. `siblings` = the other names in its folder: `Form1.cs` that has
 * a `Form1.Designer.cs` beside it is a form (as in Visual Studio), not plain code.
 */
export function iconKind(name: string, dir: boolean, siblings: string[] = []): IconKind {
  if (dir) return "folder";
  const lower = name.toLowerCase();
  const ending = lower.slice(lower.lastIndexOf(".") + 1);
  if (ending === "cs" && !lower.endsWith(".designer.cs")) {
    const designer = `${lower.slice(0, -3)}.designer.cs`;
    if (siblings.some((other) => other.toLowerCase() === designer)) return "form";
  }
  return BY_ENDING[ending] ?? "file";
}

/** The picture as a CSS `url(…)` value. */
export const iconUrl = (kind: IconKind) => ICONS[kind];
