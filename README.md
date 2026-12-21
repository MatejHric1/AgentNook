# Agent Nook

A small Windows app that puts AI coding agents — **Claude Code**, **Codex** and **Gemini** (through Google's Antigravity CLI) — in a window
that lives on your taskbar instead of inside one particular editor.

It works on any folder, so it sits happily next to Visual Studio, Rider, a game engine or
whatever else you use: the agent edits files, your editor reloads them.

> Agent Nook does not ship its own agent and does not need API keys. It starts the official
> agent adapters in the background and talks to them over the
> [Agent Client Protocol](https://agentclientprotocol.com), so it uses the Claude, ChatGPT or
> Google account you already have.

## What it does

- **A room on the taskbar.** A tiny window with a mascot sits on the taskbar. Click it and the
  chat window grows out of it; `Ctrl+Alt+A` does the same from anywhere.
- **Tabs.** Every tab is a folder with its own agent, and they all run at once. You can also
  open plain chat tabs that are not tied to a project.
- **A readable transcript.** File edits are shown as diffs, command output as text, thinking
  is collapsed, permission requests are buttons.
- **Keep typing.** A message sent while the agent works is queued and sent when it finishes.
  Pictures can be pasted (`Ctrl+V`) or attached.
- **Chats.** Start a new one, reopen, search, pin or delete older ones.
- **Model, effort and permission mode** are picked under the input box; context and
  subscription usage are shown next to them (`/usage`).
- **The mascot tells you what is going on.** It types while the agent works, brings the answer
  as a parcel and gets restless when you leave it unread. Themes (Christmas, Lofi night,
  Sakura, Rainy evening, Space), an optional cat or dog, or no mascot at all — just an icon
  with a status dot.
- **Window your way.** Resize it, maximise it (`F11`), or pin it anywhere on the screen.
- **English and Slovak**, light and dark mode.
- Starts with Windows if you want, and updates itself from GitHub Releases.

### A built-in editor (new in 0.3)

`Ctrl+E` switches the chat to a **Files** view, so small jobs no longer need a second program:

- **Editor** (Monaco) with a file tree, tabs, search across the project (`Ctrl+P`,
  `Ctrl+Shift+F`), autosave and protection of unsaved work.
- **What the agent changed**: every message starts from a snapshot; changed files are listed
  above the input box with a diff and *Accept* / *Undo*, and a message can rewind the files
  to the state before it.
- **Talk about code**: `Ctrl+L` quotes the selection into the message, `Ctrl+K` asks for an
  edit in place, `@` mentions a file, *Fix* sends compiler errors to the agent.
- **Run and debug**: `F5` runs .NET, npm, Cargo, Go and Python projects (several at once),
  build errors are clickable; .NET programs can be debugged with breakpoints, stepping and
  variables. A real terminal (PowerShell or cmd) sits under the editor.
- **Language servers** for C# and TypeScript (optional downloads): completion, errors while
  typing, go to definition, rename across files.
- **Git panel**: changes, commit, branches, pull and push, history, merge conflicts.
- **Page preview** next to the code, with a console for script errors.
- **A WinForms designer** that reads `*.Designer.cs` and edits it visually; controls of
  libraries (Guna, Syncfusion, DevExpress, Telerik…) are drawn as the standard ones they resemble.
- **NuGet packages**: search nuget.org, add, update and remove.
- **Build configurations** (Debug, Release and the project's own) beside Run, with Build / Rebuild / Clean.
- **Project properties and application settings**: a `.csproj` opens as a page of properties, `Settings.settings` as a table (its C# class is regenerated on every change).

The language servers, the debugger and Git are not bundled; the app offers to download each
one the first time it is needed.

Press `F1` in the app for the list of keyboard shortcuts.

## Install

Download the latest `AgentNook_x.y.z_x64-setup.exe` from
[Releases](https://github.com/MatejHric1/AgentNook/releases) and run it.

The installer is not signed with a paid certificate, so Windows SmartScreen will warn about
an unknown publisher: choose *More info → Run anyway*.

On first start a short setup guide installs what is missing: Node.js (through `winget`) and
the agent adapters (a few hundred MB, into `%LOCALAPPDATA%\sk.agentnook.app\agents`). Then
sign in to Claude, ChatGPT or Google when the app asks.

Requirements: Windows 10 or 11 (64-bit) and a Claude or ChatGPT plan that includes the coding
agent.

## Is it safe to point it at my project?

Agent Nook runs the same agent you would get by typing `claude` or `codex` in a terminal in
that folder, with the same permission modes. It adds no cloud service of its own; your code
goes only where the agent you chose sends it.

## Build from source

You need [Node.js](https://nodejs.org) (current LTS), [Rust](https://rustup.rs) and the
[Tauri 2 prerequisites](https://tauri.app/start/prerequisites/) for Windows.

```powershell
npm install
npm run tauri dev      # run with hot reload
npm test               # TypeScript tests (vitest)
cd src-tauri; cargo test   # Rust tests
npm run tauri build    # build the installer (NSIS)
```

## How it is put together

| Part | Where | What it does |
| --- | --- | --- |
| Core | `src-tauri/src` (Rust) | starts agents, speaks JSON-RPC with them (`acp.rs`), windows, tray icon, global shortcut, settings file, first-run setup, updates |
| Chat window | `index.html`, `src/*.ts`, `src/styles.css` | tabs, transcript, menus, slash commands |
| Room | `pet.html`, `src/pet.ts`, `src/mascot.ts`, `src/pet.css` | the mascot and its themes |
| Translations | `src/i18n.ts`, `src/locales/` | English is the source; other languages are dictionaries |

Settings live in the window's `localStorage` and are mirrored to
`%APPDATA%\sk.agentnook.app\settings.json`.

### Adding a language

Code calls `t("English text")`. To add a language, copy `src/locales/sk.ts` (and the files it
imports), translate the values, and register it in `DICTIONARIES` and `LANGS` in
`src/i18n.ts`. Anything left untranslated is shown in English.

### Adding a mascot theme

A theme is one entry in `THEMES` in `src/mascot.ts` plus the matching
`[data-theme="…"]` rules in `src/pet.css` (the room) and `src/styles.css` (the chat window
colours, light and dark).

## Contributing

Issues and pull requests are welcome. This started as a personal tool and a way to learn
Rust, so the Rust comments explain more than an experienced Rustacean needs — please keep
them friendly to beginners. Run `npm test`, `npx tsc --noEmit` and `cargo test` before
sending a pull request.

Please do not add characters from existing films, series or games as mascots; original
drawings only.

## Licence

[MIT](LICENSE). Agent Nook is an independent project and is not affiliated with Anthropic or
OpenAI; Claude and Codex are trademarks of their respective owners.
