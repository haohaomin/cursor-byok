//! Persist the application API gate and secret as one atomic settings snapshot.
use serde::{Deserialize, Serialize};

use super::{now_ms, Store};
use crate::{Error, Result};

const SETTINGS_KEY: &str = "app_api";

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AppApiAuthMethod {
    #[default]
    Bearer,
    XApiKey,
}

/// Public settings never return the stored credential.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct AppApiSettings {
    pub enabled: bool,
    pub auth_required: bool,
    pub auth_method: AppApiAuthMethod,
    pub has_api_key: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppApiSettingsInput {
    pub enabled: bool,
    pub auth_required: bool,
    pub auth_method: AppApiAuthMethod,
    /// Omitted preserves the current key; empty clears it. Null is invalid.
    #[serde(default, deserialize_with = "present_string")]
    pub api_key: Option<String>,
}

fn present_string<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AppApiConfig {
    pub enabled: bool,
    pub auth_required: bool,
    pub auth_method: AppApiAuthMethod,
    pub api_key: String,
}

impl AppApiConfig {
    fn view(&self) -> AppApiSettings {
        AppApiSettings {
            enabled: self.enabled,
            auth_required: self.auth_required,
            auth_method: self.auth_method,
            has_api_key: !self.api_key.is_empty(),
        }
    }

    fn validate(&self) -> Result<()> {
        if !self.api_key.bytes().all(|byte| byte.is_ascii_graphic()) {
            return Err(Error::Config(
                "App API key must use visible ASCII characters without spaces".into(),
            ));
        }
        if self.enabled && self.auth_required && self.api_key.is_empty() {
            return Err(Error::Config(
                "App API authentication requires a key".into(),
            ));
        }
        Ok(())
    }
}

async fn read_config<'e>(
    executor: impl sqlx::Executor<'e, Database = sqlx::Sqlite>,
) -> Result<AppApiConfig> {
    let value: Option<String> =
        sqlx::query_scalar("SELECT value_json FROM service_settings WHERE setting_key = ?")
            .bind(SETTINGS_KEY)
            .fetch_optional(executor)
            .await?;
    let Some(value) = value else {
        return Ok(AppApiConfig::default());
    };
    let config: AppApiConfig = serde_json::from_str(&value)
        .map_err(|_| Error::Store("invalid App API settings".into()))?;
    config
        .validate()
        .map_err(|_| Error::Store("invalid App API settings".into()))?;
    Ok(config)
}

impl Store {
    pub(crate) async fn app_api_config(&self) -> Result<AppApiConfig> {
        read_config(&self.pool).await
    }

    pub async fn app_api_settings(&self) -> Result<AppApiSettings> {
        Ok(self.app_api_config().await?.view())
    }

    pub async fn set_app_api_settings(&self, input: AppApiSettingsInput) -> Result<AppApiSettings> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let api_key = match input.api_key {
            Some(key) => key,
            None => read_config(&mut *tx).await?.api_key,
        };
        let config = AppApiConfig {
            enabled: input.enabled,
            auth_required: input.auth_required,
            auth_method: input.auth_method,
            api_key,
        };
        config.validate()?;
        sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
            .bind(SETTINGS_KEY).bind(serde_json::to_string(&config)?).bind(now_ms())
            .execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(config.view())
    }
}
