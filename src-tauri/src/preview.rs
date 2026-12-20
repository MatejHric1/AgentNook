//! Preview of web pages: a tiny web server for a project's files.
//!
//! A page opened straight from disk cannot load its styles and scripts reliably, so the window
//! shows it through `http://127.0.0.1:<port>/…` instead. The server only reads files inside the
//! project (the same `inside` check as the editor), answers only this computer (127.0.0.1) and
//! lives until the app ends. It is deliberately simple: one request per connection, GET only.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Mutex;

use tauri::State;

/// The port each project is served on.
#[derive(Default)]
pub struct Servers(Mutex<HashMap<String, u16>>);

/// What the browser should take the file for, by its extension.
fn content_type(path: &str) -> &'static str {
    let extension = path.rsplit('.').next().unwrap_or("").to_lowercase();
    match extension.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "txt" | "md" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        _ => "application/octet-stream",
    }
}

/// Turns `%20` and friends in an address back into characters.
fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let hex = (bytes[at] == b'%').then(|| text.get(at + 1..at + 3)).flatten();
        match hex.and_then(|digits| u8::from_str_radix(digits, 16).ok()) {
            Some(byte) => {
                out.push(byte);
                at += 3;
            }
            None => {
                out.push(bytes[at]);
                at += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The file a request line asks for, relative to the project ("GET /css/a.css?x=1 HTTP/1.1" → "css/a.css").
fn wanted(request_line: &str) -> Option<String> {
    let mut words = request_line.split_whitespace();
    if words.next()? != "GET" {
        return None;
    }
    let address = words.next()?;
    let path = address.split(['?', '#']).next().unwrap_or("");
    Some(decode(path).trim_start_matches('/').to_string())
}

fn respond(stream: &mut TcpStream, status: &str, kind: &str, body: &[u8]) {
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n", body.len());
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
}

fn serve(root: &str, mut stream: TcpStream) {
    let mut line = String::new();
    if BufReader::new(&stream).read_line(&mut line).is_err() {
        return;
    }
    let Some(mut path) = wanted(&line) else {
        return respond(&mut stream, "405 Method Not Allowed", "text/plain", b"Only GET.");
    };
    // A folder shows its index.html, as web servers do.
    if path.is_empty() || path.ends_with('/') {
        path.push_str("index.html");
    }
    // `inside` refuses anything that leads out of the project (`..`, links).
    let found = crate::files::inside(root, &path).ok().and_then(|full| {
        let full = if full.is_dir() { full.join("index.html") } else { full };
        std::fs::read(full).ok()
    });
    match found {
        Some(bytes) => respond(&mut stream, "200 OK", content_type(&path), &bytes),
        None => respond(&mut stream, "404 Not Found", "text/plain; charset=utf-8", format!("Not found: {path}").as_bytes()),
    }
}

/// Starts the server for a project (once) and returns its port.
#[tauri::command]
pub fn preview_serve(servers: State<'_, Servers>, root: String) -> Result<u16, String> {
    let mut map = servers.0.lock().unwrap();
    if let Some(port) = map.get(&root) {
        return Ok(*port);
    }
    // Port 0 = "any free port"; the system picks one and we ask which.
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    map.insert(root.clone(), port);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let root = root.clone(); // each connection's thread needs its own copy of the path
            std::thread::spawn(move || serve(&root, stream));
        }
    });
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_request_line_names_a_file() {
        assert_eq!(wanted("GET /css/my%20site.css?v=2 HTTP/1.1").as_deref(), Some("css/my site.css"));
        assert_eq!(wanted("GET / HTTP/1.1").as_deref(), Some(""));
        assert_eq!(wanted("POST /x HTTP/1.1"), None);
        assert_eq!(decode("a%2Fb%zz"), "a/b%zz");
    }

    #[test]
    fn files_get_their_type() {
        assert_eq!(content_type("index.HTML"), "text/html; charset=utf-8");
        assert_eq!(content_type("a/b/app.js"), "text/javascript; charset=utf-8");
        assert_eq!(content_type("data.bin"), "application/octet-stream");
    }
}
