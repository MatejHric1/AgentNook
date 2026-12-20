//! A terminal inside the window: a real command line (PowerShell or cmd) running in the project folder.
//!
//! A program like PowerShell expects to talk to a console, not to plain pipes – it asks for the
//! window size, moves the cursor, colours text. Windows offers a "pseudo console" (ConPTY) for
//! that: we get one end, the shell the other. The `portable-pty` crate wraps it.
//! Rust only carries bytes: what the shell prints goes to the window as `term-output` events
//! (xterm.js draws it there), what the user types comes back through `term_write`.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};

/// One open terminal: where to write the keys, the console itself (for resizing) and a handle
/// that can stop the shell. `Box<dyn Trait>` = "some type that can do this", chosen at run time.
struct Terminal {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

/// The open terminals by the id the window gave them.
#[derive(Default)]
pub struct Terminals(Mutex<HashMap<String, Terminal>>);

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(2), cols: cols.max(10), pixel_width: 0, pixel_height: 0 }
}

/// How many bytes at the start of `bytes` are whole UTF-8 characters. A read can end in the
/// middle of a character (á is two bytes); the unfinished rest waits for the next read.
fn whole_text(bytes: &[u8]) -> usize {
    match std::str::from_utf8(bytes) {
        Ok(_) => bytes.len(),
        // Only a cut-off character at the very end is kept back; real garbage is let through.
        Err(error) if error.error_len().is_none() => error.valid_up_to(),
        Err(_) => bytes.len(),
    }
}

/// Starts a shell in `cwd`.
#[tauri::command]
pub fn term_open(app: AppHandle, terminals: State<'_, Terminals>, id: String, cwd: String, shell: Option<String>, cols: u16, rows: u16) -> Result<(), String> {
    let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| e.to_string())?;
    // Only the shells we know are started – the name never goes to the command line as it came.
    let mut command = match shell.as_deref() {
        Some("cmd") => CommandBuilder::new("cmd.exe"),
        _ => {
            let mut powershell = CommandBuilder::new("powershell.exe");
            powershell.arg("-NoLogo");
            powershell
        }
    };
    command.cwd(&cwd);
    let mut child = pair.slave.spawn_command(command).map_err(|e| e.to_string())?;
    drop(pair.slave); // our copy of the shell's end is not needed any more
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let killer = child.clone_killer();
    terminals.0.lock().unwrap().insert(id.clone(), Terminal { writer, master: pair.master, killer });

    // Reading blocks until the shell prints something, so it gets a thread of its own.
    let (window, name) = (app.clone(), id.clone());
    std::thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        let mut waiting: Vec<u8> = Vec::new();
        while let Ok(count) = reader.read(&mut buffer) {
            if count == 0 {
                break;
            }
            waiting.extend_from_slice(&buffer[..count]);
            let whole = whole_text(&waiting);
            let text = String::from_utf8_lossy(&waiting[..whole]).into_owned();
            waiting.drain(..whole);
            let _ = window.emit("term-output", json!({ "id": name, "data": text }));
        }
    });
    // A second thread waits for the shell to end (the user typed `exit`, or we stopped it).
    // Removing the terminal from the map closes the console, which also ends the reader above.
    std::thread::spawn(move || {
        let _ = child.wait();
        app.state::<Terminals>().0.lock().unwrap().remove(&id);
        let _ = app.emit("term-exit", json!({ "id": id }));
    });
    Ok(())
}

/// What the user typed (or pasted) goes to the shell.
#[tauri::command]
pub fn term_write(terminals: State<'_, Terminals>, id: String, data: String) -> Result<(), String> {
    let mut map = terminals.0.lock().unwrap();
    let terminal = map.get_mut(&id).ok_or("The terminal is closed.")?;
    terminal.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn term_resize(terminals: State<'_, Terminals>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    let map = terminals.0.lock().unwrap();
    let terminal = map.get(&id).ok_or("The terminal is closed.")?;
    terminal.master.resize(size(cols, rows)).map_err(|e| e.to_string())
}

/// Stops the shell (and with it whatever it was running).
#[tauri::command]
pub fn term_close(terminals: State<'_, Terminals>, id: String) {
    if let Some(mut terminal) = terminals.0.lock().unwrap().remove(&id) {
        let _ = terminal.killer.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::whole_text;

    #[test]
    fn a_character_cut_in_half_waits_for_its_rest() {
        let text = "dá".as_bytes(); // d + two bytes of á
        assert_eq!(whole_text(text), 3);
        assert_eq!(whole_text(&text[..2]), 1);
        assert_eq!(whole_text(b"plain"), 5);
        assert_eq!(whole_text(&[b'a', 0xff, b'b']), 3); // garbage does not block the stream
    }
}
