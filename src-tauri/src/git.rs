//! Git in the window: what changed in the project, committing, branches, pull and push.
//!
//! Unlike `checkpoints.rs` (a hidden store of our own), this works with the project's *real*
//! repository and with the user's own Git setup – their name, their signing, their hooks.
//! We only run the `git` program and read what it prints; nothing here is clever.

use std::path::{Component, Path};
use std::time::Duration;

use serde::Serialize;
use tokio::process::Command;

/// Windows flag: do not open a black console window for the started program.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const QUICK: Duration = Duration::from_secs(20);
/// Commits can run hooks, pull and push talk to a server.
const SLOW: Duration = Duration::from_secs(120);

/// One changed file. `status`: "M" modified, "A" added, "D" deleted, "R" renamed,
/// "U" in conflict, "?" new and not known to Git yet.
#[derive(Serialize, Debug, PartialEq)]
pub struct File {
    path: String,
    status: String,
}

/// Everything the panel shows. `#[derive(Default)]` gives an "empty" value for free:
/// false, zeros, empty texts and lists.
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct State {
    /// Is the project folder the top of a repository?
    repo: bool,
    /// The folder lies inside a larger repository (we do not handle that here).
    outer: bool,
    branch: String,
    branches: Vec<String>,
    /// Does the branch have a counterpart on the server?
    upstream: bool,
    /// Commits we have and the server does not / the other way round.
    ahead: u32,
    behind: u32,
    /// A merge is under way (it stopped on conflicts and waits for them to be resolved).
    merging: bool,
    files: Vec<File>,
}

/// One commit in the history.
#[derive(Serialize, Debug)]
pub struct Commit {
    hash: String,
    short: String,
    subject: String,
    author: String,
    /// "3 days ago" – Git words it itself.
    when: String,
}

/// Is this a full commit name (only hex digits)? Anything else must never reach the command line.
fn is_hash(text: &str) -> bool {
    (text.len() == 40 || text.len() == 64) && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Runs Git in the project folder. Returns what it printed, or what it complained about.
async fn run(root: &str, args: &[&str], limit: Duration) -> Result<Vec<u8>, String> {
    let program = crate::checkpoints::program().await.ok_or("Git was not found.")?;
    let out = Command::new(program)
        .arg("-C")
        .arg(root)
        // Paths are taken literally (a file may be called `a*.txt`) and printed as they are.
        .args(["--literal-pathspecs", "-c", "core.quotepath=false"])
        .args(args)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        // Never wait for a password typed into a console nobody can see.
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let out = tokio::time::timeout(limit, out)
        .await
        .map_err(|_| "Git took too long.".to_string())?
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        // Git explains itself on the error output; a refused commit sometimes on the normal one.
        let said = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if said.is_empty() { String::from_utf8_lossy(&out.stdout).trim().to_string() } else { said })
    }
}

/// A path given relative to the project: no `..`, no drive, not empty.
fn plain(path: &str) -> Result<&str, String> {
    let fine = !path.is_empty() && Path::new(path).components().all(|part| matches!(part, Component::Normal(_)));
    if fine { Ok(path) } else { Err("The file is outside the project.".into()) }
}

/// Reads `git status --porcelain=v2 --branch -z`: records separated by zero bytes.
/// Lines with `#` describe the branch, the others one file each.
fn parse_status(out: &[u8]) -> State {
    let mut state = State { repo: true, ..State::default() };
    let mut records = out.split(|byte| *byte == 0).map(String::from_utf8_lossy);
    while let Some(record) = records.next() {
        if let Some(head) = record.strip_prefix("# branch.head ") {
            state.branch = head.to_string();
        } else if record.starts_with("# branch.upstream ") {
            state.upstream = true;
        } else if let Some(counts) = record.strip_prefix("# branch.ab ") {
            // "+2 -1" = two commits ahead, one behind.
            let mut numbers = counts.split(' ').map(|n| n[1..].parse().unwrap_or(0));
            state.ahead = numbers.next().unwrap_or(0);
            state.behind = numbers.next().unwrap_or(0);
        } else if let Some(path) = record.strip_prefix("? ") {
            state.files.push(File { path: path.to_string(), status: "?".into() });
        } else {
            // "1 XY …" ordinary change, "2 XY …" rename (followed by one more record: the old
            // path), "u XY …" conflict. The path is the last field and may contain spaces.
            let (kind, fields) = match record.chars().next() {
                Some('1') => ('1', 9),
                Some('2') => ('2', 10),
                Some('u') => ('u', 11),
                _ => continue,
            };
            let parts: Vec<&str> = record.splitn(fields, ' ').collect();
            let (Some(xy), Some(path)) = (parts.get(1), parts.get(fields - 1)) else { continue };
            if kind == '2' {
                records.next(); // the old name
            }
            let status = match kind {
                'u' => "U",
                '2' => "R",
                _ if xy.contains('D') => "D",
                _ if xy.starts_with('A') => "A",
                _ => "M",
            };
            state.files.push(File { path: path.to_string(), status: status.into() });
        }
    }
    state
}

async fn state(root: &str) -> Result<State, String> {
    // `--show-prefix` prints where we are inside the repository: empty at its top.
    let Ok(prefix) = run(root, &["rev-parse", "--show-prefix"], QUICK).await else {
        return Ok(State::default());
    };
    if !String::from_utf8_lossy(&prefix).trim().is_empty() {
        return Ok(State { outer: true, ..State::default() });
    }
    let out = run(root, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], QUICK).await?;
    let mut state = parse_status(&out);
    state.merging = run(root, &["rev-parse", "-q", "--verify", "MERGE_HEAD"], QUICK).await.is_ok();
    let names = run(root, &["branch", "--format=%(refname:short)"], QUICK).await.unwrap_or_default();
    state.branches = String::from_utf8_lossy(&names)
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty() && !name.starts_with('('))
        .map(String::from)
        .collect();
    Ok(state)
}

async fn original(root: &str, path: &str) -> Option<Vec<u8>> {
    let spec = format!("HEAD:{}", plain(path).ok()?.replace('\\', "/"));
    run(root, &["show", &spec], QUICK).await.ok()
}

async fn commit(root: &str, message: &str, paths: &[String]) -> Result<(), String> {
    // The commit that ends a merge takes everything (Git refuses to commit only some files
    // then), may have nothing to add, and has a message prepared by Git itself.
    if run(root, &["rev-parse", "-q", "--verify", "MERGE_HEAD"], QUICK).await.is_ok() {
        run(root, &["add", "-A"], SLOW).await?;
        let save: &[&str] = if message.trim().is_empty() { &["commit", "-q", "--no-edit"] } else { &["commit", "-q", "-m", message] };
        return run(root, save, SLOW).await.map(|_| ());
    }
    if message.trim().is_empty() {
        return Err("Write what the commit is about first.".into());
    }
    if paths.is_empty() {
        return Err("Nothing is chosen to commit.".into());
    }
    // `--` ends the options: whatever follows is a file, even if its name starts with a dash.
    let mut add = vec!["add", "-A", "--"];
    let mut save = vec!["commit", "-q", "-m", message, "--only", "--"];
    for path in paths {
        add.push(plain(path)?);
        save.push(path);
    }
    run(root, &add, SLOW).await?;
    run(root, &save, SLOW).await.map(|_| ())
}

/// Is this an acceptable branch name? Git itself decides; we only keep options out.
async fn branch_name<'a>(root: &str, name: &'a str) -> Result<&'a str, String> {
    let fine = !name.starts_with('-') && run(root, &["check-ref-format", "--branch", name], QUICK).await.is_ok();
    if fine { Ok(name) } else { Err("This is not a valid branch name.".into()) }
}

/// The state of the project's repository: branch, changed files, how far from the server.
#[tauri::command]
pub async fn git_state(root: String) -> Result<State, String> {
    state(&root).await
}

/// The text a file has in the last commit (`None` = it is new). For the comparison view.
#[tauri::command]
pub async fn git_original(root: String, path: String) -> Result<Option<String>, String> {
    let Some(bytes) = original(&root, &path).await else { return Ok(None) };
    if bytes.len() > 2 * 1024 * 1024 || bytes.iter().take(8000).any(|byte| *byte == 0) {
        return Err("This file cannot be shown as text.".into());
    }
    Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}

/// Commits the given files with a message.
#[tauri::command]
pub async fn git_commit(root: String, message: String, paths: Vec<String>) -> Result<(), String> {
    commit(&root, &message, &paths).await
}

/// Switches to a branch, or creates a new one from where we are (`create`).
#[tauri::command]
pub async fn git_switch(root: String, branch: String, create: bool) -> Result<(), String> {
    let name = branch_name(&root, branch.trim()).await?;
    let args: &[&str] = if create { &["switch", "-c", name] } else { &["switch", name] };
    run(&root, args, QUICK).await.map(|_| ())
}

/// Throws away the changes of one file: it gets the content of the last commit again.
/// (A file Git does not know yet is deleted by the window instead, into the Recycle Bin.)
#[tauri::command]
pub async fn git_discard(root: String, path: String) -> Result<(), String> {
    run(&root, &["restore", "--source=HEAD", "--staged", "--worktree", "--", plain(&path)?], QUICK).await.map(|_| ())
}

/// Pull (merging when both sides have new commits), push, or just a look at the server (fetch).
/// Returns what Git said.
#[tauri::command]
pub async fn git_sync(root: String, what: String) -> Result<String, String> {
    let has_upstream = run(&root, &["rev-parse", "--abbrev-ref", "@{upstream}"], QUICK).await.is_ok();
    if what == "pull" {
        return pull(&root).await;
    }
    let args: &[&str] = match (what.as_str(), has_upstream) {
        ("push", true) => &["push"],
        // The first push of a new branch also tells Git where the branch lives on the server.
        ("push", false) => &["push", "-u", "origin", "HEAD"],
        ("fetch", _) => &["fetch"],
        _ => return Err("Unknown action.".into()),
    };
    let out = run(&root, args, SLOW).await?;
    Ok(String::from_utf8_lossy(&out).trim().to_string())
}

/// Pull, the careful way: first only "fast-forward" (the server is simply ahead of us).
/// When both sides have new commits, the two are merged; a merge that stops on a
/// conflict is not an error here – the panel then offers "Mine" / "Theirs" for each file.
async fn pull(root: &str) -> Result<String, String> {
    let first = match run(root, &["pull", "--ff-only"], SLOW).await {
        Ok(out) => return Ok(String::from_utf8_lossy(&out).trim().to_string()),
        Err(error) => error,
    };
    // "3\t1" = three commits only we have, one only the server has.
    let counts = run(root, &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], QUICK).await.unwrap_or_default();
    let counts = String::from_utf8_lossy(&counts);
    let apart = counts.split_whitespace().filter(|n| *n != "0").count() == 2;
    if !apart {
        return Err(first);
    }
    match run(root, &["merge", "--no-edit", "@{upstream}"], SLOW).await {
        Ok(_) => Ok("Merged the server's commits with yours.".into()),
        Err(_) if run(root, &["rev-parse", "-q", "--verify", "MERGE_HEAD"], QUICK).await.is_ok() => {
            Ok("You and the server changed the same places.".into())
        }
        Err(error) => Err(error),
    }
}

/// The last commits of the current branch, newest first.
#[tauri::command]
pub async fn git_log(root: String) -> Result<Vec<Commit>, String> {
    // Fields are separated by the "unit separator" character and commits by the "record
    // separator" – two characters that never occur in a commit message.
    let out = run(&root, &["log", "-n", "60", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1e"], QUICK).await.unwrap_or_default();
    let text = String::from_utf8_lossy(&out);
    Ok(text
        .split('\u{1e}')
        .filter_map(|record| {
            let fields: Vec<&str> = record.trim().split('\u{1f}').collect();
            let [hash, short, subject, author, when] = fields[..] else { return None };
            Some(Commit { hash: hash.into(), short: short.into(), subject: subject.into(), author: author.into(), when: when.into() })
        })
        .collect())
}

/// The files one commit changed.
#[tauri::command]
pub async fn git_commit_files(root: String, hash: String) -> Result<Vec<File>, String> {
    if !is_hash(&hash) {
        return Err("Unknown commit.".into());
    }
    let out = run(&root, &["diff-tree", "--no-commit-id", "--name-status", "-r", "--root", "--no-renames", "-z", &hash], QUICK).await?;
    // Zero-separated pairs: the status letter, then the path.
    let parts: Vec<String> = out.split(|byte| *byte == 0).map(|part| String::from_utf8_lossy(part).into_owned()).collect();
    Ok(parts.chunks(2).filter(|pair| pair.len() == 2 && !pair[1].is_empty()).map(|pair| File { path: pair[1].clone(), status: pair[0].chars().take(1).collect() }).collect())
}

/// The text a file had in a commit, or (`before`) just before it. `None` = it did not exist then.
#[tauri::command]
pub async fn git_text(root: String, hash: String, path: String, before: bool) -> Result<Option<String>, String> {
    if !is_hash(&hash) {
        return Err("Unknown commit.".into());
    }
    let spec = format!("{hash}{}:{}", if before { "^" } else { "" }, plain(&path)?.replace('\\', "/"));
    let Ok(bytes) = run(&root, &["show", &spec], QUICK).await else { return Ok(None) };
    if bytes.len() > 2 * 1024 * 1024 || bytes.iter().take(8000).any(|byte| *byte == 0) {
        return Err("This file cannot be shown as text.".into());
    }
    Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}

/// Settles a conflict in one file by taking one whole side: "ours" (the branch we are on)
/// or "theirs" (what is being merged in). The file is then marked as resolved.
#[tauri::command]
pub async fn git_resolve(root: String, path: String, side: String) -> Result<(), String> {
    let flag = match side.as_str() {
        "ours" => "--ours",
        "theirs" => "--theirs",
        _ => return Err("Unknown action.".into()),
    };
    let path = plain(&path)?;
    run(&root, &["checkout", flag, "--", path], QUICK).await?;
    run(&root, &["add", "--", path], QUICK).await.map(|_| ())
}

/// Gives up a merge that stopped on conflicts: everything is as before it.
#[tauri::command]
pub async fn git_abort(root: String) -> Result<(), String> {
    run(&root, &["merge", "--abort"], QUICK).await.map(|_| ())
}

/// Makes the project folder a repository.
#[tauri::command]
pub async fn git_init(root: String) -> Result<(), String> {
    run(&root, &["init", "-q"], QUICK).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_output_is_read() {
        let h = "a".repeat(40);
        let out = format!(
            "# branch.oid {h}\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0\
             1 .M N... 100644 100644 100644 {h} {h} src/my file.ts\0\
             1 A. N... 000000 100644 100644 {h} {h} new.ts\0\
             1 .D N... 100644 100644 000000 {h} {h} gone.ts\0\
             2 R. N... 100644 100644 100644 {h} {h} R100 b.ts\0a.ts\0\
             u UU N... 100644 100644 100644 100644 {h} {h} {h} fight.ts\0\
             ? notes.txt\0"
        );
        let state = parse_status(out.as_bytes());
        assert_eq!((state.branch.as_str(), state.upstream, state.ahead, state.behind), ("main", true, 2, 1));
        let seen: Vec<(&str, &str)> = state.files.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect();
        assert_eq!(seen, [("src/my file.ts", "M"), ("new.ts", "A"), ("gone.ts", "D"), ("b.ts", "R"), ("fight.ts", "U"), ("notes.txt", "?")]);
    }

    #[test]
    fn paths_outside_the_project_are_refused() {
        assert!(plain("src/a.ts").is_ok());
        assert!(plain("../a.ts").is_err());
        assert!(plain("C:\\x").is_err());
        assert!(plain("").is_err());
    }

    /// The whole round with a real Git: init, commit, change, compare, discard, branch.
    #[test]
    fn a_repository_round() {
        tauri::async_runtime::block_on(async {
            if crate::checkpoints::program().await.is_none() {
                return; // no Git on this machine
            }
            let dir = std::env::temp_dir().join(format!("nook-git-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(dir.join("sub")).unwrap();
            let root = dir.to_string_lossy().into_owned();
            assert!(!state(&root).await.unwrap().repo);

            run(&root, &["init", "-q", "-b", "main"], QUICK).await.unwrap();
            for setting in [["user.name", "Test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]] {
                run(&root, &["config", setting[0], setting[1]], QUICK).await.unwrap();
            }
            assert!(state(dir.join("sub").to_str().unwrap()).await.unwrap().outer);
            std::fs::write(dir.join("a.txt"), "one\n").unwrap();
            std::fs::write(dir.join("b.txt"), "two\n").unwrap();
            let found = state(&root).await.unwrap();
            assert_eq!(found.files.len(), 2);
            assert_eq!(found.files[0].status, "?");

            // Only a.txt is committed; b.txt stays new.
            commit(&root, "first", &["a.txt".to_string()]).await.unwrap();
            let found = state(&root).await.unwrap();
            assert_eq!(found.branch, "main");
            assert_eq!(found.files, [File { path: "b.txt".into(), status: "?".into() }]);

            std::fs::write(dir.join("a.txt"), "ONE\n").unwrap();
            assert_eq!(original(&root, "a.txt").await.unwrap(), b"one\n");
            assert!(original(&root, "b.txt").await.is_none());
            git_discard(root.clone(), "a.txt".into()).await.unwrap();
            assert_eq!(std::fs::read(dir.join("a.txt")).unwrap(), b"one\n");

            git_switch(root.clone(), "feature/x".into(), true).await.unwrap();
            let found = state(&root).await.unwrap();
            assert_eq!(found.branch, "feature/x");
            assert_eq!(found.branches, ["feature/x", "main"]);
            assert!(git_switch(root.clone(), "--orphan".into(), true).await.is_err());
            assert!(commit(&root, "  ", &["b.txt".to_string()]).await.is_err());

            // History: the commit, its files and the text before and in it.
            let log = git_log(root.clone()).await.unwrap();
            assert_eq!((log.len(), log[0].subject.as_str()), (1, "first"));
            let files = git_commit_files(root.clone(), log[0].hash.clone()).await.unwrap();
            assert_eq!(files, [File { path: "a.txt".into(), status: "A".into() }]);
            assert_eq!(git_text(root.clone(), log[0].hash.clone(), "a.txt".into(), false).await.unwrap().as_deref(), Some("one\n"));
            assert_eq!(git_text(root.clone(), log[0].hash.clone(), "a.txt".into(), true).await.unwrap(), None);

            // A conflict: both branches change the same line; "theirs" settles it.
            std::fs::write(dir.join("a.txt"), "feature\n").unwrap();
            commit(&root, "on feature", &["a.txt".to_string()]).await.unwrap();
            git_switch(root.clone(), "main".into(), false).await.unwrap();
            std::fs::write(dir.join("a.txt"), "main\n").unwrap();
            commit(&root, "on main", &["a.txt".to_string()]).await.unwrap();
            assert!(run(&root, &["merge", "feature/x"], QUICK).await.is_err());
            let found = state(&root).await.unwrap();
            assert!(found.merging);
            assert!(found.files.contains(&File { path: "a.txt".into(), status: "U".into() }));
            git_resolve(root.clone(), "a.txt".into(), "theirs".into()).await.unwrap();
            assert_eq!(std::fs::read(dir.join("a.txt")).unwrap(), b"feature\n");
            commit(&root, "merged", &["a.txt".to_string()]).await.unwrap();
            assert!(!state(&root).await.unwrap().merging);
            let _ = std::fs::remove_dir_all(&dir);
        });
    }
}
