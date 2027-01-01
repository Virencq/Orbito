use std::path::{Component, Path, PathBuf};
pub(crate) fn target(root: &str, file: &str) -> Result<PathBuf, String> {
    let base = Path::new(root);
    if !base.is_absolute() || file.is_empty() || file.contains(':') {
        return Err("Choose a project folder and a relative file".into());
    }
    let mut path = base.canonicalize().map_err(|e| e.to_string())?;
    for part in Path::new(file).components() {
        let Component::Normal(name) = part else {
            return Err("Unsafe file path".into());
        };
        let lower = name.to_string_lossy().to_ascii_lowercase();
        if lower.starts_with('.') || lower.ends_with(".pem") || lower.ends_with(".key") {
            return Err("Hidden files and keys cannot be checkpointed".into());
        }
        path.push(name);
        let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
        if meta.is_symlink() {
            return Err("Linked files are unsupported".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err("Reparse points are unsupported".into());
            }
        }
    }
    let meta = path.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 1_000_000 {
        return Err("Select an existing text file under 1 MB".into());
    }
    Ok(path)
}

pub fn project_text(root: String, file: String) -> Result<String, String> {
    let path = target(&root, &file)?;
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}

pub fn restore_project_text(
    root: String,
    file: String,
    expected: String,
    content: String,
    nonce: u128,
) -> Result<(), String> {
    use std::io::Write;
    let path = target(&root, &file)?;
    if content.len() > 1_000_000
        || std::fs::read_to_string(&path).map_err(|e| e.to_string())? != expected
    {
        return Err("File changed or exceeds size limit. Check it again.".into());
    }
    let tmp = path.with_file_name(format!(".orbito-{}", nonce));
    let mut out = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| e.to_string())?;
    let result = (|| -> std::io::Result<()> {
        out.set_permissions(path.metadata()?.permissions())?;
        out.write_all(content.as_bytes())?;
        out.sync_all()?;
        drop(out);
        if std::fs::read_to_string(&path)? != expected {
            return Err(std::io::Error::other("File changed during restore"));
        }
        std::fs::rename(&tmp, &path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(tmp);
    }
    result.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_restore_and_stale_data() {
        let root = std::env::temp_dir().join(format!("orbito-restore-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let path = root.to_str().unwrap();
        let file = root.join("note.txt");
        std::fs::write(&file, "edited").unwrap();
        assert_eq!(
            project_text(path.into(), "note.txt".into()).unwrap(),
            "edited"
        );
        assert!(target(path, "../note.txt").is_err());
        assert!(target(path, ".env").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&file, root.join("alias")).unwrap();
            assert!(target(path, "alias").is_err());
        }
        assert!(restore_project_text(
            path.into(),
            "note.txt".into(),
            "wrong".into(),
            "old".into(),
            1
        )
        .is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "edited");
        restore_project_text(
            path.into(),
            "note.txt".into(),
            "edited".into(),
            "old".into(),
            2,
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "old");
        std::fs::remove_dir_all(root).unwrap();
    }
}
