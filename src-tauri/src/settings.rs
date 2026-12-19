//! The window's settings (tabs, theme, font size…) stored in a file.
//!
//! The window also keeps them in its own storage (`localStorage`), but that can get lost –
//! e.g. on a reinstall. The `settings.json` file in the app's config folder is a backup
//! from which whatever is missing gets filled in at startup.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

/// Reads the settings. A missing or broken file is not an error – it returns an empty object,
/// so the window always starts.
fn read(path: &Path) -> Value {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

/// Writes the settings. First into a temporary file, which is then renamed: if the computer
/// crashed in the middle of the write, the old file stays intact.
fn write(path: &Path, data: &Value) -> Result<(), String> {
    if !data.is_object() {
        return Err("The settings must be an object.".into());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let temporary = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
    std::fs::write(&temporary, text).map_err(|e| e.to_string())?;
    std::fs::rename(&temporary, path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_settings(app: AppHandle) -> Value {
    match settings_file(&app) {
        Ok(path) => read(&path),
        Err(_) => json!({}),
    }
}

#[tauri::command]
pub fn save_settings(app: AppHandle, data: Value) -> Result<(), String> {
    write(&settings_file(&app)?, &data)
}

// Tests: `cargo test` runs them. `#[cfg(test)]` means they are not compiled into the normal app.
#[cfg(test)]
mod tests {
    use super::*;

    /// An empty folder of its own for one test, so the tests do not get in each other's way.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("agentbar-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn missing_file_reads_as_empty() {
        let dir = scratch("missing");
        assert_eq!(read(&dir.join("settings.json")), json!({}));
    }

    #[test]
    fn broken_file_reads_as_empty() {
        let dir = scratch("broken");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        std::fs::write(&path, "{ this is not json").unwrap();
        assert_eq!(read(&path), json!({}));
        std::fs::write(&path, "[1, 2, 3]").unwrap(); // valid JSON, but not an object
        assert_eq!(read(&path), json!({}));
    }

    #[test]
    fn write_then_read_gives_the_same_data() {
        let dir = scratch("roundtrip");
        // The folder does not exist yet – the write should create it itself.
        let path = dir.join("deeper").join("settings.json");
        let data = json!({ "agentbar.theme": "rain", "agentbar.zoom": "1.2" });
        write(&path, &data).unwrap();
        assert_eq!(read(&path), data);
        // It leaves no temporary file behind.
        assert!(!path.with_extension("json.tmp").exists());
    }

    #[test]
    fn refuses_to_save_something_that_is_not_an_object() {
        let dir = scratch("refuse");
        let path = dir.join("settings.json");
        assert!(write(&path, &json!("text")).is_err());
        assert!(!path.exists());
    }
}
