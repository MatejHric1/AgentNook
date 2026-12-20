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
fn inside(root: &str, path: &str) -> Result<PathBuf, String> {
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

/// Saves a text file that already exists (the editor does not create files yet).
#[tauri::command]
pub fn write_text_file(root: String, path: String, text: String) -> Result<(), String> {
    let file = inside(&root, &path)?;
    std::fs::write(file, text).map_err(|e| e.to_string())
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
    fn paths_leading_out_of_the_project_are_refused() {
        let dir = scratch("escape");
        std::fs::write(dir.join("secret.txt"), "x").unwrap();
        let root = dir.join("project").to_string_lossy().into_owned();
        assert!(inside(&root, "src").is_ok());
        assert_eq!(inside(&root, "../secret.txt"), Err("The file is outside the project.".into()));
        assert_eq!(inside(&root, "missing.txt"), Err("The file does not exist.".into()));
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
