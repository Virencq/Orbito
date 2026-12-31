//! Read only known Claude Desktop data. Never traverse Chromium or credential stores.
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
};

fn home() -> Option<PathBuf> {
    env::var_os("USERPROFILE")
        .or_else(|| env::var_os("HOME"))
        .map(PathBuf::from)
}

fn roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(local) = env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        roots.push(local.join("Claude-3p"));
        for mode in ["Local", "Roaming"] {
            roots.push(
                local
                    .join("Packages/Claude_pzs8sxrjxfjjc/LocalCache")
                    .join(mode)
                    .join("Claude-3p"),
            );
        }
    }
    if let Some(p) = env::var_os("APPDATA") {
        roots.push(PathBuf::from(p).join("Claude-3p"));
    }
    if !cfg!(windows) {
        if let Some(p) = home() {
            roots.push(p.join(if cfg!(target_os = "macos") {
                "Library/Application Support/Claude-3p"
            } else {
                ".config/Claude-3p"
            }));
        }
    }
    roots.retain(|p| p.is_dir() && safe(p));
    roots
}

fn safe(path: &Path) -> bool {
    path.ancestors()
        .filter(|p| !p.as_os_str().is_empty())
        .all(|p| {
            let Ok(m) = fs::symlink_metadata(p) else {
                return false;
            };
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if m.file_attributes() & 0x400 != 0 {
                    return false;
                }
            }
            !m.is_symlink()
        })
}

fn children(dir: &Path) -> Vec<PathBuf> {
    if !safe(dir) {
        return vec![];
    }
    let mut paths: Vec<_> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| safe(p))
        .collect();
    paths.sort();
    paths
}

fn name(p: &Path) -> &str {
    p.file_name().and_then(|s| s.to_str()).unwrap_or("")
}

fn read(p: &Path) -> Option<String> {
    if !safe(p) || !p.is_file() {
        return None;
    }
    let mut s = String::new();
    fs::File::open(p)
        .ok()?
        .take(8_388_609)
        .read_to_string(&mut s)
        .ok()?;
    (s.len() <= 8_388_608).then_some(s)
}

fn field<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|k| v[*k].as_str().filter(|s| !s.trim().is_empty()))
}

fn message(row: &Value) -> Option<Value> {
    let m = if row["message"].is_object() {
        &row["message"]
    } else {
        row
    };
    let role = field(m, &["role", "sender"])
        .or_else(|| field(row, &["role", "sender", "type"]))?;
    if !matches!(role, "human" | "user" | "assistant")
        || row["isMeta"] == true
        || row["isSidechain"] == true
    {
        return None;
    }
    let text = match &m["content"] {
        Value::Array(parts) => parts
            .iter()
            .filter(|v| v["type"] == "text" || v["type"].is_null())
            .filter_map(|v| v.as_str().or_else(|| v["text"].as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => field(m, &["text", "content"])?.to_owned(),
    };
    if text.trim().is_empty() {
        return None;
    }
    Some(
        json!({"role":role,"text":text,"uuid":field(row,&["uuid","id"]),
        "created_at": (["timestamp","_audit_timestamp","created_at","createdAt"].iter().find_map(|k|row.get(*k)))}),
    )
}

#[derive(Default)]
struct Scan {
    chats: Vec<Value>,
    projects: Vec<Value>,
    notes: Vec<Value>,
    connectors: Vec<Value>,
    skipped: usize,
    bytes: usize,
}

impl Scan {
    fn log(&mut self, path: &Path) -> Vec<Value> {
        let mut out = vec![];
        if !safe(path) {
            return out;
        }
        let Ok(file) = fs::File::open(path) else {
            self.skipped += 1;
            return out;
        };
        let mut reader = BufReader::new(file);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.by_ref().take(16_777_216).read_until(b'\n', &mut buf) {
                Ok(0) => break,
                Ok(16_777_216) | Err(_) => {
                    self.skipped += 1;
                    break;
                }
                Ok(_) => {}
            }
            match serde_json::from_slice(&buf) {
                Ok(row) => {
                    if let Some(m) = message(&row) {
                        self.bytes += m["text"].as_str().unwrap_or("").len();
                        if self.bytes > 64 * 1024 * 1024 {
                            self.skipped += 1;
                            break;
                        }
                        out.push(m);
                    }
                }
                Err(_) => self.skipped += 1,
            }
        }
        out
    }

    fn session(&mut self, p: &Path, v: &Value) {
        let id = name(p).trim_end_matches(".json");
        let Some(parent) = p.parent() else { return; };
        let full = parent.join(id);
        let short = id
            .strip_prefix("local_")
            .and_then(|s| s.get(..8))
            .filter(|s| s.bytes().all(|b| b.is_ascii_hexdigit()));
        let dir = if full.is_dir() {
            full
        } else {
            short.map(|s| parent.join(s)).unwrap_or(full)
        };
        let mut messages = self.log(&dir.join("audit.jsonl"));
        if messages.is_empty() {
            if let Some(cli) = v["cliSessionId"].as_str() {
                for folder in children(&dir.join(".claude/projects")) {
                    for file in children(&folder) {
                        if name(&file) == format!("{cli}.jsonl") {
                            messages = self.log(&file);
                        }
                    }
                }
            }
        }
        if messages.is_empty() {
            messages = v["chat_messages"]
                .as_array()
                .or_else(|| v["messages"].as_array())
                .into_iter()
                .flatten()
                .filter_map(message)
                .collect();
        }
        // Some Cowork audit logs begin with the assistant's first reply.
        // Recover only an explicit original prompt from the session metadata,
        // never a title, generated summary, or internal tool instruction.
        let initial_prompt = if messages.first().is_some_and(|m| m["role"] == "assistant") {
            v["chat_messages"].as_array()
                .or_else(|| v["messages"].as_array())
                .and_then(|rows| rows.iter().find_map(message))
                .filter(|m| m["role"] == "user" || m["role"] == "human")
                .and_then(|m| m["text"].as_str().map(str::to_owned))
                .or_else(|| field(v, &["initialPrompt", "initialUserPrompt", "initialUserMessage", "userPrompt", "prompt"]).map(str::to_owned))
        } else {
            None
        };
        let project = field(
            v,
            &[
                "projectId",
                "spaceId",
                "projectUuid",
                "project_id",
                "space_id",
            ],
        )
        .or_else(|| field(&v["project"], &["id", "uuid"]));
        let path = v["userSelectedFolders"]
            .as_array()
            .and_then(|a| a.first())
            .and_then(|s| s.as_str().or_else(|| s["path"].as_str()));
        let project = project.or(path);
        if let Some(key) = project {
            self.projects.push(json!({"id":key,"name":field(v,&["projectName","spaceName"]).or_else(||v["project"]["name"].as_str()).or_else(||path.map(|s|name(Path::new(s)))),"path":path,"instructions":field(v,&["projectInstructions","instructions"]).or_else(||v["project"]["instructions"].as_str())}));
        }
        if messages.is_empty() {
            self.skipped += 1;
            return;
        }
        self.chats.push(
            json!({"id":id,"title":field(v,&["title","name"]).unwrap_or(id),"projectId":project,
            "created_at":v["createdAt"],"messages":messages,"initial_prompt":initial_prompt}),
        );
    }

    fn walk(&mut self, dir: &Path, depth: usize, space: Option<&str>, memory: bool) {
        if depth > 9 || self.bytes > 64 * 1024 * 1024 {
            return;
        }
        for p in children(dir) {
            if self.bytes > 64 * 1024 * 1024 {
                break;
            }
            let n = name(&p);
            if p.is_dir() {
                if n.starts_with("local_")
                    || n.starts_with('.')
                    || matches!(
                        n,
                        "uploads" | "outputs" | "plugins" | "skills" | "node_modules"
                    )
                    || p.join("audit.jsonl").exists()
                {
                    continue;
                }
                let key = if name(dir) == "spaces" {
                    Some(n)
                } else {
                    space
                };
                self.walk(&p, depth + 1, key, memory || n == "memory");
            } else if memory && n.ends_with(".md") {
                if let Some(text) = read(&p) {
                    self.bytes += text.len();
                    self.notes
                        .push(json!({"path":p,"name":n,"content":text,"projectId":space}));
                } else {
                    self.skipped += 1;
                }
            } else if n.ends_with(".json")
                && (n.starts_with("local_")
                    || name(dir) == "spaces"
                    || space.is_some()
                    || matches!(n, "projects.json" | "spaces.json"))
            {
                let Some(v) = read(&p).and_then(|s| serde_json::from_str::<Value>(&s).ok()) else {
                    self.skipped += 1;
                    continue;
                };
                if n.starts_with("local_") {
                    self.session(&p, &v);
                    continue;
                }
                let records = v
                    .as_array()
                    .or_else(|| v["projects"].as_array())
                    .or_else(|| v["spaces"].as_array());
                for item in records
                    .map(|a| a.as_slice())
                    .unwrap_or(std::slice::from_ref(&v))
                {
                    let Some(id) = field(item, &["id", "uuid", "projectId", "spaceId"])
                        .or(space)
                        .or_else(|| (name(dir) == "spaces").then(|| n.trim_end_matches(".json")))
                    else {
                        continue;
                    };
                    self.projects.push(json!({"id":id,"name":field(item,&["name","title","projectName"]),"instructions":field(item,&["instructions","customInstructions","projectInstructions"]),"path":field(item,&["path","folderPath"])}));
                }
            }
        }
    }
}

// Standard Claude Desktop MCP config is separate from Claude-3p history.
// Never send launch arguments or credentials across IPC just to list servers.
fn desktop_mcp_configs() -> Result<Vec<Value>, String> {
    let mut dirs = roots();
    if let Some(appdata) = env::var_os("APPDATA") {
        dirs.insert(0, PathBuf::from(appdata).join("Claude"));
    } else if let Some(home) = home() {
        dirs.insert(0, home.join(if cfg!(target_os = "macos") {
            "Library/Application Support/Claude"
        } else { ".config/Claude" }));
    }
    let mut configs = Vec::new();
    for dir in dirs {
        let path = dir.join("claude_desktop_config.json");
        if !path.exists() { continue; }
        let raw = read(&path).ok_or("Cannot safely read Claude Desktop MCP config")?;
        let config: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("Invalid Claude Desktop MCP config: {e}"))?;
        configs.push(config);
    }
    Ok(configs)
}

#[tauri::command]
pub fn list_claude_mcp_servers() -> Result<Value, String> {
    let mut names = std::collections::BTreeSet::new();
    for cfg in desktop_mcp_configs()? {
        if let Some(servers) = cfg["mcpServers"].as_object() {
            names.extend(servers.keys().cloned());
        }
    }
    Ok(json!(names))
}

pub(crate) fn read_desktop_mcp_server(name: &str) -> Result<Value, String> {
    let mut entry = None;
    for cfg in desktop_mcp_configs()? {
        if let Some(server) = cfg["mcpServers"].get(name) {
            if entry.as_ref().is_some_and(|existing| existing != server) {
                return Err(format!("Conflicting Claude Desktop definitions for '{name}'"));
            }
            entry = Some(server.clone());
        }
    }
    entry.ok_or_else(|| format!("Claude Desktop MCP server '{name}' not found"))
}

fn skill_dirs(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut dirs: Vec<_> = roots.iter().map(|p| p.join("skills")).collect();
    if !roots.is_empty() {
        if let Some(p) = home() {
            dirs.push(p.join(".claude/skills"));
        }
    }
    dirs
}

fn scan(roots: Vec<PathBuf>) -> Result<Value, String> {
    let mut s = Scan::default();
    for root in &roots {
        s.walk(&root.join("local-agent-mode-sessions"), 0, None, false);
        if let Some(config) = read(&root.join("claude_desktop_config.json")) {
            if let Ok(v) = serde_json::from_str::<Value>(&config) {
                if let Some(servers) = v["mcpServers"].as_object() {
                    for (key, c) in servers {
                        // Command arguments, URL paths, headers and env may contain credentials.
                        let kind = if c["url"].is_string() {
                            if c["type"] == "sse" {
                                "sse"
                            } else {
                                "http"
                            }
                        } else {
                            "stdio"
                        };
                        s.connectors
                            .push(json!({"name":key,"type":kind,"disabled":true}));
                    }
                }
            } else {
                s.skipped += 1;
            }
        }
    }
    let skills: Vec<_> = skill_dirs(&roots)
        .iter()
        .flat_map(|d| children(d))
        .filter(|p| safe(&p.join("SKILL.md")) && p.join("SKILL.md").is_file())
        .map(|p| name(&p).to_owned())
        .collect();
    let data = json!({"roots":roots,"conversations":s.chats,"projects":s.projects,"notes":s.notes,"skills":skills,"connectors":s.connectors,"skipped":s.skipped});
    if s.bytes > 64 * 1024 * 1024 || data.to_string().len() > 80 * 1024 * 1024 {
        return Err(
            "Claude history exceeds the local scan limit. Import smaller exports instead.".into(),
        );
    }
    Ok(data)
}

#[tauri::command]
pub async fn scan_claude_3p() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| scan(roots()))
        .await
        .map_err(|e| e.to_string())?
}

fn copy_tree(src: &Path, dst: &Path, remaining: &mut u64, depth: usize) -> Result<(), String> {
    if depth > 12 || !safe(src) {
        return Err("Unsafe skill directory".into());
    }
    for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
        let p = entry.map_err(|e| e.to_string())?.path();
        if !safe(&p)
            || name(&p).starts_with('.')
            || matches!(name(&p), "node_modules" | "__pycache__")
        {
            continue;
        }
        let Some(file_name) = p.file_name() else { continue; };
        let target = dst.join(file_name);
        if p.is_dir() {
            fs::create_dir(&target).map_err(|e| e.to_string())?;
            copy_tree(&p, &target, remaining, depth + 1)?;
        } else if p.is_file() {
            let size = p.metadata().map_err(|e| e.to_string())?.len();
            *remaining = remaining.checked_sub(size).ok_or("Skill exceeds 32 MB")?;
            let mut out = fs::File::create_new(target).map_err(|e| e.to_string())?;
            let mut input = fs::File::open(&p).map_err(|e| e.to_string())?.take(size);
            std::io::copy(&mut input, &mut out).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn install(skill: String) -> Result<bool, String> {
    if skill.is_empty()
        || skill.len() > 128
        || !skill
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Unsupported skill name".into());
    }
    let src = skill_dirs(&roots())
        .into_iter()
        .map(|p| p.join(&skill))
        .find(|p| safe(&p.join("SKILL.md")) && p.join("SKILL.md").is_file())
        .ok_or("Skill no longer available")?;
    let base = home()
        .ok_or("Home folder unavailable")?
        .join(".jcode/skills");
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    if !safe(&base) {
        return Err("Linked skill destination".into());
    }
    let dst = base.join(&skill);
    match fs::create_dir(&dst) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Ok(false),
        Err(e) => return Err(e.to_string()),
    }
    if let Err(e) = copy_tree(&src, &dst, &mut (32 * 1024 * 1024), 0) {
        let _ = fs::remove_dir_all(dst);
        return Err(e);
    }
    Ok(true)
}

#[tauri::command]
pub async fn copy_claude_skill(skill: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || install(skill))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scan_short_and_legacy_dirs_without_credentials() {
        let root = env::temp_dir().join(format!("orbito-test-{}", std::process::id()));
        let dir = root.join("local-agent-mode-sessions/account/org");
        let short = dir.join("1234abcd");
        let long = dir.join("local_87654321-abc/.claude/projects/myproject");
        let notes = dir.join("spaces/p1/memory");
        for d in [&short, &long, &notes] {
            fs::create_dir_all(d).unwrap();
        }
        fs::write(
            dir.join("local_1234abcd-abc.json"),
            r#"{"title":"Chat","spaceId":"p1"}"#,
        )
        .unwrap();
        fs::write(
            dir.join("local_87654321-abc.json"),
            r#"{"title":"Task","cliSessionId":"cli"}"#,
        )
        .unwrap();
        fs::write(short.join("audit.jsonl"),r#"{"type":"user","message":{"content":"hello"}}
{"type":"user","message":{"content":[{"type":"tool_result","content":"SECRET"}]}}
{"type":"assistant","message":{"content":[{"type":"thinking","text":"SECRET"},{"type":"text","text":"hi"}]}}
broken"#).unwrap();
        fs::write(
            long.join("cli.jsonl"),
            r#"{"type":"user","message":{"content":"fallback"}}"#,
        )
        .unwrap();
        fs::write(notes.join("CLAUDE.md"), "note").unwrap();
        fs::write(
            root.join("claude_desktop_config.json"),
            r#"{"mcpServers":{"demo":{"env":{"key":"SECRET"},"args":["SECRET"]}}}"#,
        )
        .unwrap();
        let data = scan(vec![root.clone()]).unwrap();
        assert_eq!(
            data["conversations"][0]["messages"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(data["conversations"][0]["messages"][1]["text"], "hi");
        assert_eq!(data["conversations"][1]["messages"][0]["text"], "fallback");
        assert_eq!(data["notes"][0]["projectId"], "p1");
        assert_eq!(data["connectors"][0]["disabled"], true);
        assert_eq!(data["skipped"], 1);
        assert!(!data.to_string().contains("SECRET"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn recovers_explicit_initial_prompt_from_assistant_first_audit() {
        let root = env::temp_dir().join(format!("orbito-first-prompt-{}", std::process::id()));
        let path = root.join("local_agent");
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("audit.jsonl"), r#"{"type":"assistant","message":{"content":"reply"}}"#).unwrap();
        let mut scan = Scan::default();
        scan.session(&root.join("local_agent.json"), &json!({"title":"Not the prompt","initialPrompt":"Original user request"}));
        assert_eq!(scan.chats[0]["initial_prompt"], "Original user request");
        assert_eq!(scan.chats[0]["messages"][0]["text"], "reply");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn skills_preserve_supporting_files_and_never_replace() {
        let root = env::temp_dir().join(format!("orbito-skills-{}", std::process::id()));
        let src = root.join("src");
        let dst = root.join("dst");
        fs::create_dir_all(src.join("references")).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("references/example.md"), "help").unwrap();
        fs::write(src.join("SKILL.md"), "original").unwrap();
        fs::write(src.join(".env"), "SECRET").unwrap();
        copy_tree(&src, &dst, &mut 1024, 0).unwrap();
        assert_eq!(read(&dst.join("references/example.md")).unwrap(), "help");
        assert!(!dst.join(".env").exists());
        fs::write(src.join("SKILL.md"), "new").unwrap();
        assert!(copy_tree(&src, &dst, &mut 1024, 0).is_err());
        assert_eq!(read(&dst.join("SKILL.md")).unwrap(), "original");
        assert!(install("../unsafe".into()).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
