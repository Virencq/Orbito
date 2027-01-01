use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;

#[derive(Serialize)]
pub struct SkillFileEntry {
    pub name: String,
    pub description: String,
    pub content: String,
    pub body: String,
    pub path: String,
    pub emoji: String,
    pub version: String,
}

#[derive(Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: Option<u64>,
}

#[derive(Serialize)]
pub struct RemoteSkillEntry {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub description: String,
    pub source: String,
    pub owner: Option<String>,
    pub downloads: Option<u64>,
    pub install_mode: String,
}

// Windows canonical paths often have a verbatim prefix, while dialog grants
// may be represented as ordinary drive/UNC paths. Only try an alias if it
// resolves back to the *same* canonical target (never strip arbitrary prefixes).
#[cfg(windows)]
fn ordinary_windows_alias(target: &std::path::Path) -> Option<std::path::PathBuf> {
    let text = target.to_str()?;
    let alias = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        std::path::PathBuf::from(format!(r"\\{unc}"))
    } else {
        let drive = text.strip_prefix(r"\\?\")?;
        let bytes = drive.as_bytes();
        if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' || bytes[2] != b'\\' {
            return None;
        }
        std::path::PathBuf::from(drive)
    };
    (alias.canonicalize().ok().as_deref() == Some(target)).then_some(alias)
}

pub(crate) fn scope_allows(app: &tauri::AppHandle, target: &std::path::Path) -> bool {
    use tauri_plugin_fs::FsExt;
    use tauri::Manager;
    let scope = app.fs_scope();
    if scope.is_forbidden(target) { return false; }
    if scope.is_allowed(target) { return true; }
    #[cfg(windows)]
    if let Some(alias) = ordinary_windows_alias(target) {
        if scope.is_forbidden(&alias) { return false; }
        if scope.is_allowed(&alias) { return true; }
    }
    app.try_state::<crate::project_folder_grants::ProjectFolderGrants>()
        .is_some_and(|grants| grants.allows(target))
}

// Dialog selections are granted by the native fs plugin. A previously
// remembered canonical folder is valid across restarts. New folder grants
// require a native decision, never a WebView-supplied root.
pub(crate) fn scoped_path(app: &tauri::AppHandle, path: &str, write: bool) -> Result<std::path::PathBuf, String> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    use tauri_plugin_fs::FsExt;
    use tauri::Manager;
    static PROMPT: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let requested = std::path::Path::new(path);
    if !requested.is_absolute() || path.chars().any(char::is_control) {
        return Err("An absolute local path is required".into());
    }
    let target = if write {
        let name = requested.file_name().ok_or("Missing filename")?;
        let parent = requested.parent().ok_or("Missing parent")?.canonicalize().map_err(|e| e.to_string())?;
        parent.join(name)
    } else {
        requested.canonicalize().map_err(|e| e.to_string())?
    };
    let scope = app.fs_scope();
    if scope.is_forbidden(&target) { return Err("File access explicitly denied".into()); }
    // A file picked for reading must not implicitly grant write permission.
    let permitted = || scope_allows(app, &target)
        && (!write || target.parent().is_some_and(|parent| scope_allows(app, parent)));
    if permitted() { return Ok(target); }
    let _lock = PROMPT.lock().map_err(|e| e.to_string())?;
    if permitted() { return Ok(target); }
    let directory = !write && target.is_dir();
    let action = if directory { "read this folder and its contents and edit project instruction files in it" }
        else if write { "write this instruction file once" } else { "read this file" };
    #[cfg(windows)]
    let dialog_path = ordinary_windows_alias(&target).unwrap_or_else(|| target.clone());
    #[cfg(not(windows))]
    let dialog_path = target.clone();
    let note = if directory { "\nThis folder approval is remembered across restarts. You can forget it in Settings > Instructions." } else { "" };
    if !app.dialog().message(format!("Allow Orbito to {action}?\n{}{note}", dialog_path.display()))
        .title("Project file access").buttons(MessageDialogButtons::OkCancel).blocking_show() {
        return Err("File access declined".into());
    }
    if write { return Ok(target); }
    if directory {
        // Only native confirmation reaches this branch. Do not also grant a
        // non-revocable session scope; forgetting the saved approval must work.
        app.state::<crate::project_folder_grants::ProjectFolderGrants>().remember(&target)?;
    } else {
        scope.allow_file(&target).map_err(|e| e.to_string())?;
    }
    if !scope_allows(app, &target) { return Err("File outside allowed scope".into()); }
    Ok(target)
}

/// List directory contents, directories first, then alphabetically
#[tauri::command]
pub async fn list_directory(app: tauri::AppHandle, path: String) -> Result<Vec<FileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = scoped_path(&app, &path, false)?;
        list_entries(&root, &path)
    }).await.map_err(|e| e.to_string())?
}

fn list_entries(root: &std::path::Path, display: &str) -> Result<Vec<FileEntry>, String> {
    let entries = std::fs::read_dir(root).map_err(|e| format!("Failed to read directory: {e}"))?;

    let mut files: Vec<FileEntry> = Vec::new();

    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed to read entry: {e}"))?;
        let metadata = entry.metadata().map_err(|e| format!("Failed to read metadata: {e}"))?;

        let file_name = entry.file_name().to_string_lossy().to_string();

        // Skip hidden files/directories (starting with .)
        if file_name.starts_with('.') {
            continue;
        }

        files.push(FileEntry {
            name: file_name,
            path: std::path::Path::new(display).join(entry.file_name()).to_string_lossy().to_string(),
            is_dir: metadata.is_dir(),
            size: if metadata.is_file() {
                Some(metadata.len())
            } else {
                None
            },
        });
    }

    // Sort: directories first, then alphabetically (case-insensitive)
    files.sort_by(|a, b| {
        if a.is_dir != b.is_dir {
            b.is_dir.cmp(&a.is_dir)
        } else {
            a.name.to_lowercase().cmp(&b.name.to_lowercase())
        }
    });

    Ok(files)
}

const MAX_TEXT_BYTES: usize = 5 * 1024 * 1024;

fn read_text_bounded(path: &std::path::Path) -> Result<String, String> {
    if !path.is_file() { return Err("Expected regular file".into()); }
    let file = std::fs::File::open(path).map_err(|e| format!("Failed to read file: {e}"))?;
    let mut bytes = Vec::with_capacity(MAX_TEXT_BYTES.min(64 * 1024));
    file.take((MAX_TEXT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Failed to read file: {e}"))?;
    if bytes.len() > MAX_TEXT_BYTES {
        return Err("Text file exceeds the 5 MiB read limit".to_string());
    }
    String::from_utf8(bytes).map_err(|e| format!("File is not valid UTF-8 text: {e}"))
}

/// Read a text file and return its contents, capped at 5 MiB.
#[tauri::command]
pub async fn read_text_file(app: tauri::AppHandle, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = scoped_path(&app, &path, false)?;
        read_text_bounded(&path)
    }).await.map_err(|e| format!("File read interrupted: {e}"))?
}

#[derive(Serialize)]
pub struct ProjectInstructionFile {
    name: String,
    path: String,
    content: String,
}

/// Only the fixed project instruction names are eligible; a link escaping the
/// canonical root is never treated as an instruction from this project.
fn project_instruction_paths(root: &std::path::Path) -> Vec<(&'static str, std::path::PathBuf)> {
    let mut seen = std::collections::HashSet::new();
    ["AGENTS.md", "CLAUDE.md", "JCODE.md", "jcode.md"].into_iter()
        .filter_map(|name| {
            let path = root.join(name).canonicalize().ok()?;
            if !path.starts_with(root) || !path.is_file() || !seen.insert(path.clone()) {
                return None;
            }
            Some((name, path))
        }).collect()
}

/// Authorize the project once, then read its optional instruction files in a
/// single IPC call. New or forgotten folders require explicit native approval;
/// a supplied path alone never grants access. No per-file permission prompts.
#[tauri::command]
pub async fn read_project_instruction_files(app: tauri::AppHandle, directory: String) -> Result<Vec<ProjectInstructionFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let requested = std::path::Path::new(&directory);
        if !requested.is_absolute() || directory.chars().any(char::is_control) {
            return Err("An absolute local path is required".into());
        }
        let root = requested.canonicalize().map_err(|e| e.to_string())?;
        if !root.is_dir() { return Err("Expected project directory".into()); }
        let candidates = project_instruction_paths(&root);
        if candidates.is_empty() { return Ok(vec![]); }
        // Existing file-only grants stay valid without expanding their scope.
        if candidates.iter().any(|(_, path)| !scope_allows(&app, path)) {
            scoped_path(&app, &directory, false)?;
        }
        Ok(candidates.into_iter().filter_map(|(name, path)| {
            // Keep the actual child scope check, including explicit denials.
            if !scope_allows(&app, &path) { return None; }
            let content = read_text_bounded(&path).ok()?;
            let content = content.trim();
            if content.is_empty() { return None; }
            Some(ProjectInstructionFile {
                name: name.to_string(),
                path: requested.join(name).to_string_lossy().into_owned(),
                content: content.to_string(),
            })
        }).collect())
    }).await.map_err(|e| e.to_string())?
}

/// Write a UTF-8 text file. Used for project instruction files edited in Orbito.
#[tauri::command]
pub async fn write_text_file(app: tauri::AppHandle, path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_instruction(&app, path, content)).await.map_err(|e| e.to_string())?
}

fn write_instruction(app: &tauri::AppHandle, path: String, content: String) -> Result<(), String> {
    if content.len() > 1_000_000 {
        return Err("Text files must be 1 MB or smaller".to_string());
    }
    let file_path = std::path::Path::new(&path);
    let file_name = file_path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
    if !matches!(file_name.to_ascii_lowercase().as_str(), "agents.md" | "claude.md" | "jcode.md") {
        return Err("Only AGENTS.md, CLAUDE.md, or JCODE.md instruction files may be written by this command".to_string());
    }
    let file_path = &scoped_path(app, &path, true)?;
    let Some(parent) = file_path.parent() else {
        return Err("Parent directory does not exist".to_string());
    };
    let parent_meta = std::fs::symlink_metadata(parent)
        .map_err(|_| "Parent directory does not exist".to_string())?;
    if parent_meta.file_type().is_symlink() || !parent_meta.is_dir() {
        return Err("Parent directory must be a real directory".to_string());
    }
    if let Ok(existing_meta) = std::fs::symlink_metadata(file_path) {
        if existing_meta.file_type().is_symlink() || !existing_meta.is_file() {
            return Err("Refusing to overwrite a symlink or non-regular file".to_string());
        }
    }
    let tmp = parent.join(format!(".orbito-write-{}", uuid::Uuid::new_v4()));
    let mut out = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| format!("Failed to prepare file write: {e}"))?;
    let write_res = (|| -> std::io::Result<()> {
        use std::io::Write;
        out.write_all(content.as_bytes())?;
        out.sync_all()?;
        drop(out);
        std::fs::rename(&tmp, file_path)
    })();
    if write_res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    write_res.map_err(|e| format!("Failed to write file: {e}"))
}

/// Read a binary file as base64, capped at a 25 MiB encoded response.
#[tauri::command]
pub async fn read_file_base64(app: tauri::AppHandle, path: String) -> Result<String, String> {
    const MAX_BASE64_OUTPUT_BYTES: usize = 25 * 1024 * 1024;
    const MAX_INPUT_BYTES: usize = MAX_BASE64_OUTPUT_BYTES * 3 / 4;

    tauri::async_runtime::spawn_blocking(move || {
        let path = scoped_path(&app, &path, false)?;
        if !path.is_file() { return Err("Expected regular file".into()); }
        let file = std::fs::File::open(&path).map_err(|e| format!("Failed to read file: {e}"))?;
        let mut bytes = Vec::with_capacity(MAX_INPUT_BYTES.min(64 * 1024));
        file.take((MAX_INPUT_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("Failed to read file: {e}"))?;
        if bytes.len() > MAX_INPUT_BYTES {
            return Err("File exceeds the 25 MiB base64 response limit".to_string());
        }
        let encoded = BASE64_STANDARD.encode(bytes);
        if encoded.len() > MAX_BASE64_OUTPUT_BYTES {
            return Err("File exceeds the 25 MiB base64 response limit".to_string());
        }
        Ok(encoded)
    })
    .await
    .map_err(|e| format!("File read interrupted: {e}"))?
}

pub(crate) fn parse_frontmatter(content: &str) -> (HashMap<String, String>, String) {
    let mut meta = HashMap::new();
    let trimmed = content.trim_start();
    if !trimmed.starts_with("---") {
        return (meta, content.to_string());
    }
    let after_first = &trimmed[3..];
    if let Some(end_pos) = after_first.find("\n---") {
        let front = after_first[..end_pos].trim();
        let body = after_first[end_pos + 4..].trim().to_string();
        for line in front.lines() {
            if let Some(colon_pos) = line.find(':') {
                let key = line[..colon_pos].trim().to_lowercase();
                let value = line[colon_pos + 1..].trim().to_string();
                meta.insert(key, value);
            }
        }
        return (meta, body);
    }
    (meta, content.to_string())
}

fn walk_skill_files(dir: &std::path::Path, entries: &mut Vec<SkillFileEntry>, visited: &mut std::collections::HashSet<std::path::PathBuf>, depth: usize) {
    const MAX_DEPTH: usize = 32;
    const MAX_FILE_SIZE: u64 = 1_048_576;

    if depth > MAX_DEPTH {
        return;
    }

    if let Ok(canon) = dir.canonicalize() {
        if !visited.insert(canon) {
            return;
        }
    }

    let dir_entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };

    for entry in dir_entries {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };

        let file_name = entry.file_name();
        let name_str = file_name.to_string_lossy();

        if name_str.starts_with('.') {
            continue;
        }

        let path = entry.path();

        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };

        // Skip common large directories
        if metadata.is_dir() {
            let lower = name_str.to_lowercase();
            if lower == "node_modules" || lower == ".git" || lower == "target" || lower == ".kilo" || lower == "__pycache__" || lower == ".next" || lower == "dist" || lower == ".cache" {
                continue;
            }
        }

        if metadata.is_dir() {
            walk_skill_files(&path, entries, visited, depth + 1);
        } else if metadata.is_file() && metadata.len() <= MAX_FILE_SIZE && name_str.to_lowercase() == "skill.md" {
            if let Ok(content) = std::fs::read_to_string(&path) {
                let (meta, body) = parse_frontmatter(&content);
                let name = meta.get("name").cloned()
                    .unwrap_or_else(|| path.file_stem().unwrap_or_default().to_string_lossy().to_string());
                let description = meta.get("description").cloned().unwrap_or_default();
                let emoji = meta.get("emoji").cloned().unwrap_or_default();
                let version = meta.get("version").cloned().unwrap_or_default();
                entries.push(SkillFileEntry {
                    name,
                    description,
                    content,
                    body,
                    path: path.to_string_lossy().to_string(),
                    emoji,
                    version,
                });
            }
        }
    }
}

/// Scan directories recursively for SKILL.md files and parse them
#[tauri::command]
pub async fn scan_skill_files(app: tauri::AppHandle, paths: Vec<String>) -> Result<Vec<SkillFileEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
            .unwrap_or_default();
        let default_skills = std::path::Path::new(&home).join(".jcode").join("skills");

        let mut results = Vec::new();
        let mut scanned = std::collections::HashSet::new();

        // Always scan the default skills directory
        if default_skills.is_dir() {
            let mut visited = std::collections::HashSet::new();
            walk_skill_files(&default_skills, &mut results, &mut visited, 0);
            scanned.insert(default_skills.canonicalize().unwrap_or(default_skills));
        }

        for path_str in &paths {
            // Expand ~ to home directory
            let resolved = if path_str.starts_with('~') {
                std::path::Path::new(&home).join(&path_str[1..].trim_start_matches(|c| c == '/' || c == '\\'))
            } else {
                std::path::Path::new(path_str).to_path_buf()
            };

            if !resolved.is_dir() {
                continue;
            }
            // Skip if already scanned (e.g. user added the default dir explicitly)
            if let Ok(canon) = resolved.canonicalize() {
                if scanned.contains(&canon) {
                    continue;
                }
                scanned.insert(canon);
            }

            let mut visited = std::collections::HashSet::new();
            let resolved = scoped_path(&app, &resolved.to_string_lossy(), false)?;
            walk_skill_files(&resolved, &mut results, &mut visited, 0);
        }
        Ok(results)
    })
    .await
    .map_err(|e| format!("Scan interrupted: {:?}", e))?
}

const MAX_REMOTE_SKILL_BODY_BYTES: usize = 50 * 1024 * 1024;

async fn read_limited_response(
    mut response: reqwest::Response,
    context: &str,
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_REMOTE_SKILL_BODY_BYTES as u64)
    {
        return Err(format!("{context}: response exceeds the 50 MiB limit"));
    }

    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("{context}: {error}"))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_REMOTE_SKILL_BODY_BYTES {
            return Err(format!("{context}: response exceeds the 50 MiB limit"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn search_remote_skills(source: String, query: Option<String>) -> Result<Vec<RemoteSkillEntry>, String> {
    let source_lower = source.to_lowercase();
    let query = query.unwrap_or_default().trim().to_string();
    let client = reqwest::Client::builder()
        .user_agent("Orbito/0.1.0")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    if source_lower == "clawhub" {
        let url = if query.is_empty() {
            "https://clawhub.ai/api/v1/skills?limit=24&sort=stars&nonSuspiciousOnly=true".to_string()
        } else {
            format!(
                "https://clawhub.ai/api/v1/search?q={}&limit=24&sort=stars&nonSuspiciousOnly=true",
                urlencoding::encode(&query)
            )
        };

        let response = client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("Remote search failed: {e}"))?
            .error_for_status()
            .map_err(|e| format!("Remote search failed: {e}"))?;
        let bytes = read_limited_response(response, "Remote search failed").await?;
        let json = serde_json::from_slice::<serde_json::Value>(&bytes)
            .map_err(|e| format!("Invalid search response: {e}"))?;

        let items = json
            .get("results")
            .and_then(|v| v.as_array())
            .or_else(|| json.get("items").and_then(|v| v.as_array()))
            .cloned()
            .unwrap_or_default();

        let mut results = items
            .into_iter()
            .filter_map(|item| {
                let slug = item.get("slug")?.as_str()?.to_string();
                let display_name = item
                    .get("displayName")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&slug)
                    .to_string();
                let description = item
                    .get("summary")
                    .and_then(|v| v.as_str())
                    .unwrap_or("This remote skill has no summary yet.")
                    .to_string();
                let owner = item
                    .get("ownerHandle")
                    .and_then(|v| v.as_str())
                    .map(|v| v.to_string());
                let downloads = item
                    .get("downloads")
                    .and_then(|v| v.as_u64())
                    .or_else(|| item.get("stats").and_then(|stats| stats.get("downloads")).and_then(|v| v.as_u64()));

                Some(RemoteSkillEntry {
                    id: slug.clone(),
                    slug,
                    name: display_name,
                    description,
                    source: "clawhub".to_string(),
                    owner,
                    downloads,
                    install_mode: "Package".to_string(),
                })
            })
            .collect::<Vec<_>>();

        // Sort by downloads descending (API sort=downloads should handle this,
        // but local sort guarantees consistency regardless of API behavior)
        results.sort_by(|a, b| b.downloads.unwrap_or(0).cmp(&a.downloads.unwrap_or(0)));
        return Ok(results);
    }

    let mut url = "https://api.skillhub.tencent.com/api/skills?page=1&pageSize=24".to_string();
    if !query.is_empty() {
        url.push_str("&keyword=");
        url.push_str(&urlencoding::encode(&query));
    }

    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Remote search failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Remote search failed: {e}"))?;
    let bytes = read_limited_response(response, "Remote search failed").await?;
    let json = serde_json::from_slice::<serde_json::Value>(&bytes)
        .map_err(|e| format!("Invalid search response: {e}"))?;

    if json.get("code").and_then(|v| v.as_i64()) != Some(0) {
        let msg = json
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("SkillHub search returned an error.");
        return Err(msg.to_string());
    }

    let items = json
        .get("data")
        .and_then(|v| v.get("skills"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut results = items
        .into_iter()
        .filter_map(|item| {
            let slug = item.get("slug")?.as_str()?.to_string();
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(&slug)
                .to_string();
            let description = item
                .get("description")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("This remote skill has no summary yet.")
                .to_string();
            let owner = item
                .get("ownerName")
                .and_then(|v| v.as_str())
                .map(|v| v.to_string());
            let downloads = item
                .get("downloads")
                .and_then(|v| v.as_u64())
                .or_else(|| item.get("installs").and_then(|v| v.as_u64()));

            Some(RemoteSkillEntry {
                id: slug.clone(),
                slug,
                name,
                description,
                source: "skillhub".to_string(),
                owner,
                downloads,
                install_mode: "Mirror".to_string(),
            })
        })
        .collect::<Vec<_>>();

    results.sort_by(|a, b| b.downloads.unwrap_or(0).cmp(&a.downloads.unwrap_or(0)));
    Ok(results)
}

#[cfg(test)]
mod project_instruction_scope_tests {
    use super::*;

    #[test]
    fn only_fixed_instruction_names_inside_the_canonical_project_are_read() {
        let directory = std::env::temp_dir().join(format!("orbito-scope-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        let root = directory.canonicalize().unwrap();
        std::fs::write(root.join("JCODE.md"), "instructions").unwrap();
        std::fs::write(root.join("secret.txt"), "not an instruction").unwrap();
        let paths = project_instruction_paths(&root);
        assert_eq!(paths.len(), 1);
        assert_eq!(paths[0].0, "JCODE.md");
        assert_eq!(read_text_bounded(&paths[0].1).unwrap(), "instructions");
        #[cfg(windows)]
        {
            let alias = ordinary_windows_alias(&paths[0].1).expect("canonical drive/UNC alias");
            assert_eq!(alias.canonicalize().unwrap(), paths[0].1);
            assert!(!alias.to_string_lossy().starts_with(r"\\?\"));
        }
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn instruction_symlink_outside_project_is_not_read() {
        let directory = std::env::temp_dir().join(format!("orbito-scope-{}", uuid::Uuid::new_v4()));
        let project = directory.join("project");
        std::fs::create_dir_all(&project).unwrap();
        let outside = directory.join("outside.md");
        std::fs::write(&outside, "outside").unwrap();
        std::os::unix::fs::symlink(outside, project.join("JCODE.md")).unwrap();
        assert!(project_instruction_paths(&project.canonicalize().unwrap()).is_empty());
        std::fs::remove_dir_all(directory).unwrap();
    }
}
