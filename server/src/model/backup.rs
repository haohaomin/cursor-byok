//! Versioned model backup including independent channels and publication selection.
use super::{ModelChannelInput, ModelChannelSelection, ModelConfigInput};
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ModelBackup {
    pub format: String,
    pub version: u32,
    pub models: Vec<ModelConfigInput>,
    pub channels: Vec<ModelChannelBackup>,
    pub selection: ModelChannelSelection,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ModelChannelBackup {
    pub id: String,
    #[serde(flatten)]
    pub config: ModelChannelInput,
    pub model_hashes: Vec<String>,
}
