//! The core of the app: the window, the tray icon next to the clock, the keyboard shortcut
//! and the commands the window (TypeScript) calls through `invoke(...)`.

mod acp;
mod check;
mod nuget;
mod checkpoints;
mod dap;
mod designer;
mod files;
mod git;
mod lsp;
mod preview;
mod run;
mod settings;
mod setup;
mod terminal;

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{PhysicalPosition, PhysicalSize};
use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent, Wry};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_updater::UpdaterExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use acp::{AUTH_REQUIRED, Agent};

/// One tab in the window: the agent, the folder it works in and the session id.
/// The session may be missing – e.g. until the user signs in.
/// `Clone` is cheap here – an `Arc` is not copied whole, only its reference count goes up.
#[derive(Clone)]
struct Tab {
    agent: Arc<Agent>,
    cwd: String,
    session_id: Option<String>,
}

/// State shared by all commands: the tabs, by name.
/// Every tab has its own agent, so they can work at the same time.
#[derive(Default)]
struct AppState {
    tabs: Mutex<HashMap<String, Tab>>,
}

impl AppState {
    /// Returns a copy of the tab. We hold the lock only for that moment – never while
    /// waiting for the agent, otherwise e.g. "Stop" could not be pressed.
    fn tab(&self, id: &str) -> Result<Tab, String> {
        self.tabs
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| "This tab has no running agent.".to_string())
    }

    /// The tab's agent together with the session id (an error if there is no session yet).
    fn session(&self, id: &str) -> Result<(Arc<Agent>, String), String> {
        let tab = self.tab(id)?;
        let session_id = tab.session_id.ok_or("The conversation is not ready yet.")?;
        Ok((tab.agent, session_id))
    }
}

/// What to start for the given provider: the program and its arguments.
/// Claude and Codex are Node.js scripts (adapters that translate them into ACP); the search
/// (development: the project's `node_modules`, otherwise the data folder) is done by `setup`.
/// Gemini is Google's own program (Antigravity CLI) that speaks ACP by itself.
async fn agent_command(app: &AppHandle, provider: &str) -> Result<(String, Vec<String>), String> {
    const MISSING: &str = "The agent is not installed – type /setup to install it.";
    let package = match provider {
        "claude" => "claude-agent-acp",
        "codex" => "codex-acp",
        "gemini" => {
            let agy = setup::agy_path().ok_or(MISSING)?;
            return Ok((agy.to_string_lossy().into_owned(), vec!["acp".into()]));
        }
        other => return Err(format!("Unknown provider \"{other}\".")),
    };
    let script = setup::adapter_path(app, package).ok_or(MISSING)?;
    let (node, _) = setup::find_node()
        .await
        .ok_or("Node.js is missing – type /setup to install it.")?;
    Ok((node.to_string_lossy().into_owned(), vec![script.to_string_lossy().into_owned()]))
}

/// Opens a new conversation in the tab. If the agent wants a sign-in first,
/// it returns `null` (not an error) – the window then offers a sign-in button.
async fn new_session(state: &AppState, tab_id: &str) -> Result<Value, String> {
    let tab = state.tab(tab_id)?;
    let params = json!({ "cwd": tab.cwd, "mcpServers": [] });

    match tab.agent.request_raw("session/new", params).await {
        Ok(session) => {
            let session_id = session["sessionId"]
                .as_str()
                .ok_or("The agent did not return a session id.")?
                .to_string();
            // The user may have closed the tab in the meantime – then there is nowhere to write it.
            if let Some(tab) = state.tabs.lock().unwrap().get_mut(tab_id) {
                tab.session_id = Some(session_id);
            }
            Ok(session)
        }
        Err(error) if error.code == AUTH_REQUIRED => Ok(Value::Null),
        Err(error) => Err(error.message),
    }
}

/// Starts the given provider's agent in the tab, working in the given folder.
#[tauri::command]
async fn open_tab(
    app: AppHandle,
    state: State<'_, AppState>,
    tab: String,
    cwd: String,
    provider: String,
) -> Result<Value, String> {
    if !Path::new(&cwd).is_dir() {
        return Err(format!("The folder \"{cwd}\" does not exist."));
    }

    // If an agent is already running in the tab (e.g. the provider is being changed), stop it.
    let previous = state.tabs.lock().unwrap().remove(&tab);
    if let Some(previous) = previous {
        previous.agent.kill();
    }

    let (program, args) = agent_command(&app, &provider).await?;
    let agent = Arc::new(Agent::spawn(app, tab.clone(), &program, &args)?);

    // The handshake: we agree on the protocol version and on who can do what.
    // The agent reads files and runs the terminal itself, so we do not offer those.
    let hello = agent
        .request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": {
                    "fs": { "readTextFile": false, "writeTextFile": false },
                    "terminal": false
                },
                "clientInfo": { "name": "agentnook", "title": "Agent Nook", "version": env!("CARGO_PKG_VERSION") }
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

/// Signs the agent in with the chosen method (e.g. a ChatGPT account – a browser opens)
/// and then opens a conversation. Waits until the user finishes signing in.
#[tauri::command]
async fn login(
    state: State<'_, AppState>,
    tab: String,
    method_id: String,
    provider: String,
) -> Result<Value, String> {
    if provider == "gemini" {
        // Gemini signs in through its own command instead of the ACP method (see `agy_login`).
        setup::agy_login().await?;
    } else {
        let agent = state.tab(&tab)?.agent;
        agent
            .request("authenticate", json!({ "methodId": method_id }))
            .await?;
    }
    new_session(&state, &tab).await
}

/// Starts a clean conversation in the tab (the agent keeps running).
#[tauri::command]
async fn new_chat(state: State<'_, AppState>, tab: String) -> Result<Value, String> {
    new_session(&state, &tab).await
}

/// The list of older conversations in the tab's folder – or, with `all`, in every folder
/// the agent has ever worked in (each one then says which folder it belongs to). A long list
/// comes in pages: `cursor` is what the previous page gave as `nextCursor`.
#[tauri::command]
async fn list_sessions(state: State<'_, AppState>, tab: String, all: Option<bool>, cursor: Option<String>) -> Result<Value, String> {
    let tab = state.tab(&tab)?;
    // `json!({})` is an empty object; the fields are added only when they are wanted.
    let mut params = json!({});
    if all != Some(true) {
        params["cwd"] = json!(tab.cwd);
    }
    if let Some(cursor) = cursor {
        params["cursor"] = json!(cursor);
    }
    tab.agent.request("session/list", params).await
}

/// Permanently deletes a conversation from disk (and from the "Conversations" list).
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

/// The subscription limits right now – the window asks for them so it need not wait for the first message.
/// An agent that does not know this request returns an error; the window quietly ignores it.
#[tauri::command]
async fn quota_status(state: State<'_, AppState>, tab: String) -> Result<Value, String> {
    let tab = state.tab(&tab)?;
    tab.agent.request("quota/status", json!({})).await
}

/// Loads an older conversation. The agent "replays" all of it – it sends its messages
/// as ordinary events, so the window renders them the same way as live ones.
#[tauri::command]
async fn load_session(
    state: State<'_, AppState>,
    tab: String,
    session_id: String,
) -> Result<Value, String> {
    let current = state.tab(&tab)?;
    // We store the session id right away, because replayed messages start arriving before the response.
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

/// Changes a conversation setting (model, effort…). Returns the new list of settings.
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

/// Changes the permission mode (always ask / accept edits / plan / automatic).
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

/// Closes the tab and stops its agent.
#[tauri::command]
fn close_tab(state: State<'_, AppState>, tab: String) {
    if let Some(closed) = state.tabs.lock().unwrap().remove(&tab) {
        closed.agent.kill();
    }
}

/// Sends the user's message. Returns only when the agent has finished the whole turn;
/// streamed text and tool calls arrive in the meantime as `acp-message` events.
#[tauri::command]
async fn send_prompt(
    state: State<'_, AppState>,
    tab: String,
    text: String,
    images: Option<Vec<Value>>,
) -> Result<Value, String> {
    let (agent, session_id) = state.session(&tab)?;
    // A prompt is a list of content blocks: the text (if any) followed by attached images,
    // which the window already sends in the protocol's shape ({ type: "image", data, mimeType }).
    // `Option` lets the window leave the images out; `unwrap_or_default` then gives an empty list.
    let mut prompt = Vec::new();
    if !text.is_empty() {
        prompt.push(json!({ "type": "text", "text": text }));
    }
    prompt.extend(images.unwrap_or_default());
    agent
        .request(
            "session/prompt",
            json!({ "sessionId": session_id, "prompt": prompt }),
        )
        .await
}

/// Asks the agent to stop working on the current message.
#[tauri::command]
fn cancel_prompt(state: State<'_, AppState>, tab: String) -> Result<(), String> {
    let (agent, session_id) = state.session(&tab)?;
    agent.notify("session/cancel", json!({ "sessionId": session_id }))
}

/// Answers a permission request. `option_id` is the option the user picked;
/// `None` means they cancelled the request.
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

/// Puts the main window right above the pet's room (or below it, if there is no space above),
/// so it looks as if it grew out of it. `Option` here means "if something cannot be found out,
/// leave things as they are" – the question mark `?` then quietly ends the function.
fn anchor_main(app: &AppHandle) -> Option<()> {
    let main = app.get_webview_window("main")?;
    let pet = app.get_webview_window("pet")?;
    if PINNED.load(Ordering::Relaxed) {
        return None; // a pinned window stays where the user put it
    }
    if main.is_maximized().ok()? {
        return None; // the window is maximized – we do not pull it to the room
    }
    if !pet.is_visible().ok()? {
        return None; // the "No character" theme – the window stays where it was
    }

    let pet_pos = pet.outer_position().ok()?;
    let pet_size = pet.outer_size().ok()?;
    let size = main.outer_size().ok()?;
    let monitor = pet.current_monitor().ok()??;
    // The window is transparent and the card inside has 12 px around it for the shadow (styles.css, body padding).
    // We shift the window by that margin, so the card lines up with the room, not the invisible edge.
    let scale = monitor.scale_factor();
    let pad = (12.0 * scale) as i32;
    let gap = (6.0 * scale) as i32;

    // Horizontally: align with the room, but stay on the screen.
    let screen_left = monitor.position().x;
    let screen_right = screen_left + monitor.size().width as i32;
    let x = (pet_pos.x - pad)
        .min(screen_right - size.width as i32)
        .max(screen_left);

    // Vertically: above the room; if there is no space there, below it.
    let mut y = pet_pos.y - size.height as i32 + pad - gap;
    if y < monitor.position().y {
        y = pet_pos.y + pet_size.height as i32 - pad + gap;
    }

    main.set_position(PhysicalPosition::new(x, y)).ok()
}

/// Shows the window and gives it focus.
fn show_window(app: &AppHandle) {
    anchor_main(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        // The window is still transparent; after this message the page smoothly "slides out" its content.
        let _ = window.emit("main-shown", ());
    }
}

/// Toggles the window: hides a visible one, shows a hidden one.
/// For the shortcut there is one more rule: if the window is visible but behind others, bring it to the front.
fn toggle_window(app: &AppHandle, hide_only_if_focused: bool) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let visible = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
    let focused = window.is_focused().unwrap_or(false);

    if visible && (focused || !hide_only_if_focused) {
        // We do not hide it right away: we ask the page, it plays the animation and hides itself.
        let _ = window.emit("main-hide-request", ());
    } else {
        show_window(app);
    }
}

/// The width of the pet's little world in logical pixels. It is exactly as tall as the taskbar.
const PET_WIDTH: f64 = 340.0;

/// Is the main window pinned (the pin in the title bar)? An `AtomicBool` is a true/false value
/// that several threads may safely read and change at once – it needs no lock, unlike a `Mutex`.
static PINNED: AtomicBool = AtomicBool::new(false);

/// Should the main window float above other programs (the setting "Keep the window on top")?
/// Off by default: it then behaves like any window and a program you click comes in front of it.
static ON_TOP: AtomicBool = AtomicBool::new(false);

/// Turns "keep the window on top" on or off. The room on the taskbar is not affected: it
/// always stays above. A maximized window is never on top (see `WindowEvent::Resized`).
#[tauri::command]
fn set_on_top(app: AppHandle, on: bool) -> Result<(), String> {
    ON_TOP.store(on, Ordering::Relaxed);
    let main = app.get_webview_window("main").ok_or("The main window does not exist.")?;
    main.set_always_on_top(on && !main.is_maximized().unwrap_or(false)).map_err(|e| e.to_string())
}

/// Pins or unpins the main window. A pinned window is not aligned to the room; if the page sends
/// a remembered position and it lies on one of the screens, the window returns to it.
/// After unpinning, the window "grows" out of the room again.
#[tauri::command]
fn pin_main(app: AppHandle, pinned: bool, x: Option<i32>, y: Option<i32>) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("The main window does not exist.")?;
    PINNED.store(pinned, Ordering::Relaxed);
    if !pinned {
        anchor_main(&app);
        return Ok(());
    }
    if let (Some(x), Some(y)) = (x, y) {
        // The position may have been saved on a screen that is no longer connected – then we do not use it.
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

/// The folder for conversations without a project (`%APPDATA%\sk.agentnook.app\Chat`). The agent always
/// needs some folder, so we give it an empty one of our own; we create it if it does not exist yet.
#[tauri::command]
fn chat_folder(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("Chat");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// Opens a web link from the chat in the user's default browser.
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    // Only web addresses: a link in an agent's reply must never start a program or open a file.
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Only web links can be opened.".into());
    }
    // This is how Windows itself opens an address. The link is passed as one argument,
    // not through a command line, so odd characters in it cannot run anything.
    std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &url])
        .spawn()
        .map(|_| ())
        .map_err(|_| "The link could not be opened.".to_string())
}

/// Starts the Windows screen snip (the same as Win+Shift+S). The cut-out lands in the
/// clipboard; the window watches `clipboard_seq` to learn when.
#[tauri::command]
fn screen_clip() -> Result<(), String> {
    // `ms-screenclip:` is an address Windows itself understands; Explorer opens it.
    std::process::Command::new("explorer.exe")
        .arg("ms-screenclip:")
        .spawn()
        .map(|_| ()) // we don't need the child process, only to know it started
        .map_err(|_| "The screen snip could not be started.".to_string())
}

/// A number Windows increases every time the clipboard changes.
#[tauri::command]
fn clipboard_seq() -> u32 {
    // SAFETY: a plain Win32 call with no arguments and no pointers.
    unsafe { GetClipboardSequenceNumber() }
}

/// Quits the whole Agent Nook (the cross in the window's title bar) – the same as "Quit" in the tray menu.
#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// Sets the size of the main window (in logical pixels, as the page sees them) – the page remembers it
/// and restores it this way after start. We keep the size within the screen and align the window to the room again.
#[tauri::command]
fn resize_main(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("The main window does not exist.")?;
    if main.is_maximized().unwrap_or(false) {
        return Ok(());
    }
    // `map_err` turns a foreign error into text we can send to the page.
    let monitor = main
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("Could not find the screen.")?;
    let scale = monitor.scale_factor();
    let max_w = monitor.size().width as f64 / scale;
    let max_h = monitor.size().height as f64 / scale - 60.0; // leave room for the taskbar
    let size = tauri::LogicalSize::new(width.clamp(380.0, max_w), height.clamp(420.0, max_h));
    main.set_size(size).map_err(|e| e.to_string())?;
    anchor_main(&app);
    Ok(())
}

/// Changes the width of the room (in logical pixels, as the page sees them). The height stays – it follows the taskbar.
/// If the main window is open, it is aligned to the room again right away.
#[tauri::command]
fn resize_pet(app: AppHandle, width: f64) -> Result<(), String> {
    let pet = app.get_webview_window("pet").ok_or("The room window does not exist.")?;
    let scale = pet.scale_factor().map_err(|e| e.to_string())?;
    let height = pet.outer_size().map_err(|e| e.to_string())?.height;
    // `clamp` keeps the number within sensible bounds, so the room cannot be shrunk to nothing by mistake.
    let width = (width.clamp(36.0, 900.0) * scale) as u32;
    pet.set_size(PhysicalSize::new(width, height)).map_err(|e| e.to_string())?;
    anchor_main(&app);
    Ok(())
}

/// Puts the pet's world on the taskbar of the primary monitor (right of the centre).
/// The window is not shown here – it shows itself (pet.ts) once it knows where the user dragged it.
fn place_pet(app: &AppHandle) -> tauri::Result<()> {
    let Some(pet) = app.get_webview_window("pet") else {
        return Ok(());
    };
    let Some(monitor) = pet.primary_monitor()? else {
        return Ok(());
    };

    let screen = monitor.size();
    let scale = monitor.scale_factor();

    // The taskbar = what is left of the screen after subtracting the work area.
    // If the taskbar hides automatically, the result is zero – then we assume the usual height.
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

/// The taskbar likes to pull itself above our window and cover the pet.
/// So we check it many times a second and, if something is above it, put it back on top of the "always on top" windows.
/// We do it with a single Windows call (`SetWindowPos`) that only moves the window higher –
/// it never drops it lower, not even for a moment, so the room does not flicker.
fn keep_pet_on_top(app: &AppHandle) {
    let Some(pet) = app.get_webview_window("pet") else {
        return;
    };
    let main = app.get_webview_window("main");
    std::thread::spawn(move || {
        // While Start or Search is open, Windows covers the room with the taskbar and nothing can be
        // done about it. The main window would hang in mid-air then, so we hide it for that time.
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
                Err(_) => break, // the window no longer exists
            }
        }
    });
}

/// Is the Start menu, Search or another panel of Windows itself in the foreground?
/// We recognise them by the window class – ordinary programs do not have this class in the foreground.
fn shell_flyout_open() -> bool {
    #[cfg(windows)]
    {
        // Windows writes the class name into our array (UTF-16 characters) and returns their count.
        let mut name = [0u16; 64];
        let len = unsafe { GetClassNameW(GetForegroundWindow(), name.as_mut_ptr(), name.len() as i32) };
        String::from_utf16_lossy(&name[..len.max(0) as usize]) == "Windows.UI.Core.CoreWindow"
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Hides or shows a window directly through Windows. Unlike Tauri's `show()`, it does not give the window
/// focus when showing it – we do not want to take it from the program the user has just opened from Start.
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

/// Puts the window on top of the "always on top" windows without giving it focus or moving it.
fn raise_window(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        const HWND_TOPMOST: isize = -1;
        const NOSIZE_NOMOVE_NOACTIVATE: u32 = 0x0001 | 0x0002 | 0x0010;
        // We only change the order of our own window; the window handle comes straight from Tauri, so it is valid.
        const GW_HWNDPREV: u32 = 3; // "the window right above this one"
        unsafe {
            // If nothing is above the room, there is nothing to do – the check is cheap, so it can run often.
            if GetWindow(hwnd.0 as isize, GW_HWNDPREV) != 0 {
                SetWindowPos(hwnd.0 as isize, HWND_TOPMOST, 0, 0, 0, 0, NOSIZE_NOMOVE_NOACTIVATE);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = window;
}

// Functions straight from Windows (the user32 library). Rust knows nothing about them – it cannot
// verify that they are safe – so they must be described in an `extern` block and called in `unsafe`.
// `unsafe` here only means: "I vouch for the correctness of this call, not the compiler".
#[cfg(windows)]
#[link(name = "user32")]
unsafe extern "system" {
    fn GetWindow(hwnd: isize, command: u32) -> isize;
    fn GetForegroundWindow() -> isize;
    fn GetClipboardSequenceNumber() -> u32;
    fn GetClassNameW(hwnd: isize, name: *mut u16, max: i32) -> i32;
    fn ShowWindow(hwnd: isize, command: i32) -> i32;
    fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, w: i32, h: i32, flags: u32) -> i32;
}

/// Looks on GitHub for a newer version. Returns its version number, or nothing.
/// It does not ask during development – a development build is not updated.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    if cfg!(debug_assertions) {
        return Ok(None);
    }
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    // `Option::map` = if there is an update, take its version number; if not, it stays `None`.
    Ok(update.map(|update| update.version))
}

/// Downloads the new version, verifies its signature, installs it and starts Agent Nook again.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(()); // in the meantime there is nothing left to install
    };
    update
        .download_and_install(|_downloaded, _total| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    app.restart()
}

/// A click on the pet's world: shows or hides the main window.
#[tauri::command]
fn toggle_main(app: AppHandle) {
    // A maximized window can sit behind other programs: the click then brings it back to the
    // front instead of hiding it.
    // The same goes for any window that is not kept above the others.
    let behind = !ON_TOP.load(Ordering::Relaxed) || app.get_webview_window("main").is_some_and(|main| main.is_maximized().unwrap_or(false));
    toggle_window(&app, behind);
}

/// Handles to the tray menu items, so their labels can be changed later.
///
/// This is Tauri "managed state": `app.manage(value)` hands the value over to Tauri, which keeps
/// it alive for the whole run of the app. Any command can then ask for it just by naming
/// `State<'_, TrayItems>` among its parameters – Tauri finds it by its type. (`AppState` above
/// works the same way.) A menu item is only a handle to the real item, so `clone()` is cheap
/// and both copies point to the same item in the menu.
struct TrayItems {
    toggle: MenuItem<Wry>,
    home: MenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
    quit: MenuItem<Wry>,
}

/// Relabels the tray menu. The menu is built in English; the window calls this at startup
/// with the texts in the user's language, so Rust needs no dictionary of its own.
#[tauri::command]
fn set_tray_labels(
    items: State<'_, TrayItems>,
    toggle: String,
    home: String,
    autostart: String,
    quit: String,
) -> Result<(), String> {
    items.toggle.set_text(toggle).map_err(|e| e.to_string())?;
    items.home.set_text(home).map_err(|e| e.to_string())?;
    items.autostart.set_text(autostart).map_err(|e| e.to_string())?;
    items.quit.set_text(quit).map_err(|e| e.to_string())
}

/// The tray icon next to the clock: a left click toggles the window, a right click opens the menu.
fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "toggle", "Show / hide", true, None::<&str>)?;
    let pet_home = MenuItem::with_id(app, "pet-home", "Bring the room back to the taskbar", true, None::<&str>)?;
    // A check item: Agent Nook gets registered among the programs Windows starts after sign-in.
    // It is disabled during development – a development build needs a running `npm run tauri dev`.
    let autostart = CheckMenuItem::with_id(
        app,
        "autostart",
        "Start with Windows",
        !cfg!(debug_assertions),
        app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Quit Agent Nook", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&toggle, &pet_home, &autostart, &quit])?;

    // Keep the items reachable for `set_tray_labels`. `autostart` is cloned, because the
    // closure below takes the original for itself.
    app.manage(TrayItems {
        toggle,
        home: pet_home,
        autostart: autostart.clone(),
        quit,
    });

    let mut tray = TrayIconBuilder::new()
        .tooltip("Agent Nook (Ctrl+Alt+A)")
        .menu(&menu)
        .show_menu_on_left_click(false)
        // `move` = the closure takes ownership of the `autostart` item, so it can check it later.
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "toggle" => toggle_window(app, false),
            "autostart" => {
                let launcher = app.autolaunch();
                let on = !launcher.is_enabled().unwrap_or(false);
                let result = if on { launcher.enable() } else { launcher.disable() };
                // The check mark shows the real state, not what we wanted.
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

/// The global shortcut Ctrl+Alt+A – works even when another window is active.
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
    // Another program may already hold the shortcut – then we only print a warning and carry on.
    if let Err(e) = app.global_shortcut().register(shortcut) {
        eprintln!("Could not register the shortcut Ctrl+Alt+A: {e}");
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Starting the app a second time only shows the window of the one already running.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(AppState::default())
        .manage(run::Runs::default())
        .manage(lsp::Servers::default())
        .manage(checkpoints::Lock::default())
        .manage(terminal::Terminals::default())
        .manage(preview::Servers::default())
        .manage(dap::Sessions::default())
        .setup(|app| {
            build_tray(app)?;
            place_pet(app.handle())?;
            keep_pet_on_top(app.handle());
            register_shortcut(app)?;
            Ok(())
        })
        // A close request only hides the window; the app lives on in the tray.
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            // A small window floats above everything (it belongs to the room on the taskbar).
            // A maximized one is a normal work window: other programs may come in front of it.
            WindowEvent::Resized(_) if window.label() == "main" => {
                let _ = window.set_always_on_top(ON_TOP.load(Ordering::Relaxed) && !window.is_maximized().unwrap_or(false));
            }
            // When the room is dragged elsewhere, the open main window goes with it.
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
            set_on_top,
            quit_app,
            chat_folder,
            screen_clip,
            open_link,
            clipboard_seq,
            set_tray_labels,
            check_update,
            install_update,
            settings::load_settings,
            settings::save_settings,
            setup::setup_status,
            setup::install_node,
            setup::install_agents,
            setup::install_gemini,
            files::list_dir,
            files::read_text_file,
            files::write_text_file,
            files::create_file,
            files::create_dir,
            files::projects_home,
            files::save_picture,
            files::create_project,
            files::rename_path,
            files::delete_path,
            files::list_files,
            files::search_text,
            designer::parse_designer,
            run::run_project,
            run::run_targets,
            run::run_configs,
            run::stop_project,
            files::import_files,
            files::read_picture,
            files::write_bytes,
            files::read_font,
            files::open_outside,
            files::locate,
            files::reveal_file,
            files::save_text,
            checkpoints::checkpoint_take,
            checkpoints::checkpoint_changes,
            checkpoints::checkpoint_text,
            checkpoints::checkpoint_restore,
            checkpoints::git_status,
            checkpoints::git_install,
            checkpoints::checkpoint_tidy,
            git::git_state,
            git::git_original,
            git::git_commit,
            git::git_switch,
            git::git_discard,
            git::git_sync,
            git::git_init,
            git::git_log,
            git::git_commit_files,
            git::git_text,
            git::git_resolve,
            git::git_abort,
            check::check_project,
            nuget::nuget_list,
            nuget::nuget_search,
            nuget::nuget_status,
            nuget::nuget_add,
            nuget::nuget_remove,
            dap::dap_status,
            dap::dap_install,
            dap::debug_prepare,
            dap::dap_start,
            dap::dap_send,
            dap::dap_stop,
            preview::preview_serve,
            preview::preview_probe,
            terminal::term_open,
            terminal::term_write,
            terminal::term_resize,
            terminal::term_close,
            lsp::lsp_status,
            lsp::lsp_install,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop
        ])
        .build(tauri::generate_context!())
        .expect("Agent Nook failed to start")
        // `run` with a closure lets us see the app's own events: on the way out
        // we stop the debuggers, so no paused program stays behind.
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                dap::stop_all(&app.state::<dap::Sessions>());
            }
        });
}
