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

/// The app used to be called AgentBar. If this is the first start under the new name,
/// bring the old settings over (the keys changed their prefix too).
fn migrate_old(path: &Path) {
    if path.exists() {
        return;
    }
    // The old folder sits next to the new one: ...\AppData\Roaming\sk.agentbar.app
    let old_dir = concat!("sk.agent", "bar.app");
    let old_prefix = concat!("\"agent", "bar.");
    let Some(old) = path.parent().and_then(Path::parent).map(|dir| dir.join(old_dir).join("settings.json")) else {
        return;
    };
    // `if let Ok` = only when reading worked; no old file simply means nothing to bring over.
    if let Ok(text) = std::fs::read_to_string(old) {
        let renamed = text.replace(old_prefix, "\"agentnook.");
        if let Ok(data) = serde_json::from_str::<Value>(&renamed) {
            let _ = write(path, &data);
        }
    }
}

#[tauri::command]
pub fn load_settings(app: AppHandle) -> Value {
    match settings_file(&app) {
        Ok(path) => {
            migrate_old(&path);
            read(&path)
        }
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
        let dir = std::env::temp_dir().join(format!("agentnook-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn old_settings_are_brought_over() {
        let dir = scratch("migrate");
        let old = dir.join(concat!("sk.agent", "bar.app"));
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("settings.json"), concat!(r#"{ "agent"#, r#"bar.theme": "rain" }"#)).unwrap();
        let new = dir.join("sk.agentnook.app").join("settings.json");
        migrate_old(&new);
        assert_eq!(read(&new), json!({ "agentnook.theme": "rain" }));
        // A second start must not overwrite what the new version has saved since.
        write(&new, &json!({ "agentnook.theme": "sakura" })).unwrap();
        migrate_old(&new);
        assert_eq!(read(&new), json!({ "agentnook.theme": "sakura" }));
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
        let data = json!({ "agentnook.theme": "rain", "agentnook.zoom": "1.2" });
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
