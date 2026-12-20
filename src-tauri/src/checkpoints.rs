//! Checkpoints: what the agent changed in a project, and a way back.
//!
//! Before every message to the agent we take a snapshot of the project's files. Afterwards the
//! window can ask "what differs from that snapshot?", show the old text next to the new one,
//! and put single files (or everything) back.
//!
//! We do not write the snapshot logic ourselves – Git is very good at exactly this. Each project
//! gets a hidden Git store of its own in the app's data folder
//! (`%LOCALAPPDATA%\sk.agentnook.app\checkpoints\<name>`); the project folder is only *looked at*
//! (`--work-tree`). The project's own `.git`, if it has one, is never touched.

use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio::process::Command;
use tokio::sync::Mutex;

/// Windows flag: do not open a black console window for the started program.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Folders that are never part of a snapshot: build output and downloaded packages.
/// (What the project's own `.gitignore` lists is left out as well – Git reads it itself.)
const EXCLUDED: [&str; 10] = ["node_modules", ".vs", "bin", "obj", "target", ".idea", "dist", "__pycache__", ".venv", ".git"];
/// A folder with more files than this is not a project (somebody opened a whole disk).
const MAX_FILES: usize = 50_000;
/// Larger files are not shown as text in the comparison.
const MAX_TEXT: usize = 2 * 1024 * 1024;

const QUICK: Duration = Duration::from_secs(20);
const SLOW: Duration = Duration::from_secs(60);

/// Git must not run twice at once on one store. A `Mutex` from tokio can be held across
/// `.await` (the one from `std` cannot) – whoever comes second simply waits its turn.
#[derive(Default)]
pub struct Lock(Mutex<()>);

/// One changed file. `old` / `new` are Git's names (hashes) of the file's content before and
/// now; `None` means "the file did not / does not exist".
#[derive(Serialize, Debug, PartialEq)]
pub struct Change {
    path: String,
    /// "A" added, "M" modified, "D" deleted.
    status: String,
    old: Option<String>,
    new: Option<String>,
    added: u32,
    removed: u32,
}

/// What to put back: the file and the content it should have (`None` = it should not exist).
#[derive(Deserialize)]
pub struct Restore {
    path: String,
    blob: Option<String>,
}

/// `git` from PATH, or from the place where its installer puts it. Looked up once.
pub(crate) async fn program() -> Option<&'static str> {
    // Remembered only once it is found: Git may get installed while the app is running.
    static FOUND: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    if let Some(found) = FOUND.get() {
        return Some(found);
    }
    let fallback = PathBuf::from(std::env::var("ProgramFiles").unwrap_or_default()).join("Git").join("cmd").join("git.exe");
    for candidate in ["git".to_string(), fallback.to_string_lossy().into_owned()] {
        let works = Command::new(&candidate)
            .arg("--version")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .await
            .is_ok_and(|out| out.status.success());
        if works {
            return Some(FOUND.get_or_init(|| candidate));
        }
    }
    None
}

/// Is Git on this computer? Without it the changes of the agent cannot be tracked.
#[tauri::command]
pub async fn git_status() -> bool {
    program().await.is_some()
}

/// Installs Git through `winget` (the package installer that is part of Windows 11).
/// Windows asks for permission while doing so.
#[tauri::command]
pub async fn git_install() -> Result<(), String> {
    let manual = "Git could not be installed – get it from git-scm.com.";
    Command::new("winget")
        .args(["install", "--id", "Git.Git", "--exact", "--source", "winget", "--silent", "--accept-package-agreements", "--accept-source-agreements"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .await
        .map_err(|_| manual.to_string())?;
    // Our own process still has the old PATH; `program` also looks where the installer puts Git.
    if program().await.is_some() { Ok(()) } else { Err(manual.into()) }
}

/// A short, stable name for a project folder (FNV-1a hash of its path), used as the store's name.
fn name_of(root: &str) -> String {
    let clean = root.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in clean.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn store_of(app: &AppHandle, root: &str) -> Result<PathBuf, String> {
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("checkpoints").join(name_of(root)))
}

/// Is this a Git object name (only hex digits)? Anything else must never reach the command line.
fn is_hash(text: &str) -> bool {
    (text.len() == 40 || text.len() == 64) && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A path inside the project, given relative to it. `..` or an absolute path is refused.
fn place(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    let plain = !relative.is_empty() && path.components().all(|part| matches!(part, Component::Normal(_)));
    if plain { Ok(root.join(path)) } else { Err("The file is outside the project.".into()) }
}

/// Counts files below `dir` (without the excluded folders) and stops early at `MAX_FILES`.
fn count_files(dir: &Path, count: &mut usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if *count > MAX_FILES {
            return;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            if !EXCLUDED.contains(&name.as_str()) {
                count_files(&entry.path(), count);
            }
        } else {
            *count += 1;
        }
    }
}

/// Runs Git on the store, looking at the project folder. Returns what it printed.
async fn git(store: &Path, root: &Path, args: &[&str], limit: Duration) -> Result<Vec<u8>, String> {
    let program = program().await.ok_or("Git was not found.")?;
    let mut command = Command::new(program);
    command.arg("--git-dir").arg(store).arg("--work-tree").arg(root);
    // Settings for this run only. The files must be stored byte for byte (no line-ending
    // conversion), and nothing from the user's own Git setup (signing, hooks) may get in the way.
    let hooks = format!("core.hooksPath={}", store.join("no-hooks").display());
    for setting in [
        "core.autocrlf=false",
        "core.safecrlf=false",
        "core.quotepath=false",
        "core.longpaths=true",
        "commit.gpgsign=false",
        "user.name=Agent Nook",
        "user.email=checkpoints@agentnook.invalid",
        "advice.addEmbeddedRepo=false",
        hooks.as_str(),
    ] {
        command.args(["-c", setting]);
    }
    command
        .args(args)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true) // if we give up waiting, the program is stopped too
        .creation_flags(CREATE_NO_WINDOW);
    // `timeout` wraps a future: it yields `Err` when the time runs out first.
    let out = tokio::time::timeout(limit, command.output())
        .await
        .map_err(|_| "Keeping track of changes took too long.".to_string())?
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Creates the store on first use.
async fn prepare(store: &Path, root: &Path) -> Result<(), String> {
    if !root.is_dir() {
        return Err("The project folder does not exist.".into());
    }
    if store.join("HEAD").exists() {
        return Ok(());
    }
    let mut count = 0;
    count_files(root, &mut count);
    if count > MAX_FILES {
        return Err("This folder is too large to keep track of changes.".into());
    }
    std::fs::create_dir_all(store).map_err(|e| e.to_string())?;
    git(store, root, &["init", "-q"], QUICK).await?;
    let info = store.join("info");
    std::fs::create_dir_all(&info).map_err(|e| e.to_string())?;
    let excluded: String = EXCLUDED.iter().map(|name| format!("{name}/\n")).collect();
    std::fs::write(info.join("exclude"), excluded).map_err(|e| e.to_string())?;
    // Highest-priority attributes: every file is taken as it is, whatever the project's own
    // `.gitattributes` says about line endings or filters.
    std::fs::write(info.join("attributes"), "* -text -filter -ident\n").map_err(|e| e.to_string())?;
    Ok(())
}

/// Makes the store's picture of the project current (`git add -A`).
async fn stage(store: &Path, root: &Path) -> Result<(), String> {
    for attempt in 0..2 {
        // `--ignore-errors`: a file locked by another program is skipped, the rest still goes in.
        match git(store, root, &["add", "-A", "--ignore-errors", "--", "."], SLOW).await {
            // A run that was killed half-way leaves a lock file behind; remove it and try again.
            Err(said) if said.contains("index.lock") && attempt == 0 => {
                let _ = std::fs::remove_file(store.join("index.lock"));
            }
            Err(said) if said.contains("took too long") => {
                let _ = std::fs::remove_file(store.join("index.lock"));
                return Err(said);
            }
            _ => return Ok(()),
        }
    }
    Ok(())
}

async fn take(store: &Path, root: &Path) -> Result<String, String> {
    prepare(store, root).await?;
    stage(store, root).await?;
    git(store, root, &["commit", "-q", "--allow-empty", "--no-verify", "-m", "checkpoint"], QUICK).await?;
    let out = git(store, root, &["rev-parse", "HEAD"], QUICK).await?;
    Ok(String::from_utf8_lossy(&out).trim().to_string())
}

/// Reads `git diff --raw -z`: records `:mode mode old new STATUS`, each followed by its path,
/// all separated by zero bytes.
fn parse_raw(out: &[u8]) -> Vec<Change> {
    let mut changes = Vec::new();
    let mut parts = out.split(|byte| *byte == 0).map(String::from_utf8_lossy);
    while let Some(head) = parts.next() {
        let Some(head) = head.strip_prefix(':') else { continue };
        let Some(path) = parts.next() else { break };
        let fields: Vec<&str> = head.split(' ').collect();
        let [old_mode, new_mode, old, new, status] = fields[..] else { continue };
        // Links and nested repositories are not files we could show or put back.
        if [old_mode, new_mode].iter().any(|mode| *mode == "120000" || *mode == "160000") {
            continue;
        }
        let real = |hash: &str| (!hash.bytes().all(|b| b == b'0')).then(|| hash.to_string());
        changes.push(Change {
            path: path.into_owned(),
            status: status.chars().take(1).collect(),
            old: real(old),
            new: real(new),
            added: 0,
            removed: 0,
        });
    }
    changes
}

async fn changes(store: &Path, root: &Path, base: &str) -> Result<Vec<Change>, String> {
    if !is_hash(base) {
        return Err("Unknown checkpoint.".into());
    }
    prepare(store, root).await?;
    stage(store, root).await?;
    let raw = git(store, root, &["diff", "--cached", "--raw", "--no-renames", "--no-abbrev", "-z", base], QUICK).await?;
    let mut found = parse_raw(&raw);
    // A second pass for the "+3 −1" counts: `added<TAB>removed<TAB>path`, zero-separated.
    let counts = git(store, root, &["diff", "--cached", "--numstat", "--no-renames", "-z", base], QUICK).await?;
    for record in counts.split(|byte| *byte == 0) {
        let record = String::from_utf8_lossy(record);
        let mut fields = record.splitn(3, '\t');
        let (Some(added), Some(removed), Some(path)) = (fields.next(), fields.next(), fields.next()) else { continue };
        if let Some(change) = found.iter_mut().find(|change| change.path == path) {
            change.added = added.parse().unwrap_or(0);
            change.removed = removed.parse().unwrap_or(0);
        }
    }
    Ok(found)
}

async fn blob(store: &Path, root: &Path, hash: &str) -> Result<Vec<u8>, String> {
    if !is_hash(hash) {
        return Err("Unknown checkpoint.".into());
    }
    git(store, root, &["cat-file", "blob", hash], QUICK).await
}

async fn restore(store: &Path, root: &Path, items: &[Restore]) -> Result<(), String> {
    for item in items {
        let target = place(root, &item.path)?;
        match &item.blob {
            Some(hash) => {
                let bytes = blob(store, root, hash).await?;
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                std::fs::write(&target, bytes).map_err(|e| e.to_string())?;
            }
            None => {
                if target.exists() {
                    std::fs::remove_file(&target).map_err(|e| e.to_string())?;
                }
                // Folders that are empty now go too (`remove_dir` refuses a folder with content).
                let mut folder = target.parent();
                while let Some(dir) = folder {
                    if dir == root || std::fs::remove_dir(dir).is_err() {
                        break;
                    }
                    folder = dir.parent();
                }
            }
        }
    }
    Ok(())
}

/// Takes a snapshot of the project and returns its name.
#[tauri::command]
pub async fn checkpoint_take(app: AppHandle, lock: State<'_, Lock>, root: String) -> Result<String, String> {
    let _turn = lock.0.lock().await; // released by itself when the function ends
    take(&store_of(&app, &root)?, Path::new(&root)).await
}

/// Which files differ now from the snapshot `base`.
#[tauri::command]
pub async fn checkpoint_changes(app: AppHandle, lock: State<'_, Lock>, root: String, base: String) -> Result<Vec<Change>, String> {
    let _turn = lock.0.lock().await;
    changes(&store_of(&app, &root)?, Path::new(&root), &base).await
}

/// The text a file had (by the content's name from `checkpoint_changes`).
#[tauri::command]
pub async fn checkpoint_text(app: AppHandle, lock: State<'_, Lock>, root: String, blob_id: String) -> Result<String, String> {
    let _turn = lock.0.lock().await;
    let bytes = blob(&store_of(&app, &root)?, Path::new(&root), &blob_id).await?;
    if bytes.len() > MAX_TEXT || bytes.iter().take(8000).any(|byte| *byte == 0) {
        return Err("This file cannot be shown as text.".into());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Puts files back to an earlier content (or removes the ones that did not exist).
#[tauri::command]
pub async fn checkpoint_restore(app: AppHandle, lock: State<'_, Lock>, root: String, items: Vec<Restore>) -> Result<(), String> {
    let _turn = lock.0.lock().await;
    restore(&store_of(&app, &root)?, Path::new(&root), &items).await
}

/// How long a store is kept after its last use: a week, or a month for a project that is
/// still open in a tab (`kept`).
fn is_stale(days_unused: u64, kept: bool) -> bool {
    days_unused > if kept { 30 } else { 7 }
}

/// Tidies up: removes the stores nobody has used for a long time. `keep` are the folders of
/// the open tabs. Returns how many stores went.
#[tauri::command]
pub async fn checkpoint_tidy(app: AppHandle, lock: State<'_, Lock>, keep: Vec<String>) -> Result<u32, String> {
    let _turn = lock.0.lock().await;
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let kept: Vec<String> = keep.iter().map(|root| name_of(root)).collect();
    let mut removed = 0;
    let Ok(stores) = std::fs::read_dir(data.join("checkpoints")) else { return Ok(0) };
    for store in stores.flatten() {
        let name = store.file_name().to_string_lossy().into_owned();
        // Only our own stores: 16 hex digits with Git's HEAD file inside.
        if name.len() != 16 || !name.bytes().all(|b| b.is_ascii_hexdigit()) || !store.path().join("HEAD").is_file() {
            continue;
        }
        // The index file is rewritten whenever the store is used; its age is the store's idle time.
        let used = [store.path().join("index"), store.path().join("HEAD")]
            .iter()
            .find_map(|file| std::fs::metadata(file).and_then(|meta| meta.modified()).ok());
        let Some(age) = used.and_then(|time| time.elapsed().ok()) else { continue };
        if is_stale(age.as_secs() / 86_400, kept.contains(&name)) && std::fs::remove_dir_all(store.path()).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_stores_are_stale_sooner_without_an_open_tab() {
        assert!(!is_stale(3, false));
        assert!(is_stale(8, false));
        assert!(!is_stale(8, true));
        assert!(is_stale(31, true));
    }

    #[test]
    fn the_store_name_ignores_case_and_slashes() {
        assert_eq!(name_of("C:\\Work\\App"), name_of("c:/work/app/"));
        assert_ne!(name_of("C:\\Work\\App"), name_of("C:\\Work\\App2"));
        assert_eq!(name_of("x").len(), 16);
    }

    #[test]
    fn only_paths_inside_the_project_are_accepted() {
        let root = Path::new("C:\\p");
        assert!(place(root, "src/a.cs").is_ok());
        assert!(place(root, "../a.cs").is_err());
        assert!(place(root, "C:\\Windows\\a.cs").is_err());
        assert!(place(root, "").is_err());
    }

    #[test]
    fn raw_diff_output_is_read() {
        let zero = "0".repeat(40);
        let (a, b) = ("a".repeat(40), "b".repeat(40));
        let out = format!(":100644 100644 {a} {b} M\0src/x.cs\0:000000 100644 {zero} {b} A\0new file.txt\0:100644 000000 {a} {zero} D\0gone.txt\0:000000 160000 {zero} {b} A\0nested\0");
        let found = parse_raw(out.as_bytes());
        assert_eq!(found.len(), 3);
        assert_eq!((found[0].path.as_str(), found[0].status.as_str()), ("src/x.cs", "M"));
        assert_eq!(found[1].old, None);
        assert_eq!(found[1].path, "new file.txt");
        assert_eq!(found[2].new, None);
    }

    /// The whole round with a real Git: snapshot, change, list, old text, put back.
    #[test]
    fn a_change_is_seen_and_can_be_put_back() {
        tauri::async_runtime::block_on(async {
            if program().await.is_none() {
                return; // no Git on this machine
            }
            let dir = std::env::temp_dir().join(format!("nook-checkpoint-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            let (root, store) = (dir.join("project"), dir.join("store"));
            std::fs::create_dir_all(root.join("bin")).unwrap();
            std::fs::write(root.join("a.txt"), "one\r\ntwo\r\n").unwrap();
            std::fs::write(root.join("gone.txt"), "bye").unwrap();
            std::fs::write(root.join("bin").join("app.exe"), "x").unwrap();

            let base = take(&store, &root).await.unwrap();
            std::fs::write(root.join("a.txt"), "one\r\nTWO\r\nthree\r\n").unwrap();
            std::fs::remove_file(root.join("gone.txt")).unwrap();
            std::fs::create_dir_all(root.join("sub")).unwrap();
            std::fs::write(root.join("sub").join("new.txt"), "hi").unwrap();
            std::fs::write(root.join("bin").join("app.exe"), "y").unwrap(); // build output: not tracked

            let mut found = changes(&store, &root, &base).await.unwrap();
            found.sort_by(|x, y| x.path.cmp(&y.path));
            let seen: Vec<(&str, &str)> = found.iter().map(|c| (c.path.as_str(), c.status.as_str())).collect();
            assert_eq!(seen, [("a.txt", "M"), ("gone.txt", "D"), ("sub/new.txt", "A")]);
            assert_eq!((found[0].added, found[0].removed), (2, 1));
            let before = blob(&store, &root, found[0].old.as_ref().unwrap()).await.unwrap();
            assert_eq!(before, b"one\r\ntwo\r\n"); // byte for byte, Windows line endings kept

            let items: Vec<Restore> = found.iter().map(|c| Restore { path: c.path.clone(), blob: c.old.clone() }).collect();
            restore(&store, &root, &items).await.unwrap();
            assert_eq!(std::fs::read(root.join("a.txt")).unwrap(), b"one\r\ntwo\r\n");
            assert_eq!(std::fs::read(root.join("gone.txt")).unwrap(), b"bye");
            assert!(!root.join("sub").exists());
            assert!(changes(&store, &root, &base).await.unwrap().is_empty());
            let _ = std::fs::remove_dir_all(&dir);
        });
    }
}
