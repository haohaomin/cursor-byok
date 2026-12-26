//! Imports model definitions from the v0.0.49 YAML configuration.
use std::{collections::HashSet, path::Path};

use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::{
    model::{
        model_hash, normalize_model_input, normalize_request_url, validate_headers,
        ModelConfigInput, ModelType, OPENAI_CHAT_ENDPOINT, OPENAI_RESPONSES_ENDPOINT,
    },
    Error, Result,
};

use super::{models::insert_model, now_ms, Store};

pub struct LegacyModelImportPlan {
    pub models: Vec<LegacyModelImportEntry>,
}

pub struct LegacyModelImportEntry {
    pub model_hash: String,
    pub input: ModelConfigInput,
    pub existing: bool,
}

pub struct LegacyModelImportOutcome {
    pub imported: usize,
    pub skipped: usize,
    pub total: usize,
}

#[derive(Default, Deserialize)]
struct LegacyConfig {
    #[serde(rename = "modelAdapters", default)]
    model_adapters: Vec<LegacyModel>,
}

#[derive(Default, Deserialize)]
struct LegacyModel {
    #[serde(default)]
    sort: i64,
    #[serde(rename = "displayName", default)]
    display_name: String,
    #[serde(rename = "type", default)]
    model_type: String,
    #[serde(rename = "baseURL", default)]
    base_url: String,
    #[serde(rename = "apiKey", default)]
    api_key: String,
    #[serde(rename = "tooltipData", default)]
    tooltip_data: String,
    #[serde(rename = "modelID", default)]
    model_id: String,
    #[serde(rename = "reasoningEffort", default)]
    reasoning_effort: String,
    #[serde(rename = "openAIEndpoint", default)]
    openai_endpoint: String,
    #[serde(rename = "openAIExtraParamsEnabled", default)]
    openai_extra_params_enabled: bool,
    #[serde(rename = "openAIExtraParamsJSON", default)]
    openai_extra_params_json: String,
    #[serde(rename = "customHeadersEnabled", default)]
    custom_headers_enabled: bool,
    #[serde(rename = "customHeadersJSON", default)]
    custom_headers_json: String,
    #[serde(rename = "anthropicExtraParamsEnabled", default)]
    anthropic_extra_params_enabled: bool,
    #[serde(rename = "anthropicExtraParamsJSON", default)]
    anthropic_extra_params_json: String,
    #[serde(rename = "contextWindowTokens", default)]
    context_window_tokens: u64,
    #[serde(rename = "maxCompletionTokens", default)]
    max_completion_tokens: u64,
    #[serde(rename = "anthropicMaxTokens", default)]
    anthropic_max_tokens: u64,
    #[serde(rename = "anthropicThinkingEffort", default)]
    anthropic_thinking_effort: String,
    #[serde(rename = "thinkingBudgetTokens", default)]
    thinking_budget_tokens: u64,
}

impl LegacyModelImportPlan {
    fn parse(raw: &[u8]) -> Result<Self> {
        let inputs = parse_v0049_model_config(raw)?;
        let mut seen = HashSet::with_capacity(inputs.len());
        let mut models = Vec::with_capacity(inputs.len());
        for input in inputs {
            let input = normalize_model_input(&input)?;
            let hash = model_hash(&input)?;
            if seen.insert(hash.clone()) {
                models.push(LegacyModelImportEntry {
                    existing: false,
                    model_hash: hash,
                    input,
                });
            }
        }
        Ok(Self { models })
    }

    async fn mark_existing<'a>(&mut self, db: impl sqlx::SqliteExecutor<'a>) -> Result<()> {
        let existing = sqlx::query_scalar::<_, String>("SELECT model_hash FROM model_configs")
            .fetch_all(db)
            .await?
            .into_iter()
            .collect::<HashSet<_>>();
        for model in &mut self.models {
            model.existing = existing.contains(&model.model_hash);
        }
        Ok(())
    }

    fn fingerprint(&self, raw: &[u8]) -> [u8; 32] {
        // File bytes fix the row order. Bind each row's displayed action, not just the totals.
        let mut hash = Sha256::new().chain_update(Sha256::digest(raw));
        for model in &self.models {
            hash.update([u8::from(model.existing)]);
        }
        hash.finalize().into()
    }

    async fn insert_missing(
        self,
        mut tx: sqlx::Transaction<'_, sqlx::Sqlite>,
    ) -> Result<LegacyModelImportOutcome> {
        let total = self.models.len();
        let now = now_ms();
        let mut order: i64 =
            sqlx::query_scalar("SELECT COALESCE(MAX(sort_order), 0) FROM model_configs")
                .fetch_one(&mut *tx)
                .await?;
        let mut imported = 0;
        for mut model in self.models.into_iter().filter(|m| !m.existing) {
            order = order
                .checked_add(1)
                .ok_or_else(|| Error::Store("model sort order overflow".into()))?;
            model.input.sort_order = order;
            insert_model(&mut tx, &model.model_hash, &model.input, now).await?;
            imported += 1;
        }
        tx.commit().await?;
        Ok(LegacyModelImportOutcome {
            imported,
            skipped: total - imported,
            total,
        })
    }
}

impl Store {
    pub async fn preview_v0049_model_config(&self, path: &Path) -> Result<LegacyModelImportPlan> {
        let (plan, _) = self.preview_v0049_model_snapshot(path).await?;
        Ok(plan)
    }

    pub(crate) async fn preview_v0049_model_snapshot(
        &self,
        path: &Path,
    ) -> Result<(LegacyModelImportPlan, [u8; 32])> {
        let raw = read_v0049_model_config(path)?;
        let mut plan = LegacyModelImportPlan::parse(&raw)?;
        plan.mark_existing(&self.pool).await?;
        let fingerprint = plan.fingerprint(&raw);
        Ok((plan, fingerprint))
    }

    pub async fn import_v0049_model_config(&self, path: &Path) -> Result<LegacyModelImportOutcome> {
        let mut plan = LegacyModelImportPlan::parse(&read_v0049_model_config(path)?)?;
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        plan.mark_existing(&mut *tx).await?;
        plan.insert_missing(tx).await
    }

    pub(crate) async fn import_v0049_model_snapshot(
        &self,
        path: &Path,
        fingerprint: [u8; 32],
    ) -> Result<Option<LegacyModelImportOutcome>> {
        let Ok(raw) = read_v0049_model_config(path) else {
            return Ok(None);
        };
        // A missing or invalid file cannot be the one successfully previewed.
        let Ok(mut plan) = LegacyModelImportPlan::parse(&raw) else {
            return Ok(None);
        };
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        plan.mark_existing(&mut *tx).await?;
        if plan.fingerprint(&raw) != fingerprint {
            return Ok(None);
        }
        plan.insert_missing(tx).await.map(Some)
    }
}

fn read_v0049_model_config(path: &Path) -> Result<Vec<u8>> {
    match std::fs::read(path) {
        Ok(raw) => Ok(raw),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(Error::Config("v0.0.49 config not found".into()))
        }
        Err(error) => Err(error.into()),
    }
}

fn parse_v0049_model_config(raw: &[u8]) -> Result<Vec<ModelConfigInput>> {
    let legacy: LegacyConfig = serde_yaml::from_slice(raw)
        .map_err(|_| Error::Config("invalid v0.0.49 configuration YAML".into()))?;
    if legacy.model_adapters.is_empty() {
        return Err(Error::Config(
            "v0.0.49 config contains no model adapters".into(),
        ));
    }
    legacy.model_adapters.into_iter().map(model_input).collect()
}

fn model_input(model: LegacyModel) -> Result<ModelConfigInput> {
    let model_type = match model.model_type.trim().to_ascii_lowercase().as_str() {
        "openai" => ModelType::OpenAi,
        "anthropic" => ModelType::Anthropic,
        value => {
            return Err(Error::Config(format!(
                "unsupported v0.0.49 model type: {value}"
            )))
        }
    };
    let (base_url, openai_endpoint, use_full_url) =
        legacy_request_configuration(model_type, &model.base_url, &model.openai_endpoint)?;
    Ok(ModelConfigInput {
        sort_order: model.sort,
        display_name: model.display_name.clone(),
        group_name: None,
        model_type,
        base_url,
        use_full_url,
        api_key: model.api_key,
        tooltip_data: if model.tooltip_data.trim().is_empty() {
            model.display_name
        } else {
            model.tooltip_data
        },
        model_id: model.model_id,
        reasoning_effort: optional_string(model.reasoning_effort),
        openai_endpoint,
        openai_extra_params_enabled: model.openai_extra_params_enabled,
        openai_extra_params: json_draft(
            model_type == ModelType::OpenAi && model.openai_extra_params_enabled,
            json_object(&model.openai_extra_params_json),
        )?,
        custom_headers_enabled: model.custom_headers_enabled,
        strip_images: false,
        custom_headers: json_draft(
            model.custom_headers_enabled,
            json_object(&model.custom_headers_json).and_then(|headers| {
                validate_headers(&headers)?;
                Ok(headers)
            }),
        )?,
        anthropic_extra_params_enabled: model.anthropic_extra_params_enabled,
        anthropic_extra_params: json_draft(
            model_type == ModelType::Anthropic && model.anthropic_extra_params_enabled,
            json_object(&model.anthropic_extra_params_json),
        )?,
        context_window_tokens: positive(model.context_window_tokens),
        max_completion_tokens: positive(model.max_completion_tokens),
        anthropic_max_tokens: positive(model.anthropic_max_tokens),
        anthropic_thinking_effort: optional_string(model.anthropic_thinking_effort),
        thinking_budget_tokens: positive(model.thinking_budget_tokens),
        system_prompt: Default::default(),
    })
}

fn legacy_request_configuration(
    model_type: ModelType,
    base_url: &str,
    openai_endpoint: &str,
) -> Result<(String, String, bool)> {
    let base_url = normalize_request_url(base_url)?;
    match model_type {
        ModelType::Anthropic => {
            let use_full_url = url_path_ends_with(&base_url, "/messages");
            Ok((base_url, String::new(), use_full_url))
        }
        ModelType::OpenAi => {
            let detected = openai_protocol_from_url(&base_url);
            let configured = match openai_endpoint.trim() {
                "" | OPENAI_RESPONSES_ENDPOINT => OPENAI_RESPONSES_ENDPOINT,
                OPENAI_CHAT_ENDPOINT => OPENAI_CHAT_ENDPOINT,
                "/custom" => OPENAI_CHAT_ENDPOINT,
                value => {
                    return Err(Error::Config(format!(
                        "unsupported v0.0.49 OpenAI endpoint: {value}"
                    )))
                }
            };
            let protocol = detected.unwrap_or(configured);
            let use_full_url = detected.is_some() || openai_endpoint.trim() == "/custom";
            Ok((base_url, protocol.into(), use_full_url))
        }
    }
}

fn openai_protocol_from_url(value: &str) -> Option<&'static str> {
    let url = reqwest::Url::parse(value).ok()?;
    let path = url.path().trim_end_matches('/');
    if path.to_ascii_lowercase().ends_with("/responses") {
        Some(OPENAI_RESPONSES_ENDPOINT)
    } else if path.to_ascii_lowercase().ends_with("/chat/completions") {
        Some(OPENAI_CHAT_ENDPOINT)
    } else {
        None
    }
}

fn url_path_ends_with(value: &str, suffix: &str) -> bool {
    reqwest::Url::parse(value).is_ok_and(|url| {
        url.path()
            .trim_end_matches('/')
            .to_ascii_lowercase()
            .ends_with(suffix)
    })
}

fn json_draft(enabled: bool, parsed: Result<serde_json::Value>) -> Result<serde_json::Value> {
    // A disabled draft can be unfinished. Only enabled fields must pass validation.
    match parsed {
        Err(_) if !enabled => Ok(serde_json::json!({})),
        result => result,
    }
}

fn json_object(value: &str) -> Result<serde_json::Value> {
    if value.trim().is_empty() {
        return Ok(serde_json::json!({}));
    }
    let value: serde_json::Value = serde_json::from_str(value)?;
    if value.is_object() {
        Ok(value)
    } else {
        Err(Error::Config(
            "v0.0.49 model JSON fields must be objects".into(),
        ))
    }
}

fn positive(value: u64) -> Option<u64> {
    (value > 0).then_some(value)
}

fn optional_string(value: String) -> Option<String> {
    (!value.trim().is_empty()).then_some(value)
}
