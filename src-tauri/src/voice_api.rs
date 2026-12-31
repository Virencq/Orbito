use base64::Engine as _;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use uuid::Uuid;

use crate::credential_store;

const VOICE_VAULT_KEY: &str = "__orbito_voice_api__";
const VOICE_API_KEY_FIELD: &str = "apiKey";
const MAX_AUDIO_INPUT_BYTES: usize = 25 * 1024 * 1024;
const MAX_AUDIO_OUTPUT_BYTES: usize = 15 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSynthesisResponse {
    pub audio_base64: String,
    pub mime_type: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceTranscriptionResponse {
    pub text: String,
}

fn validate_base_url(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "Voice API base URL must be a valid URL.".to_string())?;
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    let is_loopback = matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "[::1]");
    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && is_loopback) {
        return Err("Voice API base URL must use HTTPS (or HTTP for localhost).".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Voice API base URL must not contain embedded credentials.".to_string());
    }
    Ok(trimmed.to_string())
}

fn read_api_key(app: &tauri::AppHandle) -> Result<Option<String>, String> {
    let value = credential_store::mcp_secret_get(app.clone(), VOICE_VAULT_KEY.to_string())?;
    Ok(value
        .get(VOICE_API_KEY_FIELD)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned))
}

async fn limited_body(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    if response.content_length().is_some_and(|size| size > limit as u64) {
        return Err(format!("Voice response exceeds {limit} bytes"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if chunk.len() > limit - bytes.len() {
            return Err(format!("Voice response exceeds {limit} bytes"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))
}

#[tauri::command]
pub fn voice_api_key_status(app: tauri::AppHandle) -> Result<bool, String> {
    Ok(read_api_key(&app)?.is_some())
}

#[tauri::command]
pub fn voice_api_key_set(app: tauri::AppHandle, api_key: String) -> Result<(), String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return credential_store::mcp_secret_delete(app, VOICE_VAULT_KEY.to_string());
    }
    credential_store::mcp_secret_merge(
        app,
        VOICE_VAULT_KEY.to_string(),
        json!({ VOICE_API_KEY_FIELD: trimmed }),
    )
}

#[tauri::command]
pub fn voice_api_key_delete(app: tauri::AppHandle) -> Result<(), String> {
    credential_store::mcp_secret_delete(app, VOICE_VAULT_KEY.to_string())
}

#[tauri::command]
pub async fn voice_api_synthesize(
    app: tauri::AppHandle,
    base_url: String,
    model: String,
    voice: String,
    input: String,
    speed: Option<f32>,
) -> Result<VoiceSynthesisResponse, String> {
    let base = validate_base_url(&base_url)?;
    let model = model.trim();
    let voice = voice.trim();
    if model.is_empty() || voice.is_empty() {
        return Err("Configure both a TTS model and voice name under Settings → Voice.".to_string());
    }
    if input.trim().is_empty() {
        return Err("No text provided for speech synthesis.".to_string());
    }
    if input.len() > 8_000 {
        return Err("Speech input exceeds the 8,000 character limit.".to_string());
    }
    let api_key = read_api_key(&app)?;
    let endpoint = format!("{base}/audio/speech");
    let client = http_client()?;
    let mut request = client.post(&endpoint).json(&json!({
        "model": model,
        "voice": voice,
        "input": input,
        "response_format": "mp3",
        "speed": speed.unwrap_or(1.0).clamp(0.25, 4.0),
    }));
    if let Some(key) = api_key {
        request = request.bearer_auth(key);
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("Voice TTS request failed: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        let bytes = limited_body(response, 8192).await.unwrap_or_default();
        let body = String::from_utf8_lossy(&bytes);
        let snippet: String = body.chars().take(300).collect();
        return Err(format!("Voice TTS API returned HTTP {status}: {snippet}"));
    }
    let mime_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("audio/mpeg").trim().to_string())
        .unwrap_or_else(|| "audio/mpeg".to_string());
    let bytes = limited_body(response, MAX_AUDIO_OUTPUT_BYTES).await?;
    if bytes.is_empty() {
        return Err("Voice TTS API returned empty audio.".to_string());
    }
    Ok(VoiceSynthesisResponse {
        audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        mime_type,
    })
}

fn push_text_field(body: &mut Vec<u8>, boundary: &str, name: &str, value: &str) -> Result<(), String> {
    if value.len() > 512 || value.chars().any(|ch| ch.is_control() || ch == '"') {
        return Err(format!("Invalid voice {name} field"));
    }
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes(),
    );
    body.extend_from_slice(value.as_bytes());
    body.extend_from_slice(b"\r\n");
    Ok(())
}

#[tauri::command]
pub async fn voice_api_transcribe(
    app: tauri::AppHandle,
    base_url: String,
    model: String,
    audio_base64: String,
    mime_type: String,
    filename: String,
    language: Option<String>,
) -> Result<VoiceTranscriptionResponse, String> {
    let base = validate_base_url(&base_url)?;
    let model = model.trim();
    if model.is_empty() {
        return Err("Configure an STT model under Settings → Voice.".to_string());
    }
    if audio_base64.len() > MAX_AUDIO_INPUT_BYTES.div_ceil(3) * 4 { return Err("Audio payload too large".into()); }
    let audio = base64::engine::general_purpose::STANDARD
        .decode(audio_base64.trim())
        .map_err(|_| "Recorded audio payload was invalid.".to_string())?;
    if audio.is_empty() {
        return Err("Recorded audio was empty.".to_string());
    }
    if audio.len() > MAX_AUDIO_INPUT_BYTES {
        return Err("Recorded audio exceeds the 25 MiB limit.".to_string());
    }

    let safe_filename: String = filename
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect();
    let safe_filename = if safe_filename.is_empty() {
        "audio.webm".to_string()
    } else {
        safe_filename
    };
    let safe_mime: String = mime_type
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '+' | '.'))
        .collect();
    let safe_mime = if safe_mime.is_empty() {
        "audio/webm".to_string()
    } else {
        safe_mime
    };

    let boundary = format!("----OrbitoVoice{}", Uuid::new_v4().simple());
    let mut body = Vec::with_capacity(audio.len() + 512);
    push_text_field(&mut body, &boundary, "model", model)?;
    if let Some(lang) = language.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        push_text_field(&mut body, &boundary, "language", lang)?;
    }
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"file\"; filename=\"{safe_filename}\"\r\nContent-Type: {safe_mime}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(&audio);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let api_key = read_api_key(&app)?;
    let endpoint = format!("{base}/audio/transcriptions");
    let client = http_client()?;
    let mut request = client
        .post(&endpoint)
        .header(
            reqwest::header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body);
    if let Some(key) = api_key {
        request = request.bearer_auth(key);
    }

    let response = request
        .send()
        .await
        .map_err(|e| format!("Voice STT request failed: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        let bytes = limited_body(response, 8192).await.unwrap_or_default();
        let err_body = String::from_utf8_lossy(&bytes);
        let snippet: String = err_body.chars().take(300).collect();
        return Err(format!("Voice STT API returned HTTP {status}: {snippet}"));
    }
    let payload: Value = serde_json::from_slice(&limited_body(response, 1024 * 1024).await?)
        .map_err(|e| format!("Invalid Voice STT response JSON: {e}"))?;
    let text = payload
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string();
    Ok(VoiceTranscriptionResponse { text })
}

#[test]
fn multipart_rejects_invalid_fields_before_appending() {
    let mut body = Vec::new();
    for invalid in ["en\rUS", "en\nUS", "en\"US"] {
        assert!(push_text_field(&mut body, "boundary", "language", invalid).is_err());
        assert!(body.is_empty());
    }
    push_text_field(&mut body, "boundary", "model", "example/stt-v1").unwrap();
    assert!(body.ends_with(b"example/stt-v1\r\n"));
}
