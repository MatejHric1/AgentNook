// Saving a conversation as a file (Markdown): what you wrote, what the agent answered and,
// briefly, which tools it used. For keeping an answer, sharing it, or opening it elsewhere.

import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { currentRoot, filesOpen, openAt, refreshFiles } from "./files";
import { folderName, isChatFolder, transcriptMarkdown, type TranscriptEntry } from "./format";
import { t } from "./i18n";
import { addMessage, rawText } from "./messages";
import { Tab } from "./types";

/** Reads the conversation off the tab's message list, in order. */
function entriesOf(tab: Tab): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  for (const el of tab.pane.children) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.classList.contains("tool")) {
      const head = el.firstElementChild;
      entries.push({ kind: "tool", text: `${head?.children[0]?.textContent ?? ""} ${(head?.children[1] as HTMLElement | undefined)?.title || head?.children[1]?.textContent || ""}`.trim() });
    } else if (el.classList.contains("user") && !el.classList.contains("queued")) {
      entries.push({ kind: "user", text: el.textContent ?? "" });
    } else if (el.classList.contains("agent")) {
      // The answer as the agent wrote it (Markdown), not as the page drew it.
      entries.push({ kind: "agent", text: rawText.get(el) ?? el.textContent ?? "" });
    }
  }
  return entries;
}

const two = (n: number) => String(n).padStart(2, "0");

/**
 * Saves the conversation. With `folder` (a folder of the tab's project, "" = the project itself)
 * it goes straight there, without asking – and shows up in the Files view at once. A chat
 * without a project always saves into its own folder that way. Otherwise "Save as" asks where.
 */
export async function saveChat(tab: Tab, folder: string | null = isChatFolder(tab.cwd) ? "" : null) {
  const entries = entriesOf(tab);
  if (!entries.some((entry) => entry.kind !== "tool")) return void addMessage(tab, "note", t("There is nothing to save yet."));
  const now = new Date();
  const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}${two(now.getMinutes())}`;
  const name = folderName(tab.cwd);
  const text = transcriptMarkdown(`${name} – ${stamp}`, tab.provider, entries);
  if (folder !== null) {
    const base = `${folder ? folder + "/" : ""}${name} ${stamp}`;
    // Saved twice within a minute: the second file gets the seconds in its name.
    for (const path of [`${base}.md`, `${base}${two(now.getSeconds())}.md`]) {
      try {
        await invoke("create_file", { root: tab.cwd, path, text });
        addMessage(tab, "note", t("The chat was saved to {0}", path));
        refreshFiles();
        if (filesOpen() && currentRoot() === tab.cwd) void openAt(path, 0);
        return;
      } catch (error) {
        if (String(error) !== "Something with that name already exists.") return void addMessage(tab, "note", t(String(error)));
      }
    }
    return;
  }
  // The dialog opens in the tab's own folder: a chat without a project keeps its files there.
  const path = await save({
    defaultPath: `${tab.cwd.replace(/[\\/]$/, "")}\\${name} ${stamp}.md`,
    filters: [{ name: "Markdown", extensions: ["md"] }, { name: t("Plain text"), extensions: ["txt"] }],
  }).catch(() => null);
  if (!path) return;
  try {
    await invoke("save_text", { path, text });
    addMessage(tab, "note", t("The chat was saved to {0}", path));
    refreshFiles();
  } catch (error) {
    addMessage(tab, "note", t(String(error)));
  }
}
