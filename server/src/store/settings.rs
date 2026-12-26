//! Persists application settings.
mod app_api;
pub(crate) use app_api::AppApiConfig;
pub use app_api::{AppApiAuthMethod, AppApiSettings, AppApiSettingsInput};
#[cfg(test)]
mod commit_patch_tests;
mod compaction;
mod cursor_prompts;
#[cfg(test)]
mod desktop_patch_tests;
mod explore;
mod image_generation;
mod mcp;
mod theme;
mod update_notice;
pub use compaction::*;
pub use image_generation::ImageGenerationSettings;
pub(crate) use mcp::{mcp_loopback_url, resolve_backend, McpBackend};
pub use mcp::{McpBackendInput, McpBackendView, McpSettings, McpSettingsInput, MAX_MCP_BACKENDS};
use std::collections::BTreeSet;
pub use theme::ThemePreference;

use serde::{Deserialize, Deserializer, Serialize};
use sqlx::{Executor, Sqlite, Transaction};

use crate::Result;

use super::{now_ms, Store};

fn present_string<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

const PORT_SETTINGS_KEY: &str = "network_ports";
const PROXY_SETTINGS_KEY: &str = "outbound_proxy";
const TAB_SETTINGS_KEY: &str = "cursor_tab";
const DESKTOP_SETTINGS_KEY: &str = "desktop_lifecycle";
const COMMIT_SETTINGS_KEY: &str = "commit_settings";
const CURSOR_TAKEOVER_ENABLED_KEY: &str = "cursor_takeover_enabled";
const PRICING_SETTINGS_KEY: &str = "token_pricing";
const MODEL_PRICING_SETTINGS_KEY: &str = "model_token_pricing";
const EXTERNAL_API_SETTINGS_KEY: &str = "external_api";

/// Embedded default system prompts for commit message generation.
pub const DEFAULT_COMMIT_PROMPT_ZH_CN: &str = include_str!("../../prompt/cursor/commit/zh-CN.md");
pub const DEFAULT_COMMIT_PROMPT_EN_US: &str = include_str!("../../prompt/cursor/commit/en-US.md");

pub const PUBLIC_TAB_SERVICE_URL: &str = "https://tab.leokun.cn";

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct PortSettings {
    pub proxy_port: u16,
    pub service_port: u16,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct ExternalApiSettings {
    pub enabled: bool,
    pub api_key: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct TokenPricingSettings {
    pub input_per_million: f64,
    pub output_per_million: f64,
    pub cache_read_per_million: f64,
    pub cache_write_per_million: f64,
}

impl Default for TokenPricingSettings {
    fn default() -> Self {
        Self {
            input_per_million: 5.0,
            output_per_million: 25.0,
            cache_read_per_million: 0.5,
            cache_write_per_million: 6.25,
        }
    }
}

impl TokenPricingSettings {
    fn validate(&self, scope: &str) -> Result<()> {
        for (label, value) in [
            ("input_per_million", self.input_per_million),
            ("output_per_million", self.output_per_million),
            ("cache_read_per_million", self.cache_read_per_million),
            ("cache_write_per_million", self.cache_write_per_million),
        ] {
            if !value.is_finite() || value < 0.0 {
                return Err(crate::Error::Config(format!(
                    "{scope} pricing {label} must be a finite non-negative number"
                )));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct ModelTokenPricing {
    pub model_hash: String,
    #[serde(flatten)]
    pub pricing: TokenPricingSettings,
}

/// The global rates and explicit per-model overrides visible to the desktop.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TokenPricingSnapshot {
    pub global: TokenPricingSettings,
    pub models: Vec<ModelTokenPricing>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProxyMode {
    #[default]
    Default,
    Custom,
}

impl ProxyMode {
    pub fn is_custom(self) -> bool {
        self == Self::Custom
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TabMode {
    #[default]
    Public,
    Direct,
    Custom,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct TabSettings {
    pub mode: TabMode,
    pub address: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct DesktopSettings {
    #[serde(default)]
    pub silent_start: bool,
    #[serde(default = "default_true")]
    pub show_dock_icon: bool,
}

/// Values intentionally edited by a native or App API client. An omitted
/// flag stays unchanged; explicit null is not a reset.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DesktopSettingsPatch {
    #[serde(default, deserialize_with = "present_bool")]
    pub silent_start: Option<bool>,
    #[serde(default, deserialize_with = "present_bool")]
    pub show_dock_icon: Option<bool>,
}

fn present_bool<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<bool>, D::Error> {
    bool::deserialize(deserializer).map(Some)
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            silent_start: false,
            show_dock_icon: true,
        }
    }
}

fn default_true() -> bool {
    true
}

impl TabSettings {
    pub fn service_url(&self) -> Option<&str> {
        match self.mode {
            TabMode::Public => Some(PUBLIC_TAB_SERVICE_URL),
            TabMode::Direct => None,
            TabMode::Custom => Some(&self.address),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub enum CommitPromptLocale {
    #[default]
    #[serde(rename = "zh-CN")]
    ZhCn,
    #[serde(rename = "en-US")]
    EnUs,
}

impl CommitPromptLocale {
    pub fn from_interface_language(value: &str) -> Self {
        if value.eq_ignore_ascii_case("zh-CN") {
            Self::ZhCn
        } else {
            Self::EnUs
        }
    }

    pub fn default_prompt(self) -> &'static str {
        match self {
            Self::ZhCn => DEFAULT_COMMIT_PROMPT_ZH_CN.trim(),
            Self::EnUs => DEFAULT_COMMIT_PROMPT_EN_US.trim(),
        }
    }
}

impl<'de> Deserialize<'de> for CommitPromptLocale {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        Ok(Self::from_interface_language(&value))
    }
}

/// User preferences for Git commit message generation.
///
/// Empty `model_id` means 直连: forward the original Cursor RPC unchanged.
/// A non-empty value is the stable identifier of a configured built-in or
/// plugin model, and the request is generated locally through that model.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct CommitSettings {
    #[serde(default)]
    pub model_id: String,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub prompt_locale: CommitPromptLocale,
}

impl CommitSettings {
    pub fn is_direct(&self) -> bool {
        self.model_id.trim().is_empty()
    }

    pub fn effective_prompt(&self) -> &str {
        let trimmed = self.prompt.trim();
        if trimmed.is_empty() {
            self.prompt_locale.default_prompt()
        } else {
            trimmed
        }
    }
}

/// Fields deliberately edited by the caller. Omitted fields retain the saved value;
/// explicit nulls are errors rather than an implicit reset or direct connection.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CommitSettingsPatch {
    #[serde(default, deserialize_with = "present_string")]
    pub model_id: Option<String>,
    #[serde(default, deserialize_with = "present_string")]
    pub prompt: Option<String>,
    #[serde(default, deserialize_with = "present_commit_locale")]
    pub prompt_locale: Option<CommitPromptLocale>,
}

impl CommitSettingsPatch {
    pub(crate) fn requested_model_id(&self) -> Result<Option<&str>> {
        let Some(id) = self.model_id.as_deref() else {
            return Ok(None);
        };
        let trimmed = id.trim();
        if !id.is_empty() && trimmed.is_empty() {
            return Err(crate::Error::Config(
                "Use an empty model ID to explicitly select the direct connection.".into(),
            ));
        }
        Ok(Some(trimmed))
    }
}

fn present_commit_locale<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<CommitPromptLocale>, D::Error> {
    let value = String::deserialize(deserializer)?;
    match value.as_str() {
        "zh-CN" => Ok(Some(CommitPromptLocale::ZhCn)),
        "en-US" => Ok(Some(CommitPromptLocale::EnUs)),
        _ => Err(serde::de::Error::unknown_variant(
            &value,
            &["zh-CN", "en-US"],
        )),
    }
}

/// Built-in commit models are selected by configuration hash, so preserve the
/// selection when the model is edited. Keep this in the model's transaction.
pub(super) async fn rekey_commit_model(
    transaction: &mut Transaction<'_, Sqlite>,
    current_hash: &str,
    next_hash: &str,
) -> Result<()> {
    sqlx::query(
        "UPDATE service_settings
         SET value_json = json_replace(value_json, '$.model_id', ?), updated_at_ms = ?
         WHERE setting_key = ?
           AND CASE WHEN json_valid(value_json) THEN json_extract(value_json, '$.model_id') END = ?",
    )
    .bind(next_hash)
    .bind(now_ms())
    .bind(COMMIT_SETTINGS_KEY)
    .bind(current_hash)
    .execute(&mut **transaction)
    .await?;
    Ok(())
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct ProxySettingsInput {
    pub mode: ProxyMode,
    pub address: String,
    pub auth_enabled: bool,
    pub username: String,
    pub password: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ProxySettings {
    pub mode: ProxyMode,
    pub address: String,
    pub auth_enabled: bool,
    pub username: String,
    pub has_password: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub(crate) struct ProxySettingsSecret {
    pub mode: ProxyMode,
    pub address: String,
    pub auth_enabled: bool,
    pub username: String,
    pub password: String,
}

/// Reads the persisted outbound proxy row, falling back to "no proxy" when it
/// no longer parses.
///
/// `mode` is a closed enum whose stored wire value has already changed once, so
/// a row written by an older build can be unreadable by this one. Propagating
/// that error would be unrecoverable rather than merely noisy: every outbound
/// client is built from this value, and `set_proxy_settings` reads the row
/// before it writes, so the settings page could neither load nor replace the
/// row that broke it.
fn read_proxy_settings(value: &str) -> ProxySettingsSecret {
    serde_json::from_str(value).unwrap_or_else(|error| {
        tracing::warn!(%error, "ignoring unreadable outbound proxy settings");
        ProxySettingsSecret::default()
    })
}

async fn read_desktop_settings<'e>(
    executor: impl Executor<'e, Database = Sqlite>,
) -> Result<DesktopSettings> {
    let value: Option<String> =
        sqlx::query_scalar("SELECT value_json FROM service_settings WHERE setting_key = ?")
            .bind(DESKTOP_SETTINGS_KEY)
            .fetch_optional(executor)
            .await?;
    value
        .map(|value| serde_json::from_str(&value).map_err(Into::into))
        .unwrap_or_else(|| Ok(DesktopSettings::default()))
}

async fn write_desktop_settings<'e>(
    executor: impl Executor<'e, Database = Sqlite>,
    settings: DesktopSettings,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms",
    )
    .bind(DESKTOP_SETTINGS_KEY)
    .bind(serde_json::to_string(&settings)?)
    .bind(now_ms())
    .execute(executor)
    .await?;
    Ok(())
}

async fn read_commit_settings<'e>(
    executor: impl Executor<'e, Database = Sqlite>,
) -> Result<CommitSettings> {
    let value: Option<String> =
        sqlx::query_scalar("SELECT value_json FROM service_settings WHERE setting_key = ?")
            .bind(COMMIT_SETTINGS_KEY)
            .fetch_optional(executor)
            .await?;
    value
        .map(|value| serde_json::from_str(&value).map_err(Into::into))
        .unwrap_or_else(|| Ok(CommitSettings::default()))
}

async fn write_commit_settings<'e>(
    executor: impl Executor<'e, Database = Sqlite>,
    settings: &CommitSettings,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms",
    )
    .bind(COMMIT_SETTINGS_KEY)
    .bind(serde_json::to_string(settings)?)
    .bind(now_ms())
    .execute(executor)
    .await?;
    Ok(())
}

async fn model_pricing_json<'e>(
    executor: impl Executor<'e, Database = Sqlite>,
) -> Result<Option<String>> {
    Ok(
        sqlx::query_scalar("SELECT value_json FROM service_settings WHERE setting_key = ?")
            .bind(MODEL_PRICING_SETTINGS_KEY)
            .fetch_optional(executor)
            .await?,
    )
}

async fn write_price_row<'e>(
    executor: impl Executor<'e, Database = Sqlite>,
    key: &'static str,
    value_json: String,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms",
    )
    .bind(key)
    .bind(value_json)
    .bind(now_ms())
    .execute(executor)
    .await?;
    Ok(())
}

fn validate_model_pricing(settings: &mut [ModelTokenPricing]) -> Result<()> {
    let mut model_hashes = BTreeSet::new();
    for entry in settings {
        entry.model_hash = entry.model_hash.trim().to_owned();
        if entry.model_hash.is_empty() {
            return Err(crate::Error::Config(
                "model pricing requires a model hash".into(),
            ));
        }
        if !model_hashes.insert(entry.model_hash.clone()) {
            return Err(crate::Error::Config(format!(
                "duplicate model pricing for {}",
                entry.model_hash
            )));
        }
        entry.pricing.validate("model")?;
    }
    Ok(())
}

async fn write_model_pricing<'e>(
    executor: impl Executor<'e, Database = Sqlite>,
    settings: &mut [ModelTokenPricing],
) -> Result<()> {
    settings.sort_by(|left, right| left.model_hash.cmp(&right.model_hash));
    let value_json = serde_json::to_string(settings)?;
    write_price_row(executor, MODEL_PRICING_SETTINGS_KEY, value_json).await
}

/// Carry an explicit price to a renamed configuration, without replacing a
/// destination price that the user set separately.
pub(super) async fn rekey_model_pricing(
    transaction: &mut Transaction<'_, Sqlite>,
    current_hash: &str,
    next_hash: &str,
) -> Result<()> {
    let Some(value) = model_pricing_json(&mut **transaction).await? else {
        return Ok(());
    };
    let mut settings = match serde_json::from_str::<Vec<ModelTokenPricing>>(&value) {
        Ok(settings) => settings,
        Err(error) => {
            tracing::warn!(%error, "ignoring unreadable model pricing during a display name change");
            return Ok(());
        }
    };
    if settings.iter().any(|entry| entry.model_hash == next_hash) {
        return Ok(());
    }
    let Some(entry) = settings
        .iter_mut()
        .find(|entry| entry.model_hash == current_hash)
    else {
        return Ok(());
    };
    entry.model_hash = next_hash.to_owned();
    write_model_pricing(&mut **transaction, &mut settings).await
}

impl Store {
    pub async fn external_api_settings(&self) -> Result<ExternalApiSettings> {
        let value = sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM service_settings WHERE setting_key = ?",
        )
        .bind(EXTERNAL_API_SETTINGS_KEY)
        .fetch_optional(&self.pool)
        .await?;
        value
            .map(|value| serde_json::from_str(&value).map_err(Into::into))
            .unwrap_or_else(|| Ok(ExternalApiSettings::default()))
    }

    pub async fn set_external_api_settings(
        &self,
        mut settings: ExternalApiSettings,
    ) -> Result<ExternalApiSettings> {
        settings.api_key = settings.api_key.trim().to_owned();
        if settings.enabled && settings.api_key.is_empty() {
            return Err(crate::Error::Config(
                "external API key is required when enabled".into(),
            ));
        }
        let value_json = serde_json::to_string(&settings)?;
        let _write = self.writes.lock().await;
        sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
            .bind(EXTERNAL_API_SETTINGS_KEY)
            .bind(value_json)
            .bind(now_ms())
            .execute(&self.pool)
            .await?;
        Ok(settings)
    }

    pub(crate) async fn cursor_takeover_enabled(&self) -> Result<bool> {
        let value = sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM service_settings WHERE setting_key = ?",
        )
        .bind(CURSOR_TAKEOVER_ENABLED_KEY)
        .fetch_optional(&self.pool)
        .await?;
        value
            .map(|value| serde_json::from_str(&value).map_err(Into::into))
            .unwrap_or(Ok(false))
    }

    pub(crate) async fn set_cursor_takeover_enabled(&self, enabled: bool) -> Result<()> {
        let value_json = serde_json::to_string(&enabled)?;
        let _write = self.writes.lock().await;
        sqlx::query(
            "INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms",
        )
        .bind(CURSOR_TAKEOVER_ENABLED_KEY)
        .bind(value_json)
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub(crate) async fn proxy_settings_secret(&self) -> Result<ProxySettingsSecret> {
        let value = sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM service_settings WHERE setting_key = ?",
        )
        .bind(PROXY_SETTINGS_KEY)
        .fetch_optional(&self.pool)
        .await?;
        Ok(value
            .as_deref()
            .map_or_else(ProxySettingsSecret::default, read_proxy_settings))
    }

    pub async fn proxy_settings(&self) -> Result<ProxySettings> {
        let settings = self.proxy_settings_secret().await?;
        Ok(ProxySettings {
            mode: settings.mode,
            address: settings.address,
            auth_enabled: settings.auth_enabled,
            username: settings.username,
            has_password: !settings.password.is_empty(),
        })
    }

    pub async fn set_proxy_settings(&self, input: ProxySettingsInput) -> Result<ProxySettings> {
        let existing = self.proxy_settings_secret().await?;
        let address = input.address.trim().to_owned();
        if input.mode.is_custom() {
            let parsed = url::Url::parse(&address)
                .map_err(|error| crate::Error::Config(format!("invalid proxy address: {error}")))?;
            if !matches!(parsed.scheme(), "http" | "https" | "socks5" | "socks5h") {
                return Err(crate::Error::Config(
                    "proxy address must use http, https, socks5, or socks5h".into(),
                ));
            }
            reqwest::Proxy::all(&address)?;
        }
        let password = if input.auth_enabled {
            input
                .password
                .filter(|password| !password.is_empty())
                .unwrap_or(existing.password)
        } else {
            String::new()
        };
        let settings = ProxySettingsSecret {
            mode: input.mode,
            address,
            auth_enabled: input.auth_enabled,
            username: input.username.trim().to_owned(),
            password,
        };
        let value_json = serde_json::to_string(&settings)?;
        let _write = self.writes.lock().await;
        sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
            .bind(PROXY_SETTINGS_KEY)
            .bind(value_json)
            .bind(now_ms())
            .execute(&self.pool)
            .await?;
        self.proxy_settings().await
    }

    pub async fn tab_settings(&self) -> Result<TabSettings> {
        let value = sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM service_settings WHERE setting_key = ?",
        )
        .bind(TAB_SETTINGS_KEY)
        .fetch_optional(&self.pool)
        .await?;
        value
            .map(|value| serde_json::from_str(&value).map_err(Into::into))
            .unwrap_or_else(|| Ok(TabSettings::default()))
    }

    pub async fn set_tab_settings(&self, mut settings: TabSettings) -> Result<TabSettings> {
        settings.address = settings.address.trim().trim_end_matches('/').to_owned();
        if settings.mode == TabMode::Custom {
            let parsed = url::Url::parse(&settings.address).map_err(|error| {
                crate::Error::Config(format!("invalid TAB service address: {error}"))
            })?;
            if !matches!(parsed.scheme(), "http" | "https") {
                return Err(crate::Error::Config(
                    "TAB service address must use http or https".into(),
                ));
            }
            if parsed.host_str().is_none()
                || parsed.query().is_some()
                || parsed.fragment().is_some()
            {
                return Err(crate::Error::Config(
                    "TAB service address must be a base URL without a query or fragment".into(),
                ));
            }
        }
        let value_json = serde_json::to_string(&settings)?;
        let _write = self.writes.lock().await;
        sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
            .bind(TAB_SETTINGS_KEY)
            .bind(value_json)
            .bind(now_ms())
            .execute(&self.pool)
            .await?;
        Ok(settings)
    }

    pub async fn port_settings(&self) -> Result<PortSettings> {
        let value = sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM service_settings WHERE setting_key = ?",
        )
        .bind(PORT_SETTINGS_KEY)
        .fetch_optional(&self.pool)
        .await?;
        value
            .map(|value| serde_json::from_str(&value).map_err(Into::into))
            .unwrap_or_else(|| Ok(PortSettings::default()))
    }

    pub async fn set_port_settings(&self, settings: PortSettings) -> Result<()> {
        let value_json = serde_json::to_string(&settings)?;
        let _write = self.writes.lock().await;
        sqlx::query(
            "INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms",
        )
        .bind(PORT_SETTINGS_KEY)
        .bind(value_json)
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn set_service_port(&self, port: u16) -> Result<()> {
        let mut settings = self.port_settings().await?;
        settings.service_port = port;
        self.set_port_settings(settings).await
    }

    pub async fn set_proxy_port(&self, port: u16) -> Result<()> {
        let mut settings = self.port_settings().await?;
        settings.proxy_port = port;
        self.set_port_settings(settings).await
    }

    pub async fn desktop_settings(&self) -> Result<DesktopSettings> {
        read_desktop_settings(&self.pool).await
    }

    pub async fn set_desktop_settings(&self, settings: DesktopSettings) -> Result<()> {
        let _write = self.writes.lock().await;
        write_desktop_settings(&self.pool, settings).await
    }

    pub(crate) async fn patch_desktop_settings(
        &self,
        patch: DesktopSettingsPatch,
    ) -> Result<DesktopSettings> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let current = read_desktop_settings(&mut *tx).await?;
        let saved = DesktopSettings {
            silent_start: patch.silent_start.unwrap_or(current.silent_start),
            show_dock_icon: patch.show_dock_icon.unwrap_or(current.show_dock_icon),
        };
        if saved != current {
            write_desktop_settings(&mut *tx, saved).await?;
        }
        tx.commit().await?;
        Ok(saved)
    }

    pub async fn commit_settings(&self) -> Result<CommitSettings> {
        read_commit_settings(&self.pool).await
    }

    pub async fn set_commit_settings(&self, settings: CommitSettings) -> Result<CommitSettings> {
        let settings = CommitSettings {
            model_id: settings.model_id.trim().to_owned(),
            prompt: settings.prompt.trim().to_owned(),
            prompt_locale: settings.prompt_locale,
        };
        let _write = self.writes.lock().await;
        write_commit_settings(&self.pool, &settings).await?;
        Ok(settings)
    }

    /// Returns `None` for an explicitly requested model that is no longer available.
    pub(crate) async fn patch_commit_settings(
        &self,
        patch: CommitSettingsPatch,
        verified_plugin_model_id: Option<&str>,
    ) -> Result<Option<CommitSettings>> {
        let requested_model = patch.requested_model_id()?;
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let current = read_commit_settings(&mut *tx).await?;
        let mut saved = current.clone();
        if let Some(model_id) = requested_model {
            let available = if model_id.is_empty() {
                true
            } else if model_id.starts_with(crate::plugin::ADAPTER_ID_PREFIX) {
                // The plugin catalog lives outside SQLite; ControlService checks
                // the exact ID before this write. Generation still checks it at use.
                verified_plugin_model_id == Some(model_id)
            } else {
                let sql = if model_id.starts_with(crate::alias::ALIAS_ID_PREFIX) {
                    // A retained member without an API source (or a disabled
                    // member) is not a selectable target. Keep trusting an
                    // enabled plugin candidate structurally: checking live
                    // plugin availability is outside this settings transaction.
                    "SELECT EXISTS (
                         SELECT 1 FROM model_aliases AS group_config
                         WHERE group_config.alias_id = ? AND group_config.enabled
                         AND EXISTS (
                             SELECT 1 FROM model_alias_targets AS target
                             WHERE target.alias_id = group_config.alias_id AND target.enabled
                               AND ((target.source_type = 'api' AND EXISTS (
                                       SELECT 1 FROM model_configs AS model
                                       WHERE model.model_hash = target.model_hash
                                    ))
                                    OR (target.source_type = 'plugin'
                                        AND target.plugin_model_id IS NOT NULL))
                         )
                     )"
                } else {
                    "SELECT EXISTS(SELECT 1 FROM model_configs WHERE model_hash = ?)"
                };
                sqlx::query_scalar::<_, bool>(sql)
                    .bind(model_id)
                    .fetch_one(&mut *tx)
                    .await?
            };
            if !available {
                tx.rollback().await?;
                return Ok(None);
            }
            saved.model_id = model_id.to_owned();
        }
        // A background locale-only sync applies to the default prompt, not a
        // stale client's view of a custom prompt saved by another window.
        if let Some(locale) = patch
            .prompt_locale
            .filter(|_| patch.prompt.is_some() || current.prompt.trim().is_empty())
        {
            saved.prompt_locale = locale;
        }
        if let Some(prompt) = patch.prompt {
            saved.prompt = prompt.trim().to_owned();
        }
        if saved != current {
            write_commit_settings(&mut *tx, &saved).await?;
        }
        tx.commit().await?;
        Ok(Some(saved))
    }

    pub async fn pricing_settings(&self) -> Result<TokenPricingSettings> {
        let value = sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM service_settings WHERE setting_key = ?",
        )
        .bind(PRICING_SETTINGS_KEY)
        .fetch_optional(&self.pool)
        .await?;
        value
            .map(|value| serde_json::from_str(&value).map_err(Into::into))
            .unwrap_or_else(|| Ok(TokenPricingSettings::default()))
    }

    pub async fn set_pricing_settings(
        &self,
        settings: TokenPricingSettings,
    ) -> Result<TokenPricingSettings> {
        let value_json = serde_json::to_string(&settings)?;
        let _write = self.writes.lock().await;
        write_price_row(&self.pool, PRICING_SETTINGS_KEY, value_json).await?;
        Ok(settings)
    }

    pub async fn model_pricing_settings(&self) -> Result<Vec<ModelTokenPricing>> {
        model_pricing_json(&self.pool)
            .await?
            .map(|value| serde_json::from_str(&value).map_err(Into::into))
            .unwrap_or_else(|| Ok(Vec::new()))
    }

    pub async fn set_model_pricing_settings(
        &self,
        mut settings: Vec<ModelTokenPricing>,
    ) -> Result<Vec<ModelTokenPricing>> {
        validate_model_pricing(&mut settings)?;
        let _write = self.writes.lock().await;
        write_model_pricing(&self.pool, &mut settings).await?;
        Ok(settings)
    }

    pub async fn token_pricing_snapshot(&self) -> Result<TokenPricingSnapshot> {
        // A single SQLite read snapshot cannot mix rates from different saves.
        let rows = sqlx::query_as::<_, (String, String)>(
            "SELECT setting_key, value_json FROM service_settings WHERE setting_key IN (?, ?)",
        )
        .bind(PRICING_SETTINGS_KEY)
        .bind(MODEL_PRICING_SETTINGS_KEY)
        .fetch_all(&self.pool)
        .await?;
        let mut snapshot = TokenPricingSnapshot::default();
        for (key, value) in rows {
            if key == PRICING_SETTINGS_KEY {
                snapshot.global = serde_json::from_str(&value)?;
            } else {
                snapshot.models = serde_json::from_str(&value)?;
            }
        }
        Ok(snapshot)
    }

    pub async fn set_token_pricing_snapshot(
        &self,
        mut snapshot: TokenPricingSnapshot,
    ) -> Result<TokenPricingSnapshot> {
        snapshot.global.validate("global")?;
        validate_model_pricing(&mut snapshot.models)?;
        let global_json = serde_json::to_string(&snapshot.global)?;
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        write_price_row(&mut *tx, PRICING_SETTINGS_KEY, global_json).await?;
        write_model_pricing(&mut *tx, &mut snapshot.models).await?;
        tx.commit().await?;
        Ok(snapshot)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        read_proxy_settings, CommitPromptLocale, CommitSettings, ExternalApiSettings,
        ModelTokenPricing, ProxyMode, ProxySettingsInput, ProxySettingsSecret, Store,
        TokenPricingSettings, DEFAULT_COMMIT_PROMPT_EN_US, DEFAULT_COMMIT_PROMPT_ZH_CN,
        PROXY_SETTINGS_KEY,
    };

    /// The `outbound_proxy` row exactly as builds before the `system` -> `default`
    /// rename wrote it.
    const LEGACY_PROXY_ROW: &str =
        r#"{"mode":"system","address":"","auth_enabled":false,"username":"","password":""}"#;

    #[test]
    fn commit_prompt_locale_maps_unknown_interface_languages_to_english() {
        assert_eq!(
            serde_json::from_str::<CommitPromptLocale>(r#""zh-CN""#).unwrap(),
            CommitPromptLocale::ZhCn
        );
        assert_eq!(
            serde_json::from_str::<CommitPromptLocale>(r#""en-US""#).unwrap(),
            CommitPromptLocale::EnUs
        );
        assert_eq!(
            serde_json::from_str::<CommitPromptLocale>(r#""pt-BR""#).unwrap(),
            CommitPromptLocale::EnUs
        );
        assert_eq!(
            serde_json::to_string(&CommitPromptLocale::EnUs).unwrap(),
            r#""en-US""#
        );
    }

    #[test]
    fn default_commit_prompt_follows_its_saved_locale() {
        for (prompt_locale, expected) in [
            (CommitPromptLocale::ZhCn, DEFAULT_COMMIT_PROMPT_ZH_CN),
            (CommitPromptLocale::EnUs, DEFAULT_COMMIT_PROMPT_EN_US),
        ] {
            let settings = CommitSettings {
                prompt_locale,
                ..CommitSettings::default()
            };
            assert_eq!(settings.effective_prompt(), expected.trim());
        }
    }

    #[test]
    fn custom_commit_prompt_does_not_change_with_locale() {
        for prompt_locale in [CommitPromptLocale::ZhCn, CommitPromptLocale::EnUs] {
            let settings = CommitSettings {
                prompt: "custom prompt".into(),
                prompt_locale,
                ..CommitSettings::default()
            };
            assert_eq!(settings.effective_prompt(), "custom prompt");
        }
    }

    #[test]
    fn default_proxy_mode_uses_the_default_wire_value() {
        assert_eq!(ProxyMode::default(), ProxyMode::Default);
        assert_eq!(
            serde_json::to_string(&ProxyMode::default()).unwrap(),
            "\"default\""
        );
        assert_eq!(
            serde_json::from_str::<ProxyMode>("\"default\"").unwrap(),
            ProxyMode::Default
        );
        assert!(serde_json::from_str::<ProxyMode>("\"system\"").is_err());
    }

    #[test]
    fn an_unreadable_proxy_row_reads_as_no_proxy() {
        assert!(serde_json::from_str::<ProxySettingsSecret>(LEGACY_PROXY_ROW).is_err());

        let settings = read_proxy_settings(LEGACY_PROXY_ROW);
        assert_eq!(settings.mode, ProxyMode::Default);
        assert!(settings.address.is_empty());
        assert!(!settings.auth_enabled);
    }

    #[tokio::test]
    async fn a_proxy_row_from_an_older_build_stays_replaceable() {
        let directory = tempfile::tempdir().unwrap();
        let url = format!("sqlite://{}", directory.path().join("test.db").display());
        let store = Store::connect(&url).await.unwrap();
        sqlx::query(
            "INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, 0)",
        )
        .bind(PROXY_SETTINGS_KEY)
        .bind(LEGACY_PROXY_ROW)
        .execute(store.pool())
        .await
        .unwrap();

        // Reading must not fail: every outbound client is built from this value.
        assert_eq!(
            store.proxy_settings().await.unwrap().mode,
            ProxyMode::Default
        );

        // And the settings page must be able to overwrite the row that broke it.
        let saved = store
            .set_proxy_settings(ProxySettingsInput {
                mode: ProxyMode::Custom,
                address: "http://127.0.0.1:7890".into(),
                auth_enabled: false,
                username: String::new(),
                password: None,
            })
            .await
            .unwrap();
        assert_eq!(saved.mode, ProxyMode::Custom);
        assert_eq!(saved.address, "http://127.0.0.1:7890");
    }

    #[tokio::test]
    async fn token_pricing_settings_persists_and_reads_back() {
        let directory = tempfile::tempdir().unwrap();
        let url = format!("sqlite://{}", directory.path().join("test.db").display());
        let store = Store::connect(&url).await.unwrap();

        assert_eq!(
            store.pricing_settings().await.unwrap(),
            TokenPricingSettings::default()
        );

        let custom = TokenPricingSettings {
            input_per_million: 3.0,
            output_per_million: 15.0,
            cache_read_per_million: 0.3,
            cache_write_per_million: 3.75,
        };
        let saved = store.set_pricing_settings(custom).await.unwrap();
        assert_eq!(saved, custom);

        assert_eq!(store.pricing_settings().await.unwrap(), custom);
    }

    #[tokio::test]
    async fn model_pricing_settings_persist_sorted_and_validate() {
        let directory = tempfile::tempdir().unwrap();
        let url = format!("sqlite://{}", directory.path().join("test.db").display());
        let store = Store::connect(&url).await.unwrap();

        assert!(store.model_pricing_settings().await.unwrap().is_empty());
        let entries = vec![
            ModelTokenPricing {
                model_hash: " z-model ".into(),
                pricing: TokenPricingSettings {
                    input_per_million: 3.0,
                    output_per_million: 15.0,
                    cache_read_per_million: 0.3,
                    cache_write_per_million: 3.75,
                },
            },
            ModelTokenPricing {
                model_hash: "a-model".into(),
                pricing: TokenPricingSettings::default(),
            },
        ];
        let saved = store.set_model_pricing_settings(entries).await.unwrap();
        assert_eq!(saved[0].model_hash, "a-model");
        assert_eq!(saved[1].model_hash, "z-model");
        assert_eq!(store.model_pricing_settings().await.unwrap(), saved);

        let duplicate = vec![
            ModelTokenPricing {
                model_hash: "same".into(),
                pricing: TokenPricingSettings::default(),
            },
            ModelTokenPricing {
                model_hash: " same ".into(),
                pricing: TokenPricingSettings::default(),
            },
        ];
        assert!(store.set_model_pricing_settings(duplicate).await.is_err());
        assert!(store
            .set_model_pricing_settings(vec![ModelTokenPricing {
                model_hash: "invalid".into(),
                pricing: TokenPricingSettings {
                    input_per_million: -1.0,
                    ..TokenPricingSettings::default()
                },
            }])
            .await
            .is_err());
        assert!(store
            .set_model_pricing_settings(vec![ModelTokenPricing {
                model_hash: "invalid".into(),
                pricing: TokenPricingSettings {
                    input_per_million: f64::NAN,
                    ..TokenPricingSettings::default()
                },
            }])
            .await
            .is_err());
    }

    #[tokio::test]
    async fn external_api_requires_a_key_and_persists_its_switch() {
        let directory = tempfile::tempdir().unwrap();
        let url = format!("sqlite://{}", directory.path().join("test.db").display());
        let store = Store::connect(&url).await.unwrap();

        assert_eq!(
            store.external_api_settings().await.unwrap(),
            ExternalApiSettings::default()
        );
        assert!(store
            .set_external_api_settings(ExternalApiSettings {
                enabled: true,
                api_key: String::new(),
            })
            .await
            .is_err());
        let settings = ExternalApiSettings {
            enabled: true,
            api_key: "local-test-key".into(),
        };
        assert_eq!(
            store
                .set_external_api_settings(settings.clone())
                .await
                .unwrap(),
            settings
        );
        assert_eq!(
            Store::connect(&url)
                .await
                .unwrap()
                .external_api_settings()
                .await
                .unwrap(),
            settings
        );
    }
}
