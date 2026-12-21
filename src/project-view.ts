// Two pages shown in place of the code, like the form designer: a project's properties
// (a .csproj) and its application settings (Settings.settings). Both only edit the text of
// the open file, so Ctrl+Z and Save work as everywhere else. The rules are in project-model.ts.

import { t } from "./i18n";
import {
  FRAMEWORKS,
  SETTING_TYPES,
  namesSystem,
  splitFramework,
  withFramework,
  withWindows,
  projectProp,
  readSettings,
  setProjectProp,
  settingNameProblem,
  settingsCode,
  writeSettings,
  type Setting,
} from "./project-model";

export type ProjectDoc = {
  /** The file's text as it is in the editor now. */
  text(): string;
  /** Puts new text in its place as one edit. */
  replace(next: string): void;
  /** The file's name without its ending (the project's name). */
  name: string;
  /** Project page: opens the application settings, making them first when the project has none. */
  openSettings(): void;
  /** Settings page: writes the C# class next to the settings file. */
  writeClass(code: string): Promise<void>;
};

type Field = {
  prop: string;
  label: string;
  hint?: string;
  /** Choices as [value written to the file, text shown]; "" = not written. */
  choices?: [string, string][];
  /** A yes / no property: written as true or taken away. */
  check?: string;
  /** Values offered while typing. */
  offer?: string[];
  placeholder?: string;
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
};

// The texts are plain strings here and translated where they are drawn (t needs a literal key,
// which is why each one is also listed in the Slovak dictionary).
const SECTIONS: { title: string; fields: Field[] }[] = [
  {
    title: "Application",
    fields: [
      { prop: "OutputType", label: "Output type", hint: "What is built.", choices: [["", "(default: class library)"], ["WinExe", "Windows application"], ["Exe", "Console application"], ["Library", "Class library"]] },
      { prop: "TargetFramework", label: "Target framework", hint: "The version of .NET the program is made for. It has to be installed on this computer." },
      { prop: "UseWindowsForms", label: "Windows Forms", check: "Enable Windows Forms for this project" },
      { prop: "UseWPF", label: "WPF", check: "Enable WPF for this project" },
      { prop: "StartupObject", label: "Startup object", hint: "The class whose Main starts the program. Empty = the only one.", placeholder: "(not set)" },
      { prop: "AssemblyName", label: "Assembly name", hint: "The name of the built file.", placeholder: "$(MSBuildProjectName)" },
      { prop: "RootNamespace", label: "Default namespace", hint: "The namespace new files get.", placeholder: "$(MSBuildProjectName)" },
      { prop: "ApplicationIcon", label: "Icon", hint: "An .ico file of the project shown on the program.", placeholder: "app.ico" },
    ],
  },
  {
    title: "Build",
    fields: [
      { prop: "Configurations", label: "Configurations", hint: "The ways to build, offered beside Run. Separated by semicolons.", placeholder: "Debug;Release" },
      { prop: "PlatformTarget", label: "Platform target", choices: [["", "(default: Any CPU)"], ["AnyCPU", "Any CPU"], ["x64", "x64"], ["x86", "x86"], ["ARM64", "ARM64"]] },
      { prop: "Nullable", label: "Nullable", hint: "Whether the compiler warns about values that may be null.", choices: [["", "(default: disabled)"], ["enable", "Enabled"], ["disable", "Disabled"], ["warnings", "Warnings only"], ["annotations", "Annotations only"]] },
      { prop: "ImplicitUsings", label: "Implicit usings", hint: "The common namespaces are used without writing them.", choices: [["", "(default: disabled)"], ["enable", "Enabled"], ["disable", "Disabled"]] },
      { prop: "LangVersion", label: "Language version", placeholder: "(default)", offer: ["latest", "preview", "14.0", "13.0", "12.0"] },
      { prop: "AllowUnsafeBlocks", label: "Unsafe code", check: "Allow code that uses the 'unsafe' keyword" },
      { prop: "TreatWarningsAsErrors", label: "Warnings", check: "Treat warnings as errors" },
    ],
  },
  {
    title: "Package",
    fields: [
      { prop: "Version", label: "Version", placeholder: "1.0.0" },
      { prop: "Product", label: "Product" },
      { prop: "Company", label: "Company" },
      { prop: "Authors", label: "Authors" },
      { prop: "Description", label: "Description" },
      { prop: "Copyright", label: "Copyright" },
    ],
  },
];

/** Remembers which field had the keyboard, so a redraw can give it back. */
function keepFocus(host: HTMLElement, draw: () => void) {
  const key = (document.activeElement as HTMLElement | null)?.dataset?.key;
  const top = host.querySelector<HTMLElement>(".project-page")?.scrollTop ?? 0;
  draw();
  const page = host.querySelector<HTMLElement>(".project-page");
  if (page) page.scrollTop = top;
  if (key) host.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

/** The page of a project's properties. */
export function mountProject(host: HTMLElement, doc: ProjectDoc) {
  const set = (prop: string, value: string) => {
    const next = setProjectProp(doc.text(), prop, value.trim());
    if (next !== doc.text()) doc.replace(next);
  };

  function draw() {
    const xml = doc.text();
    const page = el("div", "project-page");
    page.append(el("h2", "", t("Project properties: {0}", doc.name)));
    if (!/<Project[^>]*\sSdk\s*=/.test(xml)) {
      page.append(el("p", "project-note", t("This is an older kind of project file; some of these properties may be written differently in it. The code view shows everything.")));
    }
    let lists = 0;
    for (const section of SECTIONS) {
      page.append(el("h3", "", t(section.title)));
      for (const field of section.fields) {
        const row = el("label", "project-row");
        const head = el("span", "project-label", t(field.label));
        const value = projectProp(xml, field.prop);
        // Bold = written in the file (the same sign as in the form designer's properties).
        if (value) head.classList.add("written");
        row.append(head);
        if (field.hint) row.append(el("span", "project-hint", t(field.hint)));
        if (field.prop === "TargetFramework") {
          // Two choices over one value: "net10.0-windows" = .NET 10.0 + Windows.
          const { base, os } = splitFramework(value);
          const version = el("select");
          version.dataset.key = field.prop;
          const offered = FRAMEWORKS.some(([known]) => known === base) ? FRAMEWORKS : [[base, base || t("(not set)")] as [string, string], ...FRAMEWORKS];
          for (const [known, text] of offered) {
            const option = el("option", "", text);
            option.value = known;
            option.selected = known === base;
            version.append(option);
          }
          version.addEventListener("change", () => set(field.prop, withFramework(value, version.value)));
          row.append(version);
          page.append(row);

          const osRow = el("label", "project-row");
          osRow.append(el("span", "project-label", t("Target OS")), el("span", "project-hint", t("Windows Forms and WPF need Windows.")));
          const system = el("select");
          system.dataset.key = "TargetOS";
          for (const [known, text] of [["", "(any)"], ["windows", "Windows"]]) {
            const option = el("option", "", known ? text : t(text));
            option.value = known;
            option.selected = (known === "windows") === os.startsWith("-windows");
            system.append(option);
          }
          // Older .NET has no such choice: it is written without the system.
          system.disabled = !namesSystem(base);
          system.addEventListener("change", () => set(field.prop, withWindows(value, system.value === "windows")));
          osRow.append(system);
          page.append(osRow);
          continue;
        }
        if (field.check) {
          const line = el("span", "project-check");
          const box = el("input");
          box.type = "checkbox";
          box.checked = value.toLowerCase() === "true";
          box.dataset.key = field.prop;
          box.addEventListener("change", () => set(field.prop, box.checked ? "true" : ""));
          line.append(box, el("span", "", t(field.check)));
          row.append(line);
        } else if (field.choices) {
          const select = el("select");
          select.dataset.key = field.prop;
          const known = field.choices.some(([choice]) => choice.toLowerCase() === value.toLowerCase());
          // A value we do not offer stays as it is and is shown as written.
          for (const [choice, text] of known ? field.choices : [...field.choices, [value, value] as [string, string]]) {
            const option = el("option", "", choice && text === choice ? text : t(text));
            option.value = choice;
            option.selected = choice.toLowerCase() === value.toLowerCase();
            select.append(option);
          }
          select.addEventListener("change", () => set(field.prop, select.value));
          row.append(select);
        } else {
          const input = el("input");
          input.type = "text";
          input.spellcheck = false;
          input.value = value;
          input.dataset.key = field.prop;
          if (field.placeholder) input.placeholder = field.placeholder.startsWith("(") ? t(field.placeholder) : field.placeholder;
          if (field.offer) {
            const list = el("datalist");
            list.id = `project-offer-${lists++}`;
            for (const offer of field.offer) list.append(Object.assign(el("option"), { value: offer }));
            input.setAttribute("list", list.id);
            row.append(list);
          }
          input.addEventListener("change", () => set(field.prop, input.value));
          row.append(input);
        }
        page.append(row);
      }
    }
    page.append(el("h3", "", t("Settings")));
    const row = el("div", "project-row");
    row.append(el("span", "project-hint", t("Values the program remembers (a server's address, the last window size…): each has a name, a type and a starting value, and the code reads it as Properties.Settings.Default.Name.")));
    const open = el("button", "project-button", t("Create or open application settings"));
    open.type = "button";
    open.dataset.key = "open-settings";
    open.addEventListener("click", () => doc.openSettings());
    row.append(open);
    page.append(row);
    host.replaceChildren(page);
  }

  host.tabIndex = -1;
  draw();
  return { refresh: async () => keepFocus(host, draw) };
}

/** The page of application settings: a table of name, type, scope and value. */
export function mountSettings(host: HTMLElement, doc: ProjectDoc) {
  let problem = "";

  const write = (items: Setting[]) => {
    problem = "";
    const file = { ...readSettings(doc.text()), items };
    const next = writeSettings(file);
    if (next === doc.text()) return;
    doc.replace(next);
    // The class the program uses is made from the settings on every change.
    void doc.writeClass(settingsCode(file));
  };

  function draw() {
    const file = readSettings(doc.text());
    const items = file.items;
    const page = el("div", "project-page settings-page");
    page.append(el("h2", "", t("Application settings")));
    page.append(el("p", "project-hint", t("In code: {0}.{1}.Default.Name. A user's setting can be changed by the program and kept with Save(); an application's setting is only read.", file.namespace || "Properties", file.className)));
    if (problem) page.append(el("p", "project-note", t(problem)));

    const table = el("div", "settings-table");
    const head = el("div", "settings-row settings-head");
    for (const title of ["Name", "Type", "Scope", "Value"]) head.append(el("span", "", t(title)));
    head.append(el("span"));
    table.append(head);

    items.forEach((item, index) => {
      const row = el("div", "settings-row");
      const change = (patch: Partial<Setting>) => write(items.map((other, at) => (at === index ? { ...other, ...patch } : other)));

      const name = el("input");
      name.type = "text";
      name.spellcheck = false;
      name.value = item.name;
      name.dataset.key = `name-${index}`;
      name.addEventListener("change", () => {
        const wanted = name.value.trim();
        problem = settingNameProblem(wanted, items.filter((_, at) => at !== index).map((other) => other.name));
        if (problem) return void refresh();
        change({ name: wanted });
      });

      const type = el("select");
      type.dataset.key = `type-${index}`;
      const types = SETTING_TYPES.some(([known]) => known === item.type) ? SETTING_TYPES : [...SETTING_TYPES, [item.type, item.type] as [string, string]];
      for (const [known, label] of types) {
        const option = el("option", "", label);
        option.value = known;
        option.selected = known === item.type;
        type.append(option);
      }
      type.addEventListener("change", () => change({ type: type.value }));

      const scope = el("select");
      scope.dataset.key = `scope-${index}`;
      for (const [value, label] of [["User", "User"], ["Application", "Application"]]) {
        const option = el("option", "", t(label));
        option.value = value;
        option.selected = value === item.scope;
        scope.append(option);
      }
      scope.addEventListener("change", () => change({ scope: scope.value as Setting["scope"] }));

      const value = el("input");
      value.type = "text";
      value.spellcheck = false;
      value.value = item.value;
      value.dataset.key = `value-${index}`;
      if (item.type === "System.Boolean") value.placeholder = "True / False";
      value.addEventListener("change", () => change({ value: value.value }));

      const remove = el("button", "icon settings-remove", "✕");
      remove.type = "button";
      remove.title = t("Remove this setting");
      remove.addEventListener("click", () => write(items.filter((_, at) => at !== index)));

      row.append(name, type, scope, value, remove);
      table.append(row);
    });
    page.append(table);
    if (!items.length) page.append(el("p", "project-hint", t("No settings yet.")));

    const add = el("button", "project-button", t("Add a setting"));
    add.type = "button";
    add.dataset.key = "add";
    add.addEventListener("click", () => {
      // A free name: Setting1, Setting2…
      let number = 1;
      while (items.some((item) => item.name.toLowerCase() === `setting${number}`)) number++;
      problem = "";
      write([...items, { name: `Setting${number}`, type: "System.String", scope: "User", value: "" }]);
      // The new row's name is ready to be typed over.
      window.setTimeout(() => {
        const input = host.querySelector<HTMLInputElement>(`[data-key="name-${items.length}"]`);
        input?.focus();
        input?.select();
      }, 300);
    });
    page.append(add);
    host.replaceChildren(page);
  }

  const refresh = async () => keepFocus(host, draw);
  host.tabIndex = -1;
  draw();
  return { refresh };
}
