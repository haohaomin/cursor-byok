//! Model-group timing settings use the existing application settings store.
use super::super::{now_ms, Store};
use crate::{
    alias::{AliasSettings, AliasSettingsPatch},
    Result,
};
use sqlx::{Executor, Sqlite};

impl Store {
    pub async fn alias_settings(&self) -> Result<AliasSettings> {
        read_alias_settings(&self.pool).await
    }

    pub async fn set_alias_settings(&self, settings: &AliasSettings) -> Result<()> {
        settings.validate()?;
        let _write = self.writes.lock().await;
        write_alias_settings(&self.pool, settings).await
    }

    pub(crate) async fn patch_alias_settings(
        &self,
        patch: AliasSettingsPatch,
    ) -> Result<AliasSettings> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let current = read_alias_settings(&mut *tx).await?;
        let saved = patch.merge(&current);
        saved.validate()?;
        if saved != current {
            write_alias_settings(&mut *tx, &saved).await?;
        }
        tx.commit().await?;
        Ok(saved)
    }
}

async fn read_alias_settings<'e>(
    executor: impl Executor<'e, Database = Sqlite>,
) -> Result<AliasSettings> {
    let value: Option<String> = sqlx::query_scalar(
        "SELECT value_json FROM service_settings WHERE setting_key = 'model_aliases'",
    )
    .fetch_optional(executor)
    .await?;
    let settings: AliasSettings = value
        .map(|value| serde_json::from_str(&value))
        .transpose()?
        .unwrap_or_default();
    settings.validate()?;
    Ok(settings)
}

async fn write_alias_settings<'e>(
    executor: impl Executor<'e, Database = Sqlite>,
    settings: &AliasSettings,
) -> Result<()> {
    sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES ('model_aliases', ?, ?)
        ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
        .bind(serde_json::to_string(settings)?)
        .bind(now_ms())
        .execute(executor)
        .await?;
    Ok(())
}
