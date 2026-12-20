//! The connection to an agent over the Agent Client Protocol (ACP).
//!
//! An agent is an ordinary program running in the background. We talk to it through its
//! standard input and output: every line is one message in the JSON-RPC format.
//! There are three kinds of messages:
//!   * request       – has an `id` and a `method`, a response is expected,
//!   * response      – has an `id` and a `result` or an `error`,
//!   * notification  – has only a `method`, no response is expected.
//!
//! This file knows nothing about Claude or Codex – it only handles the transport of messages.
//! That is why we can use it for every agent that speaks ACP.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot};

/// Requests that have not been answered yet: request id → "where to send the response".
///
/// `Arc` = shared ownership (both the sending and the reading part need the map),
/// `Mutex` = only one of them may touch it at a time.
type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, Value>>>>>;

/// Every started agent gets a sequence number, so the window can tell
/// "an old agent ended" from "the one I am talking to right now ended".
static AGENT_COUNTER: AtomicU64 = AtomicU64::new(1);

/// An error returned by the agent: a numeric code (0 if we do not know it) and a readable text.
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

/// The code the agent uses to say "sign in first".
pub const AUTH_REQUIRED: i64 = -32000;

pub struct Agent {
    pub number: u64,
    /// The queue of lines to be written to the agent's input.
    outgoing: mpsc::UnboundedSender<String>,
    pending: Pending,
    next_id: AtomicU64,
    child: Mutex<Child>,
}

impl Agent {
    /// Starts the agent's program and launches three background tasks:
    /// writing to its input, reading its output and reading its error messages.
    /// `tab` is the name of the tab the agent belongs to – we attach it to every event for the window.
    pub fn spawn(app: AppHandle, tab: String, program: &str, args: &[String]) -> Result<Agent, String> {
        let mut command = Command::new(program);
        command
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        // On Windows a black console window would otherwise flash at start.
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

        let mut child = command
            .spawn()
            .map_err(|e| format!("Could not start \"{program}\": {e}"))?;

        // `take()` moves the pipe out of `child`, so we can hand it to a background task.
        let mut stdin = child.stdin.take().ok_or("The agent has no input.")?;
        let stdout = child.stdout.take().ok_or("The agent has no output.")?;
        let stderr = child.stderr.take().ok_or("The agent has no error output.")?;

        let number = AGENT_COUNTER.fetch_add(1, Ordering::Relaxed);
        let pending: Pending = Arc::default();
        let (outgoing, mut to_write) = mpsc::unbounded_channel::<String>();

        // 1. Writing: whatever arrives in the queue is written to the agent as one line.
        tauri::async_runtime::spawn(async move {
            while let Some(line) = to_write.recv().await {
                let written = async {
                    stdin.write_all(line.as_bytes()).await?;
                    stdin.write_all(b"\n").await?;
                    stdin.flush().await
                };
                if written.await.is_err() {
                    break; // the agent is no longer running
                }
            }
        });

        // 2. Reading the output: every line is one message.
        let reader_pending = pending.clone();
        let reader_outgoing = outgoing.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(message) = serde_json::from_str::<Value>(&line) else {
                    continue; // not JSON, skip it
                };
                handle_incoming(&app, &tab, &reader_pending, &reader_outgoing, message);
            }
            // The output closed = the agent ended. Dropping the senders tells all
            // waiting requests that no response will come.
            reader_pending.lock().unwrap().clear();
            let _ = app.emit("acp-closed", json!({ "tab": tab, "agent": number }));
        });

        // 3. The error output: the adapter writes its log there. We must read it,
        //    otherwise the pipe would fill up and the agent would freeze.
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                eprintln!("[agent {number}] {line}");
            }
        });

        Ok(Agent {
            number,
            outgoing,
            pending,
            next_id: AtomicU64::new(1),
            child: Mutex::new(child),
        })
    }

    /// Sends a request and waits for the response. Returns an error as plain text.
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        self.request_raw(method, params).await.map_err(|e| e.message)
    }

    /// The same, but on error it also returns the numeric code – handy when we want
    /// to decide something by it (e.g. "sign-in required").
    pub async fn request_raw(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);

        // A one-shot channel: the reading task puts the response in, we pick it up here.
        let (answer_tx, answer_rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, answer_tx);

        let sent = self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        if let Err(message) = sent {
            self.pending.lock().unwrap().remove(&id);
            return Err(RpcError { code: 0, message });
        }

        match answer_rx.await {
            Ok(Ok(result)) => Ok(result),
            Ok(Err(error)) => Err(RpcError {
                code: error.get("code").and_then(Value::as_i64).unwrap_or(0),
                message: error_text(&error),
            }),
            Err(_) => Err(RpcError {
                code: 0,
                message: "The agent exited before it answered.".to_string(),
            }),
        }
    }

    /// Sends a notification – no response is expected.
    pub fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.send(json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    /// Answers a request the agent sent to us (e.g. a permission request).
    pub fn respond(&self, id: Value, result: Value) -> Result<(), String> {
        self.send(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
    }

    /// Stops the agent's process.
    pub fn kill(&self) {
        let _ = self.child.lock().unwrap().start_kill();
    }

    fn send(&self, message: Value) -> Result<(), String> {
        self.outgoing
            .send(message.to_string())
            .map_err(|_| "The agent is no longer running.".to_string())
    }
}

/// Decides what to do with one received message.
fn handle_incoming(
    app: &AppHandle,
    tab: &str,
    pending: &Pending,
    outgoing: &mpsc::UnboundedSender<String>,
    message: Value,
) {
    let id = message.get("id");
    let method = message.get("method").and_then(Value::as_str);

    match (id, method) {
        // A response to our request: find who is waiting for it and hand it over.
        (Some(id), None) => {
            let waiting = id.as_u64().and_then(|n| pending.lock().unwrap().remove(&n));
            if let Some(answer_tx) = waiting {
                let outcome = match message.get("error") {
                    Some(error) => Err(error.clone()),
                    None => Ok(message.get("result").cloned().unwrap_or(Value::Null)),
                };
                let _ = answer_tx.send(outcome);
            }
        }
        // A request from the agent that we cannot serve yet: refuse politely,
        // so the agent does not wait forever.
        (Some(id), Some(method)) if method != "session/request_permission" => {
            let refusal = json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("Agent Nook does not support \"{method}\".") }
            });
            let _ = outgoing.send(refusal.to_string());
        }
        // Everything else (streamed events, permission requests) goes to the window.
        _ => {
            let _ = app.emit("acp-message", json!({ "tab": tab, "message": message }));
        }
    }
}

/// Pulls a readable text out of a JSON-RPC error.
fn error_text(error: &Value) -> String {
    match error.get("message").and_then(Value::as_str) {
        Some(message) => message.to_string(),
        None => error.to_string(),
    }
}
