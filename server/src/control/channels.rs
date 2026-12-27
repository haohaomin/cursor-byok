//! Channel configuration on the existing desktop HTTP API.
use super::{
    models::{ModelHashes, SaveModels},
    service::ChannelDiscovery,
    ControlService,
};
use crate::{
    model::{
        ModelChannel, ModelChannelCatalog, ModelChannelInput, ModelChannelSelection, ModelConfig,
    },
    Result,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Deserializer};

#[derive(Deserialize)]
pub struct Order {
    pub ids: Vec<String>,
}
#[derive(Deserialize)]
pub struct Move {
    #[serde(deserialize_with = "explicit_optional_string")]
    pub channel_id: Option<String>,
    pub model_hashes: Vec<String>,
}
#[derive(Deserialize)]
pub struct Reasoning {
    #[serde(deserialize_with = "explicit_optional_string")]
    pub effort: Option<String>,
}

// A present null is a deliberate detach/reset. Don't give the serde fields a
// default: an omitted name must be rejected rather than interpreted as null.
fn explicit_optional_string<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<String>, D::Error> {
    Option::<String>::deserialize(deserializer)
}

pub async fn list(State(service): State<ControlService>) -> Result<Json<ModelChannelCatalog>> {
    Ok(Json(service.channels().await?))
}
pub async fn create(
    State(service): State<ControlService>,
    Json(input): Json<ModelChannelInput>,
) -> Result<(StatusCode, Json<ModelChannel>)> {
    Ok((
        StatusCode::CREATED,
        Json(service.create_channel(&input).await?),
    ))
}
pub async fn update(
    State(service): State<ControlService>,
    Path(id): Path<String>,
    Json(input): Json<ModelChannelInput>,
) -> Result<Json<ModelChannel>> {
    Ok(Json(service.update_channel(&id, &input).await?))
}
pub async fn remove(
    State(service): State<ControlService>,
    Path(id): Path<String>,
    Json(review): Json<ModelHashes>,
) -> Result<Response> {
    if !service.delete_channel(&id, &review.model_hashes).await? {
        return Ok((
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "code": "channel_members_changed",
                "message": "Channel members changed. Refresh and review the models before deleting the channel.",
            })),
        ).into_response());
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}
pub async fn reorder(
    State(service): State<ControlService>,
    Json(input): Json<Order>,
) -> Result<Json<ModelChannelCatalog>> {
    Ok(Json(service.reorder_channels(&input.ids).await?))
}
pub async fn select(
    State(service): State<ControlService>,
    Json(input): Json<ModelChannelSelection>,
) -> Result<Json<ModelChannelCatalog>> {
    Ok(Json(service.select_channel(&input).await?))
}
pub async fn create_models(
    State(service): State<ControlService>,
    Path(id): Path<String>,
    Json(input): Json<SaveModels>,
) -> Result<(StatusCode, Json<Vec<ModelConfig>>)> {
    Ok((
        StatusCode::CREATED,
        Json(service.create_channel_models(&id, &input.models).await?),
    ))
}
pub async fn move_models(
    State(service): State<ControlService>,
    Json(input): Json<Move>,
) -> Result<Json<Vec<ModelConfig>>> {
    Ok(Json(
        service
            .move_channel_models(input.channel_id.as_deref(), &input.model_hashes)
            .await?,
    ))
}
pub async fn reasoning(
    State(service): State<ControlService>,
    Path(id): Path<String>,
    Json(input): Json<Reasoning>,
) -> Result<Json<ModelChannel>> {
    Ok(Json(
        service
            .channel_reasoning(&id, input.effort.as_deref())
            .await?,
    ))
}
pub async fn discover(
    State(service): State<ControlService>,
    Path(id): Path<String>,
) -> Result<Json<ChannelDiscovery>> {
    Ok(Json(service.discover_channel(&id).await?))
}
