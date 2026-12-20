//! Checking the whole project: the language servers only look at the files open in the editor,
//! so for "is there an error anywhere?" we run the real compilers in the background –
//! `dotnet build` for .NET projects and `tsc --noEmit` wherever a `tsconfig.json` lies –
//! and hand their error and warning lines to the window (the Problems panel).

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use tauri::AppHandle;
use tokio::process::Command;

/// Windows flag: do not open a black console window for the started program.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const SKIPPED: [&str; 9] = ["bin", "obj", "node_modules", ".git", ".vs", "packages", "target", "dist", "__pycache__"];
const LIMIT: Duration = Duration::from_secs(300);
const MAX_LINES: usize = 2000;

/// What one compiler run said. `dir` is the folder it ran in, relative to the project
/// ("" = the project itself) – `tsc` prints paths relative to it.
#[derive(Serialize)]
pub struct Checked {
    dir: String,
    tool: String,
    lines: Vec<String>,
}

/// Folders with a `tsconfig.json`, down to a few levels (hidden and build folders are skipped).
fn ts_projects(dir: &Path, depth: u32, found: &mut Vec<PathBuf>) {
    if dir.join("tsconfig.json").is_file() {
        found.push(dir.to_path_buf());
    }
    if depth == 0 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        let folder = entry.file_type().is_ok_and(|kind| kind.is_dir());
        if folder && !name.starts_with('.') && !SKIPPED.contains(&name.as_str()) {
            ts_projects(&entry.path(), depth - 1, found);
        }
    }
}

/// The TypeScript compiler for a folder: the project's own (also from a folder above it,
/// as in a monorepo), or the one installed with our language server.
fn compiler(app: &AppHandle, root: &Path, dir: &Path) -> Option<PathBuf> {
    let inside = Path::new("node_modules").join("typescript").join("bin").join("tsc");
    let mut at = Some(dir);
    while let Some(folder) = at {
        if folder.join(&inside).is_file() {
            return Some(folder.join(&inside));
        }
        if folder == root {
            break;
        }
        at = folder.parent();
    }
    let ours = crate::lsp::ts_dir(app).ok()?.join(&inside);
    ours.is_file().then_some(ours)
}

/// Only the lines that name a problem are kept (a build prints a lot besides).
fn problems(output: &[u8]) -> Vec<String> {
    let mut lines: Vec<String> = String::from_utf8_lossy(output)
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| line.contains(": error ") || line.contains(": warning "))
        // "Could not copy the .dll" only means the program is running right now and holds
        // its file. The code was compiled all the same, so this is no problem of the code.
        .filter(|line| !["MSB3026", "MSB3027", "MSB3021"].iter().any(|code| line.contains(code)))
        .collect();
    lines.dedup();
    lines.truncate(MAX_LINES);
    lines
}

async fn run(mut command: Command, dir: &Path) -> Result<Vec<String>, String> {
    command.current_dir(dir).stdin(std::process::Stdio::null()).kill_on_drop(true).creation_flags(CREATE_NO_WINDOW);
    let out = tokio::time::timeout(LIMIT, command.output())
        .await
        .map_err(|_| "Checking the project took too long.".to_string())?
        .map_err(|e| e.to_string())?;
    // Compilers print problems to the normal output; the error output is added for safety.
    let mut all = out.stdout;
    all.extend_from_slice(&out.stderr);
    Ok(problems(&all))
}

/// Compiles the project without starting it and returns the errors and warnings found.
#[tauri::command]
pub async fn check_project(app: AppHandle, root: String) -> Result<Vec<Checked>, String> {
    let base = PathBuf::from(&root);
    let place = |dir: &Path| dir.strip_prefix(&base).map(|p| p.to_string_lossy().replace('\\', "/")).unwrap_or_default();
    let mut done = Vec::new();

    let mut dotnet = Vec::new();
    crate::run::collect_projects(&base, crate::run::DEPTH, &mut dotnet);
    for project in dotnet {
        let mut command = Command::new("dotnet");
        command.arg("build").arg(&project).args(["-nologo", "-v:q", "-clp:NoSummary", "-p:CopyRetryCount=0"]).env("DOTNET_CLI_UI_LANGUAGE", "en");
        let dir = project.parent().unwrap_or(&base).to_path_buf();
        let lines = run(command, &dir).await.map_err(|_| "The .NET SDK (dotnet) was not found.".to_string())?;
        done.push(Checked { dir: place(&dir), tool: "dotnet build".into(), lines });
    }

    let mut folders = Vec::new();
    ts_projects(&base, 3, &mut folders);
    if !folders.is_empty() {
        let (node, _) = crate::setup::find_node().await.ok_or("Node.js is needed first.")?;
        for dir in folders {
            // Without any TypeScript compiler around, this folder is skipped.
            let Some(tsc) = compiler(&app, &base, &dir) else { continue };
            let mut command = Command::new(&node);
            command.arg(tsc).args(["--noEmit", "--pretty", "false", "-p", "."]);
            done.push(Checked { dir: place(&dir), tool: "tsc".into(), lines: run(command, &dir).await? });
        }
    }
    if done.is_empty() {
        return Err("Nothing to check was found here (no .NET project and no tsconfig.json).".into());
    }
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_problem_lines_are_kept_once() {
        let out = b"Build started\r\nC:\\a\\F.cs(3,5): error CS1002: ; expected [C:\\a\\A.csproj]\r\nC:\\a\\F.cs(3,5): error CS1002: ; expected [C:\\a\\A.csproj]\r\nsrc/a.ts(1,1): warning TS6133: unused\r\nDone.\r\n";
        assert_eq!(problems(out).len(), 2);
    }

    #[test]
    fn folders_with_a_tsconfig_are_found_but_not_in_packages() {
        let dir = std::env::temp_dir().join(format!("nook-check-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for folder in ["frontend", "node_modules/pkg", "a/b/c/d/e"] {
            std::fs::create_dir_all(dir.join(folder)).unwrap();
            std::fs::write(dir.join(folder).join("tsconfig.json"), "{}").unwrap();
        }
        let mut found = Vec::new();
        ts_projects(&dir, 3, &mut found);
        assert_eq!(found, [dir.join("frontend")]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
