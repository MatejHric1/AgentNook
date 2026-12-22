//! Preview of web pages: a tiny web server for a project's files.
//!
//! A page opened straight from disk cannot load its styles and scripts reliably, so the window
//! shows it through `http://127.0.0.1:<port>/…` instead. The server only reads files inside the
//! project (the same `inside` check as the editor), answers only this computer (127.0.0.1) and
//! lives until the app ends. It is deliberately simple: one request per connection, GET only.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream, ToSocketAddrs};
use std::time::Duration;

use serde::Serialize;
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
        "pdf" => "application/pdf",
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

/// A small script put into every page we serve: it passes the page's errors (failed scripts,
/// `console.error`, files that did not load) to the window, which lists them under the preview.
/// It is a single line on purpose: the line numbers in the page's own errors stay right.
const CONSOLE: &str = r#"<script>(function(){function say(kind,text){try{parent.postMessage({nook:"console",kind:kind,text:String(text).slice(0,2000)},"*")}catch(e){}}function show(x){if(x instanceof Error)return x.stack||x.message;if(typeof x==="object"&&x!==null){try{return JSON.stringify(x)}catch(e){}}return String(x)}["error","warn"].forEach(function(kind){var old=console[kind];console[kind]=function(){say(kind,Array.prototype.map.call(arguments,show).join(" "));return old.apply(console,arguments)}});addEventListener("error",function(e){if(e.target&&e.target!==window){say("error","Failed to load "+(e.target.src||e.target.href||e.target.tagName))}else{var at=e.filename?" ("+e.filename.replace(location.origin+"/","")+":"+e.lineno+")":"";say("error",e.message+at)}},true);addEventListener("unhandledrejection",function(e){say("error","Unhandled promise rejection: "+show(e.reason))});})();</script>"#;

/// Puts the console script into an HTML page: right after `<head>` (or after the doctype, or
/// at the very start) so that it runs before the page's own scripts.
fn with_console(page: &[u8]) -> Vec<u8> {
    let lower = String::from_utf8_lossy(page).to_ascii_lowercase();
    // Byte positions match the original only when lowering did not change lengths – ASCII lowering never does.
    let after = |tag: &str| lower.find(tag).and_then(|start| lower[start..].find('>').map(|end| start + end + 1));
    let at = if lower.len() != page.len() { 0 } else { after("<head").or_else(|| after("<!doctype")).unwrap_or(0) };
    let mut out = Vec::with_capacity(page.len() + CONSOLE.len());
    out.extend_from_slice(&page[..at]);
    out.extend_from_slice(CONSOLE.as_bytes());
    out.extend_from_slice(&page[at..]);
    out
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
        Some(bytes) if content_type(&path).starts_with("text/html") => respond(&mut stream, "200 OK", content_type(&path), &with_console(&bytes)),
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

/// What an address on this computer answers: the status code, and whether any content came.
#[derive(Serialize, Debug, PartialEq)]
pub struct Answer {
    status: u16,
    empty: bool,
}

/// Splits "http://localhost:5080/x" into the host with its port and the path. Only plain http
/// on this very computer is accepted – the probe is for dev servers, not for the internet.
fn local_address(url: &str) -> Option<(String, String)> {
    let rest = url.strip_prefix("http://")?;
    let (host, path) = match rest.find('/') {
        Some(at) => (&rest[..at], &rest[at..]),
        None => (rest, "/"),
    };
    let name = host.rsplit_once(':').map_or(host, |(name, _)| name);
    let local = matches!(name, "localhost" | "127.0.0.1" | "[::1]");
    let with_port = if host.contains(':') && !host.ends_with(']') { host.to_string() } else { format!("{host}:80") };
    local.then(|| (with_port, path.to_string()))
}

/// Reads an HTTP answer: its status code and whether a body follows the headers.
fn read_answer(text: &[u8]) -> Option<Answer> {
    let head_end = text.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = String::from_utf8_lossy(&text[..head_end]).to_lowercase();
    let status = head.split_whitespace().nth(1)?.parse().ok()?;
    let body = &text[head_end + 4..];
    // "content-length: 0", nothing after the headers, or an empty chunked body ("0\r\n\r\n").
    let empty = head.contains("content-length: 0") || body.is_empty() || body.starts_with(b"0\r\n");
    Some(Answer { status, empty })
}

fn probe(url: &str) -> Result<Answer, String> {
    let (host, path) = local_address(url).ok_or("Not an address on this computer.")?;
    let wait = Duration::from_secs(3);
    // "localhost" can mean two addresses (IPv4 and IPv6); the server listens on one of them.
    let mut stream = host
        .to_socket_addrs()
        .map_err(|e| e.to_string())?
        // A short wait per address: on this computer a server answers at once or not at all.
        .find_map(|address| TcpStream::connect_timeout(&address, Duration::from_millis(600)).ok())
        .ok_or("Nothing answers at this address.")?;
    let _ = stream.set_read_timeout(Some(wait));
    let request = format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nAccept: text/html,*/*\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
    // The first few kilobytes are enough to see the status and whether a body comes at all.
    let mut text = Vec::new();
    let mut buffer = [0u8; 4096];
    while text.len() < 16 * 1024 {
        match stream.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(count) => text.extend_from_slice(&buffer[..count]),
        }
        if read_answer(&text).is_some_and(|answer| !answer.empty) {
            break;
        }
    }
    read_answer(&text).ok_or_else(|| "The address did not answer like a web server.".to_string())
}

/// Asks an address on this computer what it answers – so the preview can explain a blank page
/// (an API has no page at "/") instead of just showing white.
#[tauri::command]
pub async fn preview_probe(url: String) -> Result<Answer, String> {
    // The probe waits on the network; `spawn_blocking` gives it a thread where waiting is fine.
    tauri::async_runtime::spawn_blocking(move || probe(&url)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_on_this_computer_are_probed() {
        assert_eq!(local_address("http://localhost:5080"), Some(("localhost:5080".into(), "/".into())));
        assert_eq!(local_address("http://127.0.0.1:3000/a?b=1"), Some(("127.0.0.1:3000".into(), "/a?b=1".into())));
        assert_eq!(local_address("http://localhost/x"), Some(("localhost:80".into(), "/x".into())));
        assert_eq!(local_address("http://example.com/"), None);
        assert_eq!(local_address("https://localhost:5080"), None);
    }

    #[test]
    fn an_answer_without_a_page_is_recognised() {
        assert_eq!(read_answer(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n"), Some(Answer { status: 404, empty: true }));
        assert_eq!(read_answer(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n"), Some(Answer { status: 200, empty: true }));
        assert_eq!(read_answer(b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n<h1>hi</h1>"), Some(Answer { status: 200, empty: false }));
        assert_eq!(read_answer(b"HTTP/1.1 200"), None);
    }

    #[test]
    fn the_console_script_goes_before_the_pages_own_scripts() {
        let page = with_console(b"<!DOCTYPE html><html><HEAD lang=x><script>boom()</script></head></html>");
        let text = String::from_utf8(page).unwrap();
        assert!(text.starts_with("<!DOCTYPE html><html><HEAD lang=x><script>(function"));
        assert!(text.ends_with("<script>boom()</script></head></html>"));
        assert!(String::from_utf8(with_console(b"<!doctype html><p>hi")).unwrap().starts_with("<!doctype html><script>"));
        assert!(String::from_utf8(with_console(b"<p>hi")).unwrap().starts_with("<script>"));
    }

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
