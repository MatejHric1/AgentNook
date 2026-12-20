//! Starting the user's own project from the Files view (the "Run" button).
//!
//! For now this knows .NET projects: it finds the `.csproj` and starts `dotnet run`, which
//! builds the project and launches it. Everything the build and the program print is sent to
//! the window line by line (event `run-output`), and `run-exit` tells it when it is over.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;

/// Windows flag: do not open a black console window for the started program.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The running projects: project folder → process id of its `dotnet run`.
///
/// `Mutex` lets several commands share the map safely: whoever wants to touch it has to
/// `lock()` it first, and the lock is released when the guard goes out of scope.
#[derive(Default)]
pub struct Runs(Mutex<HashMap<String, u32>>);

const PROJECT_KINDS: [&str; 3] = ["csproj", "vbproj", "fsproj"];
/// Folders that never hold the project we are looking for.
const SKIPPED: [&str; 6] = ["bin", "obj", "node_modules", ".git", ".vs", "packages"];

/// All project files in `dir` and up to `depth` folders below it.
fn collect_projects(dir: &Path, depth: u32, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if path.is_dir() {
            if depth > 0 && !SKIPPED.contains(&name.as_str()) {
                collect_projects(&path, depth - 1, found);
            }
        } else if path.extension().is_some_and(|ext| PROJECT_KINDS.iter().any(|kind| ext.eq_ignore_ascii_case(kind))) {
            found.push(path);
        }
    }
}

/// The project to start: one that builds a program (`<OutputType>Exe` or `WinExe`) wins over
/// libraries and tests; among equals the one closest to the project folder.
pub fn find_project(root: &Path) -> Option<PathBuf> {
    let mut found = Vec::new();
    collect_projects(root, 2, &mut found);
    // `sort_by_key` with a tuple sorts by the first value, then by the second.
    found.sort_by_key(|path| {
        let text = std::fs::read_to_string(path).unwrap_or_default();
        let runnable = text.contains("Exe</OutputType>");
        (!runnable, path.components().count(), path.clone())
    });
    found.into_iter().next()
}

/// Forwards everything read from `stream` to the window, one line at a time.
///
/// The bytes are not guaranteed to be UTF-8 (the build prints in the console's code page),
/// so we read raw lines and replace what cannot be decoded instead of failing.
async fn forward<R: AsyncRead + Unpin>(stream: R, app: AppHandle, root: String) {
    let mut reader = BufReader::new(stream);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer).await {
            Ok(0) | Err(_) => break, // the program closed its output
            Ok(_) => {
                let line = String::from_utf8_lossy(&buffer);
                let _ = app.emit("run-output", json!({ "root": root, "line": line.trim_end() }));
            }
        }
    }
}

fn dotnet(program: &str, project: &Path, root: &str) -> Command {
    let mut command = Command::new(program);
    command
        .arg("run")
        .arg("--project")
        .arg(project)
        .current_dir(root)
        .env("DOTNET_NOLOGO", "1")
        .env("DOTNET_CLI_UI_LANGUAGE", "en")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    command
}

/// Builds and starts the project in `root`. Returns the name of the project file it picked.
#[tauri::command]
pub async fn run_project(app: AppHandle, runs: State<'_, Runs>, root: String) -> Result<String, String> {
    if runs.0.lock().unwrap().contains_key(&root) {
        return Err("The project is already running.".into());
    }
    let project = find_project(Path::new(&root)).ok_or("No .NET project (.csproj) was found in this folder.")?;

    // `dotnet` is normally on PATH; if not, try the place where the installer puts it.
    let mut child = match dotnet("dotnet", &project, &root).spawn() {
        Ok(child) => child,
        Err(_) => {
            let fallback = PathBuf::from(std::env::var("ProgramFiles").unwrap_or_default()).join("dotnet").join("dotnet.exe");
            dotnet(&fallback.to_string_lossy(), &project, &root)
                .spawn()
                .map_err(|_| "The .NET SDK (dotnet) was not found.".to_string())?
        }
    };
    if let Some(pid) = child.id() {
        runs.0.lock().unwrap().insert(root.clone(), pid);
    }

    // `take()` moves the pipes out of the child so that separate tasks can own them.
    if let Some(out) = child.stdout.take() {
        tokio::spawn(forward(out, app.clone(), root.clone()));
    }
    if let Some(err) = child.stderr.take() {
        tokio::spawn(forward(err, app.clone(), root.clone()));
    }
    // A background task waits for the end and tells the window. It needs its own copies
    // (`clone`) because it lives longer than this function.
    let (app_done, root_done) = (app.clone(), root.clone());
    tokio::spawn(async move {
        let code = child.wait().await.ok().and_then(|status| status.code());
        app_done.state::<Runs>().0.lock().unwrap().remove(&root_done);
        let _ = app_done.emit("run-exit", json!({ "root": root_done, "code": code }));
    });

    Ok(project.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default())
}

/// Stops the running project. `dotnet run` starts the program as its child, so the whole
/// process tree has to go (`taskkill /T`); killing only `dotnet` would leave the program open.
#[tauri::command]
pub async fn stop_project(runs: State<'_, Runs>, root: String) -> Result<(), String> {
    // Copy the id out so the lock is not held across the `await` below.
    let pid = runs.0.lock().unwrap().get(&root).copied();
    let Some(pid) = pid else { return Ok(()) };
    Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_program_wins_over_a_library_and_build_folders_are_skipped() {
        let dir = std::env::temp_dir().join(format!("agentnook-run-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for sub in ["Lib", "App", "App/bin"] {
            std::fs::create_dir_all(dir.join(sub)).unwrap();
        }
        std::fs::write(dir.join("Lib/Lib.csproj"), "<Project></Project>").unwrap();
        std::fs::write(dir.join("App/App.csproj"), "<Project><OutputType>WinExe</OutputType></Project>").unwrap();
        std::fs::write(dir.join("App/bin/Old.csproj"), "<Project><OutputType>Exe</OutputType></Project>").unwrap();

        assert_eq!(find_project(&dir), Some(dir.join("App").join("App.csproj")));
        assert_eq!(find_project(&dir.join("Lib")), Some(dir.join("Lib").join("Lib.csproj")));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(find_project(&dir), None);
    }
}
