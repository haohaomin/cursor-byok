//! Independent channel identity, connection defaults and Cursor publication scope.
use serde::{Deserialize, Serialize};

use super::{normalize_model_input, ModelConfigInput, ModelType};
use crate::{Error, Result};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct ModelChannelInput {
    pub name: String,
    #[serde(rename = "type")]
    pub model_type: ModelType,
    pub base_url: String,
    #[serde(default)]
    pub use_full_url: bool,
    pub api_key: String,
    #[serde(default)]
    pub openai_endpoint: String,
    #[serde(default)]
    pub custom_headers_enabled: bool,
    #[serde(default = "empty_object")]
    pub custom_headers: serde_json::Value,
}

impl ModelChannelInput {
    pub fn normalized(&self) -> Result<Self> {
        let name = self.name.trim();
        if name.is_empty() || name.len() > 256 {
            return Err(Error::Config(
                "channel name must contain 1–256 bytes".into(),
            ));
        }
        let model = normalize_model_input(&self.model_input("channel-validation"))?;
        Ok(Self {
            name: name.into(),
            model_type: model.model_type,
            base_url: model.base_url,
            use_full_url: model.use_full_url,
            api_key: model.api_key,
            openai_endpoint: model.openai_endpoint,
            custom_headers_enabled: model.custom_headers_enabled,
            custom_headers: model.custom_headers,
        })
    }

    pub fn apply_to(&self, model: &mut ModelConfigInput) {
        model.group_name = Some(self.name.clone());
        model.model_type = self.model_type;
        model.base_url = self.base_url.clone();
        model.use_full_url = self.use_full_url;
        model.api_key = self.api_key.clone();
        model.openai_endpoint = self.openai_endpoint.clone();
        model.custom_headers_enabled = self.custom_headers_enabled;
        model.custom_headers = self.custom_headers.clone();
    }

    pub fn model_input(&self, model_id: &str) -> ModelConfigInput {
        ModelConfigInput {
            sort_order: 0,
            display_name: model_id.into(),
            group_name: Some(self.name.clone()),
            model_type: self.model_type,
            base_url: self.base_url.clone(),
            use_full_url: self.use_full_url,
            api_key: self.api_key.clone(),
            tooltip_data: model_id.into(),
            model_id: model_id.into(),
            reasoning_effort: None,
            openai_endpoint: self.openai_endpoint.clone(),
            openai_extra_params_enabled: false,
            openai_extra_params: empty_object(),
            custom_headers_enabled: self.custom_headers_enabled,
            custom_headers: self.custom_headers.clone(),
            strip_images: false,
            anthropic_extra_params_enabled: false,
            anthropic_extra_params: empty_object(),
            context_window_tokens: None,
            max_completion_tokens: None,
            anthropic_max_tokens: None,
            anthropic_thinking_effort: None,
            thinking_budget_tokens: None,
            system_prompt: Default::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct ModelChannel {
    pub id: String,
    pub sort_order: i64,
    #[serde(flatten)]
    pub config: ModelChannelInput,
    pub model_hashes: Vec<String>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum ModelChannelSelection {
    #[default]
    All,
    None,
    Channel {
        channel_id: String,
    },
}

#[derive(Clone, Debug, Serialize)]
pub struct ModelChannelCatalog {
    pub channels: Vec<ModelChannel>,
    pub selection: ModelChannelSelection,
}

fn empty_object() -> serde_json::Value {
    serde_json::json!({})
}

/// One SQLite snapshot for publication, admission and independent alias resolution.
pub struct CursorModelCatalog {
    pub all: Vec<super::ModelConfig>,
    pub published: Vec<super::ModelConfig>,
}
