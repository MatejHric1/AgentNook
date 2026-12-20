//! First run: finds out what Agent Nook is missing (Node.js and the agents) and can install it.
//!
//! The agents are ready-made programs for Node.js. They do not fit into the installer (together
//! they take hundreds of MB), so Agent Nook downloads them itself into its data folder.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;

/// The agent packages; the exact versions come from the project's `package.json`.
const PACKAGES: [&str; 2] = [
    "@agentclientprotocol/claude-agent-acp",
    "@agentclientprotocol/codex-acp",
];

/// Gemini runs through Google's Antigravity CLI (`agy.exe`), a single program that speaks ACP
/// by itself (`agy acp`). Google's installer puts it into `%LOCALAPPDATA%\agy\bin`.
/// (The older Gemini CLI stopped working for personal Google accounts in June 2026.)
pub fn agy_path() -> Option<PathBuf> {
    let local = std::env::var("LOCALAPPDATA").ok()?;
    let path = Path::new(&local).join("agy").join("bin").join("agy.exe");
    // `then_some` turns a yes/no into "the path, or nothing".
    path.is_file().then_some(path)
}

/// A command that does not flash a black console window.
fn hidden(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command
}

/// Where the agents are installed: the app's data folder (`%LOCALAPPDATA%\sk.agentnook.app\agents`).
fn agents_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("agents"))
}

/// Finds Node.js. Returns the path to `node.exe` and its version.
///
/// It tries `node` from PATH first, then the usual install location – right after
/// the installation the running Agent Nook does not know about the new PATH yet.
pub async fn find_node() -> Option<(PathBuf, String)> {
    let mut candidates = vec![PathBuf::from("node")];
    if let Ok(programs) = std::env::var("ProgramFiles") {
        candidates.push(Path::new(&programs).join("nodejs").join("node.exe"));
    }
    for candidate in candidates {
        // Node itself tells us where it really lives and which version it is.
        let output = hidden(&candidate)
            .args(["-p", "process.execPath + '|' + process.version"])
            .output()
            .await;
        // `let ... else` = if it does not match (the command did not start), try the next candidate.
        let Ok(output) = output else { continue };
        let text = String::from_utf8_lossy(&output.stdout);
        if let (true, Some((path, version))) = (output.status.success(), text.trim().split_once('|')) {
            return Some((PathBuf::from(path), version.to_string()));
        }
    }
    None
}

/// The path to the adapter of the given package (e.g. `claude-agent-acp`), if it is installed.
/// During development the one from the project's `node_modules` is enough.
pub fn adapter_path(app: &AppHandle, package: &str) -> Option<PathBuf> {
    script_path(app, &["@agentclientprotocol", package, "dist", "index.js"])
}

/// Finds a script inside `node_modules` (given as path parts), if it is installed.
/// `&[&str]` is a borrowed list of borrowed strings – the caller keeps owning them.
pub fn script_path(app: &AppHandle, parts: &[&str]) -> Option<PathBuf> {
    let mut inside = PathBuf::from("node_modules");
    inside.extend(parts);

    let mut places = Vec::new();
    if cfg!(debug_assertions) {
        places.push(Path::new(env!("CARGO_MANIFEST_DIR")).join(".."));
    }
    if let Ok(dir) = agents_dir(app) {
        places.push(dir);
    }
    places.into_iter().map(|dir| dir.join(&inside)).find(|path| path.is_file())
}

/// What is ready: the Node.js version (or nothing) and whether the agents are installed.
#[tauri::command]
pub async fn setup_status(app: AppHandle) -> Value {
    let node = find_node().await.map(|(_, version)| version);
    let agents = ["claude-agent-acp", "codex-acp"]
        .iter()
        .all(|package| adapter_path(&app, package).is_some());
    // Gemini is optional: the app is ready without it, /setup just offers to add it.
    let gemini = agy_path().is_some();
    json!({ "node": node, "agents": agents, "gemini": gemini })
}

/// Sends lines of output to the window (the `setup-log` event), so it is visible that something is happening.
async fn forward_lines(app: AppHandle, stream: impl AsyncRead + Unpin) {
    let mut lines = BufReader::new(stream).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim();
        if !line.is_empty() {
            let _ = app.emit("setup-log", line);
        }
    }
}

/// Runs a command, streams its output to the window and waits for it to finish.
async fn run_logged(app: &AppHandle, mut command: Command, what: &str) -> Result<(), String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{what}: could not start ({e})."))?;

    // We read both outputs at once in the background; otherwise the command could get stuck on a full pipe.
    let out = tauri::async_runtime::spawn(forward_lines(app.clone(), child.stdout.take().unwrap()));
    let err = tauri::async_runtime::spawn(forward_lines(app.clone(), child.stderr.take().unwrap()));

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let _ = (out.await, err.await);
    if status.success() {
        Ok(())
    } else {
        Err(format!("{what}: failed ({status})."))
    }
}

/// Installs Node.js through `winget` (the package installer that is part of Windows 11).
/// Windows asks for permission while doing so.
#[tauri::command]
pub async fn install_node(app: AppHandle) -> Result<(), String> {
    let mut command = hidden("winget");
    command.args([
        "install",
        "--id",
        "OpenJS.NodeJS.LTS",
        "--exact",
        "--source",
        "winget",
        "--silent",
        "--accept-package-agreements",
        "--accept-source-agreements",
    ]);
    run_logged(&app, command, "Installing Node.js")
        .await
        .map_err(|e| format!("{e} It can also be installed manually from nodejs.org."))?;

    match find_node().await {
        Some(_) => Ok(()),
        None => Err("Node.js was installed, but Agent Nook cannot see it – try starting Agent Nook again.".into()),
    }
}

/// Signs in to Google for Gemini by running `agy login`: it opens Google's sign-in page in the
/// browser and exits once the user has finished. (The sign-in page the ACP server offers
/// itself stays black in agy 1.6.1 – it cannot reach its own server – so we do not use it.)
pub async fn agy_login() -> Result<(), String> {
    let agy = agy_path().ok_or("The agent is not installed – type /setup to install it.")?;
    let mut command = hidden(agy);
    command
        .arg("login")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true); // if we stop waiting, the helper must not stay behind
    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not start the Google sign-in ({e})."))?;
    // `timeout` wraps the waiting: the outer `Err` means the time ran out.
    let waited = tokio::time::timeout(std::time::Duration::from_secs(300), child.wait()).await;
    match waited {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(_) => Err("The Google sign-in did not finish.".into()),
        Err(_) => Err("The Google sign-in took too long – try again.".into()),
    }
}

/// Installs the Antigravity CLI (for Gemini) with Google's official install script.
/// The script downloads `agy.exe`, checks its checksum and puts it into `%LOCALAPPDATA%\agy\bin`.
#[tauri::command]
pub async fn install_gemini(app: AppHandle) -> Result<(), String> {
    let mut command = hidden("powershell");
    command.args([
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "irm https://antigravity.google/cli/install.ps1 | iex",
    ]);
    run_logged(&app, command, "Installing the Antigravity CLI").await?;
    match agy_path() {
        Some(_) => Ok(()),
        None => Err("The Antigravity CLI did not install – it can be installed manually from antigravity.google.".into()),
    }
}

/// Downloads the agents (Claude Code and Codex) into the app's data folder.
#[tauri::command]
pub async fn install_agents(app: AppHandle) -> Result<(), String> {
    let (node, _) = find_node().await.ok_or("Node.js is needed first.")?;
    let npm = node
        .parent()
        .map(|dir| dir.join("node_modules").join("npm").join("bin").join("npm-cli.js"))
        .filter(|path| path.is_file())
        .ok_or("npm (the tool for downloading packages) is missing next to Node.js.")?;

    let dir = agents_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let manifest = dir.join("package.json");
    if !manifest.exists() {
        std::fs::write(&manifest, r#"{ "private": true }"#).map_err(|e| e.to_string())?;
    }

    // The versions are the same ones Agent Nook was tested with: `include_str!` embeds package.json
    // into the program at compile time, so there is no need to look for it on disk at run time.
    let project: Value = serde_json::from_str(include_str!("../../package.json")).map_err(|e| e.to_string())?;
    let wanted = PACKAGES.iter().map(|name| match project["dependencies"][name].as_str() {
        Some(version) => format!("{name}@{version}"),
        None => name.to_string(),
    });

    let mut command = hidden(&node);
    command
        .arg(npm)
        .args(["install", "--no-audit", "--no-fund", "--loglevel=http"])
        .args(wanted)
        .current_dir(&dir);
    run_logged(&app, command, "Downloading the agents").await
}
