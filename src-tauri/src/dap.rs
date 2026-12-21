//! Debugging .NET programs: stopping at a line, stepping, looking at variables.
//!
//! Like the language servers, the debugger is a separate open-source program we only start and
//! talk to: `netcoredbg` (by Samsung, MIT licence). The language is the Debug Adapter Protocol –
//! JSON messages framed exactly like the language servers' (`Content-Length` header, then the
//! body), so the reading code is shared with `lsp.rs`. What to ask and what to show is decided
//! by the window (`src/debug.ts`).
//!
//! It is not part of the installer: `dap_install` downloads it (about 4 MB) on the user's request.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;

/// Windows flag: do not open a black console window for the started program.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DOWNLOAD: &str = "https://github.com/Samsung/netcoredbg/releases/latest/download/netcoredbg-win64.zip";

struct Session {
    pid: u32,
    input: mpsc::UnboundedSender<String>,
}

/// The running debuggers by the id the window gave them.
#[derive(Default)]
pub struct Sessions(Mutex<HashMap<String, Session>>);

fn tools(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("tools"))
}
fn debugger(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(tools(app)?.join("netcoredbg").join("netcoredbg.exe"))
}

/// Is the debugger installed?
#[tauri::command]
pub fn dap_status(app: AppHandle) -> Result<bool, String> {
    Ok(debugger(&app)?.exists())
}

/// Downloads the debugger and unpacks it into the app's data folder.
#[tauri::command]
pub async fn dap_install(app: AppHandle) -> Result<(), String> {
    if debugger(&app)?.exists() {
        return Ok(());
    }
    let dir = tools(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // PowerShell can both download and unzip; the paths travel in environment variables, so
    // nothing in them can be mistaken for a part of the script.
    const SCRIPT: &str = "$ProgressPreference = 'SilentlyContinue'; $ErrorActionPreference = 'Stop'; \
        $zip = Join-Path $env:NOOK_DIR 'netcoredbg.zip'; \
        Invoke-WebRequest -UseBasicParsing -Uri $env:NOOK_URL -OutFile $zip; \
        Expand-Archive -Force -LiteralPath $zip -DestinationPath $env:NOOK_DIR; Remove-Item -LiteralPath $zip";
    let out = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT])
        .env("NOOK_DIR", &dir)
        .env("NOOK_URL", DOWNLOAD)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if debugger(&app)?.exists() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&out.stderr);
    Err(said.trim().lines().next().unwrap_or("The download failed.").to_string())
}

/// What the debugger needs to start a program: the built file and the folder to run it in.
#[derive(Serialize)]
pub struct Prepared {
    program: String,
    cwd: String,
}

async fn dotnet(args: &[&str]) -> Result<std::process::Output, String> {
    let fallback = PathBuf::from(std::env::var("ProgramFiles").unwrap_or_default()).join("dotnet").join("dotnet.exe");
    for program in ["dotnet".to_string(), fallback.to_string_lossy().into_owned()] {
        let out = Command::new(&program).args(args).env("DOTNET_CLI_UI_LANGUAGE", "en").creation_flags(CREATE_NO_WINDOW).output().await;
        if let Ok(out) = out {
            return Ok(out);
        }
    }
    Err("The .NET SDK (dotnet) was not found.".into())
}

/// Builds a .NET target of the project (the same list as Run offers) and says where the
/// built program is. A failed build returns its error lines.
#[tauri::command]
pub async fn debug_prepare(root: String, target: String, config: Option<String>) -> Result<Prepared, String> {
    // The configuration picked beside Run (Debug when none): both the build and the question
    // "where is the program?" must use the same one.
    let config = crate::run::config_name(config.as_deref().filter(|c| !c.is_empty()).unwrap_or("Debug"))?.to_string();
    let property = format!("-p:Configuration={config}");
    let found = crate::run::find_targets(Path::new(&root));
    let picked = found.iter().find(|one| one.id == target).ok_or("This cannot be debugged.")?;
    let project = picked.project().ok_or("Debugging works for .NET programs only (for now).")?;
    let built = dotnet(&["build", &project, "-nologo", "-v:q", "-clp:NoSummary", "-c", &config]).await?;
    if !built.status.success() {
        let text = String::from_utf8_lossy(&built.stdout);
        let errors: Vec<&str> = text.lines().filter(|line| line.contains(": error ")).take(30).collect();
        return Err(if errors.is_empty() { "The build failed.".into() } else { errors.join("\n") });
    }
    // MSBuild itself tells where the result lands (bin\Debug\net10.0-windows\App.dll).
    let asked = dotnet(&["msbuild", &project, "-nologo", "-getProperty:TargetPath", &property]).await?;
    let program = String::from_utf8_lossy(&asked.stdout).trim().to_string();
    if program.is_empty() || !Path::new(&program).is_file() {
        return Err("The built program was not found.".into());
    }
    let cwd = Path::new(&project).parent().map(|dir| dir.to_string_lossy().into_owned()).unwrap_or(root);
    Ok(Prepared { program, cwd })
}

/// Starts a debugger. Its messages arrive as `dap-message` events.
#[tauri::command]
pub async fn dap_start(app: AppHandle, sessions: State<'_, Sessions>, id: String, cwd: String) -> Result<(), String> {
    let program = debugger(&app)?;
    if !program.exists() {
        return Err("The debugger is not installed.".into());
    }
    let mut child = Command::new(program)
        .arg("--interpreter=vscode")
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| e.to_string())?;
    let pid = child.id().ok_or("The debugger ended right away.")?;
    let mut stdin = child.stdin.take().ok_or("no input pipe")?;
    let stdout = child.stdout.take().ok_or("no output pipe")?;

    // The same two background tasks as for a language server: one writes, one reads.
    let (input, mut queue) = mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        while let Some(body) = queue.recv().await {
            let framed = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
            if stdin.write_all(framed.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                break;
            }
        }
    });
    let (app_out, id_out) = (app.clone(), id.clone());
    tokio::spawn(async move {
        let mut reader = BufReader::new(stdout);
        while let Some(message) = crate::lsp::read_message(&mut reader).await {
            let _ = app_out.emit("dap-message", json!({ "id": id_out, "message": message }));
        }
        let _ = child.wait().await;
        app_out.state::<Sessions>().0.lock().unwrap().remove(&id_out);
        let _ = app_out.emit("dap-exit", json!({ "id": id_out }));
    });
    sessions.0.lock().unwrap().insert(id, Session { pid, input });
    Ok(())
}

/// Passes one message of the window to the debugger.
#[tauri::command]
pub fn dap_send(sessions: State<'_, Sessions>, id: String, message: Value) -> Result<(), String> {
    let map = sessions.0.lock().unwrap();
    let session = map.get(&id).ok_or("The debugger is not running.")?;
    session.input.send(message.to_string()).map_err(|_| "The debugger is not running.".to_string())
}

/// Stops a debugger together with the program it runs.
#[tauri::command]
pub fn dap_stop(sessions: State<'_, Sessions>, id: Option<String>) {
    match id {
        Some(id) => {
            if let Some(session) = sessions.0.lock().unwrap().remove(&id) {
                crate::lsp::kill(session.pid);
            }
        }
        // No name = all of them: a window that has just loaded knows none of the old ones.
        None => stop_all(&sessions),
    }
}

/// Stops every debugger (the window reloaded, or the app is closing). A program left paused
/// under a debugger would keep its files locked and the next build would fail.
pub fn stop_all(sessions: &Sessions) {
    // `drain` empties the map and hands us what was in it.
    for (_, session) in sessions.0.lock().unwrap().drain() {
        crate::lsp::kill(session.pid);
    }
}
