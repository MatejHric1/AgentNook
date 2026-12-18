//! Spojenie s agentom cez Agent Client Protocol (ACP).
//!
//! Agent je obyčajný program spustený na pozadí. Rozprávame sa s ním cez jeho
//! štandardný vstup a výstup: každý riadok je jedna správa vo formáte JSON-RPC.
//! Sú tri druhy správ:
//!   * požiadavka  – má `id` aj `method`, čaká sa na ňu odpoveď,
//!   * odpoveď     – má `id` a `result` alebo `error`,
//!   * oznámenie   – má len `method`, odpoveď sa nečaká.
//!
//! Tento súbor nevie nič o Claudovi ani o Codexe – rieši len prenos správ.
//! Preto ho neskôr použijeme pre každého agenta, ktorý ACP ovláda.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot};

/// Požiadavky, na ktoré ešte neprišla odpoveď: číslo požiadavky → „kam poslať odpoveď“.
///
/// `Arc` = zdieľané vlastníctvo (mapu potrebuje aj odosielajúca, aj čítajúca časť),
/// `Mutex` = naraz do nej smie siahať len jeden.
type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, Value>>>>>;

/// Každý spustený agent dostane poradové číslo, aby okno vedelo rozlíšiť
/// „skončil starý agent“ od „skončil ten, s ktorým sa práve rozprávam“.
static AGENT_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Chyba, ktorú vrátil agent: číselný kód (0, ak ho nepoznáme) a čitateľný text.
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

/// Kód, ktorým agent hovorí „najprv sa prihlás“.
pub const AUTH_REQUIRED: i64 = -32000;

pub struct Agent {
    pub number: u64,
    /// Fronta riadkov, ktoré sa majú zapísať agentovi na vstup.
    outgoing: mpsc::UnboundedSender<String>,
    pending: Pending,
    next_id: AtomicU64,
    child: Mutex<Child>,
}

impl Agent {
    /// Spustí program agenta a rozbehne na pozadí tri úlohy:
    /// zapisovanie na jeho vstup, čítanie jeho výstupu a čítanie chybových hlásení.
    /// `tab` je meno karty, ktorej agent patrí – pribalíme ho ku každej udalosti pre okno.
    pub fn spawn(app: AppHandle, tab: String, program: &str, args: &[String]) -> Result<Agent, String> {
        let mut command = Command::new(program);
        command
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        // Na Windows by sa inak pri spustení mihlo čierne okno konzoly.
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

        let mut child = command
            .spawn()
            .map_err(|e| format!("Nepodarilo sa spustiť „{program}“: {e}"))?;

        // `take()` vyberie rúru von z `child`, takže ju môžeme odovzdať úlohe na pozadí.
        let mut stdin = child.stdin.take().ok_or("Agent nemá vstup.")?;
        let stdout = child.stdout.take().ok_or("Agent nemá výstup.")?;
        let stderr = child.stderr.take().ok_or("Agent nemá chybový výstup.")?;

        let number = AGENT_COUNTER.fetch_add(1, Ordering::Relaxed);
        let pending: Pending = Arc::default();
        let (outgoing, mut to_write) = mpsc::unbounded_channel::<String>();

        // 1. Zapisovanie: čo príde do fronty, zapíšeme agentovi ako jeden riadok.
        tauri::async_runtime::spawn(async move {
            while let Some(line) = to_write.recv().await {
                let written = async {
                    stdin.write_all(line.as_bytes()).await?;
                    stdin.write_all(b"\n").await?;
                    stdin.flush().await
                };
                if written.await.is_err() {
                    break; // agent už nebeží
                }
            }
        });

        // 2. Čítanie výstupu: každý riadok je jedna správa.
        let reader_pending = pending.clone();
        let reader_outgoing = outgoing.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(message) = serde_json::from_str::<Value>(&line) else {
                    continue; // nie je to JSON, preskočíme
                };
                handle_incoming(&app, &tab, &reader_pending, &reader_outgoing, message);
            }
            // Výstup sa zavrel = agent skončil. Zahodením odosielačov sa všetky
            // čakajúce požiadavky dozvedia, že odpoveď už nepríde.
            reader_pending.lock().unwrap().clear();
            let _ = app.emit("acp-closed", json!({ "tab": tab, "agent": number }));
        });

        // 3. Chybový výstup: adaptér tam píše svoj denník. Musíme ho čítať,
        //    inak by sa rúra zaplnila a agent by zamrzol.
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

    /// Pošle požiadavku a počká na odpoveď. Chybu vráti ako obyčajný text.
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        self.request_raw(method, params).await.map_err(|e| e.message)
    }

    /// To isté, ale pri chybe vráti aj jej číselný kód – hodí sa, keď podľa neho
    /// chceme niečo rozhodnúť (napr. „treba sa prihlásiť“).
    pub async fn request_raw(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);

        // Jednorazový kanál: čítajúca úloha doň vloží odpoveď, my si ju tu vyzdvihneme.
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
                message: "Agent sa ukončil skôr, než odpovedal.".to_string(),
            }),
        }
    }

    /// Pošle oznámenie – odpoveď sa nečaká.
    pub fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.send(json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    /// Odpovie na požiadavku, ktorú poslal agent nám (napr. žiadosť o povolenie).
    pub fn respond(&self, id: Value, result: Value) -> Result<(), String> {
        self.send(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
    }

    /// Ukončí proces agenta.
    pub fn kill(&self) {
        let _ = self.child.lock().unwrap().start_kill();
    }

    fn send(&self, message: Value) -> Result<(), String> {
        self.outgoing
            .send(message.to_string())
            .map_err(|_| "Agent už nebeží.".to_string())
    }
}

/// Rozhodne, čo s jednou prijatou správou.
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
        // Odpoveď na našu požiadavku: nájdeme, kto na ňu čaká, a odovzdáme mu ju.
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
        // Požiadavka od agenta, ktorú zatiaľ nevieme obslúžiť: slušne odmietneme,
        // aby agent nečakal donekonečna.
        (Some(id), Some(method)) if method != "session/request_permission" => {
            let refusal = json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("AgentBar nepodporuje „{method}“.") }
            });
            let _ = outgoing.send(refusal.to_string());
        }
        // Všetko ostatné (priebežné udalosti, žiadosti o povolenie) pošleme oknu.
        _ => {
            let _ = app.emit("acp-message", json!({ "tab": tab, "message": message }));
        }
    }
}

/// Z chyby JSON-RPC vytiahne čitateľný text.
fn error_text(error: &Value) -> String {
    match error.get("message").and_then(Value::as_str) {
        Some(message) => message.to_string(),
        None => error.to_string(),
    }
}
