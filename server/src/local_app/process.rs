//! Probe Cursor before taking over a profile. Never terminate the editor.
use crate::{Error, Result};
use tokio::process::Command;

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub async fn cursor_running() -> Result<bool> {
    #[cfg(target_os = "macos")]
    let names = ["Cursor"];
    #[cfg(target_os = "linux")]
    let names = ["cursor", "Cursor"];
    for name in names {
        let output = Command::new("pgrep").args(["-x", name]).output().await?;
        match output.status.code() {
            Some(0) => return Ok(true),
            Some(1) => (),
            _ => {
                return Err(Error::Config(format!(
                    "failed to inspect the {name} process"
                )))
            }
        }
    }
    Ok(false)
}

#[cfg(target_os = "windows")]
pub async fn cursor_running() -> Result<bool> {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let processes = Command::new("tasklist")
        .creation_flags(CREATE_NO_WINDOW)
        .args(["/FI", "IMAGENAME eq Cursor.exe", "/NH", "/FO", "CSV"])
        .output()
        .await?;
    if !processes.status.success() {
        return Err(Error::Config(
            "failed to inspect the Cursor.exe process".into(),
        ));
    }
    Ok(String::from_utf8_lossy(&processes.stdout)
        .to_ascii_lowercase()
        .contains("cursor.exe"))
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
pub async fn cursor_running() -> Result<bool> {
    Err(Error::Config(format!(
        "unsupported platform: {}",
        std::env::consts::OS
    )))
}
