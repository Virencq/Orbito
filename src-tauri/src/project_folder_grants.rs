//! Durable, native-only folder approvals for Orbito's scoped file commands.
//! A renderer-supplied project path never creates an approval.
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};

const MAX_BYTES: u64 = 1024 * 1024;

pub struct ProjectFolderGrants {
    file: Option<PathBuf>,
    roots: Mutex<BTreeSet<PathBuf>>,
}

fn valid_path(path: &Path) -> bool {
    path.is_absolute()
        && !path.components().any(|part| matches!(part, Component::ParentDir | Component::CurDir))
        && path.to_str().is_some_and(|value| !value.chars().any(char::is_control))
}

fn load_roots(file: &Path) -> Result<BTreeSet<PathBuf>, String> {
    let input = match File::open(file) {
        Ok(input) => input,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeSet::new()),
        Err(error) => return Err(error.to_string()),
    };
    let mut bytes = Vec::new();
    input.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_BYTES { return Err("Folder approvals file too large".into()); }
    let roots: BTreeSet<PathBuf> = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if roots.iter().any(|root| !valid_path(root)) { return Err("Invalid saved folder approval".into()); }
    Ok(roots)
}

impl ProjectFolderGrants {
    pub fn load(app: &AppHandle) -> Self {
        let file = app.path().app_config_dir().ok().map(|dir| dir.join("project-folder-approvals.json"));
        Self::from_file(file)
    }

    fn from_file(file: Option<PathBuf>) -> Self {
        let roots = file.as_deref().map(load_roots).transpose().unwrap_or_else(|error| {
            // Malformed or unreadable data must never authorize access.
            eprintln!("[folder-approvals] Could not load saved approvals: {error}");
            None
        }).unwrap_or_default();
        Self { file, roots: Mutex::new(roots) }
    }

    /// Only use with an already canonicalized target (or a canonical parent +
    /// a single instruction filename for new files). No string-prefix grants.
    pub fn allows(&self, target: &Path) -> bool {
        valid_path(target) && self.roots.lock().is_ok_and(|roots| roots.iter().any(|root| target.starts_with(root)))
    }

    /// Called exclusively after the native folder confirmation succeeds.
    pub fn remember(&self, root: &Path) -> Result<(), String> {
        if !valid_path(root) || !root.is_dir() || root.canonicalize().ok().as_deref() != Some(root) {
            return Err("Cannot remember a non-canonical project folder".into());
        }
        self.change(|roots| { roots.insert(root.to_path_buf()); })
    }

    fn change(&self, update: impl FnOnce(&mut BTreeSet<PathBuf>)) -> Result<(), String> {
        let mut roots = self.roots.lock().map_err(|error| error.to_string())?;
        let mut next = roots.clone();
        update(&mut next);
        if next == *roots { return Ok(()); }
        let file = self.file.as_deref().ok_or("App configuration folder unavailable")?;
        let parent = file.parent().ok_or("Missing approval file parent")?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let bytes = serde_json::to_vec(&next).map_err(|error| error.to_string())?;
        if bytes.len() as u64 > MAX_BYTES { return Err("Too many saved folder approvals".into()); }
        let temporary = parent.join(format!("project-folder-approvals-{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| -> std::io::Result<()> {
            let mut output = OpenOptions::new().create_new(true).write(true).open(&temporary)?;
            output.write_all(&bytes)?;
            output.sync_all()?;
            drop(output);
            fs::rename(&temporary, file)
        })();
        if let Err(error) = result {
            let _ = fs::remove_file(&temporary);
            return Err(format!("Could not save folder approvals: {error}"));
        }
        *roots = next;
        Ok(())
    }

    fn list(&self) -> Result<Vec<PathBuf>, String> {
        Ok(self.roots.lock().map_err(|error| error.to_string())?.iter().cloned().collect())
    }

    fn forget(&self, root: &Path) -> Result<(), String> {
        self.change(|roots| { roots.remove(root); })
    }
}

#[tauri::command]
pub fn list_project_folder_grants(state: tauri::State<'_, ProjectFolderGrants>) -> Result<Vec<PathBuf>, String> {
    state.list()
}

#[tauri::command]
pub fn forget_project_folder_grant(state: tauri::State<'_, ProjectFolderGrants>, path: PathBuf) -> Result<(), String> {
    // The renderer can revoke an exact grant, but cannot create one.
    state.forget(&path)
}

#[cfg(test)]
mod project_folder_grants_tests {
    use super::*;

    #[test]
    fn remembers_only_an_explicit_folder_across_restart_and_revokes_durably() {
        let temp = std::env::temp_dir().join(format!("orbito-grants-{}", uuid::Uuid::new_v4()));
        let project = temp.join("project");
        let sibling = temp.join("project-other");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&sibling).unwrap();
        let project = project.canonicalize().unwrap();
        let sibling = sibling.canonicalize().unwrap();
        let file = temp.join("config").join("grants.json");
        let state = ProjectFolderGrants::from_file(Some(file.clone()));
        assert!(!state.allows(&project));
        state.remember(&project).unwrap();
        let reopened = ProjectFolderGrants::from_file(Some(file.clone()));
        assert!(reopened.allows(&project));
        assert!(reopened.allows(&project.join("JCODE.md")));
        assert!(!reopened.allows(&sibling));
        assert!(!reopened.allows(&project.join("..").join("project-other")));
        reopened.forget(&project).unwrap();
        assert!(!reopened.allows(&project));
        assert!(!ProjectFolderGrants::from_file(Some(file)).allows(&project));
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn corrupt_or_relative_grants_fail_closed() {
        let temp = std::env::temp_dir().join(format!("orbito-grants-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&temp).unwrap();
        let file = temp.join("grants.json");
        fs::write(&file, br#"["relative"]"#).unwrap();
        assert!(ProjectFolderGrants::from_file(Some(file.clone())).list().unwrap().is_empty());
        fs::write(&file, b"invalid json").unwrap();
        assert!(ProjectFolderGrants::from_file(Some(file)).list().unwrap().is_empty());
        fs::remove_dir_all(temp).unwrap();
    }
}
