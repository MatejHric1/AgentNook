//! Nastavenia okna (karty, motív, veľkosť písma…) uložené v súbore.
//!
//! Okno si ich drží aj vo svojej pamäti (`localStorage`), tá sa však môže stratiť –
//! napr. pri preinštalovaní. Súbor `settings.json` v priečinku s nastaveniami
//! aplikácie je záloha, z ktorej sa pri štarte doplní, čo chýba.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

/// Prečíta nastavenia. Chýbajúci alebo poškodený súbor nie je chyba – vráti prázdny objekt,
/// aby okno vždy nabehlo.
fn read(path: &Path) -> Value {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

/// Zapíše nastavenia. Najprv do dočasného súboru a ten potom premenuje: keby počítač
/// spadol uprostred zápisu, starý súbor ostane celý.
fn write(path: &Path, data: &Value) -> Result<(), String> {
    if !data.is_object() {
        return Err("Nastavenia musia byť objekt.".into());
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

// Testy: `cargo test` ich spustí. `#[cfg(test)]` znamená, že sa do bežnej aplikácie neprekladajú.
#[cfg(test)]
mod tests {
    use super::*;

    /// Vlastný prázdny priečinok pre jeden test, aby si testy navzájom neprekážali.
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
        std::fs::write(&path, "{ toto nie je json").unwrap();
        assert_eq!(read(&path), json!({}));
        std::fs::write(&path, "[1, 2, 3]").unwrap(); // platný JSON, ale nie objekt
        assert_eq!(read(&path), json!({}));
    }

    #[test]
    fn write_then_read_gives_the_same_data() {
        let dir = scratch("roundtrip");
        // Priečinok ešte neexistuje – zápis si ho má vytvoriť sám.
        let path = dir.join("hlbsie").join("settings.json");
        let data = json!({ "agentbar.theme": "rain", "agentbar.zoom": "1.2" });
        write(&path, &data).unwrap();
        assert_eq!(read(&path), data);
        // Dočasný súbor po sebe nenechá.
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
