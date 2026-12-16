//! Persist independently editable compaction limits in one atomic settings snapshot.
use super::{now_ms, Store};
use crate::{compaction_presets, Result};
use serde::{Deserialize, Serialize};

const TIMEOUT_KEY: &str = "run_compaction";
const OUTPUT_KEY: &str = "run_compaction_output_tokens";
const RESERVE_KEY: &str = "run_compaction_reserve_tokens";
const PROMPT_FILE_KEY: &str = "run_compaction_prompt_file";
const LEGACY_PROMPT_PRESET_KEY: &str = "run_compaction_prompt_preset";
pub const DEFAULT_AUTO_COMPACTION_TIMEOUT_SECS: u64 = 180;
pub const DEFAULT_AUTO_COMPACTION_OUTPUT_TOKENS: u64 = 16_384;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct CompactionSettings {
    pub auto_compaction_timeout_secs: u64,
    pub auto_compaction_output_tokens: u64,
    /// None uses 10% of the model window; a value is an exact token reserve.
    pub auto_compaction_reserve_tokens: Option<u64>,
    /// Selected file in the prompt folder; empty uses built-in Cursor original.
    pub auto_compaction_prompt_file: String,
}

impl Default for CompactionSettings {
    fn default() -> Self {
        Self {
            auto_compaction_timeout_secs: DEFAULT_AUTO_COMPACTION_TIMEOUT_SECS,
            auto_compaction_output_tokens: DEFAULT_AUTO_COMPACTION_OUTPUT_TOKENS,
            auto_compaction_reserve_tokens: None,
            auto_compaction_prompt_file: compaction_presets::DEFAULT_PROMPT_FILE.to_string(),
        }
    }
}

/// Missing fields stay unchanged. Only reserve accepts null, restoring automatic mode.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CompactionSettingsUpdate {
    #[serde(default, deserialize_with = "present_u64")]
    pub auto_compaction_timeout_secs: Option<u64>,
    #[serde(default, deserialize_with = "present_u64")]
    pub auto_compaction_output_tokens: Option<u64>,
    #[serde(default, deserialize_with = "present_optional_u64")]
    pub auto_compaction_reserve_tokens: Option<Option<u64>>,
    #[serde(default, deserialize_with = "present_prompt_file")]
    pub auto_compaction_prompt_file: Option<String>,
}

fn present_prompt_file<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<String>, D::Error> {
    let value = String::deserialize(deserializer)?;
    compaction_presets::validate_prompt_file_selection(&value)
        .map(Some)
        .map_err(serde::de::Error::custom)
}

fn present_optional_u64<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<Option<u64>>, D::Error> {
    Option::<u64>::deserialize(deserializer).map(Some)
}

fn validate_reserve(tokens: u64) -> Result<u64> {
    if !(1..=1_000_000).contains(&tokens) {
        return Err(crate::Error::Config(
            "automatic compaction reserve must be between 1 and 1000000 tokens".into(),
        ));
    }
    Ok(tokens)
}

fn present_u64<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<u64>, D::Error> {
    u64::deserialize(deserializer).map(Some)
}

/// The timeout row owns only the timeout. Output, reserve, and prompt file have
/// their own keys; changing one setting never rewrites or backfills another.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TimeoutSettings {
    auto_compaction_timeout_secs: u64,
}

async fn read_settings<'e>(
    executor: impl sqlx::Executor<'e, Database = sqlx::Sqlite>,
) -> Result<CompactionSettings> {
    let rows = sqlx::query_as::<_, (String, String)>(
        "SELECT setting_key, value_json FROM service_settings WHERE setting_key IN (?, ?, ?, ?, ?)",
    )
    .bind(TIMEOUT_KEY)
    .bind(OUTPUT_KEY)
    .bind(RESERVE_KEY)
    .bind(PROMPT_FILE_KEY)
    .bind(LEGACY_PROMPT_PRESET_KEY)
    .fetch_all(executor)
    .await?;
    let mut settings = CompactionSettings::default();
    let mut has_prompt_file = false;
    let mut legacy_prompt_preset = None;
    for (key, value) in rows {
        if key == TIMEOUT_KEY {
            settings.auto_compaction_timeout_secs =
                serde_json::from_str::<TimeoutSettings>(&value)?
                    .auto_compaction_timeout_secs
                    .clamp(30, 3600);
        } else if key == OUTPUT_KEY {
            settings.auto_compaction_output_tokens =
                serde_json::from_str::<u64>(&value)?.clamp(1024, 65536);
        } else if key == PROMPT_FILE_KEY {
            has_prompt_file = true;
            settings.auto_compaction_prompt_file = serde_json::from_str::<String>(&value)
                .ok()
                .map(|file| compaction_presets::normalize_stored_prompt_file(&file))
                .unwrap_or_default();
        } else if key == LEGACY_PROMPT_PRESET_KEY {
            legacy_prompt_preset = serde_json::from_str::<String>(&value).ok();
        } else {
            settings.auto_compaction_reserve_tokens =
                Some(validate_reserve(serde_json::from_str::<u64>(&value)?)?);
        }
    }
    if !has_prompt_file {
        if let Some(legacy) = legacy_prompt_preset {
            settings.auto_compaction_prompt_file =
                compaction_presets::legacy_preset_selection(&legacy);
        }
    }
    Ok(settings)
}

impl Store {
    pub async fn compaction_settings(&self) -> Result<CompactionSettings> {
        read_settings(&self.pool).await
    }

    pub async fn set_compaction_settings(
        &self,
        update: CompactionSettingsUpdate,
    ) -> Result<CompactionSettings> {
        if let Some(Some(tokens)) = update.auto_compaction_reserve_tokens {
            validate_reserve(tokens)?;
        }
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let timeout = update
            .auto_compaction_timeout_secs
            .map(|seconds| {
                serde_json::to_string(&TimeoutSettings {
                    auto_compaction_timeout_secs: seconds.clamp(30, 3600),
                })
            })
            .transpose()?;
        let output = update
            .auto_compaction_output_tokens
            .map(|tokens| tokens.clamp(1024, 65536).to_string());
        let prompt_file = update
            .auto_compaction_prompt_file
            .as_deref()
            .map(compaction_presets::validate_prompt_file_selection)
            .transpose()?
            .map(|file| serde_json::to_string(&file))
            .transpose()?;
        for (key, value) in [
            (TIMEOUT_KEY, timeout),
            (OUTPUT_KEY, output),
            (PROMPT_FILE_KEY, prompt_file),
        ] {
            if let Some(value) = value {
                sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
                    .bind(key).bind(value).bind(now_ms()).execute(&mut *tx).await?;
            }
        }
        if let Some(reserve) = update.auto_compaction_reserve_tokens {
            if let Some(tokens) = reserve {
                sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
                    .bind(RESERVE_KEY).bind(tokens.to_string()).bind(now_ms())
                    .execute(&mut *tx).await?;
            } else {
                sqlx::query("DELETE FROM service_settings WHERE setting_key = ?")
                    .bind(RESERVE_KEY)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        let settings = read_settings(&mut *tx).await?;
        tx.commit().await?;
        Ok(settings)
    }
}
