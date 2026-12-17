//! Persists the desktop theme independently of its changing HTTP port.
use super::{now_ms, Store};
use crate::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ThemePreference {
    #[default]
    System,
    DefaultDark,
    DefaultLight,
}

impl Store {
    pub async fn theme_preference(&self) -> Result<ThemePreference> {
        let value = sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM service_settings WHERE setting_key = 'desktop_theme'",
        )
        .fetch_optional(&self.pool)
        .await?;
        value
            .map(|value| serde_json::from_str(&value).map_err(Into::into))
            .unwrap_or_else(|| Ok(ThemePreference::default()))
    }

    pub async fn set_theme_preference(&self, theme: ThemePreference) -> Result<ThemePreference> {
        let _write = self.writes.lock().await;
        sqlx::query(
            "INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES ('desktop_theme', ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms",
        ).bind(serde_json::to_string(&theme)?).bind(now_ms()).execute(&self.pool).await?;
        Ok(theme)
    }
}
