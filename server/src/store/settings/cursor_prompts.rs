//! Persist one atomic snapshot without altering existing mode assets or model settings.
use super::{now_ms, Store};
use crate::{cursor::prompting::CursorPromptSettings, Result};

const KEY: &str = "cursor_prompts";

impl Store {
    pub async fn cursor_prompt_settings(&self) -> Result<CursorPromptSettings> {
        let value = sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM service_settings WHERE setting_key = ?",
        )
        .bind(KEY)
        .fetch_optional(&self.pool)
        .await?;
        let settings: CursorPromptSettings = value
            .map(|value| serde_json::from_str(&value))
            .transpose()?
            .unwrap_or_default();
        settings.validate()?;
        Ok(settings)
    }

    pub async fn set_cursor_prompt_settings(
        &self,
        settings: CursorPromptSettings,
    ) -> Result<CursorPromptSettings> {
        settings.validate()?;
        let value = serde_json::to_string(&settings)?;
        let _write = self.writes.lock().await;
        sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
            .bind(KEY).bind(value).bind(now_ms()).execute(&self.pool).await?;
        Ok(settings)
    }
}
