//! The C# language server: the program that really understands C# code (what `Trim()` is,
//! which members a text box has, where the errors are). We do not write one – we start the
//! open-source `csharp-ls` in the background and pass messages between it and the editor.
//!
//! The language is the Language Server Protocol: JSON-RPC messages, each preceded by a small
//! header (`Content-Length: 123`, an empty line, then exactly that many bytes of JSON).
//! Rust does only the plumbing here; what to ask and what to do with the answers is decided
//! by the window (`src/lsp.ts`).
//!
//! The server is not part of the installer: `lsp_install` downloads it with `dotnet tool install`
//! into the app's data folder, on the user's request.
//!
//! The same plumbing serves a second server, for TypeScript and JavaScript
//! (`typescript-language-server`, a Node.js program installed with npm). Every command takes the
//! `kind` of server ("csharp" when left out, or "typescript"); a project can have one of each.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;

/// Windows flag: do not open a black console window for the started program.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// One running server. `input` is the sending half of a channel: whatever is sent into it,
/// a background task writes to the server. That way commands never wait for the pipe.
struct Server {
    pid: u32,
    input: mpsc::UnboundedSender<String>,
}

/// The running servers by project folder and kind (see `key`).
#[derive(Default)]
pub struct Servers(Mutex<HashMap<String, Server>>);

/// Folder with the tools we install ourselves (`%LOCALAPPDATA%\sk.agentnook.app\tools`).
fn tools_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("tools"))
}

fn server_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(tools_dir(app)?.join("csharp-ls.exe"))
}

/// The TypeScript server is a script for Node.js, installed into `tools\ts`.
pub(crate) fn ts_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(tools_dir(app)?.join("ts"))
}
fn ts_script(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(ts_dir(app)?.join("node_modules").join("typescript-language-server").join("lib").join("cli.mjs"))
}

/// The server needs the classic TypeScript next to it (`tsserver.js`). TypeScript 7 is a
/// rewrite without that file, so version 6 is installed – it only reads the code here;
/// the project is still built with whatever TypeScript it has itself.
fn ts_ready(app: &AppHandle) -> Result<bool, String> {
    let engine = ts_dir(app)?.join("node_modules").join("typescript").join("lib").join("tsserver.js");
    Ok(ts_script(app)?.exists() && engine.exists())
}

/// `Option<String>` from the window → the kind of server. Anything unknown is refused.
fn kind_of(kind: &Option<String>) -> Result<&'static str, String> {
    match kind.as_deref() {
        None | Some("csharp") => Ok("csharp"),
        Some("typescript") => Ok("typescript"),
        Some(_) => Err("Unknown language server.".into()),
    }
}

/// Under which name a server sits in the map: the folder and the kind together.
fn key(root: &str, kind: &str) -> String {
    format!("{root}\n{kind}")
}

fn name(kind: &str) -> &'static str {
    if kind == "typescript" { "TypeScript" } else { "C#" }
}

/// `dotnet` from PATH, or from the place where its installer puts it.
async fn dotnet_program() -> Option<String> {
    let fallback = PathBuf::from(std::env::var("ProgramFiles").unwrap_or_default()).join("dotnet").join("dotnet.exe");
    for program in ["dotnet".to_string(), fallback.to_string_lossy().into_owned()] {
        let works = Command::new(&program)
            .arg("--version")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .await
            .is_ok_and(|out| out.status.success());
        if works {
            return Some(program);
        }
    }
    None
}

/// Is the language server installed?
#[tauri::command]
pub fn lsp_status(app: AppHandle, kind: Option<String>) -> Result<bool, String> {
    Ok(match kind_of(&kind)? {
        "typescript" => ts_ready(&app)?,
        _ => server_path(&app)?.exists(),
    })
}

/// Downloads the TypeScript server and TypeScript itself with npm (about 30 MB).
async fn install_ts(app: &AppHandle) -> Result<(), String> {
    if ts_ready(app)? {
        return Ok(());
    }
    let (node, _) = crate::setup::find_node().await.ok_or("Node.js is needed first.")?;
    let npm = node
        .parent()
        .map(|dir| dir.join("node_modules").join("npm").join("bin").join("npm-cli.js"))
        .filter(|path| path.is_file())
        .ok_or("npm (the tool for downloading packages) is missing next to Node.js.")?;
    let dir = ts_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let manifest = dir.join("package.json");
    if !manifest.exists() {
        std::fs::write(&manifest, r#"{ "private": true }"#).map_err(|e| e.to_string())?;
    }
    let out = Command::new(&node)
        .arg(npm)
        .args(["install", "--no-audit", "--no-fund", "typescript-language-server", "typescript@6"])
        .current_dir(&dir)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if out.status.success() && ts_ready(app)? {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&out.stderr);
    Err(said.trim().lines().last().unwrap_or("The installation failed.").to_string())
}

/// Versions to try, newest first. `None` = the latest one. Each release of the server is built
/// for one version of .NET, and `dotnet` refuses a tool built for a newer .NET than is installed
/// – then an older release is the right one (0.28 is for .NET 10, 0.22 for .NET 9, 0.15 for .NET 8).
const VERSIONS: [Option<&str>; 4] = [None, Some("0.28.0"), Some("0.22.0"), Some("0.15.0")];

/// Downloads the language server (a .NET tool) into the app's data folder.
#[tauri::command]
pub async fn lsp_install(app: AppHandle, kind: Option<String>) -> Result<(), String> {
    if kind_of(&kind)? == "typescript" {
        return install_ts(&app).await;
    }
    let dir = tools_dir(&app)?;
    if server_path(&app)?.exists() {
        return Ok(());
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dotnet = dotnet_program().await.ok_or("The .NET SDK (dotnet) was not found.")?;
    let mut said = String::new();
    for version in VERSIONS {
        let mut command = Command::new(&dotnet);
        command.args(["tool", "install", "csharp-ls", "--tool-path"]).arg(&dir);
        if let Some(version) = version {
            command.args(["--version", version]);
        }
        let out = command
            .env("DOTNET_NOLOGO", "1")
            .env("DOTNET_CLI_UI_LANGUAGE", "en")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .await
            .map_err(|e| e.to_string())?;
        if out.status.success() && server_path(&app)?.exists() {
            return Ok(());
        }
        said = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    }
    Err(said.trim().lines().last().unwrap_or("The installation failed.").to_string())
}

/// Reads one message from the server: the header lines, then the body of the announced length.
/// `None` = the server closed its output (it ended).
pub(crate) async fn read_message<R: tokio::io::AsyncBufRead + Unpin>(reader: &mut R) -> Option<Value> {
    let mut length = 0usize;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).await.ok()? == 0 {
            return None;
        }
        let line = line.trim();
        if line.is_empty() {
            break; // the empty line ends the header
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse().ok()?;
            }
        }
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).await.ok()?;
    // A message we cannot read is skipped (`Null`), it must not end the conversation.
    Some(serde_json::from_slice(&body).unwrap_or(Value::Null))
}

pub(crate) fn kill(pid: u32) {
    // `std::process::Command` (not tokio's): fire and forget, nobody waits for taskkill.
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

/// Starts the server for a project (a running one is replaced: after the window reloads
/// it has to greet the server from the start). Its messages arrive as `lsp-message` events.
#[tauri::command]
pub async fn lsp_start(app: AppHandle, servers: State<'_, Servers>, root: String, kind: Option<String>) -> Result<(), String> {
    let kind = kind_of(&kind)?;
    let missing = || format!("The {} language server is not installed.", name(kind));
    let mut command = if kind == "typescript" {
        let script = ts_script(&app)?;
        if !ts_ready(&app)? {
            return Err(missing());
        }
        let (node, _) = crate::setup::find_node().await.ok_or("Node.js is needed first.")?;
        let mut command = Command::new(node);
        command.arg(script).arg("--stdio");
        command
    } else {
        let program = server_path(&app)?;
        if !program.exists() {
            return Err(missing());
        }
        Command::new(program)
    };
    let key = key(&root, kind);
    if let Some(old) = servers.0.lock().unwrap().remove(&key) {
        kill(old.pid);
    }
    let mut child = command
        .current_dir(&root)
        .env("DOTNET_NOLOGO", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| e.to_string())?;
    let pid = child.id().ok_or("The language server ended right away.")?;
    let mut stdin = child.stdin.take().ok_or("no input pipe")?;
    let stdout = child.stdout.take().ok_or("no output pipe")?;

    // Writer: takes messages from the channel and puts them, with the header, into the pipe.
    let (input, mut queue) = mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        while let Some(body) = queue.recv().await {
            let framed = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
            if stdin.write_all(framed.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                break;
            }
        }
    });
    // Reader: every message of the server goes to the window; at the end it says so.
    let (app_out, root_out, key_out) = (app.clone(), root.clone(), key.clone());
    tokio::spawn(async move {
        let mut reader = BufReader::new(stdout);
        while let Some(message) = read_message(&mut reader).await {
            let _ = app_out.emit("lsp-message", json!({ "root": root_out, "kind": kind, "message": message }));
        }
        let _ = child.wait().await;
        let servers = app_out.state::<Servers>();
        let mut map = servers.0.lock().unwrap();
        // Remove only our own entry – a newer server may already sit under the same folder.
        if map.get(&key_out).is_some_and(|server| server.pid == pid) {
            map.remove(&key_out);
            let _ = app_out.emit("lsp-exit", json!({ "root": root_out, "kind": kind }));
        }
    });

    servers.0.lock().unwrap().insert(key, Server { pid, input });
    Ok(())
}

/// Passes one message of the window to the server.
#[tauri::command]
pub fn lsp_send(servers: State<'_, Servers>, root: String, kind: Option<String>, message: Value) -> Result<(), String> {
    let map = servers.0.lock().unwrap();
    let server = map.get(&key(&root, kind_of(&kind)?)).ok_or("The language server is not running.")?;
    server.input.send(message.to_string()).map_err(|_| "The language server is not running.".to_string())
}

/// Stops the servers of a project (when its tab is closed).
#[tauri::command]
pub fn lsp_stop(servers: State<'_, Servers>, root: String) {
    let mut map = servers.0.lock().unwrap();
    for kind in ["csharp", "typescript"] {
        if let Some(server) = map.remove(&key(&root, kind)) {
            kill(server.pid);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_are_cut_by_their_announced_length() {
        let stream = b"Content-Length: 7\r\nContent-Type: x\r\n\r\n{\"a\":1}Content-Length: 2\r\n\r\n{}";
        // `block_on` runs an async piece of code to its end from ordinary (non-async) code.
        tauri::async_runtime::block_on(async {
            let mut reader = BufReader::new(&stream[..]);
            assert_eq!(read_message(&mut reader).await, Some(json!({ "a": 1 })));
            assert_eq!(read_message(&mut reader).await, Some(json!({})));
            assert_eq!(read_message(&mut reader).await, None);
        });
    }
}
