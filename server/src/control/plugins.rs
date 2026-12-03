//! Exposes plugin discovery, resource lifecycle, model sync, and runtime endpoints.
use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use url::Url;

use crate::{
    plugin::{
        ImportResponse, OAuthBeginResponse, OAuthPollResponse, PluginDescriptor,
        PluginRuntimeStatus,
    },
    Result,
};

use super::ControlService;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct InstallPluginInput {
    path: std::path::PathBuf,
    ticket: String,
    replace_plugin_id: Option<String>,
}

pub async fn install(
    State(service): State<ControlService>,
    headers: HeaderMap,
    Json(input): Json<InstallPluginInput>,
) -> Response {
    if !same_origin_desktop_request(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if !service
        .plugin_install_authorizer()
        .take(&input.path, &input.ticket)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let install_path = input.path.clone();
    match service
        .install_plugin(input.path, input.replace_plugin_id)
        .await
    {
        Ok(crate::plugin::InstallPluginResponse::Exists { id, name }) => {
            service
                .plugin_install_authorizer()
                .restore(&install_path, input.ticket.clone());
            Json(serde_json::json!({
                "status": "exists",
                "id": id,
                "name": name,
                "ticket": input.ticket,
            }))
            .into_response()
        }
        Ok(crate::plugin::InstallPluginResponse::Busy) => {
            service
                .plugin_install_authorizer()
                .restore(&install_path, input.ticket);
            Json(crate::plugin::InstallPluginResponse::Busy).into_response()
        }
        Ok(result) => Json(result).into_response(),
        Err(error) => {
            service
                .plugin_install_authorizer()
                .restore(&install_path, input.ticket);
            error.into_response()
        }
    }
}

/// The directory picker is native, but the follow-up install is HTTP. Require
/// the browser to be the same local origin as the bound management server so
/// a different localhost/private-network page cannot submit an arbitrary path.
fn same_origin_desktop_request(headers: &HeaderMap) -> bool {
    let Some(origin) = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let Some(host) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let Ok(origin) = Url::parse(origin) else {
        return false;
    };
    origin.scheme() == "http"
        && origin.username().is_empty()
        && origin.password().is_none()
        && origin.path() == "/"
        && origin.query().is_none()
        && origin.fragment().is_none()
        && origin.host_str().is_some()
        && origin.port_or_known_default().is_some()
        && origin.authority() == host
        && headers
            .get("sec-fetch-site")
            .is_none_or(|value| value.as_bytes() == b"same-origin")
}

pub async fn list(State(service): State<ControlService>) -> Result<Json<Vec<PluginDescriptor>>> {
    Ok(Json(service.plugins().await))
}

pub async fn remove(
    State(service): State<ControlService>,
    Path(plugin_id): Path<String>,
) -> Result<StatusCode> {
    service.remove_plugin_configuration(&plugin_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn oauth_begin(
    State(service): State<ControlService>,
    Path((plugin_id, resource_type, method_id)): Path<(String, String, String)>,
) -> Result<Json<OAuthBeginResponse>> {
    Ok(Json(
        service
            .plugin_oauth_begin(&plugin_id, &resource_type, &method_id)
            .await?,
    ))
}

pub async fn oauth_poll(
    State(service): State<ControlService>,
    Path(session_id): Path<String>,
) -> Result<Json<OAuthPollResponse>> {
    Ok(Json(service.plugin_oauth_poll(&session_id).await?))
}

pub async fn import(
    State(service): State<ControlService>,
    Path((plugin_id, resource_type)): Path<(String, String)>,
    Json(files): Json<serde_json::Value>,
) -> Result<Json<ImportResponse>> {
    Ok(Json(
        service
            .plugin_import(&plugin_id, &resource_type, files)
            .await?,
    ))
}

/// 以附件形式返回账号资源导出文件,便于浏览器直接下载。
pub async fn export_resources(
    State(service): State<ControlService>,
    Path((plugin_id, resource_type)): Path<(String, String)>,
) -> Result<axum::response::Response> {
    let value = service
        .plugin_export_resources(&plugin_id, &resource_type)
        .await?;
    let body = serde_json::to_vec_pretty(&value)?;
    let response = axum::response::Response::builder()
        .header(axum::http::header::CONTENT_TYPE, "application/json")
        .header(
            axum::http::header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{plugin_id}-{resource_type}.json\""),
        )
        .body(axum::body::Body::from(body))
        .expect("static export response");
    Ok(response)
}

pub async fn refresh_resource(
    State(service): State<ControlService>,
    Path((plugin_id, resource_type, resource_id)): Path<(String, String, String)>,
) -> Result<StatusCode> {
    service
        .plugin_refresh_resource(&plugin_id, &resource_type, &resource_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn action(
    State(service): State<ControlService>,
    Path((plugin_id, resource_type, resource_id, action_id)): Path<(
        String,
        String,
        String,
        String,
    )>,
    Json(input): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    Ok(Json(
        service
            .plugin_resource_action(&plugin_id, &resource_type, &resource_id, &action_id, input)
            .await?,
    ))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResourceEnabledInput {
    enabled: bool,
}

pub async fn set_daily_action_enabled(
    State(service): State<ControlService>,
    Path((plugin, kind, id, action)): Path<(String, String, String, String)>,
    Json(input): Json<ResourceEnabledInput>,
) -> Result<Json<serde_json::Value>> {
    Ok(Json(
        service
            .plugin_set_daily_action_enabled(&plugin, &kind, &id, &action, input.enabled)
            .await?,
    ))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResourceSelectionInput {
    resource_id: String,
}

pub async fn set_resource_selection(
    State(service): State<ControlService>,
    Path((plugin, kind)): Path<(String, String)>,
    Json(input): Json<ResourceSelectionInput>,
) -> Result<StatusCode> {
    service
        .plugin_set_resource_selection(&plugin, &kind, &input.resource_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn set_resource_auto_switch(
    State(service): State<ControlService>,
    Path((plugin, kind)): Path<(String, String)>,
    Json(input): Json<ResourceEnabledInput>,
) -> Result<StatusCode> {
    service
        .plugin_set_resource_auto_switch(&plugin, &kind, input.enabled)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn set_resource_enabled(
    State(service): State<ControlService>,
    Path((plugin_id, resource_type, resource_id)): Path<(String, String, String)>,
    Json(input): Json<ResourceEnabledInput>,
) -> Result<StatusCode> {
    service
        .plugin_set_resource_enabled(&plugin_id, &resource_type, &resource_id, input.enabled)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn delete_resource(
    State(service): State<ControlService>,
    Path((plugin_id, resource_type, resource_id)): Path<(String, String, String)>,
) -> Result<StatusCode> {
    service
        .plugin_delete_resource(&plugin_id, &resource_type, &resource_id)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn sync_models(
    State(service): State<ControlService>,
    Path((plugin_id, provider_id)): Path<(String, String)>,
) -> Result<Json<serde_json::Value>> {
    let count = service.plugin_sync_models(&plugin_id, &provider_id).await?;
    Ok(Json(serde_json::json!({ "models": count })))
}

pub async fn set_model_enabled(
    State(service): State<ControlService>,
    Path((plugin_id, provider_id)): Path<(String, String)>,
    Json(input): Json<serde_json::Value>,
) -> Result<StatusCode> {
    let model_id = input
        .get("modelId")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| crate::Error::Config("modelId must be a string".into()))?;
    let enabled = input
        .get("enabled")
        .and_then(serde_json::Value::as_bool)
        .ok_or_else(|| crate::Error::Config("enabled must be a boolean".into()))?;
    service
        .plugin_set_model_enabled(&plugin_id, &provider_id, model_id, enabled)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn runtime_status(
    State(service): State<ControlService>,
) -> Result<Json<PluginRuntimeStatus>> {
    Ok(Json(service.plugin_runtime_status()))
}

pub async fn initialize_runtime(
    State(service): State<ControlService>,
) -> Result<Json<PluginRuntimeStatus>> {
    Ok(Json(service.initialize_plugin_runtime().await?))
}

pub async fn cancel_runtime_initialization(
    State(service): State<ControlService>,
) -> Result<Json<PluginRuntimeStatus>> {
    Ok(Json(service.cancel_plugin_runtime_initialization()))
}

pub async fn reset(State(service): State<ControlService>) -> Result<Json<PluginRuntimeStatus>> {
    Ok(Json(service.reset_plugins().await?))
}
