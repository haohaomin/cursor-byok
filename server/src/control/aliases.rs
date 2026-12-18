//! Model-group configuration endpoints on the existing desktop HTTP boundary.
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use serde::Deserialize;

use super::ControlService;
use crate::{
    alias::{Alias, AliasInput, AliasSettings, AliasSettingsPatch},
    Error, Result,
};

#[derive(Deserialize)]
pub struct AliasOrder {
    pub ids: Vec<String>,
}

pub async fn list(State(service): State<ControlService>) -> Result<Json<Vec<Alias>>> {
    Ok(Json(service.aliases().await?))
}

pub async fn create(
    State(service): State<ControlService>,
    Json(input): Json<AliasInput>,
) -> Result<(StatusCode, Json<Alias>)> {
    Ok((
        StatusCode::CREATED,
        Json(service.create_alias(&input).await?),
    ))
}

pub async fn update(
    State(service): State<ControlService>,
    Path(id): Path<String>,
    Json(input): Json<AliasInput>,
) -> Result<Json<Alias>> {
    Ok(Json(service.update_alias(&id, &input).await?))
}

pub async fn remove(
    State(service): State<ControlService>,
    Path(id): Path<String>,
) -> Result<StatusCode> {
    service.delete_alias(&id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn reorder(
    State(service): State<ControlService>,
    Json(input): Json<AliasOrder>,
) -> Result<Json<Vec<Alias>>> {
    Ok(Json(service.reorder_aliases(&input.ids).await?))
}

pub async fn settings(State(service): State<ControlService>) -> Result<Json<AliasSettings>> {
    Ok(Json(service.alias_settings().await?))
}

pub async fn save_settings(
    State(service): State<ControlService>,
    Json(input): Json<AliasSettings>,
) -> Result<Json<AliasSettings>> {
    Ok(Json(service.set_alias_settings(&input).await?))
}

pub(super) async fn patch_settings(
    State(service): State<ControlService>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<AliasSettings>> {
    if !body.is_object() {
        return Err(Error::Config(
            "Model group timing changes must be a JSON object with named fields".into(),
        ));
    }
    let patch: AliasSettingsPatch = serde_json::from_value(body)?;
    Ok(Json(service.patch_alias_settings(patch).await?))
}

pub async fn metrics(
    State(service): State<ControlService>,
) -> Result<Json<Vec<crate::model::ModelAliasMetrics>>> {
    Ok(Json(service.alias_metrics().await?))
}
