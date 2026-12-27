//! Loads and validates process-level server configuration.
use std::{env, fs, net::SocketAddr, path::PathBuf, time::Duration};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

pub mod compaction;
use crate::{Error, Result};
use compaction::compaction_prompt_override_at;

const DATA_DIR_NAME: &str = ".cursor-byok-v3";
const DATABASE_FILE_NAME: &str = "cursor-byok.db";
const V0049_DATA_DIR_NAME: &str = ".cursor-local-assistant-v2";
const V0049_CONFIG_FILE_NAME: &str = "config.yaml";

const DEFAULT_PROVIDER_REQUEST_TIMEOUT: Duration = Duration::from_secs(60 * 60);
const DEFAULT_PROVIDER_STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// Names in saved settings must be usable on both the server and client OS.
pub(crate) fn valid_path_component(part: &str) -> bool {
    let stem = part
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || matches!(
            stem.strip_prefix("COM")
                .or_else(|| stem.strip_prefix("LPT")),
            Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
        );
    !part.is_empty()
        && part.len() <= 255
        && part.trim() == part
        && !part.ends_with('.')
        && !device
        && !part.contains(['/', '\\', ':', '<', '>', '"', '|', '?', '*'])
        && !part.chars().any(char::is_control)
}

pub(crate) fn managed_data_path() -> Result<PathBuf> {
    let home_dir = dirs::home_dir()
        .ok_or_else(|| Error::Config("cannot resolve user home directory".into()))?;
    Ok(home_dir.join(DATA_DIR_NAME))
}

pub fn managed_data_dir() -> Result<PathBuf> {
    let data_dir = managed_data_path()?;
    fs::create_dir_all(&data_dir)?;
    #[cfg(unix)]
    fs::set_permissions(&data_dir, fs::Permissions::from_mode(0o700))?;
    Ok(data_dir)
}

pub fn v0049_config_path() -> Result<PathBuf> {
    let home_dir = dirs::home_dir()
        .ok_or_else(|| Error::Config("cannot resolve user home directory".into()))?;
    Ok(home_dir
        .join(V0049_DATA_DIR_NAME)
        .join(V0049_CONFIG_FILE_NAME))
}

pub(crate) fn v0049_config_label() -> String {
    format!("~/{V0049_DATA_DIR_NAME}/{V0049_CONFIG_FILE_NAME}")
}

/// Both compaction paths share optional-file and model-placeholder semantics.
pub(crate) fn render_compaction_prompt(
    path: Option<&std::path::Path>,
    default: &str,
    model_name: &str,
) -> Result<String> {
    let prompt = match path {
        Some(path) => compaction_prompt_override_at(path)?,
        None => None,
    };
    Ok(prompt
        .as_deref()
        .unwrap_or(default)
        .replace("{{FAKE_MODEL_NAME}}", model_name))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProviderKind {
    OpenAiChat,
    OpenAiResponses,
    Anthropic,
}

#[derive(Clone)]
pub struct ProviderConfig {
    pub kind: ProviderKind,
    pub request_url: String,
    pub api_key: String,
    pub custom_headers: reqwest::header::HeaderMap,
    pub max_output_tokens: Option<u64>,
    pub request_timeout: Duration,
    pub allowed_body_fields: Option<std::collections::HashSet<String>>,
}

#[derive(Clone)]
pub struct Config {
    pub listen_addr: SocketAddr,
    pub database_url: String,
    pub provider_request_timeout: Duration,
    pub provider_stream_idle_timeout: Duration,
    pub console: Option<ConsoleSource>,
    pub use_persisted_ports: bool,
    /// 面向用户的应用版本;桌面壳会覆盖为自身版本,用于插件 minAppVersion 门控。
    pub app_version: String,
}

#[derive(Clone)]
pub enum ConsoleSource {
    Directory(PathBuf),
    Proxy(url::Url),
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let listen_addr = env::var("CURSOR_LISTEN_ADDR")
            .unwrap_or_else(|_| "127.0.0.1:3000".into())
            .parse()
            .map_err(|error| Error::Config(format!("invalid CURSOR_LISTEN_ADDR: {error}")))?;
        let request_timeout = match env::var("CURSOR_PROVIDER_TIMEOUT_SECONDS") {
            Ok(value) => Duration::from_secs(value.parse().map_err(|error| {
                Error::Config(format!("invalid CURSOR_PROVIDER_TIMEOUT_SECONDS: {error}"))
            })?),
            Err(env::VarError::NotPresent) => DEFAULT_PROVIDER_REQUEST_TIMEOUT,
            Err(error) => {
                return Err(Error::Config(format!(
                    "invalid CURSOR_PROVIDER_TIMEOUT_SECONDS: {error}"
                )))
            }
        };
        let console_dir = env::var_os("CURSOR_CONSOLE_DIR").map(PathBuf::from);
        let console_proxy = env::var("CURSOR_CONSOLE_PROXY")
            .ok()
            .map(|value| {
                value.parse().map_err(|error| {
                    Error::Config(format!("invalid CURSOR_CONSOLE_PROXY: {error}"))
                })
            })
            .transpose()?;
        let console = match (console_dir, console_proxy) {
            (Some(_), Some(_)) => {
                return Err(Error::Config(
                    "CURSOR_CONSOLE_DIR and CURSOR_CONSOLE_PROXY cannot both be set".into(),
                ))
            }
            (Some(directory), None) => Some(ConsoleSource::Directory(directory)),
            (None, Some(proxy)) => Some(ConsoleSource::Proxy(proxy)),
            (None, None) => None,
        };
        Ok(Self {
            listen_addr,
            database_url: database_url_from_env()?,
            provider_request_timeout: request_timeout,
            provider_stream_idle_timeout: DEFAULT_PROVIDER_STREAM_IDLE_TIMEOUT,
            console,
            use_persisted_ports: false,
            app_version: env!("CARGO_PKG_VERSION").into(),
        })
    }

    pub fn desktop() -> Result<Self> {
        Ok(Self {
            listen_addr: "127.0.0.1:0"
                .parse()
                .expect("desktop listen address is static"),
            database_url: default_database_url()?,
            provider_request_timeout: DEFAULT_PROVIDER_REQUEST_TIMEOUT,
            provider_stream_idle_timeout: DEFAULT_PROVIDER_STREAM_IDLE_TIMEOUT,
            console: None,
            use_persisted_ports: true,
            app_version: env!("CARGO_PKG_VERSION").into(),
        })
    }
}

fn database_url_from_env() -> Result<String> {
    match env::var("CURSOR_DATABASE_URL") {
        Ok(database_url) => Ok(database_url),
        Err(env::VarError::NotPresent) => default_database_url(),
        Err(error) => Err(Error::Config(format!(
            "invalid CURSOR_DATABASE_URL: {error}"
        ))),
    }
}

fn default_database_url() -> Result<String> {
    let data_dir = managed_data_dir()?;
    database_url_for_dir(&data_dir)
}

fn database_url_for_dir(data_dir: &std::path::Path) -> Result<String> {
    use percent_encoding::{utf8_percent_encode, AsciiSet, CONTROLS};

    const SQLITE_PATH: &AsciiSet = &CONTROLS.add(b'%').add(b'?').add(b'#');

    let database_path = data_dir.join(DATABASE_FILE_NAME);
    let database_path = database_path
        .to_str()
        .ok_or_else(|| Error::Config("database path is not valid UTF-8".into()))?;
    // SQLx splits off query parameters and percent-decodes the filename.
    // Escape the literal path once, leaving caller-supplied URLs untouched.
    let database_path = utf8_percent_encode(database_path, SQLITE_PATH);
    Ok(format!("sqlite://{database_path}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn managed_database_path_round_trips_through_sqlite_url_parsing() {
        for name in [
            r"C:\Users\A%20B\.cursor-byok-v3",
            r"C:\Users\%ff 中文\.cursor-byok-v3",
            "/home/user?work/#project",
            "/home/user%2Fname/%25",
        ] {
            let dir = std::path::Path::new(name);
            let options = database_url_for_dir(dir)
                .unwrap()
                .parse::<sqlx::sqlite::SqliteConnectOptions>()
                .unwrap();
            assert_eq!(options.get_filename(), dir.join(DATABASE_FILE_NAME));
        }
    }

    #[tokio::test]
    async fn managed_database_keeps_literal_percent_and_space_profiles_separate() {
        use crate::store::{DesktopSettings, Store};

        let root = tempfile::tempdir().unwrap();
        let literal = root.path().join("User%20Name");
        let spaced = root.path().join("User Name");
        fs::create_dir(&literal).unwrap();
        fs::create_dir(&spaced).unwrap();
        let url = database_url_for_dir(&literal).unwrap();
        let store = Store::connect(&url).await.unwrap();
        let settings = DesktopSettings {
            silent_start: true,
            ..Default::default()
        };
        store.set_desktop_settings(settings).await.unwrap();
        store.pool().close().await;
        assert!(literal.join(DATABASE_FILE_NAME).is_file());
        assert!(!spaced.join(DATABASE_FILE_NAME).exists());
        let reopened = Store::connect(&url).await.unwrap();
        assert!(reopened.desktop_settings().await.unwrap().silent_start);
        reopened.pool().close().await;
    }

    #[test]
    fn compaction_prompt_override_is_optional_and_reloaded() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("compaction.md");

        assert_eq!(compaction_prompt_override_at(&path).unwrap(), None);
        assert!(
            !path.exists(),
            "reading an optional override must not create it"
        );
        fs::write(&path, "  \n").unwrap();
        assert_eq!(compaction_prompt_override_at(&path).unwrap(), None);
        fs::write(&path, "custom prompt").unwrap();
        assert_eq!(
            compaction_prompt_override_at(&path).unwrap().as_deref(),
            Some("custom prompt")
        );
    }

    #[test]
    fn compaction_prompt_override_reports_invalid_utf8_path() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("compaction.md");
        fs::write(&path, [0xff]).unwrap();

        let error = compaction_prompt_override_at(&path).unwrap_err();
        assert!(error.to_string().contains(&path.display().to_string()));
    }

    #[test]
    fn compaction_rendering_preserves_text_and_uses_the_callers_default() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("compaction.md");
        assert_eq!(
            render_compaction_prompt(Some(&path), "default {{FAKE_MODEL_NAME}}", "model-id")
                .unwrap(),
            "default model-id"
        );
        assert!(!path.exists());
        std::fs::write(
            &path,
            "  custom {{FAKE_MODEL_NAME}} / {{FAKE_MODEL_NAME}}\n",
        )
        .unwrap();
        assert_eq!(
            render_compaction_prompt(Some(&path), "default", "Display Name").unwrap(),
            "  custom Display Name / Display Name\n"
        );
        assert_eq!(
            render_compaction_prompt(None, "embedded", "model").unwrap(),
            "embedded"
        );
        std::fs::write(&path, " \n\t").unwrap();
        assert_eq!(
            render_compaction_prompt(Some(&path), "restored", "model").unwrap(),
            "restored"
        );
        std::fs::remove_file(&path).unwrap();
        assert_eq!(
            render_compaction_prompt(Some(&path), "deleted", "model").unwrap(),
            "deleted"
        );
        std::fs::create_dir(&path).unwrap();
        let error = render_compaction_prompt(Some(&path), "default", "model").unwrap_err();
        assert!(error.to_string().contains(&path.display().to_string()));
    }

    #[test]
    fn provider_timeout_defaults_match_runtime_boundaries() {
        assert_eq!(
            DEFAULT_PROVIDER_STREAM_IDLE_TIMEOUT,
            Duration::from_secs(30 * 60)
        );
        assert_eq!(
            DEFAULT_PROVIDER_REQUEST_TIMEOUT,
            Duration::from_secs(60 * 60)
        );
    }
}
