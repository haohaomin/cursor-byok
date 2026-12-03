//! Model-group timing settings use the existing application settings store.
use super::super::{now_ms, Store};
use crate::{alias::AliasSettings, Result};

impl Store {
    pub async fn alias_settings(&self) -> Result<AliasSettings> {
        let value: Option<String> = sqlx::query_scalar(
            "SELECT value_json FROM service_settings WHERE setting_key = 'model_aliases'",
        )
        .fetch_optional(&self.pool)
        .await?;
        let settings: AliasSettings = value
            .map(|value| serde_json::from_str(&value))
            .transpose()?
            .unwrap_or_default();
        settings.validate()?;
        Ok(settings)
    }

    pub async fn set_alias_settings(&self, settings: &AliasSettings) -> Result<()> {
        settings.validate()?;
        let _write = self.writes.lock().await;
        sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES ('model_aliases', ?, ?)
            ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
            .bind(serde_json::to_string(settings)?).bind(now_ms()).execute(&self.pool).await?;
        Ok(())
    }
}
