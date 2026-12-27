//! Channel management and catalog-only connection measurements.
use super::{ControlService, ModelDiscoveryInput};
use crate::{
    model::{
        ModelChannel, ModelChannelCatalog, ModelChannelInput, ModelChannelSelection, ModelConfig,
        ModelConfigInput,
    },
    Result,
};
use serde::Serialize;
use std::time::Instant;

#[derive(Serialize)]
pub struct ChannelDiscovery {
    pub models: Vec<String>,
    pub elapsed_ms: u64,
}

impl ControlService {
    pub async fn channels(&self) -> Result<ModelChannelCatalog> {
        self.store.model_channels().await
    }
    pub async fn create_channel(&self, input: &ModelChannelInput) -> Result<ModelChannel> {
        self.store.create_model_channel(input).await
    }
    pub async fn update_channel(
        &self,
        id: &str,
        input: &ModelChannelInput,
    ) -> Result<ModelChannel> {
        self.store.update_model_channel(id, input).await
    }
    pub async fn delete_channel(&self, id: &str, reviewed: &[String]) -> Result<bool> {
        self.store.delete_model_channel(id, reviewed).await
    }
    pub async fn reorder_channels(&self, ids: &[String]) -> Result<ModelChannelCatalog> {
        self.store.reorder_model_channels(ids).await?;
        self.channels().await
    }
    pub async fn select_channel(
        &self,
        selection: &ModelChannelSelection,
    ) -> Result<ModelChannelCatalog> {
        self.store.select_model_channel(selection).await?;
        self.channels().await
    }
    pub async fn create_channel_models(
        &self,
        id: &str,
        inputs: &[ModelConfigInput],
    ) -> Result<Vec<ModelConfig>> {
        self.store.create_channel_models(id, inputs).await
    }
    pub async fn move_channel_models(
        &self,
        id: Option<&str>,
        hashes: &[String],
    ) -> Result<Vec<ModelConfig>> {
        self.store.move_channel_models(id, hashes).await
    }
    pub async fn channel_reasoning(&self, id: &str, effort: Option<&str>) -> Result<ModelChannel> {
        self.store.set_channel_reasoning(id, effort).await
    }
    pub async fn discover_channel(&self, id: &str) -> Result<ChannelDiscovery> {
        let channel = self.store.model_channel(id).await?;
        let start = Instant::now();
        let result = self
            .discover_models(&ModelDiscoveryInput {
                model_type: channel.config.model_type,
                base_url: channel.config.base_url,
                api_key: channel.config.api_key,
                custom_headers_enabled: channel.config.custom_headers_enabled,
                custom_headers: channel.config.custom_headers,
            })
            .await?;
        Ok(ChannelDiscovery {
            models: result.models,
            elapsed_ms: start.elapsed().as_millis().try_into().unwrap_or(u64::MAX),
        })
    }
}
