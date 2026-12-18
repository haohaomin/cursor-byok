//! Explicit opt-in for comparing user-defined model prices within a single channel.
use super::{now_ms, Store};
use crate::Result;

impl Store {
    pub(crate) async fn cheaper_explore(&self) -> Result<bool> {
        let value: Option<String> = sqlx::query_scalar(
            "SELECT value_json FROM service_settings WHERE setting_key = 'cheaper_explore'",
        )
        .fetch_optional(&self.pool)
        .await?;
        Ok(value.as_deref() == Some("true"))
    }

    pub(crate) async fn set_cheaper_explore(&self, enabled: bool) -> Result<()> {
        let _write = self.writes.lock().await;
        sqlx::query(
            "INSERT INTO service_settings(setting_key, value_json, updated_at_ms)
            VALUES ('cheaper_explore', ?, ?) ON CONFLICT(setting_key) DO UPDATE SET
            value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms",
        )
        .bind(enabled.to_string())
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}
