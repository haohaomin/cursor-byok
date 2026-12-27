//! Exposes the local desktop application integration.
mod account;
mod ca;
mod cursor_history;
mod process;
mod proxy;
mod settings;

#[cfg(all(test, target_os = "macos"))]
mod takeover_tests;

use std::{net::SocketAddr, sync::Arc};

use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::{
    store::{Store, TabMode, TabSettings},
    Error, Result,
};

pub(crate) use self::cursor_history::{
    lookup_cursor_history, CursorHistoryLookup, CursorHistoryReason, CursorHistoryTarget,
};

use self::{ca::CaManager, proxy::ProxyRuntime};

pub(crate) fn cursor_state_db_path() -> Result<std::path::PathBuf> {
    account::state_db_path()
}

pub(crate) fn proxy_host_allowed(host: &str) -> bool {
    proxy::is_cursor_host(host)
}

pub(crate) fn request_uses_local_cursor_token(headers: &axum::http::HeaderMap) -> bool {
    headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .is_some_and(account::is_local_cursor_authorization)
}

#[cfg(test)]
pub(crate) fn local_cursor_authorization() -> String {
    format!("Bearer {}", account::local_token().unwrap())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CaState {
    Missing,
    Untrusted,
    Ready,
    Invalid,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IntegrationState {
    Disabled,
    Enabled,
    Degraded,
}

#[derive(Clone, Debug, Serialize)]
pub struct CursorHarnessStatus {
    pub platform: &'static str,
    pub ca: CaState,
    pub configured_models: usize,
    pub enabled_models: usize,
    pub integration: IntegrationState,
    pub settings_applied: bool,
    pub proxy_url: Option<String>,
    pub ca_install_command: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct SetEnabled {
    pub enabled: bool,
}

#[derive(Clone)]
pub struct CursorHarness {
    inner: Arc<Inner>,
}

struct Inner {
    store: Store,
    ca: CaManager,
    ca_initialization: Mutex<()>,
    backend_addr: RwLock<Option<SocketAddr>>,
    tab_mode: Arc<RwLock<TabMode>>,
    proxy: Mutex<ProxyRuntime>,
}

impl CursorHarness {
    pub fn new(store: Store) -> Result<Self> {
        Ok(Self {
            inner: Arc::new(Inner {
                store,
                ca: CaManager::managed()?,
                ca_initialization: Mutex::new(()),
                backend_addr: RwLock::new(None),
                tab_mode: Arc::new(RwLock::new(TabMode::default())),
                proxy: Mutex::new(ProxyRuntime::default()),
            }),
        })
    }

    pub fn set_backend_addr(&self, addr: SocketAddr) {
        *self.inner.backend_addr.write() = Some(addr);
    }

    pub async fn proxy_port(&self) -> Option<u16> {
        self.inner.proxy.lock().await.port()
    }

    /// Called once by the desktop shell, even when no webview is opened.
    pub async fn start_desktop(&self, address: SocketAddr) -> Result<()> {
        self.set_backend_addr(address);
        let mut proxy = self.inner.proxy.lock().await;
        let enabled = self.inner.store.cursor_takeover_enabled().await?;
        if !enabled && !has_pending_restore()? {
            return Ok(());
        }
        if process::cursor_running().await? {
            return Ok(());
        }
        // Recover an interrupted session before taking a new snapshot.
        restore_cursor_configuration().await?;
        if enabled && matches!(self.inner.ca.state()?, CaState::Ready) {
            self.enable(&mut proxy).await?;
        }
        Ok(())
    }

    pub async fn status(&self) -> Result<CursorHarnessStatus> {
        let catalog = self.inner.store.cursor_model_catalog().await?;
        let configured_models = catalog.all.len();
        let enabled_models = catalog.published.len();
        let ca = self.inner.ca.state()?;
        let proxy = self.inner.proxy.lock().await;
        let proxy_url = proxy.url();
        let settings_applied = proxy_url.as_deref().is_some_and(|url| {
            settings::settings_match(url).unwrap_or_else(|error| {
                tracing::warn!(%error, "could not check Cursor settings");
                false
            })
        });
        let integration = if settings_applied && matches!(ca, CaState::Ready) {
            IntegrationState::Enabled
        } else if proxy.started()
            || self.inner.store.cursor_takeover_enabled().await?
            || has_pending_restore()?
        {
            IntegrationState::Degraded
        } else {
            IntegrationState::Disabled
        };
        Ok(CursorHarnessStatus {
            platform: std::env::consts::OS,
            ca,
            configured_models,
            enabled_models,
            integration,
            settings_applied,
            proxy_url,
            ca_install_command: self.inner.ca.install_command(),
        })
    }

    pub async fn initialize_ca(&self) -> Result<CursorHarnessStatus> {
        let _initialization = self.inner.ca_initialization.lock().await;
        let manager = self.inner.ca.clone();
        tokio::task::spawn_blocking(move || manager.initialize_local())
            .await
            .map_err(|error| Error::Store(format!("CA initialization task failed: {error}")))??;
        self.status().await
    }

    pub async fn set_enabled(&self, enabled: bool) -> Result<CursorHarnessStatus> {
        let mut proxy = self.inner.proxy.lock().await;
        if enabled {
            if !matches!(self.inner.ca.state()?, CaState::Ready) {
                return Err(Error::Config(
                    "initialize and trust the CA before enabling Cursor".into(),
                ));
            }
            if process::cursor_running().await? {
                return Err(Error::Config(
                    "Quit Cursor completely before enabling takeover, then try again.".into(),
                ));
            }
            self.enable(&mut proxy).await?;
            if let Err(error) = self.inner.store.set_cursor_takeover_enabled(true).await {
                stop_takeover(&mut proxy).await?;
                return Err(error);
            }
        } else {
            self.inner.store.set_cursor_takeover_enabled(false).await?;
            stop_takeover(&mut proxy).await?;
        }
        drop(proxy);
        self.status().await
    }

    pub async fn set_tab_settings(&self, settings: TabSettings) -> Result<TabSettings> {
        crate::cursor::services::tab::reject_self_target(
            &settings,
            *self.inner.backend_addr.read(),
        )?;
        let saved = self.inner.store.set_tab_settings(settings).await?;
        *self.inner.tab_mode.write() = saved.mode;
        Ok(saved)
    }

    async fn enable(&self, proxy: &mut ProxyRuntime) -> Result<()> {
        let backend_addr = self
            .inner
            .backend_addr
            .read()
            .ok_or_else(|| Error::Config("desktop management server is not ready".into()))?;
        if let Some(url) = proxy.url() {
            if !settings::settings_match(&url)? {
                apply_cursor_configuration(&url).await?;
            }
            return Ok(());
        }
        let ca = self.inner.ca.load()?;
        let requested_port = self.inner.store.port_settings().await?.proxy_port;
        *self.inner.tab_mode.write() = self.inner.store.tab_settings().await?.mode;
        let (url, actual_port) = proxy
            .start(
                backend_addr,
                ca,
                requested_port,
                self.inner.tab_mode.clone(),
            )
            .await?;
        if let Err(error) = self.inner.store.set_proxy_port(actual_port).await {
            proxy.stop().await;
            return Err(error);
        }
        if let Err(error) = apply_cursor_configuration(&url).await {
            proxy.stop().await;
            return Err(error);
        }
        Ok(())
    }

    pub(crate) async fn shutdown(&self) -> Result<()> {
        let mut proxy = self.inner.proxy.lock().await;
        *self.inner.backend_addr.write() = None;
        if !proxy.started() {
            return Ok(());
        }
        stop_takeover(&mut proxy).await
    }
}

async fn stop_takeover(proxy: &mut ProxyRuntime) -> Result<()> {
    let result = restore_cursor_configuration().await;
    proxy.stop().await;
    result
}

fn has_pending_restore() -> Result<bool> {
    Ok(settings::backup_path()?.try_exists()? || account::backup_path()?.try_exists()?)
}

async fn restore_cursor_configuration() -> Result<()> {
    let settings = settings::clear_proxy_settings();
    let account = account::restore_injected().await;
    settings.and(account)
}

async fn apply_cursor_configuration(proxy_url: &str) -> Result<()> {
    account::inject_if_missing().await?;
    if let Err(error) = settings::write_proxy_settings(proxy_url) {
        if let Err(restore_error) = account::restore_injected().await {
            tracing::warn!(%restore_error, "failed to restore Cursor account after settings failure");
        }
        return Err(error);
    }
    Ok(())
}

#[derive(PartialEq, Eq)]
struct ProfileFile {
    path: std::path::PathBuf,
    entry: Option<std::fs::FileType>,
}

impl ProfileFile {
    // A redirected profile must still lead to the same file on the next
    // launch. Never use a path read from a recovery record to open a file.
    fn check_target(&self, path: &std::path::Path, saved: Option<&std::path::Path>) -> Result<()> {
        let Some(saved) = saved else {
            return Ok(());
        };
        if saved == self.path {
            return Ok(());
        }
        // A regular file may have been moved behind a newly created link.
        // Its directory must still match the original directory.
        if self.entry.is_some_and(|entry| entry.is_symlink()) {
            if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
                if saved == parent.canonicalize()?.join(name) {
                    return Ok(());
                }
            }
        }
        Err(Error::Config(
            "Cursor profile target changed. Restore the original link and retry.".into(),
        ))
    }
}

// Resolve the directory as well as the final link. A profile switch must
// invalidate a prepared write even when both files are identical or absent.
fn profile_file(path: &std::path::Path) -> Result<ProfileFile> {
    match path.symlink_metadata() {
        Ok(info) => Ok(ProfileFile {
            path: path.canonicalize()?,
            entry: Some(info.file_type()),
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            // The profile itself can be a directory link or a Windows junction.
            // Find the nearest existing entry without following its final link,
            // then verify that it actually resolves to a directory.
            for parent in path.ancestors().skip(1) {
                match parent.symlink_metadata() {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(e.into()),
                    Ok(_) if parent.metadata()?.is_dir() => {
                        let suffix = path.strip_prefix(parent).expect("ancestor of profile file");
                        return Ok(ProfileFile {
                            path: parent.canonicalize()?.join(suffix),
                            entry: None,
                        });
                    }
                    Ok(_) => return Err(error.into()),
                }
            }
            Err(error.into())
        }
        Err(error) => Err(error.into()),
    }
}

fn write_private_file(path: &std::path::Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    let parent = path
        .parent()
        .ok_or_else(|| Error::Config("missing backup parent directory".into()))?;
    std::fs::create_dir_all(parent)?;
    // NamedTempFile is created exclusively, with mode 0600 on Unix.
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(data)?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(all(test, any(unix, windows)))]
fn select_profile(link: &std::path::Path, target: &std::path::Path) {
    if link.exists() {
        #[cfg(unix)]
        std::fs::remove_file(link).unwrap();
        #[cfg(windows)]
        std::fs::remove_dir(link).unwrap();
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    assert!(std::process::Command::new("cmd.exe")
        .args(["/D", "/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .unwrap()
        .status
        .success());
}
