use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, io::{BufRead, BufReader, Read, Write}, path::PathBuf, process::{Child, ChildStdin, ChildStdout, ChildStderr, Command, Stdio}, sync::{Arc, Mutex, mpsc}, sync::atomic::{AtomicU64, Ordering}, thread, time::{Duration, Instant}};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct JCodeEvent { pub session_id: String, pub event: Value }

pub(crate) struct SessionProcess {
    agent_capability_names: Vec<String>,
    child: Child,
    stdin: Arc<Mutex<ChildStdin>>,
    session_id: String,
    next_request_id: AtomicU64,
    permission_requests: Arc<Mutex<HashMap<String, (Value, Value)>>>,
    close_ack: CloseAck,
}
type CloseAck = Arc<Mutex<Option<(u64, mpsc::Sender<()>)>>>;
pub struct JCodeState(pub Arc<Mutex<HashMap<String, SessionProcess>>>);

#[cfg(windows)]
fn configure_no_console(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    // GUI-launched helper processes must not create a visible console window.
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW
}

#[cfg(not(windows))]
fn configure_no_console(_command: &mut Command) {}


#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptImage {
    data: String,
    mime_type: String,
}

#[derive(Debug, Deserialize)]
struct RpcEnvelope { id: Option<Value>, result: Option<Value>, error: Option<Value> }

fn send_rpc(stdin: &Arc<Mutex<ChildStdin>>, id: u64, method: &str, params: Value) -> Result<(), String> {
    let request = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
    let mut guard = stdin.lock().map_err(|e| e.to_string())?;
    writeln!(&mut *guard, "{}", request).map_err(|e| format!("Failed to write ACP request: {e}"))?;
    guard.flush().map_err(|e| format!("Failed to flush ACP request: {e}"))
}

fn rpc_id_key(id: &Value) -> Option<String> {
    match id {
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn send_rpc_result(stdin: &Arc<Mutex<ChildStdin>>, id: &Value, result: Value) -> Result<(), String> {
    let response = json!({"jsonrpc":"2.0","id":id,"result":result});
    let mut guard = stdin.lock().map_err(|e| e.to_string())?;
    writeln!(&mut *guard, "{}", response).map_err(|e| format!("Failed to write ACP response: {e}"))?;
    guard.flush().map_err(|e| format!("Failed to flush ACP response: {e}"))
}

const JCODE_START_TIMEOUT: Duration = Duration::from_secs(30);

struct ChildKillGuard(Option<Child>);

impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        if let Some(child) = self.0.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn spawn_stdout_reader(stdout: ChildStdout) -> mpsc::Receiver<Result<String, String>> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            match line {
                Ok(line) => {
                    if tx.send(Ok(line)).is_err() {
                        break;
                    }
                }
                Err(error) => {
                    let _ = tx.send(Err(format!("Failed to read ACP response: {error}")));
                    break;
                }
            }
        }
    });
    rx
}

// ACP stdout is reserved for JSON-RPC. Drain stderr independently so a
// noisy or failing CLI cannot block on a full pipe. Only retain byte counts
// and coarse indicators, never raw model output, paths, tokens, or credentials.
#[derive(Default)]
struct StderrDiagnostics {
    bytes: AtomicU64,
    hints: AtomicU64,
}

impl StderrDiagnostics {
    fn observe(&self, chunk: &[u8]) {
        self.bytes.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        let lower = String::from_utf8_lossy(chunk).to_ascii_lowercase();
        let indicators = [
            ["unauthorized", "authentication failed", "invalid api key"],
            ["rate limit", "too many requests", "quota exceeded"],
            ["connection refused", "connection reset", "timed out"],
            ["panicked at", "stack overflow", "fatal error"],
            ["permission denied", "access denied", "not permitted"],
        ];
        let mut flags = 0;
        for (index, terms) in indicators.iter().enumerate() {
            if terms.iter().any(|term| lower.contains(*term)) {
                flags |= 1 << index;
            }
        }
        self.hints.fetch_or(flags, Ordering::Relaxed);
    }

    fn summary(&self) -> String {
        let bytes = self.bytes.load(Ordering::Relaxed);
        if bytes == 0 { return "No ACP stderr captured.".to_string(); }
        let flags = self.hints.load(Ordering::Relaxed);
        let labels = ["authentication", "rate limit/quota", "connection/timeout", "runtime crash", "permission"];
        let hints: Vec<_> = labels.iter().enumerate()
            .filter_map(|(index, label)| ((flags & (1 << index)) != 0).then_some(*label))
            .collect();
        format!("ACP stderr: {bytes} bytes; possible indicators: {}.",
            if hints.is_empty() { "none recognized".to_string() } else { hints.join(", ") })
    }
}

fn spawn_stderr_reader(mut stderr: ChildStderr) -> Arc<StderrDiagnostics> {
    let diagnostics = Arc::new(StderrDiagnostics::default());
    let shared = diagnostics.clone();
    thread::spawn(move || {
        let mut buffer = [0u8; 4096];
        loop {
            match stderr.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(size) => shared.observe(&buffer[..size]),
            }
        }
    });
    diagnostics
}

fn read_until_response(
    response_rx: &mpsc::Receiver<Result<String, String>>,
    request_id: u64,
) -> Result<Value, String> {
    let deadline = Instant::now() + JCODE_START_TIMEOUT;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(format!("Timed out waiting 30 seconds for JCode ACP response id {request_id}."));
        }
        let line = match response_rx.recv_timeout(remaining) {
            Ok(Ok(line)) => line,
            Ok(Err(error)) => return Err(error),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                return Err(format!("Timed out waiting 30 seconds for JCode ACP response id {request_id}."));
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("JCode ACP exited before returning a response.".to_string());
            }
        };
        let Ok(value) = serde_json::from_str::<RpcEnvelope>(line.trim()) else {
            // Some CLI versions print non-JSON banners to stdout; ignore them.
            continue;
        };
        if value.id.as_ref().and_then(Value::as_u64) == Some(request_id) {
            if let Some(error) = value.error {
                return Err(format!("JCode ACP error: {error}"));
            }
            return Ok(value.result.unwrap_or(Value::Null));
        }
    }
}

fn find_jcode() -> Result<PathBuf, String> {
    // Resolve and validate the executable once per Orbito process. Session creation
    // can happen frequently; spawning `jcode --version` for every new ACP session
    // adds an avoidable process launch before the actual ACP process is started.
    static JCODE_EXECUTABLE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    if let Some(executable) = JCODE_EXECUTABLE.get() {
        return Ok(executable.clone());
    }

    // A packaged Windows app launched from the Start menu does not necessarily
    // inherit the PATH that was updated in an existing terminal. Check the
    // documented per-user install location before relying on PATH.
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(explicit) = std::env::var_os("JCODE_PATH") {
        candidates.push(PathBuf::from(explicit));
    }

    if cfg!(windows) {
        if let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
            candidates.push(home.join(".jcode").join("bin").join("jcode.exe"));
            candidates.push(home.join(".jcode").join("bin").join("jcode"));
        }
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            candidates.push(local_app_data.join("Programs").join("JCode").join("jcode.exe"));
            candidates.push(local_app_data.join("JCode").join("jcode.exe"));
        }
        if let Some(app_data) = std::env::var_os("APPDATA").map(PathBuf::from) {
            candidates.push(app_data.join("npm").join("jcode.exe"));
        }
        if let Some(path) = std::env::var_os("PATH") {
            candidates.extend(std::env::split_paths(&path).flat_map(|dir| {
                [dir.join("jcode.exe"), dir.join("jcode")].into_iter()
            }));
        }
    } else {
        candidates.push(PathBuf::from("jcode"));
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            candidates.push(home.join(".jcode").join("bin").join("jcode"));
        }
        if let Some(path) = std::env::var_os("PATH") {
            candidates.extend(std::env::split_paths(&path).map(|dir| dir.join("jcode")));
        }
    }

    // De-duplicate candidate paths while retaining priority order.
    let mut seen = std::collections::HashSet::new();
    for candidate in candidates {
        let key = candidate.to_string_lossy().to_ascii_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let executable = if candidate.components().count() == 1 {
            candidate.clone()
        } else if candidate.is_file() {
            candidate.clone()
        } else {
            continue;
        };
        let mut version_command = Command::new(&executable);
        version_command.arg("--version")
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        configure_no_console(&mut version_command);
        if version_command.status().is_ok_and(|status| status.success()) {
            let _ = JCODE_EXECUTABLE.set(executable.clone());
            return Ok(executable);
        }
    }

    Err("JCode was not found. Checked JCODE_PATH, the per-user JCode install location, and PATH. If JCode is installed, restart Orbito after installation or set JCODE_PATH to the jcode executable.".to_string())
}

fn start_reader(
    app: AppHandle,
    session_key: String,
    response_rx: mpsc::Receiver<Result<String, String>>,
    permission_requests: Arc<Mutex<HashMap<String, (Value, Value)>>>,
    sessions: Arc<Mutex<HashMap<String, SessionProcess>>>,
    close_ack: CloseAck,
    diagnostics: Arc<StderrDiagnostics>,
) {
    thread::spawn(move || {
        for line in response_rx {
            let Ok(line) = line else { break };
            let line = line.trim();
            if line.is_empty() { continue; }
            let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
            if value.get("method").is_none() && (value.get("result").is_some() || value.get("error").is_some()) {
                if let Ok(mut pending) = close_ack.lock() {
                    if pending.as_ref().is_some_and(|(id, _)| value.get("id").and_then(Value::as_u64) == Some(*id)) {
                        if let Some((_, ack)) = pending.take() { let _ = ack.send(()); }
                    }
                }
            }
            if matches!(value.get("method").and_then(Value::as_str), Some("session/request_permission" | "session/permission_request")) {
                if let Some(raw_id) = value.get("id").cloned() {
                    if let Some(key) = rpc_id_key(&raw_id) {
                        if let Ok(mut requests) = permission_requests.lock() {
                            requests.insert(key, (raw_id, value.clone()));
                        }
                    }
                }
            }
            if value.get("method").and_then(Value::as_str).is_some() || value.get("result").is_some() || value.get("error").is_some() {
                let _ = app.emit_to("main", "jcode://event", JCodeEvent { session_id: session_key.clone(), event: value });
            }
        }
        // Remove and reap a process that exited unexpectedly so later prompts
        // cannot keep targeting a dead ACP session in the registry.
        // EOF also makes a still-running child unusable. Do not wait forever
        // for it; terminate/reap it once the stream is gone.
        let exited = sessions.lock().ok().and_then(|mut sessions| sessions.remove(&session_key));
        let reason = if let Some(mut session) = exited {
            let status = match session.child.try_wait() {
                Ok(Some(status)) => Some(status),
                _ => {
                    let _ = session.child.kill();
                    session.child.wait().ok()
                }
            };
            format!("JCode ACP stream ended{}; {}", status.map(|s| format!(" ({s})")).unwrap_or_default(), diagnostics.summary())
        } else {
            "JCode ACP session closed".to_string()
        };
        // The process may exit before responding to session/close.
        if let Ok(mut pending) = close_ack.lock() {
            if let Some((_, ack)) = pending.take() { let _ = ack.send(()); }
        }
        let _ = app.emit_to("main", "jcode://event", JCodeEvent {
            session_id: session_key,
            event: json!({"method":"session/closed","params":{"reason":reason}}),
        });
    });
}

#[tauri::command]
pub async fn jcode_start_session(app: AppHandle, state: State<'_, JCodeState>, workspace_dir: Option<String>) -> Result<String, String> {
    let state = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || start_session_blocking(app, state, workspace_dir))
        .await
        .map_err(|e| format!("JCode session start task failed: {e}"))?
}

fn start_session_blocking(app: AppHandle, state: Arc<Mutex<HashMap<String, SessionProcess>>>, workspace_dir: Option<String>) -> Result<String, String> {
    let started = Instant::now();
    let executable = find_jcode()?;
    let mut command = Command::new(executable);
    configure_no_console(&mut command);
    command.arg("acp").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // A session with no project must not inherit the GUI process's cwd.
    // The latter can point to the previous project or the app installation folder.
    let cwd = match workspace_dir.as_deref().filter(|dir| !dir.trim().is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
            .filter(|dir| dir.is_dir())
            .unwrap_or_else(std::env::temp_dir),
    };
    command.current_dir(&cwd);
    let child = command.spawn().map_err(|e| format!("Failed to start JCode ACP: {e}"))?;
    let mut child_guard = ChildKillGuard(Some(child));
    let child = child_guard.0.as_mut().ok_or("JCode ACP process unavailable")?;
    let stdin = Arc::new(Mutex::new(child.stdin.take().ok_or("JCode ACP stdin unavailable")?));
    let stdout = child.stdout.take().ok_or("JCode ACP stdout unavailable")?;
    let response_rx = spawn_stdout_reader(stdout);
    let stderr = child.stderr.take().ok_or("JCode ACP stderr unavailable")?;
    let diagnostics = spawn_stderr_reader(stderr);

    send_rpc(&stdin, 1, "initialize", json!({
        "protocolVersion": 1,
        "clientInfo": {"name":"Orbito","version":"0.1.0"},
        "clientCapabilities": {"subagents": {}, "session": {"notices": {}}}
    }))?;
    let initialization = read_until_response(&response_rx, 1).map_err(|e| format!("{e} {}", diagnostics.summary()))?;
    // Log capability names only, never credentials or arbitrary server payloads.
    let capability_names: Vec<&str> = initialization.get("agentCapabilities")
        .and_then(Value::as_object)
        .map(|caps| caps.keys().map(String::as_str).collect())
        .unwrap_or_default();
    eprintln!("[Orbito ACP] advertised agent capability names: {:?}", capability_names);
    eprintln!("[Orbito ACP] initialize ready in {} ms", started.elapsed().as_millis());
    let session_started = Instant::now();

    send_rpc(&stdin, 2, "session/new", json!({"cwd": cwd.to_string_lossy()}))?;
    let result = read_until_response(&response_rx, 2).map_err(|e| format!("{e} {}", diagnostics.summary()))?;
    eprintln!("[Orbito ACP] session/new ready in {} ms; total {} ms", session_started.elapsed().as_millis(), started.elapsed().as_millis());
    let session_id = result.get("sessionId").and_then(Value::as_str).ok_or_else(|| format!("JCode ACP did not return sessionId: {result}"))?.to_string();

    let mut sessions = state.lock().map_err(|e| e.to_string())?;
    let child = child_guard.0.take().ok_or("JCode ACP process unavailable")?;
    let permission_requests = Arc::new(Mutex::new(HashMap::new()));
    let close_ack: CloseAck = Arc::default();
    let process = SessionProcess {
        agent_capability_names: capability_names.iter().map(|name| (*name).to_owned()).collect(),
        child,
        stdin: stdin.clone(),
        session_id: session_id.clone(),
        next_request_id: AtomicU64::new(100),
        permission_requests: permission_requests.clone(),
        close_ack: close_ack.clone(),
    };
    let displaced = sessions.insert(session_id.clone(), process);
    drop(sessions);
    if let Some(mut previous) = displaced {
        let _ = previous.child.kill();
        let _ = previous.child.wait();
    }
    let _ = app.emit_to("main", "jcode://event", JCodeEvent {
        session_id: session_id.clone(),
        event: json!({"method":"orbito/capabilities","params":{"agentCapabilityNames":capability_names}}),
    });
    start_reader(app, session_id.clone(), response_rx, permission_requests, state.clone(), close_ack, diagnostics);
    Ok(session_id)
}

#[tauri::command]
pub fn jcode_session_capabilities(state: State<'_, JCodeState>, session_id: String) -> Result<Vec<String>, String> {
    let sessions = state.0.lock().map_err(|e| e.to_string())?;
    let session = sessions.get(&session_id).ok_or_else(|| format!("JCode session not found: {session_id}"))?;
    Ok(session.agent_capability_names.clone())
}

#[tauri::command]
pub fn jcode_prompt(
    state: State<'_, JCodeState>,
    session_id: String,
    prompt: String,
    images: Option<Vec<PromptImage>>,
    permission_mode: Option<String>,
    permission_rules: Option<Value>,
    workspace_roots: Option<Value>,
    web_search_config: Option<Value>,
) -> Result<u64, String> {
    let (stdin, native_session_id, request_id) = {
        let sessions = state.0.lock().map_err(|e| e.to_string())?;
        let session = sessions.get(&session_id).ok_or_else(|| format!("JCode session not found: {session_id}"))?;
        (session.stdin.clone(), session.session_id.clone(), session.next_request_id.fetch_add(1, Ordering::Relaxed))
    };
    if prompt.trim().is_empty() && images.as_ref().is_none_or(Vec::is_empty) {
        return Err("Prompt cannot be empty.".to_string());
    }

    let mut content = vec![json!({"type":"text","text":prompt})];
    for image in images.unwrap_or_default() {
        if image.data.is_empty() {
            continue;
        }
        if !image.mime_type.starts_with("image/") {
            return Err(format!("Unsupported attachment MIME type: {}", image.mime_type));
        }
        content.push(json!({
            "type": "image",
            "data": image.data,
            "mimeType": image.mime_type,
        }));
    }

    let mut params = json!({
        "sessionId": native_session_id,
        "prompt": content
    });
    if let Some(value) = permission_mode { params["permissionMode"] = json!(value); }
    if let Some(value) = permission_rules { params["permissionRules"] = value; }
    if let Some(value) = workspace_roots { params["workspaceRoots"] = value; }
    if let Some(value) = web_search_config { params["webSearchConfig"] = value; }
    let dispatch_started = Instant::now();
    send_rpc(&stdin, request_id, "session/prompt", params)?;
    eprintln!("[Orbito ACP] prompt pipe dispatch in {} us", dispatch_started.elapsed().as_micros());
    // ACP is streamed: return immediately after the request is written.
    // The background reader forwards session/update chunks and the final
    // session/prompt response to the frontend through jcode://event.
    Ok(request_id)
}

#[tauri::command]
pub fn jcode_permission_response(
    state: State<'_, JCodeState>,
    session_id: String,
    request_id: String,
    approve: bool,
) -> Result<(), String> {
    let sessions = state.0.lock().map_err(|e| e.to_string())?;
    let session = sessions.get(&session_id).ok_or_else(|| format!("JCode session not found: {session_id}"))?;
    if request_id.is_empty() {
        return Err("Invalid ACP permission request id: empty.".to_string());
    }

    let (raw_id, request) = session.permission_requests.lock().map_err(|e| e.to_string())?.get(&request_id).cloned()
        .ok_or_else(|| format!("ACP permission request not found: {request_id}"))?;
    let options = request.get("params")
        .and_then(|v| v.get("options"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let (preferred_kind, fallback_kind) = if approve {
        ("allow_once", "allow_always")
    } else {
        ("reject_once", "reject_always")
    };
    let selected = options.iter().find(|option| {
        option.get("kind").and_then(Value::as_str) == Some(preferred_kind)
    }).or_else(|| {
        options.iter().find(|option| {
            option.get("kind").and_then(Value::as_str) == Some(fallback_kind)
        })
    });

    let result = if let Some(option) = selected {
        let option_id = option.get("optionId").and_then(Value::as_str)
            .or_else(|| option.get("id").and_then(Value::as_str))
            .ok_or("ACP permission option has no optionId.")?;
        json!({"outcome":{"outcome":"selected","optionId":option_id}})
    } else {
        json!({"outcome":{"outcome":"cancelled"}})
    };

    send_rpc_result(&session.stdin, &raw_id, result)?;
    {
        let mut requests = session.permission_requests.lock().map_err(|e| e.to_string())?;
        requests.remove(&request_id);
    }
    Ok(())
}

#[tauri::command]
pub fn jcode_cancel(state: State<'_, JCodeState>, session_id: String) -> Result<(), String> {
    let sessions = state.0.lock().map_err(|e| e.to_string())?;
    let session = sessions.get(&session_id).ok_or_else(|| format!("JCode session not found: {session_id}"))?;
    let request_id = session.next_request_id.fetch_add(1, Ordering::Relaxed);
    let stdin = session.stdin.clone();
    let params = json!({"sessionId": session.session_id});
    drop(sessions);
    send_rpc(&stdin, request_id, "session/cancel", params)
}

#[tauri::command]
pub async fn jcode_close_session(state: State<'_, JCodeState>, session_id: String) -> Result<(), String> {
    let sessions = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Remove under the registry lock: no new prompts can race shutdown.
        let session = sessions.lock().map_err(|e| e.to_string())?.remove(&session_id);
        if let Some(mut session) = session {
            let id = session.next_request_id.fetch_add(1, Ordering::Relaxed);
            let (tx, rx) = mpsc::channel();
            if let Ok(mut pending) = session.close_ack.lock() {
                *pending = Some((id, tx));
            }
            // Give native ACP a bounded chance to release its session before
            // forcing the client process down. Unsupported/old versions fall
            // back to kill on an error, EOF, or an absent acknowledgement.
            if send_rpc(&session.stdin, id, "session/close", json!({"sessionId": session.session_id})).is_ok() {
                let _ = rx.recv_timeout(Duration::from_secs(1));
            }
            let _ = session.child.kill();
            let _ = session.child.wait();
        }
        Ok(())
    }).await.map_err(|e| format!("JCode close task failed: {e}"))?
}

/// Close all child ACP processes when the desktop application exits.
pub fn shutdown_all(state: &JCodeState) {
    let sessions = match state.0.lock() {
        Ok(mut sessions) => std::mem::take(&mut *sessions),
        Err(_) => return,
    };

    for (_, mut session) in sessions {
        let request_id = session.next_request_id.fetch_add(1, Ordering::Relaxed);
        let _ = send_rpc(
            &session.stdin,
            request_id,
            "session/close",
            json!({"sessionId": session.session_id}),
        );
        let _ = session.child.kill();
        let _ = session.child.wait();
    }
}

/// Run the local CLI version without opening an ACP session or calling the model.
#[tauri::command]
pub async fn jcode_version() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let executable = find_jcode()?;
        let mut command = Command::new(executable);
        configure_no_console(&mut command);
        let output = command.arg("--version")
            .stdin(Stdio::null()).output()
            .map_err(|e| format!("Unable to run JCode version command: {e}"))?;
        if !output.status.success() {
            return Err(format!("JCode --version exited with {}", output.status));
        }
        let version = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if version.is_empty() {
            return Err("JCode --version returned no output.".to_string());
        }
        Ok(version)
    })
    .await
    .map_err(|e| format!("JCode version task failed: {e}"))?
}

#[tauri::command]
pub async fn jcode_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        match find_jcode() {
            Ok(path) => Ok(json!({"installed":true,"path":path.to_string_lossy(),"command":"jcode acp"})),
            Err(error) => Ok(json!({"installed":false,"error":error})),
        }
    })
    .await
    .map_err(|e| format!("JCode status task failed: {e}"))?
}


#[tauri::command]
pub fn jcode_runtime_info() -> Result<Value, String> {
    let executable = find_jcode()?;
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or("Unable to resolve the user home directory.")?;
    let config_path = home.join(".jcode").join("config.json");
    let skills_path = home.join(".jcode").join("skills");
    let mcp_path = home.join(".jcode").join("mcp.json");

    // Read only the documented JCode config. Never write credentials or infer
    // active model settings from arbitrary CLI output.
    let config: Value = if config_path.exists() {
        let raw = std::fs::read_to_string(&config_path)
            .map_err(|e| format!("Failed to read JCode config {}: {e}", config_path.display()))?;
        serde_json::from_str(&raw)
            .map_err(|e| format!("Invalid JSON in JCode config {}: {e}", config_path.display()))?
    } else {
        Value::Object(serde_json::Map::new())
    };

    let model = config.get("model").and_then(Value::as_str).map(str::to_owned);
    let provider = model.as_deref().and_then(|value| value.split_once('/').map(|(p, _)| p.to_owned()));
    let small_model = config.get("small_model").and_then(Value::as_str);
    let default_mode = config.get("default_mode").and_then(Value::as_str).unwrap_or("approval");
    let default_context_limit = config.get("default_context_limit").and_then(Value::as_u64);
    let context_limit_count = config.get("context_limits").and_then(Value::as_object).map(|v| v.len()).unwrap_or(0);
    let compaction = config.get("compaction");
    let compaction_enabled = compaction.and_then(|v| v.get("enabled")).and_then(Value::as_bool).unwrap_or(false);
    let compaction_threshold = compaction.and_then(|v| v.get("threshold")).and_then(Value::as_f64);
    let disabled_skills = config.get("disabled_skills").and_then(Value::as_array).map(|v| v.len()).unwrap_or(0);
    let mcp_configured = config.get("mcp_servers").and_then(Value::as_object).map(|v| v.len()).unwrap_or(0);

    Ok(json!({
        "installed": true,
        "path": executable.to_string_lossy(),
        "configPath": config_path.to_string_lossy(),
        "configExists": config_path.is_file(),
        "skillsPath": skills_path.to_string_lossy(),
        "skillsExists": skills_path.is_dir(),
        "mcpPath": mcp_path.to_string_lossy(),
        "mcpConfigExists": mcp_path.is_file(),
        "provider": provider,
        "model": model,
        "smallModel": small_model,
        "defaultMode": default_mode,
        "defaultContextLimit": default_context_limit,
        "contextLimitOverrides": context_limit_count,
        "compactionEnabled": compaction_enabled,
        "compactionThreshold": compaction_threshold,
        "configuredMcpServers": mcp_configured,
        "disabledSkills": disabled_skills
    }))
}

pub(crate) static JCODE_CONFIG_EDIT: Mutex<()> = Mutex::new(());

pub(crate) fn write_private_file(path: &std::path::Path, content: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or_else(|| format!("Invalid target path: {}", path.display()))?;
    std::fs::create_dir_all(parent)
        .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;
    let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("config");
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let temp_path = parent.join(format!(".{file_name}.tmp-{}-{nonce}", std::process::id()));
    let write_res = (|| -> Result<(), String> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp_path)
            .map_err(|e| format!("Failed to create temporary file {}: {e}", temp_path.display()))?;
        file.write_all(content)
            .map_err(|e| format!("Failed to write temporary file {}: {e}", temp_path.display()))?;
        file.sync_all()
            .map_err(|e| format!("Failed to flush temporary file {}: {e}", temp_path.display()))?;
        drop(file);
        std::fs::rename(&temp_path, path)
            .map_err(|e| format!("Failed to replace {}: {e}", path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    })();
    if write_res.is_err() {
        let _ = std::fs::remove_file(&temp_path);
    }
    write_res
}

fn jcode_config_path() -> Result<PathBuf, String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or("Unable to resolve the user home directory.")?;
    Ok(home.join(".jcode").join("config.json"))
}

#[tauri::command]
pub fn jcode_get_disabled_skills() -> Result<Vec<String>, String> {
    let path = jcode_config_path()?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read JCode config {}: {e}", path.display()))?;
    let config: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Invalid JSON in JCode config {}: {e}", path.display()))?;
    let Some(items) = config.get("disabled_skills") else {
        return Ok(Vec::new());
    };
    let array = items.as_array()
        .ok_or("JCode disabled_skills must be a JSON array.")?;
    Ok(array.iter().filter_map(Value::as_str).map(str::to_owned).collect())
}

#[tauri::command]
pub fn jcode_set_skill_disabled(name: String, disabled: bool) -> Result<Vec<String>, String> {
    let name = name.trim();
    if name.is_empty() || name.contains('\n') || name.contains('\r') {
        return Err("Invalid skill name.".to_string());
    }
    let _guard = JCODE_CONFIG_EDIT.lock().map_err(|e| e.to_string())?;
    let path = jcode_config_path()?;
    let mut config = if path.exists() {
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read JCode config {}: {e}", path.display()))?;
        serde_json::from_str::<Value>(&raw)
            .map_err(|e| format!("Invalid JSON in JCode config {}: {e}", path.display()))?
    } else {
        json!({})
    };
    let object = config.as_object_mut()
        .ok_or("JCode config must be a JSON object; file was not changed.")?;
    if !object.get("disabled_skills").is_none_or(Value::is_array) {
        return Err("JCode disabled_skills must be a JSON array; file was not changed.".to_string());
    }
    let mut updated: Vec<String> = object
        .get("disabled_skills")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default();
    if disabled {
        if !updated.iter().any(|existing| existing == name) {
            updated.push(name.to_string());
        }
    } else {
        updated.retain(|existing| existing != name);
    }
    object.insert(
        "disabled_skills".to_string(),
        Value::Array(updated.iter().cloned().map(Value::String).collect()),
    );
    let serialized = serde_json::to_vec_pretty(&config)
        .map_err(|e| format!("Failed to serialize JCode config: {e}"))?;
    write_private_file(&path, &serialized)?;
    Ok(updated)
}

#[tauri::command]
pub fn jcode_update_runtime_settings(
    default_mode: String,
    default_context_limit: u64,
    compaction_enabled: bool,
    compaction_threshold: f64,
) -> Result<Value, String> {
    if !matches!(default_mode.as_str(), "approval" | "plan" | "full_access") {
        return Err("Invalid default mode. Use approval, plan, or full_access.".to_string());
    }
    if !(1024..=2_000_000).contains(&default_context_limit) {
        return Err("Default context limit must be between 1,024 and 2,000,000 tokens.".to_string());
    }
    if !compaction_threshold.is_finite() || !(0.5..=0.99).contains(&compaction_threshold) {
        return Err("Compaction threshold must be between 0.50 and 0.99.".to_string());
    }

    let _guard = JCODE_CONFIG_EDIT.lock().map_err(|e| e.to_string())?;
    let path = jcode_config_path()?;

    let mut config = if path.exists() {
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read JCode config {}: {e}", path.display()))?;
        serde_json::from_str::<Value>(&raw)
            .map_err(|e| format!("Invalid JSON in JCode config {}: {e}", path.display()))?
    } else {
        json!({})
    };
    let object = config.as_object_mut()
        .ok_or("JCode config must be a JSON object; file was not changed.")?;
    object.insert("default_mode".to_string(), json!(default_mode));
    object.insert("default_context_limit".to_string(), json!(default_context_limit));

    let compaction = object.entry("compaction".to_string())
        .or_insert_with(|| json!({}));
    let compaction_object = compaction.as_object_mut()
        .ok_or("JCode compaction config must be a JSON object; file was not changed.")?;
    compaction_object.insert("enabled".to_string(), json!(compaction_enabled));
    compaction_object.insert("threshold".to_string(), json!(compaction_threshold));

    let serialized = serde_json::to_vec_pretty(&config)
        .map_err(|e| format!("Failed to serialize JCode config: {e}"))?;
    write_private_file(&path, &serialized)?;

    jcode_runtime_info()
}

#[tauri::command]
pub async fn jcode_doctor() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let executable = find_jcode()?;
        let mut command = Command::new(executable);
        configure_no_console(&mut command);
        command.args(["doctor"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let output = command.output().map_err(|e| format!("Failed to run jcode doctor: {e}"))?;
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Ok(json!({
            "success": output.status.success(),
            "code": output.status.code(),
            "stdout": stdout,
            "stderr": stderr,
            "command": "jcode doctor"
        }))
    })
    .await
    .map_err(|e| format!("JCode doctor task failed: {e}"))?
}

static MCP_CONFIG_EDIT: Mutex<()> = Mutex::new(());

fn set_mcp_disabled(config: &mut Value, name: &str, disabled: bool) -> Result<(), String> {
    let entry = config.get_mut("mcpServers").and_then(Value::as_object_mut)
        .and_then(|servers| servers.get_mut(name)).and_then(Value::as_object_mut)
        .ok_or_else(|| format!("Native JCode MCP server '{name}' not found in user mcp.json."))?;
    entry.insert("disabled".into(), json!(disabled));
    if entry.contains_key("enabled") { entry.insert("enabled".into(), json!(!disabled)); }
    Ok(())
}

#[tauri::command]
pub fn jcode_set_mcp_disabled(name: String, disabled: bool) -> Result<(), String> {
    let _guard = MCP_CONFIG_EDIT.lock().map_err(|e| e.to_string())?;
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from).ok_or("Unable to resolve the user home directory.")?;
    let path = home.join(".jcode").join("mcp.json");
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("Cannot read JCode MCP configuration: {e}"))?;
    let mut config: Value = serde_json::from_str(&raw).map_err(|e| format!("Invalid JCode MCP configuration: {e}"))?;
    set_mcp_disabled(&mut config, &name, disabled)?;
    let content = serde_json::to_vec_pretty(&config).map_err(|e| e.to_string())?;
    if std::fs::read_to_string(&path).map_err(|e| e.to_string())? != raw {
        return Err("JCode MCP configuration changed concurrently; refresh and retry.".into());
    }
    write_private_file(&path, &content)
}

#[cfg(test)]
mod mcp_toggle_tests {
    use super::*;
    #[test]
    fn toggle_preserves_native_entry_and_other_servers() {
        let mut cfg = json!({"mcpServers":{"google":{"command":"node","env":{"TOKEN":"example"},"enabled":true},"other":{"command":"python"}},"extra":42});
        let original = cfg.clone();
        set_mcp_disabled(&mut cfg, "google", true).unwrap();
        assert_eq!(cfg["mcpServers"]["google"]["disabled"], true);
        assert_eq!(cfg["mcpServers"]["google"]["enabled"], false);
        assert_eq!(cfg["mcpServers"]["google"]["env"], original["mcpServers"]["google"]["env"]);
        assert_eq!(cfg["mcpServers"]["other"], original["mcpServers"]["other"]);
        assert_eq!(cfg["extra"], original["extra"]);
        set_mcp_disabled(&mut cfg, "google", false).unwrap();
        assert_eq!(cfg["mcpServers"]["google"]["enabled"], true);
        assert!(set_mcp_disabled(&mut cfg, "missing", true).is_err());
    }
}

#[tauri::command]
pub fn jcode_sync_mcp_config(servers: Value) -> Result<Value, String> {
    let _guard = MCP_CONFIG_EDIT.lock().map_err(|e| e.to_string())?;
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(std::path::PathBuf::from).ok_or("Unable to resolve the user home directory.")?;
    let dir = home.join(".jcode");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create JCode config directory: {e}"))?;
    let path = dir.join("mcp.json");

    let mut desired = serde_json::Map::new();
    if let Some(items) = servers.as_array() {
        for server in items {
            if server.get("type").and_then(Value::as_str).unwrap_or("stdio") != "stdio" {
                continue;
            }
            let Some(name) = server.get("name").and_then(Value::as_str) else { continue };
            let Some(command) = server.get("command").and_then(Value::as_str) else { continue };
            if server.get("disabled").and_then(Value::as_bool).unwrap_or(false) {
                continue;
            }
            let mut entry = serde_json::Map::new();
            entry.insert("command".into(), Value::String(command.to_string()));
            if let Some(args) = server.get("args") { entry.insert("args".into(), args.clone()); }
            if let Some(env) = server.get("env") { entry.insert("env".into(), env.clone()); }
            desired.insert(name.to_string(), Value::Object(entry));
        }
    }

    let managed_path = dir.join("cowork-mcp-managed.json");
    // New manifests store the exact config Orbito last wrote. Older versions
    // stored only names; those names cannot prove that a user has not edited
    // an entry, so legacy entries are deliberately treated conservatively.
    let previous_manifest: Value = match std::fs::read_to_string(&managed_path) {
        Ok(raw) => serde_json::from_str(&raw)
            .map_err(|e| format!("Invalid Orbito MCP ownership manifest at {}: {e}", managed_path.display()))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(format!("Failed to read {}: {e}", managed_path.display())),
    };
    let previous_values = previous_manifest.as_object();
    let legacy_names: Vec<String> = previous_manifest.as_array()
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default();

    // Fail closed: never replace a malformed existing file with an empty
    // object. That would silently erase the user's JCode MCP configuration.
    let mut config = if path.exists() {
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
        serde_json::from_str::<Value>(&raw)
            .map_err(|e| format!("Invalid JSON in {}; refusing to overwrite it: {e}", path.display()))?
    } else {
        json!({})
    };
    if !config.is_object() {
        return Err(format!("Invalid JCode MCP config at {}: root must be a JSON object; refusing to overwrite it.", path.display()));
    }

    let root = config.as_object_mut().ok_or("Invalid JCode MCP config.")?;
    if root.get("mcpServers").is_some_and(|v| !v.is_object()) {
        return Err(format!("Invalid JCode MCP config at {}: mcpServers must be an object; refusing to overwrite it.", path.display()));
    }
    let existing = root.entry("mcpServers").or_insert_with(|| json!({}));
    let map = existing.as_object_mut().ok_or("JCode mcpServers must be an object.")?;

    // Remove stale entries only when the on-disk value still exactly matches
    // the snapshot Orbito recorded. If a user edited an entry after sync, it
    // is no longer safe for Orbito to claim or delete it.
    if let Some(previous) = previous_values {
        for (name, last_written) in previous {
            if !desired.contains_key(name) && map.get(name) == Some(last_written) {
                map.remove(name);
            }
        }
    }

    // Never overwrite a same-name JCode entry unless the manifest proves it
    // is the unchanged entry Orbito previously managed. This avoids losing
    // independently configured MCP servers through name collisions.
    for (name, new_value) in &desired {
        if let Some(current) = map.get(name) {
            let owned_and_unchanged = previous_values
                .and_then(|previous| previous.get(name))
                .is_some_and(|last_written| last_written == current);
            if !owned_and_unchanged {
                let legacy_claim = legacy_names.iter().any(|managed_name| managed_name == name);
                let detail = if legacy_claim {
                    "a legacy ownership record has no value snapshot"
                } else {
                    "the entry is not owned by Orbito"
                };
                return Err(format!(
                    "MCP server name conflict for '{name}' in {} ({detail}). Rename the Orbito server or resolve the conflict manually; the existing JCode configuration was left unchanged.",
                    path.display()
                ));
            }
        }
        map.insert(name.clone(), new_value.clone());
    }

    let server_count = map.len();
    // Persist the ownership snapshot before the config. If the second write
    // fails, the next run can safely reconcile by comparing exact values.
    let manifest = Value::Object(desired.clone());
    write_private_file(
        &managed_path,
        &serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?,
    )?;

    let content = serde_json::to_vec_pretty(&config).map_err(|e| e.to_string())?;
    write_private_file(&path, &content)?;
    Ok(json!({"path": path.to_string_lossy(), "servers": server_count}))
}

fn is_sensitive_env_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    ["KEY", "TOKEN", "SECRET", "PASSWORD", "PASS", "AUTH", "CREDENTIAL"]
        .iter()
        .any(|needle| upper.contains(needle))
}

fn redact_mcp_secrets(mut config: Value) -> Value {
    if let Some(servers) = config.get_mut("mcpServers").and_then(Value::as_object_mut) {
        for server in servers.values_mut() {
            if let Some(env) = server.get_mut("env").and_then(Value::as_object_mut) {
                for (key, value) in env.iter_mut() {
                    if is_sensitive_env_key(key) && value.as_str().is_some_and(|s| !s.is_empty()) {
                        *value = Value::String(String::new());
                    }
                }
            }
        }
    }
    config
}

/// Read JCode's on-disk MCP configuration so the settings UI can import servers
/// that were added outside Orbito. This is read-only and never rewrites the file.
#[tauri::command]
pub fn jcode_read_mcp_config() -> Result<Value, String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or("Unable to resolve the user home directory.")?;
    let path = home.join(".jcode").join("mcp.json");
    if !path.exists() {
        return Ok(json!({ "mcpServers": {} }));
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    let parsed = serde_json::from_str::<Value>(&raw)
        .map_err(|e| format!("Invalid JSON in {}: {e}", path.display()))?;
    Ok(redact_mcp_secrets(parsed))
}


#[cfg(test)]
mod stderr_diagnostics_tests {
    use super::*;

    #[test]
    fn stderr_summary_reports_indicators_without_raw_output() {
        let diagnostics = StderrDiagnostics::default();
        assert_eq!(diagnostics.summary(), "No ACP stderr captured.");
        diagnostics.observe(b"Authentication failed: secret-token; connection refused");
        let summary = diagnostics.summary();
        assert!(summary.contains("authentication"));
        assert!(summary.contains("connection/timeout"));
        assert!(!summary.contains("secret-token"));
    }
}
