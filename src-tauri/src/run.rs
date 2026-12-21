//! Starting the user's own project from the Files view (the "Run" button).
//!
//! It looks at what the folder holds and offers what can be started (`run_targets`): a .NET
//! project (`dotnet run`), npm scripts from `package.json` (`npm run dev`…), a Rust crate
//! (`cargo run`), a Go module (`go run .`) or a Python entry file. Everything the build and the
//! program print is sent to the window line by line (event `run-output`), and `run-exit`
//! tells it when it is over.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;

/// Windows flag: do not open a black console window for the started program.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// What is running: "project folder + newline + target id" → process id. A project can have
/// several things running at once (its API and its web front end, say).
///
/// `Mutex` lets several commands share the map safely: whoever wants to touch it has to
/// `lock()` it first, and the lock is released when the guard goes out of scope.
#[derive(Default)]
pub struct Runs(Mutex<HashMap<String, u32>>);

const PROJECT_KINDS: [&str; 3] = ["csproj", "vbproj", "fsproj"];
/// Folders that never hold the project we are looking for.
const SKIPPED: [&str; 9] = ["bin", "obj", "node_modules", ".git", ".vs", "packages", "target", "dist", "__pycache__"];

/// All project files in `dir` and up to `depth` folders below it.
pub(crate) fn collect_projects(dir: &Path, depth: u32, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if path.is_dir() {
            if depth > 0 && !name.starts_with('.') && !SKIPPED.contains(&name.as_str()) {
                collect_projects(&path, depth - 1, found);
            }
        } else if path.extension().is_some_and(|ext| PROJECT_KINDS.iter().any(|kind| ext.eq_ignore_ascii_case(kind))) {
            found.push(path);
        }
    }
}

/// How deep below the project folder .NET projects are looked for ("backend/src/App/App.csproj").
pub(crate) const DEPTH: u32 = 4;

/// Does this project file build something that can be started? A program says so with
/// `<OutputType>Exe`; a web app or a background service by the SDK it uses.
fn is_program(project: &Path) -> bool {
    let text = std::fs::read_to_string(project).unwrap_or_default();
    text.contains("Exe</OutputType>") || text.contains("Microsoft.NET.Sdk.Web") || text.contains("Microsoft.NET.Sdk.Worker")
}

/// The project to start: one that builds a program (`<OutputType>Exe` or `WinExe`) wins over
/// libraries and tests; among equals the one closest to the project folder.
pub fn find_project(root: &Path) -> Option<PathBuf> {
    let mut found = Vec::new();
    collect_projects(root, DEPTH, &mut found);
    // `sort_by_key` with a tuple sorts by the first value, then by the second.
    found.sort_by_key(|path| (!is_program(path), path.components().count(), path.clone()));
    found.into_iter().next()
}

/// Something that can be started: what to call it, where, and the command line.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Target {
    /// Stable name of the choice (the window remembers which one was picked last).
    pub(crate) id: String,
    /// What the user sees: "npm run dev — frontend".
    label: String,
    #[serde(skip)]
    dir: PathBuf,
    #[serde(skip)]
    program: String,
    #[serde(skip)]
    args: Vec<String>,
}

impl Target {
    /// The project file of a .NET target (`dotnet run --project <file>`), for the debugger.
    pub(crate) fn project(&self) -> Option<String> {
        (self.program == "dotnet" && self.args.first().is_some_and(|arg| arg == "run")).then(|| self.args.last().cloned()).flatten()
    }
}

fn target(root: &Path, dir: &Path, program: &str, args: &[&str], shown: &str) -> Target {
    // The folder relative to the project, for the label and the id ("" = the project itself).
    let place = dir.strip_prefix(root).map(|p| p.to_string_lossy().replace('\\', "/")).unwrap_or_default();
    let label = if place.is_empty() { shown.to_string() } else { format!("{shown} — {place}") };
    Target { id: format!("{shown}|{place}"), label, dir: dir.to_path_buf(), program: program.into(), args: args.iter().map(|a| a.to_string()).collect() }
}

/// What one folder offers (without looking into the folders below it).
fn targets_in(root: &Path, dir: &Path, found: &mut Vec<Target>) {
    // npm scripts: the ones that start something. `npm` is a .cmd file on Windows, so it is
    // started through `cmd /C`.
    if let Ok(text) = std::fs::read_to_string(dir.join("package.json")) {
        let scripts = serde_json::from_str::<serde_json::Value>(&text).ok().and_then(|json| json.get("scripts").cloned());
        if let Some(scripts) = scripts {
            if scripts.get("tauri").is_some() {
                found.push(target(root, dir, "cmd", &["/C", "npm", "run", "tauri", "dev"], "npm run tauri dev"));
            }
            for script in ["dev", "start", "serve"] {
                if scripts.get(script).is_some() {
                    found.push(target(root, dir, "cmd", &["/C", "npm", "run", script], &format!("npm run {script}")));
                }
            }
        }
    }
    // A Rust crate that builds a program (a Tauri app's crate is started through npm above).
    if dir.join("Cargo.toml").is_file() && dir.join("src").join("main.rs").is_file() && !dir.join("tauri.conf.json").is_file() {
        found.push(target(root, dir, "cargo", &["run"], "cargo run"));
    }
    if dir.join("go.mod").is_file() {
        found.push(target(root, dir, "go", &["run", "."], "go run ."));
    }
    if dir.join("manage.py").is_file() {
        found.push(target(root, dir, "python", &["manage.py", "runserver"], "python manage.py runserver"));
    } else if let Some(entry) = ["main.py", "app.py"].iter().find(|name| dir.join(name).is_file()) {
        found.push(target(root, dir, "python", &["-u", entry], &format!("python {entry}")));
    }
}

fn walk_targets(root: &Path, dir: &Path, depth: u32, found: &mut Vec<Target>) {
    targets_in(root, dir, found);
    if depth == 0 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut folders: Vec<PathBuf> = entries.flatten().map(|entry| entry.path()).filter(|path| path.is_dir()).collect();
    folders.sort();
    for folder in folders {
        let name = folder.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        // Hidden folders (.next, .venv) and build output hold copies, not the project.
        if !name.starts_with('.') && !SKIPPED.contains(&name.as_str()) {
            walk_targets(root, &folder, depth - 1, found);
        }
    }
}

/// Everything in the project that can be started, the most likely choice first.
pub fn find_targets(root: &Path) -> Vec<Target> {
    let mut found = Vec::new();
    // .NET: programs only (a library cannot be started), the same order as `find_project`.
    let mut projects = Vec::new();
    collect_projects(root, DEPTH, &mut projects);
    projects.retain(|path| is_program(path));
    projects.sort_by_key(|path| (path.components().count(), path.clone()));
    if projects.is_empty() {
        projects.extend(find_project(root)); // no program among them: offer the nearest project anyway
    }
    for project in projects {
        let name = project.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let dir = project.parent().unwrap_or(root);
        let mut one = target(root, dir, "dotnet", &["run", "--project", &project.to_string_lossy()], &format!("dotnet run {name}"));
        one.dir = root.to_path_buf(); // as before: the program starts in the project folder
        found.push(one);
    }
    walk_targets(root, root, 2, &mut found);
    found
}

/// What the Run button can start in this project.
#[tauri::command]
pub fn run_targets(root: String) -> Vec<Target> {
    find_targets(Path::new(&root))
}

/// Removes colour codes (ESC [ … letter) – dev servers print them even into a pipe.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            // Skip the parameters up to and including the final letter.
            for code in chars.by_ref() {
                if code.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Forwards everything read from `stream` to the window, one line at a time.
///
/// The bytes are not guaranteed to be UTF-8 (the build prints in the console's code page),
/// so we read raw lines and replace what cannot be decoded instead of failing.
async fn forward<R: AsyncRead + Unpin>(stream: R, app: AppHandle, root: String, target: String) {
    let mut reader = BufReader::new(stream);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match reader.read_until(b'\n', &mut buffer).await {
            Ok(0) | Err(_) => break, // the program closed its output
            Ok(_) => {
                let line = String::from_utf8_lossy(&buffer);
                let _ = app.emit("run-output", json!({ "root": root, "target": target, "line": plain(line.trim_end()) }));
            }
        }
    }
}

/// A configuration name is handed to `dotnet` as an argument: letters, digits, spaces and
/// `_ . -` only, and never a leading dash (that would be read as an option).
pub(crate) fn config_name(name: &str) -> Result<&str, String> {
    let fine = !name.starts_with('-') && name.len() <= 60 && name.chars().all(|c| c.is_alphanumeric() || " _.-".contains(c));
    if fine { Ok(name) } else { Err("This is not a valid configuration name.".into()) }
}

/// The configurations a project file or a solution file speaks of. Three places name them:
/// `<Configurations>Debug;Release;Release_Fox</Configurations>`, conditions such as
/// `'$(Configuration)|$(Platform)'=='Release_Fox|AnyCPU'`, and a solution's `Debug|Any CPU = …` lines.
fn configurations(text: &str, found: &mut Vec<String>) {
    let mut add = |name: &str| {
        let name = name.trim();
        if !name.is_empty() && config_name(name).is_ok() && !found.iter().any(|known| known.eq_ignore_ascii_case(name)) {
            found.push(name.to_string());
        }
    };
    for piece in text.split("<Configurations>").skip(1) {
        for name in piece.split("</Configurations>").next().unwrap_or("").split(';') {
            add(name);
        }
    }
    for piece in text.split("$(Configuration)").skip(1) {
        // After the variable comes `'=='Name'` or `|$(Platform)'=='Name|AnyCPU'`.
        if let Some(value) = piece.split("=='").nth(1).filter(|_| piece.trim_start_matches("|$(Platform)").trim_start().starts_with("'")) {
            add(value.split(['\'', '|']).next().unwrap_or(""));
        }
    }
    let mut inside = false;
    for line in text.lines().map(str::trim) {
        if line.starts_with("GlobalSection(SolutionConfigurationPlatforms)") {
            inside = true;
        } else if line.starts_with("EndGlobalSection") {
            inside = false;
        } else if inside {
            add(line.split('|').next().unwrap_or(""));
        }
    }
}

/// The build configurations of a .NET target: Debug and Release always, then whatever the
/// project file and the solution files beside or above it (up to the project folder) add.
#[tauri::command]
pub fn run_configs(root: String, target: String) -> Vec<String> {
    let base = Path::new(&root);
    let Some(project) = find_targets(base).iter().find(|one| one.id == target).and_then(Target::project) else {
        return Vec::new();
    };
    let mut found = vec!["Debug".to_string(), "Release".to_string()];
    let project = PathBuf::from(project);
    configurations(&std::fs::read_to_string(&project).unwrap_or_default(), &mut found);
    let mut at = project.parent();
    while let Some(dir) = at {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if entry.path().extension().is_some_and(|e| e.eq_ignore_ascii_case("sln")) {
                configurations(&std::fs::read_to_string(entry.path()).unwrap_or_default(), &mut found);
            }
        }
        if dir == base {
            break;
        }
        at = dir.parent();
    }
    found
}

fn command_for(program: &str, target: &Target) -> Command {
    let mut command = Command::new(program);
    command
        .args(&target.args)
        .current_dir(&target.dir)
        .env("DOTNET_NOLOGO", "1")
        .env("DOTNET_CLI_UI_LANGUAGE", "en")
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    command
}

/// Builds and starts the project in `root`: the target with the given id, or the first one.
/// Returns what was started (its id and label).
#[tauri::command]
pub async fn run_project(
    app: AppHandle,
    runs: State<'_, Runs>,
    root: String,
    target: Option<String>,
    config: Option<String>,
    action: Option<String>,
) -> Result<Target, String> {
    let targets = find_targets(Path::new(&root));
    // The ids come from `find_targets` itself; an unknown one simply falls back to the first target.
    let mut picked = targets
        .iter()
        .find(|one| Some(&one.id) == target.as_ref())
        .or(targets.first())
        .cloned()
        .ok_or("Nothing to run was found in this folder.")?;
    // A .NET program can be built in a chosen configuration (Debug, Release, the project's own),
    // and instead of starting it can be only built, built from scratch, or cleaned.
    if let Some(project) = picked.project() {
        let name = Path::new(&project).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        match action.as_deref() {
            None | Some("run") => {}
            Some("build") => picked.args = vec!["build".into(), project.clone()],
            Some("rebuild") => picked.args = vec!["build".into(), project.clone(), "--no-incremental".into()],
            Some("clean") => picked.args = vec!["clean".into(), project.clone()],
            Some(_) => return Err("Unknown action.".into()),
        }
        if let Some(action) = action.as_deref().filter(|a| *a != "run") {
            picked.label = format!("dotnet {action} {name}");
        }
        if let Some(config) = config.as_deref().filter(|c| !c.is_empty()) {
            picked.args.push("-c".into());
            picked.args.push(config_name(config)?.to_string());
        }
    }
    let key = format!("{root}\n{}", picked.id);
    if runs.0.lock().unwrap().contains_key(&key) {
        return Err("The project is already running.".into());
    }

    let mut child = match command_for(&picked.program, &picked).spawn() {
        Ok(child) => child,
        // `dotnet` is normally on PATH; if not, try the place where the installer puts it.
        Err(_) if picked.program == "dotnet" => {
            let fallback = PathBuf::from(std::env::var("ProgramFiles").unwrap_or_default()).join("dotnet").join("dotnet.exe");
            command_for(&fallback.to_string_lossy(), &picked)
                .spawn()
                .map_err(|_| "The .NET SDK (dotnet) was not found.".to_string())?
        }
        Err(_) => return Err(format!("{}: the program was not found – is it installed?", picked.program)),
    };
    if let Some(pid) = child.id() {
        runs.0.lock().unwrap().insert(key.clone(), pid);
    }

    // `take()` moves the pipes out of the child so that separate tasks can own them.
    if let Some(out) = child.stdout.take() {
        tokio::spawn(forward(out, app.clone(), root.clone(), picked.id.clone()));
    }
    if let Some(err) = child.stderr.take() {
        tokio::spawn(forward(err, app.clone(), root.clone(), picked.id.clone()));
    }
    // A background task waits for the end and tells the window. It needs its own copies
    // (`clone`) because it lives longer than this function.
    let (app_done, root_done, id_done) = (app.clone(), root.clone(), picked.id.clone());
    tokio::spawn(async move {
        let code = child.wait().await.ok().and_then(|status| status.code());
        app_done.state::<Runs>().0.lock().unwrap().remove(&key);
        let _ = app_done.emit("run-exit", json!({ "root": root_done, "target": id_done, "code": code }));
    });

    Ok(picked)
}

/// Stops one running target of a project. `dotnet run` starts the program as its child, so the whole
/// process tree has to go (`taskkill /T`); killing only `dotnet` would leave the program open.
#[tauri::command]
pub async fn stop_project(runs: State<'_, Runs>, root: String, target: String) -> Result<(), String> {
    // Copy the id out so the lock is not held across the `await` below.
    let pid = runs.0.lock().unwrap().get(&format!("{root}\n{target}")).copied();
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
    fn configurations_are_found_in_all_three_spellings() {
        let mut found = vec!["Debug".to_string(), "Release".to_string()];
        configurations("<Project><PropertyGroup><Configurations>Debug;Release;Release_Fox</Configurations></PropertyGroup>\n<PropertyGroup Condition=\"'$(Configuration)|$(Platform)'=='Test Build|AnyCPU'\">\n<PropertyGroup Condition=\" '$(Configuration)' == 'Demo' \"></Project>", &mut found);
        configurations("Global\n\tGlobalSection(SolutionConfigurationPlatforms) = preSolution\n\t\tDebug|Any CPU = Debug|Any CPU\n\t\tStaging|Any CPU = Staging|Any CPU\n\tEndGlobalSection\nEndGlobal", &mut found);
        assert_eq!(found, ["Debug", "Release", "Release_Fox", "Test Build", "Staging"]);
        assert!(config_name("-o").is_err());
    }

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

    #[test]
    fn other_kinds_of_projects_are_offered_too() {
        let dir = std::env::temp_dir().join(format!("agentnook-targets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for sub in ["frontend/node_modules/x", "frontend/.next", "backend/src", "tool", "api/src/Shop.Api", "api/src/Shop.Domain"] {
            std::fs::create_dir_all(dir.join(sub)).unwrap();
        }
        std::fs::write(dir.join("frontend/package.json"), r#"{ "scripts": { "dev": "next dev", "build": "next build", "start": "next start" } }"#).unwrap();
        std::fs::write(dir.join("frontend/node_modules/x/package.json"), r#"{ "scripts": { "dev": "x" } }"#).unwrap();
        std::fs::write(dir.join("frontend/.next/package.json"), r#"{ "scripts": { "dev": "x" } }"#).unwrap();
        std::fs::write(dir.join("backend/Cargo.toml"), "[package]").unwrap();
        std::fs::write(dir.join("backend/src/main.rs"), "fn main() {}").unwrap();
        std::fs::write(dir.join("tool/main.py"), "print(1)").unwrap();
        // A web API has no <OutputType>; its SDK says it can be started. The library beside it cannot.
        std::fs::write(dir.join("api/src/Shop.Api/Shop.Api.csproj"), r#"<Project Sdk="Microsoft.NET.Sdk.Web"></Project>"#).unwrap();
        std::fs::write(dir.join("api/src/Shop.Domain/Shop.Domain.csproj"), r#"<Project Sdk="Microsoft.NET.Sdk"></Project>"#).unwrap();

        let labels: Vec<String> = find_targets(&dir).into_iter().map(|one| one.label).collect();
        assert_eq!(labels, ["dotnet run Shop.Api.csproj — api/src/Shop.Api", "cargo run — backend", "npm run dev — frontend", "npm run start — frontend", "python main.py — tool"]);
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(find_targets(&dir).is_empty());
    }

    #[test]
    fn colour_codes_are_removed() {
        assert_eq!(plain("\u{1b}[32m✓\u{1b}[0m Ready on \u{1b}[1mhttp://localhost:3000\u{1b}[22m"), "✓ Ready on http://localhost:3000");
        assert_eq!(plain("plain [text]"), "plain [text]");
    }
}
