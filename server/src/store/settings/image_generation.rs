//! Workspace output directory and opt-in for official Cursor image generation; never stores account credentials.
use super::{now_ms, Store};
use crate::Result;
use serde::{Deserialize, Serialize};

const KEY: &str = "cursor_image_generation";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ImageGenerationSettings {
    pub enabled: bool,
    #[serde(default)]
    pub keep_originals: bool,
    #[serde(default = "default_directory")]
    pub output_directory: String,
}

fn default_directory() -> String {
    "assets".into()
}

impl Default for ImageGenerationSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            keep_originals: false,
            output_directory: default_directory(),
        }
    }
}

impl ImageGenerationSettings {
    fn validated(mut self) -> Result<Self> {
        // The server and the client can run different operating systems.
        self.output_directory = self.output_directory.replace('\\', "/");
        for part in self.output_directory.split('/') {
            if !crate::config::valid_path_component(part) {
                return Err(crate::Error::Config(
                    "Image output must be a relative workspace directory with valid folder names"
                        .into(),
                ));
            }
        }
        Ok(self)
    }
}

impl Store {
    pub async fn image_generation_settings(&self) -> Result<ImageGenerationSettings> {
        sqlx::query_scalar::<_, String>(
            "SELECT value_json FROM service_settings WHERE setting_key = ?",
        )
        .bind(KEY)
        .fetch_optional(&self.pool)
        .await?
        .map(|value| serde_json::from_str::<ImageGenerationSettings>(&value))
        .transpose()?
        .unwrap_or_default()
        .validated()
    }

    pub async fn set_image_generation_settings(
        &self,
        settings: ImageGenerationSettings,
    ) -> Result<ImageGenerationSettings> {
        let settings = settings.validated()?;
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
            .set_image_generation_settings(ImageGenerationSettings {
                enabled: true,
                keep_originals: true,
                output_directory: r"design\图标".into(),
            })
            .await
            .unwrap();
        drop(store);
        let store = Store::connect(&url).await.unwrap();
        let saved = store.image_generation_settings().await.unwrap();
        assert!(saved.enabled && saved.keep_originals);
        assert_eq!(saved.output_directory, "design/图标");
        store
            .set_image_generation_settings(ImageGenerationSettings::default())
            .await
            .unwrap();
        assert!(!store.image_generation_settings().await.unwrap().enabled);
    }

    #[tokio::test]
    async fn invalid_directory_does_not_change_the_saved_opt_in_or_path() {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let saved = store.image_generation_settings().await.unwrap();
        assert_eq!(saved.output_directory, "assets");
        assert!(!saved.keep_originals);
        for path in [
            "",
            ".",
            "..",
            "sub/../escape",
            r"sub\..\escape",
            "/outside",
            r"C:\outside",
            r"\\server\share",
            "file:///tmp",
            "a//b",
            "bad.",
            "x/aux.png",
            "x/COM1",
            "a*",
            "b\nc",
            " folder",
            "x/ ",
            "out/",
            &"x".repeat(256),
        ] {
            let settings = ImageGenerationSettings {
                enabled: true,
                output_directory: path.into(),
                ..Default::default()
            };
            assert!(
                store.set_image_generation_settings(settings).await.is_err(),
                "{path:?}"
            );
        }
        assert_eq!(store.image_generation_settings().await.unwrap(), saved);
    }
}
