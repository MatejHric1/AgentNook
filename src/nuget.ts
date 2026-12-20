// NuGet packages of a .NET project: a pop-up with what the project uses, a search of
// nuget.org, adding and removing. The work is done by `dotnet` in the Rust core (nuget.rs);
// here is only the pop-up. Opened by the icon on the rail (shown for .NET projects)
// and from the menu of a project file in the tree.

import { invoke } from "@tauri-apps/api/core";
import { currentRoot, filesOpen, onFilesChange, saveProject, syncWithDisk } from "./files";
import { downloadCount } from "./format";
import { t } from "./i18n";
import { openPopup } from "./popup";

type Package = { id: string; version: string };
type Project = { path: string; packages: Package[] };
type Found = { id: string; version: string; downloads: number; owners: string; description: string };

const railBtn = document.querySelector<HTMLButtonElement>("#rail-nuget")!;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

/** Opens the pop-up; `wanted` = the project file to start with (a path inside the project). */
export async function openNuget(wanted = "") {
  const root = currentRoot();
  if (!root) return;
  const body = openPopup(t("NuGet packages"));
  body.parentElement!.classList.add("nuget");

  let projects: Project[] = [];
  let project = wanted;
  let busy = false;
  let found: Found[] | null = null; // null = nothing searched yet
  let note = "";

  const pick = el("select", "nuget-pick");
  const search = el("input", "design-search nuget-search");
  search.type = "search";
  search.spellcheck = false;
  search.placeholder = t("Search nuget.org (Enter)");
  const noteEl = el("div", "git-note");
  const results = el("div", "nuget-list");
  const resultsHead = el("div", "nuget-head", t("Found on nuget.org"));
  const installedHead = el("div", "nuget-head", t("In this project"));
  const installed = el("div", "nuget-list");
  // What the project has comes first (it is short); the search results follow.
  body.append(pick, search, noteEl, installedHead, installed, resultsHead, results);

  const alive = () => body.isConnected && root === currentRoot();
  const mine = () => projects.find((p) => p.path === project);

  async function load() {
    projects = await invoke<Project[]>("nuget_list", { root }).catch(() => []);
    if (!projects.some((p) => p.path === project)) project = projects[0]?.path ?? "";
    pick.replaceChildren(...projects.map((p) => {
      const option = el("option", "", p.path);
      option.value = p.path;
      return option;
    }));
    pick.value = project;
    pick.hidden = projects.length < 2;
  }

  /** Runs one change with `dotnet` and shows what came of it. */
  async function act(work: () => Promise<unknown>, done: string) {
    if (busy) return;
    busy = true;
    note = t("Working… (NuGet downloads the package and restores the project)");
    render();
    try {
      await saveProject(); // dotnet rewrites the project file on the disk
      await work();
      note = done;
    } catch (error) {
      note = t(String(error));
    }
    busy = false;
    if (!alive()) return;
    await syncWithDisk(); // an open project file shows the new line
    await load();
    render();
  }

  /** One package as a card: its icon, the name, a line or two about it, and what can be done with it. */
  function row(id: string, version: string, about: string, detail: string, buttons: HTMLElement[]): HTMLElement {
    const line = el("div", "nuget-row");
    // The icon comes from nuget.org; a package without one gets a tile with its first letter.
    const icon = el("span", "nuget-icon", id.replace(/[^A-Za-z0-9]/g, "").slice(0, 1).toUpperCase());
    icon.style.setProperty("--hue", String([...id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 360));
    if (version) {
      const img = new Image();
      img.alt = "";
      img.addEventListener("load", () => icon.replaceChildren(img));
      img.src = `https://api.nuget.org/v3-flatcontainer/${id.toLowerCase()}/${version.toLowerCase()}/icon`;
    }
    const text = el("div", "nuget-text");
    const head = el("div", "nuget-name");
    head.append(el("b", "", id), el("small", "", version));
    text.append(head);
    if (about) text.append(el("div", "nuget-about", about));
    if (detail) text.append(el("small", "nuget-detail", detail));
    const side = el("div", "nuget-side");
    side.append(...buttons);
    line.append(icon, text, side);
    line.title = about ? `${id}\n${about}` : id;
    return line;
  }
  function button(label: string, title: string, run: () => void, ask = false): HTMLButtonElement {
    const node = el("button", "icon fix-btn", label);
    node.type = "button";
    node.title = title;
    node.disabled = busy;
    let asked = 0;
    node.addEventListener("click", () => {
      // Removing asks once more: the second click within three seconds does it.
      if (ask && !node.hasAttribute("data-ask")) {
        node.setAttribute("data-ask", "");
        node.textContent = t("Really?");
        asked = window.setTimeout(() => (node.removeAttribute("data-ask"), (node.textContent = label)), 3000);
        return;
      }
      clearTimeout(asked);
      run();
    });
    return node;
  }

  function render() {
    if (!alive()) return;
    const current = mine();
    noteEl.textContent = note;
    noteEl.hidden = !note;
    search.disabled = busy || !current;
    results.replaceChildren();
    installed.replaceChildren();
    resultsHead.hidden = !found;
    if (!current) {
      installedHead.hidden = true;
      resultsHead.hidden = true;
      return void installed.append(el("div", "git-empty", t("There is no .NET project in this folder.")));
    }
    installedHead.hidden = false;
    const has = new Map(current.packages.map((p) => [p.id.toLowerCase(), p]));
    for (const hit of found ?? []) {
      const owned = has.get(hit.id.toLowerCase());
      const detail = `${hit.owners ? `${hit.owners} · ` : ""}${downloadCount(hit.downloads)} ↓`;
      const buttons = !owned
        ? [button(t("Add package"), t("Add {0} {1} to the project", hit.id, hit.version), () => void act(() => invoke("nuget_add", { root, project, id: hit.id, version: hit.version }), t("{0} was added.", hit.id)))]
        : owned.version && owned.version !== hit.version
          ? [button(t("Update"), t("Move from {0} to {1}", owned.version, hit.version), () => void act(() => invoke("nuget_add", { root, project, id: hit.id, version: hit.version }), t("{0} was updated.", hit.id)))]
          : [el("i", "", t("already there"))];
      results.append(row(hit.id, hit.version, hit.description, detail, buttons));
    }
    if (found && !found.length) results.append(el("div", "git-empty", t("Nothing found.")));
    for (const pack of current.packages) {
      installed.append(row(pack.id, pack.version, "", "", [
        button(t("Remove"), t("Remove {0} from the project", pack.id), () => void act(() => invoke("nuget_remove", { root, project, id: pack.id }), t("{0} was removed.", pack.id)), true),
      ]));
    }
    if (!current.packages.length) installed.append(el("div", "git-empty", t("This project uses no packages yet.")));
  }

  pick.addEventListener("change", () => {
    project = pick.value;
    render();
  });
  search.addEventListener("keydown", async (event) => {
    if (event.key !== "Enter" || busy) return;
    const query = search.value.trim();
    if (!query) {
      found = null;
      note = "";
      return render();
    }
    busy = true;
    note = t("Searching…");
    render();
    try {
      found = await invoke<Found[]>("nuget_search", { root, query });
      note = "";
    } catch (error) {
      found = null;
      note = t(String(error));
    }
    busy = false;
    render();
    search.focus();
  });

  await load();
  render();
  search.focus();
}

railBtn.addEventListener("click", () => void openNuget());
// The tree's menu on a project file asks for it this way (files.ts cannot import us back).
window.addEventListener("nook-nuget", (event) => void openNuget((event as CustomEvent<string>).detail));

// The icon is there only for projects NuGet has something to say about.
async function offer() {
  const root = currentRoot();
  const any = !!root && filesOpen() && (await invoke<Project[]>("nuget_list", { root }).catch(() => [])).length > 0;
  if (root === currentRoot()) railBtn.hidden = !any;
}
onFilesChange((what) => {
  if (what === "project" || what === "targets") void offer();
});
void offer();
