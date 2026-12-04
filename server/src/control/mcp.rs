//! MCP management uses the same local HTTP origin, without writing Cursor files.
use std::net::SocketAddr;

use axum::{
    extract::State,
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};

use crate::{
    mcp::Gateway,
    store::{McpBackendInput, McpSettings, McpSettingsInput},
    Error, Result,
};

#[derive(Clone)]
struct Management {
    gateway: Gateway,
    endpoint: String,
}

pub(crate) fn router(gateway: Gateway, address: SocketAddr) -> Router {
    Router::new()
        .route("/__byok-api__/api/mcp", get(settings).put(save))
        .route("/__byok-api__/api/mcp/test", post(test))
        .route("/__byok-api__/api/mcp/config", get(config))
        .with_state(Management {
            gateway,
            endpoint: format!("http://{address}/byok/mcp"),
        })
}

async fn settings(State(state): State<Management>) -> Result<Json<McpSettings>> {
    Ok(Json(state.gateway.store.mcp_settings().await?))
}

async fn save(
    State(state): State<Management>,
    Json(input): Json<McpSettingsInput>,
) -> Result<Json<McpSettings>> {
    for backend in &input.backends {
        if backend.url.trim() == state.endpoint {
            return Err(Error::Config(
                "The MCP gateway cannot use itself as a backend".into(),
            ));
        }
    }
    Ok(Json(state.gateway.store.set_mcp_settings(input).await?))
}

async fn test(
    State(state): State<Management>,
    Json(input): Json<McpBackendInput>,
) -> Result<Json<Value>> {
    if input.url.trim() == state.endpoint {
        return Err(Error::Config(
            "The MCP gateway cannot use itself as a backend".into(),
        ));
    }
    Ok(Json(serde_json::to_value(
        state.gateway.test_backend(input).await?,
    )?))
}

async fn config(State(state): State<Management>) -> Result<impl axum::response::IntoResponse> {
    let config = state.gateway.store.mcp_config().await?;
    if config.token.is_empty() {
        return Err(Error::Config(
            "Save MCP gateway settings before exporting configuration".into(),
        ));
    }
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(
            json!({"mcpServers":{"cursor-byok-gateway":{"url":state.endpoint,"headers":{"Authorization":format!("Bearer {}", config.token)}}}}),
        ),
    ))
}
