use std::fs;
use std::path::{Component, Path};

fn checked_metadata(path: &Path) -> Result<fs::Metadata, String> {
    let meta = fs::symlink_metadata(path).map_err(|e| format!("Cannot verify skill path: {e}"))?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err("Refusing to remove a skill through a Windows reparse point.".into());
        }
    }
    if meta.file_type().is_symlink() {
        return Err("Refusing to remove a linked skill.".into());
    }
    Ok(meta)
}

/// The IPC path is a consistency check only. Never use it as a filesystem target.
pub(super) fn remove(home: &Path, name: &str, location: Option<&str>) -> Result<String, String> {
    if !home.is_absolute() || home.parent().is_none() {
        return Err("Cannot determine the user's home directory.".into());
    }
    if !matches!(
        Path::new(name).components().next(),
        Some(Component::Normal(_))
    ) || name.starts_with('.')
        || name.ends_with('.')
        || name.trim() != name
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
    {
        return Err("Invalid skill directory name.".into());
    }

    let expected = home.join(".jcode").join("skills").join(name);
    if let Some(path) = location.map(Path::new) {
        if path != expected && path != expected.join("SKILL.md") {
            return Err(
                "Only matching skills directly under ~/.jcode/skills can be removed here.".into(),
            );
        }
    }

    let mut dir = home
        .canonicalize()
        .map_err(|e| format!("Cannot verify user home: {e}"))?;
    for segment in [".jcode", "skills", name] {
        let child = dir.join(segment);
        if !checked_metadata(&child)?.is_dir() {
            return Err("Expected a skill directory.".into());
        }
        let resolved = child
            .canonicalize()
            .map_err(|e| format!("Cannot resolve skill directory: {e}"))?;
        if resolved != child {
            return Err("Refusing a redirected skill path.".into());
        }
        dir = resolved;
    }
    if !checked_metadata(&dir.join("SKILL.md"))?.is_file() {
        return Err("Expected a regular SKILL.md file.".into());
    }
    fs::remove_dir_all(&dir).map_err(|e| format!("Failed to delete skill directory: {e}"))?;
    Ok(format!("Deleted skill directory: {}", expected.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let home = std::env::temp_dir().join(format!(
                "orbito-skill-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&home).unwrap();
            for folder in [".jcode/skills/demo", ".jcode/skills/other", "external"] {
                let dir = home.join(folder);
                fs::create_dir_all(&dir).unwrap();
                fs::write(dir.join("SKILL.md"), "keep").unwrap();
            }
            Self(home)
        }

        fn assert_preserved(&self) {
            for folder in [".jcode/skills/other", "external"] {
                assert_eq!(
                    fs::read_to_string(self.0.join(folder).join("SKILL.md")).unwrap(),
                    "keep"
                );
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn deletes_only_a_matching_installation() {
        for suffix in [None, Some(""), Some("SKILL.md")] {
            let f = Fixture::new();
            let dir = f.0.join(".jcode/skills/demo");
            let hint = suffix.map(|s| dir.join(s));
            remove(&f.0, "demo", hint.as_ref().map(|p| p.to_str().unwrap())).unwrap();
            assert!(!dir.exists());
            f.assert_preserved();
        }
    }

    #[test]
    fn rejects_unsafe_names_and_missing_home() {
        let f = Fixture::new();
        for name in [
            "",
            ".",
            "..",
            "../other",
            "demo/..",
            "demo/",
            "demo.",
            "demo ",
            "demo\\other",
            "/tmp",
            "C:demo",
            "demo:stream",
            "demo\0",
            f.0.to_str().unwrap(),
        ] {
            assert!(remove(&f.0, name, None).is_err());
        }
        assert!(remove(Path::new("."), "demo", None).is_err());
        assert!(f.0.join(".jcode/skills/demo/SKILL.md").exists());
        f.assert_preserved();
    }

    #[test]
    fn invalid_hints_never_fall_back_to_the_name() {
        let f = Fixture::new();
        let root = f.0.join(".jcode/skills");
        fs::write(root.join("demo/notes.md"), "keep").unwrap();
        for path in [
            f.0.join("external/SKILL.md"),
            root.clone(),
            root.join("other"),
            root.join("demo/notes.md"),
            root.join("demo/nested/SKILL.md"),
            root.join("missing"),
            PathBuf::from("demo"),
        ] {
            assert!(remove(&f.0, "demo", path.to_str()).is_err());
        }
        assert!(root.join("demo/notes.md").exists());
        f.assert_preserved();
    }

    #[test]
    fn refuses_unmarked_directories() {
        let f = Fixture::new();
        let dir = f.0.join(".jcode/skills/demo");
        fs::remove_file(dir.join("SKILL.md")).unwrap();
        assert!(remove(&f.0, "demo", None).is_err());
        fs::create_dir(dir.join("SKILL.md")).unwrap();
        assert!(remove(&f.0, "demo", None).is_err());
        assert!(dir.exists());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_linked_ancestors_skill_and_manifest() {
        for part in [
            ".jcode",
            ".jcode/skills",
            ".jcode/skills/demo",
            ".jcode/skills/demo/SKILL.md",
        ] {
            let f = Fixture::new();
            let path = f.0.join(part);
            let moved = f.0.join("moved");
            fs::rename(&path, &moved).unwrap();
            std::os::unix::fs::symlink(&moved, &path).unwrap();
            assert!(remove(&f.0, "demo", None).is_err());
            assert!(f.0.join(".jcode/skills/demo/SKILL.md").is_file());
            f.assert_preserved();
        }
    }
}
