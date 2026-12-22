//! Reading and writing the files of a project, for the built-in editor.
//!
//! Every command gets the project folder (`root`) and a path inside it. Nothing outside the
//! project can be touched: `inside` refuses paths that lead out of it (e.g. through `..`).

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

/// Larger files are not opened in the editor – they are almost never source code.
const MAX_SIZE: u64 = 2 * 1024 * 1024;

/// Joins `path` onto `root` and makes sure the result still lies inside `root`.
///
/// `canonicalize` turns a path into its real, absolute form (it resolves `..` and links),
/// so comparing the two afterwards cannot be tricked. It only works for paths that exist.
pub(crate) fn inside(root: &str, path: &str) -> Result<PathBuf, String> {
    let root = Path::new(root)
        .canonicalize()
        .map_err(|_| "The project folder does not exist.".to_string())?;
    let full = root
        .join(path)
        .canonicalize()
        .map_err(|_| "The file does not exist.".to_string())?;
    if full.starts_with(&root) {
        Ok(full)
    } else {
        Err("The file is outside the project.".into())
    }
}

/// The contents of one folder: folders first, then files, each sorted by name.
#[tauri::command]
pub fn list_dir(root: String, path: String) -> Result<Vec<Value>, String> {
    let dir = inside(&root, &path)?;
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        // `let ... else`: an entry we cannot read is simply skipped.
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".git" {
            continue; // git's own bookkeeping, thousands of files nobody edits by hand
        }
        let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
        entries.push((is_dir, name));
    }
    // Folders first (`!is_dir` sorts `false` before `true`), then by name without regard to case.
    entries.sort_by_key(|(is_dir, name)| (!is_dir, name.to_lowercase()));
    Ok(entries
        .into_iter()
        .map(|(dir, name)| json!({ "name": name, "dir": dir }))
        .collect())
}

/// Reads a text file. Big files and files that are not text are refused.
#[tauri::command]
pub fn read_text_file(root: String, path: String) -> Result<String, String> {
    let file = inside(&root, &path)?;
    let size = std::fs::metadata(&file).map_err(|e| e.to_string())?.len();
    if size > MAX_SIZE {
        return Err("The file is too large to open here.".into());
    }
    let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
    // `from_utf8` checks that the bytes really are text; a picture or a program is not.
    String::from_utf8(bytes).map_err(|_| "This is not a text file.".to_string())
}

/// Saves a text file that already exists.
#[tauri::command]
pub fn write_text_file(root: String, path: String, text: String) -> Result<(), String> {
    let file = inside(&root, &path)?;
    std::fs::write(file, text).map_err(|e| e.to_string())
}

/// Where a file or folder that does not exist yet would be: its parent has to be inside the
/// project (checked with `inside`), and the name itself must be a plain name – no slashes,
/// no `..`, none of the characters Windows forbids.
fn inside_new(root: &str, path: &str) -> Result<PathBuf, String> {
    let path = path.replace('\\', "/");
    // `rsplit_once` cuts at the last slash: "src/app/new.cs" → ("src/app", "new.cs").
    let (parent, name) = path.rsplit_once('/').unwrap_or(("", &path));
    let name = name.trim();
    let forbidden = |c: char| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control();
    if name.is_empty() || name == "." || name == ".." || name.ends_with('.') || name.contains(forbidden) {
        return Err("That is not a valid name.".into());
    }
    let target = inside(root, parent)?.join(name);
    if target.exists() {
        return Err("Something with that name already exists.".into());
    }
    Ok(target)
}

/// Creates a new text file with the given content.
#[tauri::command]
pub fn create_file(root: String, path: String, text: String) -> Result<(), String> {
    std::fs::write(inside_new(&root, &path)?, text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_dir(root: String, path: String) -> Result<(), String> {
    std::fs::create_dir(inside_new(&root, &path)?).map_err(|e| e.to_string())
}

/// Where new projects usually go: the folder Visual Studio uses, or the user's own folder.
#[tauri::command]
pub fn projects_home() -> String {
    let home = PathBuf::from(std::env::var("USERPROFILE").unwrap_or_default());
    let repos = home.join("source").join("repos");
    let place = if repos.is_dir() { repos } else { home };
    place.to_string_lossy().into_owned()
}

/// Creates the folder of a new project inside `parent` and returns its path. The name is
/// one folder name, nothing more – no slashes, no "..", none of the characters Windows forbids.
#[tauri::command]
pub fn create_project(parent: String, name: String) -> Result<String, String> {
    let name = name.trim().trim_end_matches('.');
    let bad = name.is_empty() || name == ".." || name.len() > 100 || name.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c));
    if bad {
        return Err("This name cannot be used for a folder.".into());
    }
    let parent = Path::new(&parent);
    if !parent.is_absolute() || !parent.is_dir() {
        return Err("The place for the project does not exist.".into());
    }
    let folder = parent.join(name);
    if folder.exists() {
        return Err("A folder with this name is already there.".into());
    }
    std::fs::create_dir(&folder).map_err(|e| e.to_string())?;
    Ok(folder.to_string_lossy().into_owned())
}

/// A free name in `folder` for a file called `name`: "notes.txt", then "notes (2).txt"…
fn free_name(folder: &Path, name: &str) -> PathBuf {
    let path = Path::new(name);
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ending = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut target = folder.join(name);
    let mut number = 2;
    while target.exists() {
        target = folder.join(format!("{stem} ({number}){ending}"));
        number += 1;
    }
    target
}

/// Copies a folder with everything in it.
fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// Brings files from anywhere on the computer into the project (dropped onto the window or
/// picked with the paperclip): each is copied into `folder`, under a free name. A file that
/// already lives in the project is left where it is. Returns their paths inside the project.
#[tauri::command(async)]
pub fn import_files(root: String, folder: String, sources: Vec<String>) -> Result<Vec<String>, String> {
    let base = inside(&root, "")?;
    let into = inside(&root, &folder)?;
    let relative = |full: &Path| full.strip_prefix(&base).map(|p| p.to_string_lossy().replace('\\', "/")).unwrap_or_default();
    let mut imported = Vec::new();
    for source in sources {
        let Ok(source) = Path::new(&source).canonicalize() else { continue };
        if source.starts_with(&base) {
            imported.push(relative(&source));
            continue;
        }
        let Some(name) = source.file_name() else { continue };
        let target = free_name(&into, &name.to_string_lossy());
        if source.is_dir() {
            copy_dir(&source, &target).map_err(|e| e.to_string())?;
        } else {
            std::fs::copy(&source, &target).map_err(|e| e.to_string())?;
        }
        imported.push(relative(&target));
    }
    Ok(imported)
}

/// Saves a picture sent in a chat into a folder of the project (made if missing) under a
/// free name, and returns its path inside the project.
#[tauri::command(async)]
pub fn save_picture(root: String, folder: String, name: String, bytes: Vec<u8>, once: Option<bool>) -> Result<String, String> {
    let base = inside(&root, "")?;
    // `inside_new` is for a place that does not exist yet and refuses one that does, so it
    // is asked only the first time; later the folder is an ordinary place inside the project.
    let into = if base.join(&folder).is_dir() { inside(&root, &folder)? } else { inside_new(&root, &folder)? };
    std::fs::create_dir_all(&into).map_err(|e| e.to_string())?;
    // Only a plain file name: no folders, nothing Windows forbids.
    if name.is_empty() || name.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c)) {
        return Err("This name cannot be used for a file.".into());
    }
    // `once`: the same picture may arrive again (a chat loaded a second time). If a file with
    // exactly these bytes is already in the folder, nothing is written. `flatten` skips the
    // entries that could not be read; the size is compared first because it is cheap.
    if once == Some(true) {
        for entry in std::fs::read_dir(&into).map_err(|e| e.to_string())?.flatten() {
            let same_size = entry.metadata().map(|m| m.len() == bytes.len() as u64).unwrap_or(false);
            if same_size && std::fs::read(entry.path()).map(|there| there == bytes).unwrap_or(false) {
                return Ok(String::new());
            }
        }
    }
    let target = free_name(&into, &name);
    std::fs::write(&target, bytes).map_err(|e| e.to_string())?;
    Ok(target.strip_prefix(&base).map(|p| p.to_string_lossy().replace('\\', "/")).unwrap_or_default())
}

/// The bytes of a picture anywhere on the computer (one the user dropped or picked), so the
/// window can attach it to a message. `Response` hands the bytes over as they are, without
/// turning them into JSON numbers.
#[tauri::command(async)]
pub fn read_picture(path: String) -> Result<tauri::ipc::Response, String> {
    let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
    if size > 30 * 1024 * 1024 {
        return Err("The picture is too large.".into());
    }
    std::fs::read(&path).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

/// "%C4%8D.pdf" → "č.pdf": undoes the escaping the window uses to send a name in a header
/// (headers carry only plain ASCII). Bytes are collected first, because one letter such as
/// "č" arrives as two escaped bytes, and only then turned into text.
fn unescape(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        // `get(i + 1..i + 3)` is None at the end of the text instead of crashing like `[..]` would.
        let escaped = (bytes[i] == b'%').then(|| text.get(i + 1..i + 3)).flatten().and_then(|hex| u8::from_str_radix(hex, 16).ok());
        match escaped {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Writes a file that is not text (a PDF made in the editor) into the project. The bytes come
/// as the raw body of the request – as JSON a megabyte would be millions of numbers – and the
/// project folder and the path inside it in the headers `root` and `path` (escaped).
#[tauri::command(async)]
pub fn write_bytes(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    // `let … else`: take the bytes out if the body is raw, otherwise leave with an error.
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The file's content did not arrive.".into());
    };
    let header = |name: &str| request.headers().get(name).and_then(|value| value.to_str().ok()).map(unescape).unwrap_or_default();
    let (root, path) = (header("root"), header("path"));
    // An existing file is overwritten; a new one must have a valid name in an existing folder.
    let target = match inside(&root, &path) {
        Ok(existing) if existing.is_file() => existing,
        Ok(_) => return Err("Something with that name already exists.".into()),
        Err(_) => inside_new(&root, &path)?,
    };
    std::fs::write(target, bytes).map_err(|e| e.to_string())
}

/// The bytes of one of the Windows fonts the PDF editor writes with. Only the names listed
/// here are read, so the command cannot be used to read any other file.
#[tauri::command(async)]
pub fn read_font(name: String) -> Result<tauri::ipc::Response, String> {
    const KNOWN: [&str; 6] = ["arial.ttf", "arialbd.ttf", "times.ttf", "timesbd.ttf", "cour.ttf", "courbd.ttf"];
    if !KNOWN.contains(&name.as_str()) {
        return Err("This font is not available.".into());
    }
    let windows = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
    std::fs::read(Path::new(&windows).join("Fonts").join(&name))
        .map(tauri::ipc::Response::new)
        .map_err(|_| "This font is not available.".to_string())
}

/// Writes a text file where the user chose in the "Save as" dialog (a saved conversation).
/// Unlike `write_text_file` this is not tied to a project: the place is the user's own pick.
#[tauri::command]
pub fn save_text(path: String, text: String) -> Result<(), String> {
    std::fs::write(path, text).map_err(|e| e.to_string())
}

/// Opens a file of the project in the program Windows uses for it, or (with `reveal`) shows it
/// selected in File Explorer. `explorer.exe` does both.
#[tauri::command]
pub fn open_outside(root: String, path: String, reveal: bool) -> Result<(), String> {
    let full = inside(&root, &path)?;
    // `inside` returns the long form of the path (`\\?\C:\…`), which Explorer does not take.
    let shown = full.display().to_string();
    let plain = shown.trim_start_matches(r"\\?\");
    let mut command = std::process::Command::new("explorer.exe");
    if reveal {
        // "/select,path" must reach Explorer as one piece, exactly like this.
        command.arg(format!("/select,{}", plain));
    } else {
        command.arg(plain);
    }
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Where a file named in the conversation is: `inside` is its path within the project (when it
/// is there), `full` its whole path. `None` = no such file.
#[derive(serde::Serialize)]
pub struct Located {
    inside: Option<String>,
    full: String,
}

/// Finds a file an agent wrote about: a whole path, or one counted from the project folder.
/// (`join` with a whole path gives that path, so both cases are one line.) The question
/// marks end the function with `None` as soon as something does not exist.
#[tauri::command]
pub fn locate(root: String, path: String) -> Option<Located> {
    let base = Path::new(&root).canonicalize().ok()?;
    let full = base.join(path.trim()).canonicalize().ok()?;
    if !full.is_file() {
        return None;
    }
    let inside = full.strip_prefix(&base).ok().map(|rest| rest.to_string_lossy().replace('\\', "/"));
    Some(Located { inside, full: full.display().to_string().trim_start_matches(r"\\?\").to_string() })
}

/// Shows a file selected in File Explorer. Used for files outside the project that a link in
/// the conversation points to: showing is safe, while opening could start a program.
#[tauri::command]
pub fn reveal_file(path: String) -> Result<(), String> {
    let full = Path::new(&path).canonicalize().map_err(|_| "The file does not exist.".to_string())?;
    if !full.is_file() {
        return Err("The file does not exist.".into());
    }
    let shown = full.display().to_string();
    std::process::Command::new("explorer.exe")
        .arg(format!("/select,{}", shown.trim_start_matches(r"\\?\")))
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Renames (or moves) a file or a folder inside the project.
#[tauri::command]
pub fn rename_path(root: String, from: String, to: String) -> Result<(), String> {
    if from.trim_matches('/').is_empty() {
        return Err("The project folder itself cannot be renamed here.".into());
    }
    let source = inside(&root, &from)?;
    std::fs::rename(source, inside_new(&root, &to)?).map_err(|e| e.to_string())
}

/// Deletes a file or a folder – into the Recycle Bin, so a wrong click can be undone.
///
/// Rust's standard library can only delete for good, so we ask Windows through PowerShell.
/// The path travels in an environment variable, not inside the command text: that way no
/// name, however strange, can be read as part of the command.
#[tauri::command(async)]
pub fn delete_path(root: String, path: String) -> Result<(), String> {
    if path.trim_matches('/').is_empty() {
        return Err("The project folder itself cannot be deleted here.".into());
    }
    let target = inside(&root, &path)?;
    const SCRIPT: &str = "Add-Type -AssemblyName Microsoft.VisualBasic; $p = $env:AGENTNOOK_TARGET; \
        if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } \
        else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }";
    use std::os::windows::process::CommandExt;
    let done = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT])
        // `canonicalize` gives paths as `\\?\C:\…`; the Recycle Bin wants the plain form.
        .env("AGENTNOOK_TARGET", target.to_string_lossy().trim_start_matches(r"\\?\"))
        .creation_flags(0x0800_0000) // no console window
        .output()
        .map_err(|e| e.to_string())?;
    if done.status.success() && !target.exists() {
        Ok(())
    } else {
        Err("The file could not be deleted.".into())
    }
}

/// Folders that are never searched: build output, packages, git's own files.
const SKIPPED: [&str; 9] = [".git", ".vs", "bin", "obj", "node_modules", "target", "dist", "packages", ".idea"];
const MAX_FILES: usize = 20_000;
const MAX_HITS: usize = 500;
/// Files larger than this are not searched – they are data, not code.
const MAX_SEARCHED: u64 = 1024 * 1024;

/// Collects every file below `dir` as a path relative to `root`, with forward slashes.
fn walk(root: &Path, dir: &Path, found: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if found.len() >= MAX_FILES {
            return;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            if !SKIPPED.contains(&name.to_lowercase().as_str()) {
                walk(root, &path, found); // the function calls itself for the folder inside
            }
        } else if let Ok(relative) = path.strip_prefix(root) {
            found.push(relative.to_string_lossy().replace('\\', "/"));
        }
    }
}

/// All files of the project (for "go to file"), without build folders.
#[tauri::command(async)]
pub fn list_files(root: String) -> Result<Vec<String>, String> {
    let root = inside(&root, "")?;
    let mut found = Vec::new();
    walk(&root, &root, &mut found);
    found.sort_by_key(|path| path.to_lowercase());
    Ok(found)
}

/// Finds `query` in the text files of the project. Each hit: file, line and column (from 0)
/// and the line's text. Stops after `MAX_HITS` so a common word cannot flood the window.
/// `whole_word` skips hits inside longer names (`Text` in `TextBox`); `ext` looks only into files
/// with that ending (`cs`); `full` returns whole lines instead of a trimmed piece around the hit
/// (the code reader needs the column to fit the text). All three are `Option`: the window may leave them out.
#[tauri::command(async)]
pub fn search_text(
    root: String,
    query: String,
    match_case: bool,
    whole_word: Option<bool>,
    ext: Option<String>,
    full: Option<bool>,
) -> Result<Vec<Value>, String> {
    let root = inside(&root, "")?;
    let mut files = Vec::new();
    walk(&root, &root, &mut files);
    files.sort_by_key(|path| path.to_lowercase());
    let needle = if match_case { query.clone() } else { query.to_lowercase() };
    let mut hits = Vec::new();
    if needle.is_empty() {
        return Ok(hits);
    }
    let whole_word = whole_word.unwrap_or(false);
    let whole_line = full.unwrap_or(false);
    let ending = ext.map(|e| format!(".{}", e.to_lowercase()));
    for file in files {
        if let Some(ending) = &ending {
            if !file.to_lowercase().ends_with(ending) {
                continue;
            }
        }
        let full = root.join(&file);
        if std::fs::metadata(&full).map(|m| m.len() > MAX_SEARCHED).unwrap_or(true) {
            continue;
        }
        // Files that are not UTF-8 text (pictures, programs) simply fail to read and are skipped.
        let Ok(text) = std::fs::read_to_string(&full) else { continue };
        for (number, line) in text.lines().enumerate() {
            let lowered; // lives here so that `hay` may borrow it
            let hay = if match_case {
                line
            } else {
                lowered = line.to_lowercase();
                &lowered
            };
            // The first place where the text stands (and, if asked, stands alone as a word).
            let found = hay.match_indices(&needle).map(|(at, _)| at).find(|&at| {
                !whole_word || {
                    let part = |c: char| c.is_alphanumeric() || c == '_';
                    let before = hay[..at].chars().next_back().is_some_and(part);
                    let after = hay[at + needle.len()..].chars().next().is_some_and(part);
                    !before && !after
                }
            });
            let Some(at) = found else { continue };
            // `find` counts bytes; the editor counts characters.
            let column = line.char_indices().take_while(|(i, _)| *i < at).count();
            // Long lines (minified files) are cut around the hit.
            let shown: String = line.chars().skip(column.saturating_sub(60)).take(200).collect();
            let text = if whole_line { line } else { shown.trim() };
            hits.push(json!({ "path": file, "line": number, "column": column, "text": text }));
            if hits.len() >= MAX_HITS {
                return Ok(hits);
            }
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("agentnook-files-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("project").join("src")).unwrap();
        dir
    }

    #[test]
    fn names_sent_in_a_header_are_unescaped() {
        assert_eq!(unescape("Denn%C3%BD%20pl%C3%A1n.pdf"), "Denný plán.pdf");
        assert_eq!(unescape("100%.pdf"), "100%.pdf");
        assert_eq!(unescape("a%2"), "a%2");
    }

    #[test]
    fn paths_leading_out_of_the_project_are_refused() {
        let dir = scratch("escape");
        std::fs::write(dir.join("secret.txt"), "x").unwrap();
        let root = dir.join("project").to_string_lossy().into_owned();
        assert!(inside(&root, "src").is_ok());
        assert_eq!(inside(&root, "../secret.txt"), Err("The file is outside the project.".into()));
        assert_eq!(inside(&root, "missing.txt"), Err("The file does not exist.".into()));
    }

    #[test]
    fn files_are_created_renamed_and_only_inside_the_project() {
        let dir = scratch("create");
        let root = dir.join("project").to_string_lossy().into_owned();
        create_file(root.clone(), "src/New.cs".into(), "class New {}".into()).unwrap();
        assert_eq!(create_file(root.clone(), "src/New.cs".into(), String::new()), Err("Something with that name already exists.".into()));
        assert_eq!(create_file(root.clone(), "../out.txt".into(), String::new()), Err("The file is outside the project.".into()));
        assert_eq!(create_file(root.clone(), "src/a?b.cs".into(), String::new()), Err("That is not a valid name.".into()));
        assert_eq!(create_dir(root.clone(), "src/..".into()), Err("That is not a valid name.".into()));
        create_dir(root.clone(), "src/forms".into()).unwrap();
        rename_path(root.clone(), "src/New.cs".into(), "src/forms/Main.cs".into()).unwrap();
        assert_eq!(read_text_file(root.clone(), "src/forms/Main.cs".into()).unwrap(), "class New {}");
        assert!(rename_path(root.clone(), "".into(), "other".into()).is_err());
        assert!(delete_path(root, "/".into()).is_err());
    }

    #[test]
    fn the_project_is_listed_and_searched_without_build_folders() {
        let dir = scratch("search");
        let project = dir.join("project");
        std::fs::create_dir_all(project.join("bin")).unwrap();
        std::fs::write(project.join("bin").join("old.cs"), "Hello").unwrap();
        std::fs::write(project.join("src").join("a.cs"), "first\n  say Hello;\n").unwrap();
        std::fs::write(project.join("b.txt"), "čau hello").unwrap();
        std::fs::write(project.join("pic.bin"), [0xff, 0xfe, 0x00]).unwrap();
        let root = project.to_string_lossy().into_owned();

        assert_eq!(list_files(root.clone()).unwrap(), ["b.txt", "pic.bin", "src/a.cs"]);
        let hits = search_text(root.clone(), "hello".into(), false, None, None, None).unwrap();
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0], json!({ "path": "b.txt", "line": 0, "column": 4, "text": "čau hello" }));
        assert_eq!(hits[1], json!({ "path": "src/a.cs", "line": 1, "column": 6, "text": "say Hello;" }));
        assert_eq!(search_text(root.clone(), "hello".into(), true, None, None, None).unwrap().len(), 1);
        // Whole words only: "hell" is inside "hello" and does not count; only .cs files when asked.
        assert_eq!(search_text(root.clone(), "hell".into(), false, Some(true), None, None).unwrap().len(), 0);
        assert_eq!(search_text(root, "hello".into(), false, Some(true), Some("cs".into()), Some(true)).unwrap().len(), 1);
    }

    #[test]
    fn imported_files_get_free_names_and_own_files_stay() {
        let dir = scratch("import");
        let project = dir.join("project");
        std::fs::write(dir.join("notes.txt"), "outside").unwrap();
        std::fs::write(project.join("notes.txt"), "mine").unwrap();
        let root = project.to_string_lossy().into_owned();
        let outside = dir.join("notes.txt").to_string_lossy().into_owned();
        let own = project.join("notes.txt").to_string_lossy().into_owned();

        let got = import_files(root.clone(), String::new(), vec![outside.clone(), own, "Z:/nothing/here".into()]).unwrap();
        assert_eq!(got, ["notes (2).txt", "notes.txt"]);
        assert_eq!(std::fs::read_to_string(project.join("notes (2).txt")).unwrap(), "outside");
        assert_eq!(import_files(root, "src".into(), vec![outside]).unwrap(), ["src/notes.txt"]);
    }

    #[test]
    fn folders_come_first_and_git_is_hidden() {
        let dir = scratch("list");
        let project = dir.join("project");
        std::fs::create_dir_all(project.join(".git")).unwrap();
        std::fs::write(project.join("b.txt"), "b").unwrap();
        std::fs::write(project.join("A.txt"), "a").unwrap();
        let names: Vec<String> = list_dir(project.to_string_lossy().into_owned(), String::new())
            .unwrap()
            .iter()
            .map(|entry| entry["name"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(names, ["src", "A.txt", "b.txt"]);
    }

    #[test]
    fn text_is_read_and_written_but_binary_is_refused() {
        let dir = scratch("text");
        let root = dir.join("project").to_string_lossy().into_owned();
        std::fs::write(dir.join("project").join("a.txt"), "hello").unwrap();
        std::fs::write(dir.join("project").join("pic.bin"), [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(read_text_file(root.clone(), "a.txt".into()), Ok("hello".into()));
        write_text_file(root.clone(), "a.txt".into(), "changed".into()).unwrap();
        assert_eq!(read_text_file(root.clone(), "a.txt".into()), Ok("changed".into()));
        assert_eq!(read_text_file(root, "pic.bin".into()), Err("This is not a text file.".into()));
    }
}
