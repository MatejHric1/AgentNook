// NuGet packages of a .NET project: a pop-up with what the project uses, a search of
// nuget.org, adding and removing. The work is done by `dotnet` in the Rust core (nuget.rs);
// here is only the pop-up. Opened by the icon on the rail (shown for .NET projects)
// and from the menu of a project file in the tree.

import { invoke } from "@tauri-apps/api/core";
import { currentRoot, filesOpen, onFilesChange, saveProject, syncWithDisk } from "./files";
import { downloadCount } from "./format";
import { t } from "./i18n";
import { type Group, compareVersions, compatibility, conflicts, offered, parseNuspec } from "./nuget-model";
import { openPopup } from "./popup";

type Package = { id: string; version: string };
type Project = { path: string; packages: Package[]; framework: string };
type Resolved = { id: string; version: string; latest: string };
type Status = { top: Resolved[]; transitive: Resolved[] };

// What nuget.org says about a package: asked once and kept while the app runs.
const FEED = "https://api.nuget.org/v3-flatcontainer";
const versionLists = new Map<string, Promise<string[]>>();
function allVersions(id: string): Promise<string[]> {
  const key = id.toLowerCase();
  if (!versionLists.has(key)) {
    versionLists.set(key, fetch(`${FEED}/${key}/index.json`).then((answer) => answer.json()).then((data: { versions?: string[] }) => data.versions ?? []).catch(() => []));
  }
  return versionLists.get(key)!;
}
/** The version lists that have already arrived (a redrawn row shows them at once). */
const knownVersions = new Map<string, string[]>();
const specs = new Map<string, Promise<Group[] | null>>();
/** The frameworks and dependencies of one version of a package (null = could not be asked). */
function groupsOf(id: string, version: string): Promise<Group[] | null> {
  const key = `${id}/${version}`.toLowerCase();
  if (!specs.has(key)) {
    specs.set(key, fetch(`${FEED}/${key}/${id.toLowerCase()}.nuspec`).then((answer) => (answer.ok ? answer.text() : Promise.reject())).then(parseNuspec).catch(() => null));
  }
  return specs.get(key)!;
}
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
  let status: Status | null = null; // what the restored project really uses; null = not known (yet)
  let checking = false;
  let showAlong = false; // the packages brought along by others are folded at first
  const chosen = new Map<string, string>(); // package → the version picked in its list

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
  const alongHead = el("button", "nuget-head nuget-fold");
  alongHead.type = "button";
  const along = el("div", "nuget-list nuget-along");
  // What the project has comes first (it is short); the search results follow.
  body.append(pick, search, noteEl, installedHead, installed, alongHead, along, resultsHead, results);
  alongHead.addEventListener("click", () => {
    showAlong = !showAlong;
    render();
  });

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
    void check();
  }

  /** Asks which versions the project really got and which packages have a newer one (takes a few seconds). */
  async function check() {
    const asked = project;
    if (!asked) return;
    status = null;
    checking = true;
    render();
    const answer = await invoke<Status>("nuget_status", { root, project: asked }).catch(() => null);
    if (asked !== project) return;
    status = answer;
    checking = false;
    render();
  }

  /** The list of a package's versions; it fills from nuget.org when the mouse comes to the row. */
  function versionPick(id: string, current: string, line: HTMLElement): HTMLSelectElement {
    const select = el("select", "nuget-ver");
    select.title = t("Pick a version");
    select.disabled = busy;
    const option = (version: string) => {
      const node = el("option", "", version);
      node.value = version;
      return node;
    };
    const picked = chosen.get(id.toLowerCase()) ?? current;
    select.append(option(picked));
    const put = (versions: string[]) => {
      const list = offered(versions, current);
      if (!list.length) return;
      if (picked && !list.includes(picked)) list.unshift(picked);
      select.replaceChildren(...list.map(option));
      select.value = picked || list[0];
    };
    const known = knownVersions.get(id.toLowerCase());
    if (known) put(known);
    let asked = !!known;
    const fill = async () => {
      if (asked) return;
      asked = true;
      const versions = await allVersions(id);
      knownVersions.set(id.toLowerCase(), versions);
      // The row may have been redrawn while nuget.org answered: the new one takes the list from `knownVersions`.
      if (select.isConnected) put(versions);
      else render();
    };
    line.addEventListener("pointerenter", () => void fill());
    select.addEventListener("focus", () => void fill());
    select.addEventListener("change", () => {
      if (!select.value) return;
      chosen.set(id.toLowerCase(), select.value);
      render();
    });
    return select;
  }

  /** A line under a package: is this version made for the project's .NET, and does it clash with what is there? */
  function verdictLine(id: string, version: string, named = false): HTMLElement {
    const line = el("small", "nuget-fit");
    // Said about another version than the one in use: the line starts with which one.
    if (named) line.append(el("b", "", `${version}:`));
    const framework = mine()?.framework ?? "";
    if (!version || !framework) return line;
    void groupsOf(id, version).then((groups) => {
      if (!groups || !line.isConnected) return void line.replaceChildren();
      const verdict = compatibility(framework, groups);
      const has = status ? [...status.top, ...status.transitive] : (mine()?.packages ?? []);
      // Only what the project asks for itself can clash (NuGet lifts the rest on its own).
      const own = new Set((mine()?.packages ?? []).map((pack) => pack.id.toLowerCase()));
      const clashes = conflicts(verdict.deps, has.filter((pack) => own.has(pack.id.toLowerCase()) && pack.id.toLowerCase() !== id.toLowerCase()));
      const parts: [string, string, string][] = [];
      if (verdict.kind === "ok") parts.push(["ok", t("✓ fits {0}", framework), t("The package has files for {0}.", verdict.via)]);
      if (verdict.kind === "fallback") parts.push(["warn", t("⚠ made only for .NET Framework"), t("It installs with a warning (NU1701) and may fail when the program runs.")]);
      if (verdict.kind === "no") parts.push(["bad", t("✕ not made for {0}", framework), t("NuGet will refuse to install it into this project.")]);
      for (const clash of clashes) {
        parts.push(["bad", t("✕ needs {0} {1} or newer, the project has {2}", clash.id, clash.needs, clash.has), t("NuGet refuses such an install (a package downgrade). Update {0} first.", clash.id)]);
      }
      for (const [kind, text, title] of parts) {
        const part = el("span", `nuget-fit-${kind}`, text);
        part.title = title;
        line.append(part);
      }
    });
    return line;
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
  function row(id: string, version: string, about: string, detail: string, buttons: HTMLElement[], under: HTMLElement[] = []): HTMLElement {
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
    text.append(...under);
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
      alongHead.hidden = along.hidden = true;
      installedHead.hidden = true;
      resultsHead.hidden = true;
      return void installed.append(el("div", "git-empty", t("There is no .NET project in this folder.")));
    }
    installedHead.hidden = false;
    const has = new Map(current.packages.map((p) => [p.id.toLowerCase(), p]));
    for (const hit of found ?? []) {
      const owned = has.get(hit.id.toLowerCase());
      const detail = `${hit.owners ? `${hit.owners} · ` : ""}${downloadCount(hit.downloads)} ↓`;
      const line = row(hit.id, hit.version, hit.description, detail, []);
      const version = chosen.get(hit.id.toLowerCase()) ?? hit.version;
      const buttons = !owned
        ? [button(t("Add package"), t("Add {0} {1} to the project", hit.id, version), () => void act(() => invoke("nuget_add", { root, project, id: hit.id, version }), t("{0} was added.", hit.id)))]
        : owned.version && owned.version !== version
          ? [button(t("Update"), t("Move from {0} to {1}", owned.version, version), () => void act(() => invoke("nuget_add", { root, project, id: hit.id, version }), t("{0} was updated.", hit.id)))]
          : [el("i", "", t("already there"))];
      line.querySelector(".nuget-side")!.append(versionPick(hit.id, hit.version, line), ...buttons);
      line.querySelector(".nuget-text")!.append(verdictLine(hit.id, version));
      results.append(line);
    }
    if (found && !found.length) results.append(el("div", "git-empty", t("Nothing found.")));
    const real = new Map((status?.top ?? []).map((pack) => [pack.id.toLowerCase(), pack]));
    const updates = current.packages.filter((pack) => real.get(pack.id.toLowerCase())?.latest);
    installedHead.textContent = `${t("In this project")} (${current.packages.length})${current.framework ? ` · ${current.framework}` : ""}`;
    if (checking) installedHead.append(el("small", "", t("checking versions…")));
    else if (updates.length) {
      installedHead.append(el("small", "nuget-updates", t("{0} can be updated", updates.length)));
      if (updates.length > 1) {
        installedHead.append(button(t("Update all"), t("Move every package to its newest version"), () => void act(async () => {
          // One package may need a newer version of another that is updated later in the list:
          // what fails the first time is tried once more after the rest.
          let failed: Package[] = [];
          let last: unknown;
          for (const round of [updates, null]) {
            const list = round ?? failed;
            failed = [];
            for (const pack of list) {
              await invoke("nuget_add", { root, project, id: pack.id, version: real.get(pack.id.toLowerCase())!.latest }).catch((error) => {
                failed.push(pack);
                last = error;
              });
            }
          }
          if (failed.length) throw last;
        }, t("The packages were updated."))));
      }
    }
    for (const pack of current.packages) {
      const got = real.get(pack.id.toLowerCase());
      const now = got?.version || pack.version;
      const wanted = chosen.get(pack.id.toLowerCase()) ?? now;
      const line = row(pack.id, now, "", "", []);
      const side = line.querySelector(".nuget-side")!;
      side.append(versionPick(pack.id, now, line));
      // A version picked in the list (older or newer) is installed by the button next to it.
      if (wanted !== now) {
        const older = compareVersions(wanted, now) < 0;
        side.append(button(older ? t("Go back to {0}", wanted) : t("Install {0}", wanted), t("Move from {0} to {1}", now, wanted), () => void act(() => invoke("nuget_add", { root, project, id: pack.id, version: wanted }), t("{0} is now at {1}.", pack.id, wanted))));
        line.querySelector(".nuget-text")!.append(verdictLine(pack.id, wanted, true));
      } else if (got?.latest) {
        side.append(button(t("Update to {0}", got.latest), t("Move from {0} to {1}", now, got.latest), () => void act(() => invoke("nuget_add", { root, project, id: pack.id, version: got.latest }), t("{0} was updated.", pack.id))));
        line.querySelector(".nuget-text")!.append(verdictLine(pack.id, got.latest, true));
      }
      side.append(button(t("Remove"), t("Remove {0} from the project", pack.id), () => void act(() => invoke("nuget_remove", { root, project, id: pack.id }), t("{0} was removed.", pack.id)), true));
      installed.append(line);
    }
    // What the project's packages bring along themselves (nothing can be done with these here).
    const brought = status?.transitive ?? [];
    alongHead.hidden = along.hidden = !brought.length;
    alongHead.textContent = `${showAlong ? "▾" : "▸"} ${t("Brought along by them ({0})", brought.length)}`;
    along.replaceChildren();
    along.hidden = !showAlong || !brought.length;
    if (showAlong) for (const pack of brought) along.append(row(pack.id, pack.version, "", "", []));
    if (!current.packages.length) installed.append(el("div", "git-empty", t("This project uses no packages yet.")));
  }

  pick.addEventListener("change", () => {
    project = pick.value;
    chosen.clear();
    void check();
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
