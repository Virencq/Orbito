use tauri::Emitter;

// The existing tray keeps the WebView alive. Drive scheduling from the native
// process so throttled DOM timers do not determine the polling frequency.
pub fn start_clock(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(30));
        let _ = app.emit("orbito-scheduler", ());
    });
}

fn authorize_checkpoint(app: &tauri::AppHandle, root: &str, file: &str) -> Result<String, String> {
    let canonical = crate::commands::scoped_path(app, root, false)?;
    if !canonical.is_dir() { return Err("Choose a project folder".into()); }
    let canonical_text = canonical.to_str().ok_or("Invalid project folder path")?;
    let target = crate::checkpoint::target(canonical_text, file)?;
    if !target.starts_with(&canonical) || !crate::commands::scope_allows(app, &target) {
        return Err("Checkpoint file outside approved project scope".into());
    }
    Ok(canonical_text.to_owned())
}

#[tauri::command]
pub async fn project_text(app: tauri::AppHandle, root: String, file: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = authorize_checkpoint(&app, &root, &file)?;
        crate::checkpoint::project_text(root, file)
    })
        .await
        .map_err(|e| format!("Project text task failed: {e}"))?
}

#[tauri::command]
pub async fn restore_project_text(
    app: tauri::AppHandle,
    root: String,
    file: String,
    expected: String,
    content: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = authorize_checkpoint(&app, &root, &file)?;
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let approved = app
            .dialog()
            .message(format!("Restore saved text to {root}/{file}?"))
            .title("Confirm file restore")
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show();
        if !approved {
            return Err("Restore cancelled".into());
        }
        let root = authorize_checkpoint(&app, &root, &file)?;
        crate::checkpoint::restore_project_text(
            root,
            file,
            expected,
            content,
            uuid::Uuid::new_v4().as_u128(),
        )
    })
    .await
    .map_err(|e| format!("Restore task failed: {e}"))?
}

#[tauri::command]
pub fn startup_preference(enable: Option<bool>) -> Result<bool, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        let mut cmd = std::process::Command::new("reg.exe");
        cmd.creation_flags(0x08000000);
        let value = format!(
            "\"{}\" --tray",
            std::env::current_exe()
                .map_err(|e| e.to_string())?
                .display()
        );
        match enable {
            Some(true) => cmd.args([
                "add", key, "/v", "Orbito", "/t", "REG_SZ", "/d", &value, "/f",
            ]),
            Some(false) => cmd.args(["delete", key, "/v", "Orbito", "/f"]),
            None => cmd.args(["query", key, "/v", "Orbito"]),
        };
        let result = cmd.output().map_err(|e| e.to_string())?;
        if enable.is_some() && !result.status.success() {
            return Err(String::from_utf8_lossy(&result.stderr).into_owned());
        }
        Ok(enable.unwrap_or_else(|| {
            result.status.success() && String::from_utf8_lossy(&result.stdout).contains(&value)
        }))
    }
    #[cfg(not(windows))]
    {
        let _ = enable;
        Err("Sign-in launch is Windows-only".into())
    }
}
