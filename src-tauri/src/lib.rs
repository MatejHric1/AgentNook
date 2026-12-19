//! Jadro aplikácie: okno, ikona pri hodinách, klávesová skratka
//! a príkazy, ktoré volá okno (TypeScript) cez `invoke(...)`.

mod acp;
mod settings;
mod setup;

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{PhysicalPosition, PhysicalSize};
use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_updater::UpdaterExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use acp::{AUTH_REQUIRED, Agent};

/// Jedna karta v okne: agent, priečinok, v ktorom pracuje, a číslo relácie.
/// Relácia môže chýbať – napr. kým sa používateľ neprihlási.
/// `Clone` je tu lacný – `Arc` sa neskopíruje celý, len sa zvýši počet odkazov naň.
#[derive(Clone)]
struct Tab {
    agent: Arc<Agent>,
    cwd: String,
    session_id: Option<String>,
}

/// Stav zdieľaný medzi všetkými príkazmi: karty podľa ich mena.
/// Každá karta má vlastného agenta, takže môžu pracovať naraz.
#[derive(Default)]
struct AppState {
    tabs: Mutex<HashMap<String, Tab>>,
}

impl AppState {
    /// Vráti kópiu karty. Zámok držíme len na ten okamih – nikdy nie počas
    /// čakania na agenta, inak by sa nedalo napr. stlačiť „Zastaviť“.
    fn tab(&self, id: &str) -> Result<Tab, String> {
        self.tabs
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| "Táto karta nemá spusteného agenta.".to_string())
    }

    /// Agent karty spolu s číslom relácie (chyba, ak relácia ešte nie je).
    fn session(&self, id: &str) -> Result<(Arc<Agent>, String), String> {
        let tab = self.tab(id)?;
        let session_id = tab.session_id.ok_or("Rozhovor ešte nie je pripravený.")?;
        Ok((tab.agent, session_id))
    }
}

/// Kde leží adaptér, ktorý prekladá daného dodávateľa do ACP.
/// Hľadanie (vývoj: `node_modules` projektu, inak priečinok s údajmi) rieši `setup`.
fn adapter_path(app: &AppHandle, provider: &str) -> Result<String, String> {
    let package = match provider {
        "claude" => "claude-agent-acp",
        "codex" => "codex-acp",
        other => return Err(format!("Neznámy dodávateľ „{other}“.")),
    };
    setup::adapter_path(app, package)
        .map(|path| path.to_string_lossy().into_owned())
        .ok_or_else(|| "Agent nie je nainštalovaný – napíš /setup a doinštaluj ho.".to_string())
}

/// Otvorí v karte nový rozhovor. Ak agent chce najprv prihlásenie,
/// vráti `null` (nie chybu) – okno potom ponúkne tlačidlo na prihlásenie.
async fn new_session(state: &AppState, tab_id: &str) -> Result<Value, String> {
    let tab = state.tab(tab_id)?;
    let params = json!({ "cwd": tab.cwd, "mcpServers": [] });

    match tab.agent.request_raw("session/new", params).await {
        Ok(session) => {
            let session_id = session["sessionId"]
                .as_str()
                .ok_or("Agent nevrátil číslo relácie.")?
                .to_string();
            // Kartu medzitým mohol používateľ zavrieť – vtedy už nie je kam zapísať.
            if let Some(tab) = state.tabs.lock().unwrap().get_mut(tab_id) {
                tab.session_id = Some(session_id);
            }
            Ok(session)
        }
        Err(error) if error.code == AUTH_REQUIRED => Ok(Value::Null),
        Err(error) => Err(error.message),
    }
}

/// Spustí v karte agenta daného dodávateľa nad daným priečinkom.
#[tauri::command]
async fn open_tab(
    app: AppHandle,
    state: State<'_, AppState>,
    tab: String,
    cwd: String,
    provider: String,
) -> Result<Value, String> {
    if !Path::new(&cwd).is_dir() {
        return Err(format!("Priečinok „{cwd}“ neexistuje."));
    }

    // Ak v karte už agent beží (napr. sa mení dodávateľ), ukončíme ho.
    let previous = state.tabs.lock().unwrap().remove(&tab);
    if let Some(previous) = previous {
        previous.agent.kill();
    }

    let adapter = adapter_path(&app, &provider)?;
    let (node, _) = setup::find_node()
        .await
        .ok_or("Chýba Node.js – napíš /setup a doinštaluj ho.")?;
    let agent = Arc::new(Agent::spawn(app, tab.clone(), &node.to_string_lossy(), &[adapter])?);

    // Pozdrav: povieme si verziu protokolu a čo kto vie.
    // Čítanie súborov a terminál si agent rieši sám, preto ich neponúkame.
    let hello = agent
        .request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {
                    "fs": { "readTextFile": false, "writeTextFile": false },
                    "terminal": false
                },
                "clientInfo": { "name": "agentbar", "title": "AgentBar", "version": env!("CARGO_PKG_VERSION") }
            }),
        )
        .await?;

    let agent_number = agent.number;
    state.tabs.lock().unwrap().insert(
        tab.clone(),
        Tab { agent, cwd, session_id: None },
    );

    let session = new_session(&state, &tab).await?;
    Ok(json!({
        "agentNumber": agent_number,
        "agentInfo": hello["agentInfo"],
        "authMethods": hello["authMethods"],
        "session": session
    }))
}

/// Prihlási agenta zvoleným spôsobom (napr. účtom ChatGPT – otvorí sa prehliadač)
/// a potom otvorí rozhovor. Čaká, kým používateľ prihlásenie dokončí.
#[tauri::command]
async fn login(state: State<'_, AppState>, tab: String, method_id: String) -> Result<Value, String> {
    let agent = state.tab(&tab)?.agent;
    agent
        .request("authenticate", json!({ "methodId": method_id }))
        .await?;
    new_session(&state, &tab).await
}

/// Začne v karte čistý rozhovor (agent beží ďalej).
#[tauri::command]
async fn new_chat(state: State<'_, AppState>, tab: String) -> Result<Value, String> {
    new_session(&state, &tab).await
}

/// Zoznam starších rozhovorov v priečinku karty.
#[tauri::command]
async fn list_sessions(state: State<'_, AppState>, tab: String) -> Result<Value, String> {
    let tab = state.tab(&tab)?;
    tab.agent
        .request("session/list", json!({ "cwd": tab.cwd }))
        .await
}

/// Natrvalo zmaže rozhovor z disku (aj zo zoznamu „Rozhovory“).
#[tauri::command]
async fn delete_session(
    state: State<'_, AppState>,
    tab: String,
    session_id: String,
) -> Result<Value, String> {
    let tab = state.tab(&tab)?;
    tab.agent
        .request("session/delete", json!({ "sessionId": session_id }))
        .await
}

/// Limity predplatného práve teraz – okno sa na ne pýta, aby nemuselo čakať na prvú správu.
/// Agent, ktorý túto otázku nepozná, vráti chybu; okno ju potichu prejde.
#[tauri::command]
async fn quota_status(state: State<'_, AppState>, tab: String) -> Result<Value, String> {
    let tab = state.tab(&tab)?;
    tab.agent.request("quota/status", json!({})).await
}

/// Načíta starší rozhovor. Agent ho pri tom celý „prehrá“ – pošle jeho správy
/// ako bežné udalosti, takže ich okno vykreslí rovnako ako živé.
#[tauri::command]
async fn load_session(
    state: State<'_, AppState>,
    tab: String,
    session_id: String,
) -> Result<Value, String> {
    let current = state.tab(&tab)?;
    // Číslo relácie zapíšeme hneď, lebo prehrávané správy začnú chodiť skôr než odpoveď.
    if let Some(entry) = state.tabs.lock().unwrap().get_mut(&tab) {
        entry.session_id = Some(session_id.clone());
    }
    current
        .agent
        .request(
            "session/load",
            json!({ "sessionId": session_id, "cwd": current.cwd, "mcpServers": [] }),
        )
        .await
}

/// Zmení nastavenie rozhovoru (model, úsilie…). Vráti nový zoznam nastavení.
#[tauri::command]
async fn set_option(
    state: State<'_, AppState>,
    tab: String,
    config_id: String,
    value: String,
) -> Result<Value, String> {
    let (agent, session_id) = state.session(&tab)?;
    agent
        .request(
            "session/set_config_option",
            json!({ "sessionId": session_id, "configId": config_id, "value": value }),
        )
        .await
}

/// Zmení režim povolení (pýtať sa vždy / povoliť úpravy / plán / automaticky).
#[tauri::command]
async fn set_mode(state: State<'_, AppState>, tab: String, mode_id: String) -> Result<Value, String> {
    let (agent, session_id) = state.session(&tab)?;
    agent
        .request(
            "session/set_mode",
            json!({ "sessionId": session_id, "modeId": mode_id }),
        )
        .await
}

/// Zavrie kartu a ukončí jej agenta.
#[tauri::command]
fn close_tab(state: State<'_, AppState>, tab: String) {
    if let Some(closed) = state.tabs.lock().unwrap().remove(&tab) {
        closed.agent.kill();
    }
}

/// Pošle správu používateľa. Vráti sa až vtedy, keď agent dokončí celý ťah;
/// priebežný text a volania nástrojov chodia medzitým ako udalosti `acp-message`.
#[tauri::command]
async fn send_prompt(state: State<'_, AppState>, tab: String, text: String) -> Result<Value, String> {
    let (agent, session_id) = state.session(&tab)?;
    agent
        .request(
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": [{ "type": "text", "text": text }]
            }),
        )
        .await
}

/// Požiada agenta, aby prestal pracovať na aktuálnej správe.
#[tauri::command]
fn cancel_prompt(state: State<'_, AppState>, tab: String) -> Result<(), String> {
    let (agent, session_id) = state.session(&tab)?;
    agent.notify("session/cancel", json!({ "sessionId": session_id }))
}

/// Odpovie na žiadosť o povolenie. `option_id` je možnosť, ktorú používateľ
/// vybral; `None` znamená, že žiadosť zrušil.
#[tauri::command]
fn respond_permission(
    state: State<'_, AppState>,
    tab: String,
    request_id: Value,
    option_id: Option<String>,
) -> Result<(), String> {
    let outcome = match option_id {
        Some(option_id) => json!({ "outcome": "selected", "optionId": option_id }),
        None => json!({ "outcome": "cancelled" }),
    };
    state
        .tab(&tab)?
        .agent
        .respond(request_id, json!({ "outcome": outcome }))
}

/// Postaví hlavné okno tesne nad izbu postavičky (alebo pod ňu, ak hore nie je miesto),
/// aby vyzeralo, že z nej vyrástlo. `Option` tu znamená „ak sa niečo nedá zistiť, nechaj tak“ –
/// otáznik `?` vtedy funkciu ticho ukončí.
fn anchor_main(app: &AppHandle) -> Option<()> {
    let main = app.get_webview_window("main")?;
    let pet = app.get_webview_window("pet")?;
    if PINNED.load(Ordering::Relaxed) {
        return None; // pripnuté okno ostáva tam, kam si ho používateľ položil
    }
    if main.is_maximized().ok()? {
        return None; // okno je roztiahnuté na celú obrazovku – k izbe ho neťaháme
    }
    if !pet.is_visible().ok()? {
        return None; // štýl „Bez postavičky“ – okno ostane tam, kde bolo
    }

    let pet_pos = pet.outer_position().ok()?;
    let pet_size = pet.outer_size().ok()?;
    let size = main.outer_size().ok()?;
    let monitor = pet.current_monitor().ok()??;
    // Okno je priehľadné a karta v ňom má okolo seba 12 bodov na tieň (styles.css, body padding).
    // O ten okraj okno posunieme, aby s izbou lícovala karta, nie neviditeľný okraj.
    let scale = monitor.scale_factor();
    let pad = (12.0 * scale) as i32;
    let gap = (6.0 * scale) as i32;

    // Vodorovne: zarovnať s izbou, ale nevyjsť z obrazovky.
    let screen_left = monitor.position().x;
    let screen_right = screen_left + monitor.size().width as i32;
    let x = (pet_pos.x - pad)
        .min(screen_right - size.width as i32)
        .max(screen_left);

    // Zvislo: nad izbu; ak tam nie je miesto, tak pod ňu.
    let mut y = pet_pos.y - size.height as i32 + pad - gap;
    if y < monitor.position().y {
        y = pet_pos.y + pet_size.height as i32 - pad + gap;
    }

    main.set_position(PhysicalPosition::new(x, y)).ok()
}

/// Ukáže okno a dá mu pozornosť.
fn show_window(app: &AppHandle) {
    anchor_main(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        // Okno je zatiaľ priehľadné; stránka po tejto správe plynulo „vysunie“ svoj obsah.
        let _ = window.emit("main-shown", ());
    }
}

/// Prepne okno: viditeľné skryje, skryté ukáže.
/// Pri skratke navyše platí: ak je okno viditeľné, ale schované za inými, vytiahne ho dopredu.
fn toggle_window(app: &AppHandle, hide_only_if_focused: bool) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let visible = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
    let focused = window.is_focused().unwrap_or(false);

    if visible && (focused || !hide_only_if_focused) {
        // Neschováme ho hneď: požiadame stránku, tá dohrá animáciu a schová sa sama.
        let _ = window.emit("main-hide-request", ());
    } else {
        show_window(app);
    }
}

/// Šírka malého sveta postavičky v bodoch. Vysoký je presne ako panel úloh.
const PET_WIDTH: f64 = 340.0;

/// Je hlavné okno pripnuté (pripináčik v lište)? `AtomicBool` je pravda/nepravda, ktorú smie
/// bezpečne čítať a meniť viac vlákien naraz – netreba k nej zámok ako pri `Mutex`.
static PINNED: AtomicBool = AtomicBool::new(false);

/// Pripne alebo odopne hlavné okno. Pripnuté sa neprirovnáva k izbe; ak stránka pošle
/// zapamätanú polohu a tá leží na niektorej obrazovke, okno sa na ňu vráti.
/// Po odopnutí okno znova „vyrastie“ z izby.
#[tauri::command]
fn pin_main(app: AppHandle, pinned: bool, x: Option<i32>, y: Option<i32>) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("Hlavné okno neexistuje.")?;
    PINNED.store(pinned, Ordering::Relaxed);
    if !pinned {
        anchor_main(&app);
        return Ok(());
    }
    if let (Some(x), Some(y)) = (x, y) {
        // Poloha mohla byť uložená na obrazovke, ktorá už nie je pripojená – vtedy ju nepoužijeme.
        let monitors = app.available_monitors().map_err(|e| e.to_string())?;
        let on_screen = monitors.iter().any(|m| {
            let (left, top) = (m.position().x, m.position().y);
            let (right, bottom) = (left + m.size().width as i32, top + m.size().height as i32);
            x + 100 > left && x + 100 < right && y + 40 > top && y + 40 < bottom
        });
        if on_screen {
            main.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Priečinok pre rozhovory bez projektu (`%APPDATA%\sk.agentbar.app\Chat`). Agent vždy
/// potrebuje nejaký priečinok, tak mu dáme vlastný prázdny; vytvoríme ho, ak ešte nie je.
#[tauri::command]
fn chat_folder(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("Chat");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Ukončí celý AgentBar (krížik v lište okna) – to isté ako „Ukončiť“ pri hodinách.
#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// Nastaví veľkosť hlavného okna (v bodoch, ako ich vidí stránka) – stránka si ju pamätá
/// a po štarte ju takto vráti. Veľkosť držíme v medziach obrazovky a okno znova prirovnáme k izbe.
#[tauri::command]
fn resize_main(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("Hlavné okno neexistuje.")?;
    if main.is_maximized().unwrap_or(false) {
        return Ok(());
    }
    // `map_err` premení cudziu chybu na text, ktorý vieme poslať stránke.
    let monitor = main
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("Nenašiel som obrazovku.")?;
    let scale = monitor.scale_factor();
    let max_w = monitor.size().width as f64 / scale;
    let max_h = monitor.size().height as f64 / scale - 60.0; // nech ostane miesto na panel úloh
    let size = tauri::LogicalSize::new(width.clamp(380.0, max_w), height.clamp(420.0, max_h));
    main.set_size(size).map_err(|e| e.to_string())?;
    anchor_main(&app);
    Ok(())
}

/// Zmení šírku izby (v bodoch, ako ich vidí stránka). Výška ostáva – tá je podľa panela úloh.
/// Ak je hlavné okno otvorené, hneď ho k izbe znova prirovná.
#[tauri::command]
fn resize_pet(app: AppHandle, width: f64) -> Result<(), String> {
    let pet = app.get_webview_window("pet").ok_or("Okno postavičky neexistuje.")?;
    let scale = pet.scale_factor().map_err(|e| e.to_string())?;
    let height = pet.outer_size().map_err(|e| e.to_string())?.height;
    // `clamp` udrží číslo v rozumných medziach, nech sa izba nedá omylom zmenšiť na nič.
    let width = (width.clamp(36.0, 900.0) * scale) as u32;
    pet.set_size(PhysicalSize::new(width, height)).map_err(|e| e.to_string())?;
    anchor_main(&app);
    Ok(())
}

/// Položí svet postavičky na panel úloh hlavného monitora (vpravo od stredu).
/// Okno sa tu neukazuje – ukáže si ho samo (pet.ts), keď vie, kam ho používateľ odtiahol.
fn place_pet(app: &AppHandle) -> tauri::Result<()> {
    let Some(pet) = app.get_webview_window("pet") else {
        return Ok(());
    };
    let Some(monitor) = pet.primary_monitor()? else {
        return Ok(());
    };

    let screen = monitor.size();
    let scale = monitor.scale_factor();

    // Panel úloh = to, čo z obrazovky ostane po odrátaní pracovnej plochy.
    // Ak sa panel skrýva automaticky, vyjde nula – vtedy rátame s bežnou výškou.
    let mut taskbar = screen.height.saturating_sub(monitor.work_area().size.height);
    if taskbar == 0 {
        taskbar = (48.0 * scale) as u32;
    }

    let left = monitor.position().x + (screen.width as f64 * 0.64) as i32;
    let top = monitor.position().y + (screen.height - taskbar) as i32;
    pet.set_size(PhysicalSize::new((PET_WIDTH * scale) as u32, taskbar))?;
    pet.set_position(PhysicalPosition::new(left, top))?;
    Ok(())
}

/// Panel úloh sa rád vytiahne nad naše okno a postavičku zakryje.
/// Preto ju mnohokrát za sekundu skontrolujeme a ak nad ňou niečo je, znova ju položíme na vrch okien „vždy navrchu“.
/// Robíme to jedným volaním Windows (`SetWindowPos`), ktoré okno len posunie vyššie –
/// nikdy ho ani na okamih nespustí nižšie, takže izba nebliká.
fn keep_pet_on_top(app: &AppHandle) {
    let Some(pet) = app.get_webview_window("pet") else {
        return;
    };
    let main = app.get_webview_window("main");
    std::thread::spawn(move || {
        // Keď je otvorený Štart alebo Hľadanie, Windows izbu prekryje panelom úloh a nedá sa
        // s tým nič robiť. Hlavné okno by vtedy viselo vo vzduchu, tak ho na ten čas schováme.
        let mut hidden_by_shell = false;
        loop {
            std::thread::sleep(Duration::from_millis(30));
            if let Some(main) = &main {
                let shell = shell_flyout_open();
                if shell && !hidden_by_shell && main.is_visible().unwrap_or(false) {
                    show_native(main, false);
                    hidden_by_shell = true;
                } else if !shell && hidden_by_shell {
                    show_native(main, true);
                    hidden_by_shell = false;
                }
            }
            match pet.is_visible() {
                Ok(true) => raise_window(&pet),
                Ok(false) => {}
                Err(_) => break, // okno už neexistuje
            }
        }
    });
}

/// Je vpredu ponuka Štart, Hľadanie alebo iný panel samotného Windows?
/// Spoznáme ich podľa triedy okna – bežné programy túto triedu vpredu nemajú.
fn shell_flyout_open() -> bool {
    #[cfg(windows)]
    {
        // Windows zapíše názov triedy do nášho poľa (znaky UTF-16) a vráti ich počet.
        let mut name = [0u16; 64];
        let len = unsafe { GetClassNameW(GetForegroundWindow(), name.as_mut_ptr(), name.len() as i32) };
        String::from_utf16_lossy(&name[..len.max(0) as usize]) == "Windows.UI.Core.CoreWindow"
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Schová alebo ukáže okno priamo cez Windows. Na rozdiel od `show()` z Tauri mu pri ukázaní
/// nedá pozornosť – nechceme ju zobrať programu, ktorý si používateľ práve otvoril zo Štartu.
fn show_native(window: &tauri::WebviewWindow, show: bool) {
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        const SW_HIDE: i32 = 0;
        const SW_SHOWNOACTIVATE: i32 = 4;
        unsafe {
            ShowWindow(hwnd.0 as isize, if show { SW_SHOWNOACTIVATE } else { SW_HIDE });
        }
    }
    #[cfg(not(windows))]
    let _ = (window, show);
}

/// Položí okno na vrch okien „vždy navrchu“ bez toho, aby mu dalo pozornosť alebo ním pohlo.
fn raise_window(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        const HWND_TOPMOST: isize = -1;
        const NOSIZE_NOMOVE_NOACTIVATE: u32 = 0x0001 | 0x0002 | 0x0010;
        // Meníme len poradie nášho vlastného okna; číslo okna máme priamo od Tauri, takže je platné.
        const GW_HWNDPREV: u32 = 3; // „okno hneď nad týmto“
        unsafe {
            // Ak nad izbou nič nie je, netreba robiť nič – kontrola je lacná, preto môže bežať často.
            if GetWindow(hwnd.0 as isize, GW_HWNDPREV) != 0 {
                SetWindowPos(hwnd.0 as isize, HWND_TOPMOST, 0, 0, 0, 0, NOSIZE_NOMOVE_NOACTIVATE);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = window;
}

// Funkcia priamo z Windows (knižnica user32). Rust o nej nič nevie – nevie overiť,
// či je bezpečná – preto ju treba opísať v bloku `extern` a volať v `unsafe`.
// `unsafe` tu znamená len: „za správnosť tohto volania ručím ja, nie prekladač“.
#[cfg(windows)]
#[link(name = "user32")]
unsafe extern "system" {
    fn GetWindow(hwnd: isize, command: u32) -> isize;
    fn GetForegroundWindow() -> isize;
    fn GetClassNameW(hwnd: isize, name: *mut u16, max: i32) -> i32;
    fn ShowWindow(hwnd: isize, command: i32) -> i32;
    fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, w: i32, h: i32, flags: u32) -> i32;
}

/// Pozrie na GitHub, či nevyšla novšia verzia. Vráti jej číslo, alebo nič.
/// Pri vývoji sa nepýta – vývojová verzia sa neaktualizuje.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    if cfg!(debug_assertions) {
        return Ok(None);
    }
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    // `Option::map` = ak aktualizácia je, vyber z nej číslo verzie; ak nie je, ostane `None`.
    Ok(update.map(|update| update.version))
}

/// Stiahne novú verziu, overí jej podpis, nainštaluje ju a spustí AgentBar znova.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(()); // medzitým už nie je čo inštalovať
    };
    update
        .download_and_install(|_stiahnute, _celkom| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    app.restart()
}

/// Kliknutie na svet postavičky: ukáže alebo skryje hlavné okno.
#[tauri::command]
fn toggle_main(app: AppHandle) {
    toggle_window(&app, false);
}

/// Ikona pri hodinách: ľavé kliknutie prepne okno, pravé otvorí ponuku.
fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "toggle", "Zobraziť / skryť", true, None::<&str>)?;
    let pet_home = MenuItem::with_id(app, "pet-home", "Vrátiť postavičku na panel", true, None::<&str>)?;
    // Zaškrtávacia položka: AgentBar sa zapíše medzi programy, ktoré Windows spúšťa po prihlásení.
    // Pri vývoji je vypnutá – vývojová verzia potrebuje bežiaci `npm run tauri dev`.
    let autostart = CheckMenuItem::with_id(
        app,
        "autostart",
        "Spúšťať s Windows",
        !cfg!(debug_assertions),
        app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Ukončiť AgentBar", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&toggle, &pet_home, &autostart, &quit])?;

    let mut tray = TrayIconBuilder::new()
        .tooltip("AgentBar (Ctrl+Alt+A)")
        .menu(&menu)
        .show_menu_on_left_click(false)
        // `move` = uzáver si položku `autostart` vezme do vlastníctva, aby ju mohol neskôr zaškrtnúť.
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "toggle" => toggle_window(app, false),
            "autostart" => {
                let launcher = app.autolaunch();
                let on = !launcher.is_enabled().unwrap_or(false);
                let result = if on { launcher.enable() } else { launcher.disable() };
                // Zaškrtnutie ukazuje skutočný stav, nie to, čo sme chceli.
                let _ = autostart.set_checked(result.is_ok() == on);
            }
            "pet-home" => {
                let _ = place_pet(app);
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_window(tray.app_handle(), false);
            }
        });

    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Globálna skratka Ctrl+Alt+A – funguje, aj keď je aktívne iné okno.
fn register_shortcut(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    app.handle().plugin(
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(|app, _shortcut, event| {
                if event.state() == ShortcutState::Pressed {
                    toggle_window(app, true);
                }
            })
            .build(),
    )?;

    let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyA);
    // Skratku už môže mať obsadenú iný program – vtedy len vypíšeme upozornenie a ideme ďalej.
    if let Err(e) = app.global_shortcut().register(shortcut) {
        eprintln!("Skratku Ctrl+Alt+A sa nepodarilo zaregistrovať: {e}");
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Druhé spustenie aplikácie len ukáže okno tej, ktorá už beží.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(AppState::default())
        .setup(|app| {
            build_tray(app)?;
            place_pet(app.handle())?;
            keep_pet_on_top(app.handle());
            register_shortcut(app)?;
            Ok(())
        })
        // Krížik okno len skryje; aplikácia žije ďalej pri hodinách.
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            // Keď izbu potiahneš inam, otvorené hlavné okno ide s ňou.
            WindowEvent::Moved(_) if window.label() == "pet" => {
                let app = window.app_handle();
                let open = app
                    .get_webview_window("main")
                    .is_some_and(|main| main.is_visible().unwrap_or(false));
                if open {
                    anchor_main(app);
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            open_tab,
            login,
            close_tab,
            new_chat,
            list_sessions,
            quota_status,
            delete_session,
            load_session,
            set_option,
            set_mode,
            send_prompt,
            cancel_prompt,
            respond_permission,
            toggle_main,
            resize_pet,
            resize_main,
            pin_main,
            quit_app,
            chat_folder,
            check_update,
            install_update,
            settings::load_settings,
            settings::save_settings,
            setup::setup_status,
            setup::install_node,
            setup::install_agents
        ])
        .run(tauri::generate_context!())
        .expect("AgentBar sa nepodarilo spustiť");
}
