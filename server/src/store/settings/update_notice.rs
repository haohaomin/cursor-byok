//! Claims automatic update notices independently of the desktop HTTP origin.
use super::{now_ms, Store};
use crate::{Error, Result};

impl Store {
    pub async fn claim_update_notice(&self, version: &str) -> Result<bool> {
        if version.trim().is_empty() || version.len() > 128 {
            return Err(Error::Config("invalid update notice version".into()));
        }
        let result = sqlx::query(
            "INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES ('last_notified_update', ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms WHERE service_settings.value_json != excluded.value_json",
        )
        .bind(serde_json::to_string(version)?)
        .bind(now_ms())
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected() != 0)
    }
}
