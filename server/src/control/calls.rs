//! Implements provider call inspection endpoints.
use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::Deserialize;

use crate::{local_app::CursorHistoryLookup, Result};

use super::{CallDetail, CallSummary, ControlService};

#[derive(Deserialize)]
pub struct CallQuery {
    #[serde(default = "default_limit")]
    limit: i64,
}

pub async fn list(
    State(service): State<ControlService>,
    Query(query): Query<CallQuery>,
) -> Result<Json<Vec<CallSummary>>> {
    Ok(Json(service.calls(query.limit).await?))
}

pub async fn detail(
    State(service): State<ControlService>,
    Path(call_id): Path<String>,
) -> Result<Json<CallDetail>> {
    Ok(Json(service.call(&call_id).await?))
}

pub async fn cursor_history(
    State(service): State<ControlService>,
    Path(call_id): Path<String>,
) -> Result<Json<CursorHistoryLookup>> {
    Ok(Json(service.cursor_history(&call_id).await?))
}

fn default_limit() -> i64 {
    100
}
