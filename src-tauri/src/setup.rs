//! Prvé spustenie: zistí, čo AgentBaru chýba (Node.js a agenti), a vie to doinštalovať.
//!
//! Agenti sú hotové programy pre Node.js. Do inštalátora sa nezmestia (spolu majú
//! stovky MB), preto si ich AgentBar stiahne sám do svojho priečinka s údajmi.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;

/// Balíčky s agentmi; presné verzie berieme z `package.json` projektu.
const PACKAGES: [&str; 2] = [
    "@agentclientprotocol/claude-agent-acp",
    "@agentclientprotocol/codex-acp",
];

/// Príkaz, pri ktorom sa nemihne čierne okno konzoly.
fn hidden(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    command
}

/// Kam sa agenti inštalujú: priečinok s údajmi aplikácie (`%LOCALAPPDATA%\sk.agentbar.app\agents`).
fn agents_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("agents"))
}

/// Nájde Node.js. Vráti cestu k `node.exe` a jeho verziu.
///
/// Skúša najprv `node` z PATH, potom bežné miesto inštalácie – tesne po inštalácii
/// totiž bežiaci AgentBar o novom PATH ešte nevie.
pub async fn find_node() -> Option<(PathBuf, String)> {
    let mut candidates = vec![PathBuf::from("node")];
    if let Ok(programs) = std::env::var("ProgramFiles") {
        candidates.push(Path::new(&programs).join("nodejs").join("node.exe"));
    }
    for candidate in candidates {
        // Node nám sám povie, kde naozaj leží a akej je verzie.
        let output = hidden(&candidate)
            .args(["-p", "process.execPath + '|' + process.version"])
            .output()
            .await;
        // `let ... else` = ak to nesedí (príkaz sa nespustil), skús ďalšieho kandidáta.
        let Ok(output) = output else { continue };
        let text = String::from_utf8_lossy(&output.stdout);
        if let (true, Some((path, version))) = (output.status.success(), text.trim().split_once('|')) {
            return Some((PathBuf::from(path), version.to_string()));
        }
    }
    None
}

/// Cesta k adaptéru daného balíčka (napr. `claude-agent-acp`), ak je nainštalovaný.
/// Pri vývoji stačí ten z `node_modules` projektu.
pub fn adapter_path(app: &AppHandle, package: &str) -> Option<PathBuf> {
    let inside = Path::new("node_modules")
        .join("@agentclientprotocol")
        .join(package)
        .join("dist")
        .join("index.js");

    let mut places = Vec::new();
    if cfg!(debug_assertions) {
        places.push(Path::new(env!("CARGO_MANIFEST_DIR")).join(".."));
    }
    if let Ok(dir) = agents_dir(app) {
        places.push(dir);
    }
    places.into_iter().map(|dir| dir.join(&inside)).find(|path| path.is_file())
}

/// Čo je pripravené: verzia Node.js (alebo nič) a či sú nainštalovaní agenti.
#[tauri::command]
pub async fn setup_status(app: AppHandle) -> Value {
    let node = find_node().await.map(|(_, version)| version);
    let agents = ["claude-agent-acp", "codex-acp"]
        .iter()
        .all(|package| adapter_path(&app, package).is_some());
    json!({ "node": node, "agents": agents })
}

/// Posiela riadky výstupu do okna (udalosť `setup-log`), aby bolo vidno, že sa niečo deje.
async fn forward_lines(app: AppHandle, stream: impl AsyncRead + Unpin) {
    let mut lines = BufReader::new(stream).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim();
        if !line.is_empty() {
            let _ = app.emit("setup-log", line);
        }
    }
}

/// Spustí príkaz, jeho výstup priebežne posiela do okna a počká na koniec.
async fn run_logged(app: &AppHandle, mut command: Command, what: &str) -> Result<(), String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{what}: nepodarilo sa spustiť ({e})."))?;

    // Oba výstupy čítame naraz na pozadí; inak by sa príkaz mohol zaseknúť na plnej rúre.
    let out = tauri::async_runtime::spawn(forward_lines(app.clone(), child.stdout.take().unwrap()));
    let err = tauri::async_runtime::spawn(forward_lines(app.clone(), child.stderr.take().unwrap()));

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let _ = (out.await, err.await);
    if status.success() {
        Ok(())
    } else {
        Err(format!("{what}: skončilo chybou ({status})."))
    }
}

/// Nainštaluje Node.js cez `winget` (inštalátor balíčkov, ktorý je súčasťou Windows 11).
/// Windows sa pri tom opýta na povolenie.
#[tauri::command]
pub async fn install_node(app: AppHandle) -> Result<(), String> {
    let mut command = hidden("winget");
    command.args([
        "install",
        "--id",
        "OpenJS.NodeJS.LTS",
        "--exact",
        "--source",
        "winget",
        "--silent",
        "--accept-package-agreements",
        "--accept-source-agreements",
    ]);
    run_logged(&app, command, "Inštalácia Node.js")
        .await
        .map_err(|e| format!("{e} Dá sa nainštalovať aj ručne z nodejs.org."))?;

    match find_node().await {
        Some(_) => Ok(()),
        None => Err("Node.js sa nainštaloval, ale AgentBar ho nevidí – skús AgentBar spustiť znova.".into()),
    }
}

/// Stiahne agentov (Claude Code a Codex) do priečinka s údajmi aplikácie.
#[tauri::command]
pub async fn install_agents(app: AppHandle) -> Result<(), String> {
    let (node, _) = find_node().await.ok_or("Najprv treba Node.js.")?;
    let npm = node
        .parent()
        .map(|dir| dir.join("node_modules").join("npm").join("bin").join("npm-cli.js"))
        .filter(|path| path.is_file())
        .ok_or("Pri Node.js chýba npm (nástroj na sťahovanie balíčkov).")?;

    let dir = agents_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let manifest = dir.join("package.json");
    if !manifest.exists() {
        std::fs::write(&manifest, r#"{ "private": true }"#).map_err(|e| e.to_string())?;
    }

    // Verzie sú tie isté, s akými sa AgentBar skúšal: `include_str!` vloží package.json
    // do programu už pri preklade, takže ho za behu netreba hľadať na disku.
    let project: Value = serde_json::from_str(include_str!("../../package.json")).map_err(|e| e.to_string())?;
    let wanted = PACKAGES.iter().map(|name| match project["dependencies"][name].as_str() {
        Some(version) => format!("{name}@{version}"),
        None => name.to_string(),
    });

    let mut command = hidden(&node);
    command
        .arg(npm)
        .args(["install", "--no-audit", "--no-fund", "--loglevel=http"])
        .args(wanted)
        .current_dir(&dir);
    run_logged(&app, command, "Sťahovanie agentov").await
}
