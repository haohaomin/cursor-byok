//! One opt-in for official Cursor image generation; never stores account credentials.
use super::{now_ms, Store};
use crate::Result;
use serde::{Deserialize, Serialize};

const KEY: &str = "cursor_image_generation";

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ImageGenerationSettings {
    pub enabled: bool,
}

impl Store {
    pub async fn image_generation_settings(&self) -> Result<ImageGenerationSettings> {
        sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM service_settings WHERE setting_key = ?",
        )
        .bind(KEY)
        .fetch_optional(&self.pool)
        .await?
        .map(|value| serde_json::from_str(&value).map_err(Into::into))
        .unwrap_or_else(|| Ok(ImageGenerationSettings::default()))
    }

    pub async fn set_image_generation_settings(
        &self,
        settings: ImageGenerationSettings,
    ) -> Result<ImageGenerationSettings> {
        let value = serde_json::to_string(&settings)?;
        let _write = self.writes.lock().await;
        sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
            .bind(KEY).bind(value).bind(now_ms()).execute(&self.pool).await?;
        Ok(settings)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn opt_in_survives_reopen_and_can_be_disabled() {
        let temp = tempfile::tempdir().unwrap();
        let url = format!("sqlite://{}", temp.path().join("settings.db").display());
        let store = Store::connect(&url).await.unwrap();
        assert!(!store.image_generation_settings().await.unwrap().enabled);
        store
            .set_image_generation_settings(ImageGenerationSettings { enabled: true })
            .await
            .unwrap();
        drop(store);
        let store = Store::connect(&url).await.unwrap();
        assert!(store.image_generation_settings().await.unwrap().enabled);
        store
            .set_image_generation_settings(ImageGenerationSettings::default())
            .await
            .unwrap();
        assert!(!store.image_generation_settings().await.unwrap().enabled);
    }
}
