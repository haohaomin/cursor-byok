//! Per-process proxy settings for isolated HTTP routing tests.
use std::{process::Command, time::Duration};

const PROXY_ENV: &[&str] = &[
    "HTTP_PROXY",
    "http_proxy",
    "HTTPS_PROXY",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
    "REQUEST_METHOD",
];
pub const REFRESH: Duration = Duration::from_millis(2100);

pub fn isolated(name: &str) -> bool {
    if std::env::var("CURSOR_BYOK_PROXY_TEST").as_deref() == Ok(name) {
        return true;
    }
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args(["--exact", name, "--nocapture"])
        .env("CURSOR_BYOK_PROXY_TEST", name);
    for key in PROXY_ENV {
        command.env_remove(key);
    }
    let output = command.output().unwrap();
    assert!(
        output.status.success() && String::from_utf8_lossy(&output.stdout).contains("1 passed"),
        "child failed:\n{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    false
}

pub fn set_proxy(address: &str, bypass: &str) {
    // Only called in the isolated child on a current-thread runtime, between
    // completed HTTP operations. No other test shares this process environment.
    std::env::set_var("HTTP_PROXY", address);
    std::env::set_var("HTTPS_PROXY", address);
    std::env::set_var("NO_PROXY", bypass);
}
