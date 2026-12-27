//! Implements model configuration endpoints.
use axum::{
    extract::{Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;

use crate::{
    model::{ModelBackup, ModelConfig, ModelConfigInput},
    Error, Result,
};

use super::{
    ControlService, DiscoveredModels, LegacyModelImportResult, ModelConnectivityResult,
    ModelDiscoveryInput,
};

#[derive(Deserialize)]
pub struct SaveModels {
    pub models: Vec<ModelConfigInput>,
}

#[derive(Deserialize)]
pub struct ModelHashes {
    pub model_hashes: Vec<String>,
}

pub async fn list(State(service): State<ControlService>) -> Result<Json<Vec<ModelConfig>>> {
    Ok(Json(service.models().await?))
}

pub async fn create(
    State(service): State<ControlService>,
    Json(input): Json<SaveModels>,
) -> Result<(StatusCode, Json<Vec<ModelConfig>>)> {
    Ok((
        StatusCode::CREATED,
        Json(service.create_models(&input.models).await?),
    ))
}

pub async fn import_backup(
    State(service): State<ControlService>,
    Json(value): Json<serde_json::Value>,
) -> Result<Json<LegacyModelImportResult>> {
    if value.get("format").and_then(serde_json::Value::as_str) != Some("cursor-byok-models") {
        return Err(Error::Config("unsupported model backup format".into()));
    }
    if value.get("version").and_then(serde_json::Value::as_u64) != Some(2) {
        return Err(Error::Config(
            "unsupported model backup version; expected 2".into(),
        ));
    }
    let input: ModelBackup = serde_json::from_value(value)
        .map_err(|error| Error::Config(format!("invalid model backup: {error}")))?;
    let total = input.models.len();
    let imported = service.import_model_backup(&input).await?;
    Ok(Json(LegacyModelImportResult {
        imported,
        skipped: total - imported,
        total,
    }))
}

pub async fn reorder(
    State(service): State<ControlService>,
    Json(input): Json<ModelHashes>,
) -> Result<Json<Vec<ModelConfig>>> {
    Ok(Json(service.reorder_models(&input.model_hashes).await?))
}

pub async fn remove(
    State(service): State<ControlService>,
    Path(model_hash): Path<String>,
) -> Result<StatusCode> {
    service.delete_model(&model_hash).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn update(
    State(service): State<ControlService>,
    Path(model_hash): Path<String>,
    Json(input): Json<ModelConfigInput>,
) -> Result<Json<ModelConfig>> {
    Ok(Json(service.update_model(&model_hash, &input).await?))
}

pub async fn test(
    State(service): State<ControlService>,
    Path((model_hash, test_id)): Path<(String, String)>,
) -> Result<Json<ModelConnectivityResult>> {
    Ok(Json(service.test_model(&model_hash, &test_id).await?))
}

pub async fn cancel(
    State(service): State<ControlService>,
    Path((_model_hash, test_id)): Path<(String, String)>,
) -> Result<StatusCode> {
    service.cancel_model_test(&test_id);
    Ok(StatusCode::NO_CONTENT)
}

pub async fn discover(
    State(service): State<ControlService>,
    Json(input): Json<ModelDiscoveryInput>,
) -> Result<Json<DiscoveredModels>> {
    Ok(Json(service.discover_models(&input).await?))
}

pub async fn import_v0049(
    State(service): State<ControlService>,
) -> Result<Json<LegacyModelImportResult>> {
    Ok(Json(service.import_v0049_models().await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LegacyImportConfirmation {
    #[serde(default)]
    preview_ticket: String,
}

pub async fn confirm_v0049(
    State(service): State<ControlService>,
    Json(input): Json<LegacyImportConfirmation>,
) -> Result<Response> {
    Ok(match service.confirm_v0049_models(&input.preview_ticket).await? {
        Some(imported) => Json(imported).into_response(),
        None => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "code": "legacy_import_preview_stale",
                "message": "Legacy configuration changed or its preview expired; preview it again before importing.",
            })),
        )
            .into_response(),
    })
}

pub async fn preview_v0049(State(service): State<ControlService>) -> Result<Response> {
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(service.preview_v0049_models().await?),
    )
        .into_response())
}

pub async fn export_backup(State(service): State<ControlService>) -> Result<Json<ModelBackup>> {
    Ok(Json(service.export_model_backup().await?))
}
