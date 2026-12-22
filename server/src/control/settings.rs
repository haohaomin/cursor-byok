//! Implements settings management endpoints.
use crate::Result;
use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};

use crate::store::{
    CommitPromptLocale, CommitSettings, CommitSettingsPatch, CompactionSettings,
    CompactionSettingsUpdate, DesktopSettings, DesktopSettingsPatch, ExternalApiSettings,
    ModelTokenPricing, PortSettings, ProxySettings, ProxySettingsInput, StatisticsStorage,
    StatisticsStorageScope, TabSettings, TokenPricingSettings, TokenPricingSnapshot,
};

use super::{ControlService, ObservabilitySettings};

pub async fn get_cheaper_explore(State(service): State<ControlService>) -> Result<Json<bool>> {
    Ok(Json(service.cheaper_explore().await?))
}

pub async fn set_cheaper_explore(
    State(service): State<ControlService>,
    Json(enabled): Json<bool>,
) -> Result<Json<bool>> {
    service.set_cheaper_explore(enabled).await?;
    Ok(Json(enabled))
}

pub async fn get_image_generation(
    State(service): State<ControlService>,
) -> Result<Json<crate::store::ImageGenerationSettings>> {
    Ok(Json(service.image_generation_settings().await?))
}

pub async fn update_image_generation(
    State(service): State<ControlService>,
    Json(settings): Json<crate::store::ImageGenerationSettings>,
) -> Result<Json<crate::store::ImageGenerationSettings>> {
    Ok(Json(service.set_image_generation_settings(settings).await?))
}

pub async fn get(State(service): State<ControlService>) -> Result<Json<ObservabilitySettings>> {
    Ok(Json(service.observability().await?))
}

pub async fn update(
    State(service): State<ControlService>,
    Json(settings): Json<ObservabilitySettings>,
) -> Result<Json<ObservabilitySettings>> {
    Ok(Json(service.set_observability(settings).await?))
}

pub async fn get_ports(State(service): State<ControlService>) -> Result<Json<PortSettings>> {
    Ok(Json(service.ports().await?))
}

pub async fn update_ports(
    State(service): State<ControlService>,
    Json(settings): Json<PortSettings>,
) -> Result<Json<PortSettings>> {
    Ok(Json(service.set_ports(settings).await?))
}

pub async fn get_app_api(
    State(service): State<ControlService>,
) -> Result<Json<crate::store::AppApiSettings>> {
    Ok(Json(service.app_api_settings().await?))
}

pub async fn update_app_api(
    State(service): State<ControlService>,
    Json(settings): Json<crate::store::AppApiSettingsInput>,
) -> Result<Json<crate::store::AppApiSettings>> {
    Ok(Json(service.set_app_api_settings(settings).await?))
}

pub async fn get_external_api(
    State(service): State<ControlService>,
) -> Result<Json<ExternalApiSettings>> {
    Ok(Json(service.external_api_settings().await?))
}

pub async fn update_external_api(
    State(service): State<ControlService>,
    Json(settings): Json<ExternalApiSettings>,
) -> Result<Json<ExternalApiSettings>> {
    Ok(Json(service.set_external_api_settings(settings).await?))
}

pub async fn get_storage(State(service): State<ControlService>) -> Result<Json<StatisticsStorage>> {
    Ok(Json(service.statistics_storage().await?))
}

pub async fn clear_storage(
    State(service): State<ControlService>,
    input: Option<Json<ClearStorageInput>>,
) -> Result<Json<StatisticsStorage>> {
    let scope = input.map(|Json(input)| input.scope).unwrap_or_default();
    let storage = match scope {
        StatisticsStorageScope::Details => service.clear_statistics_storage().await?,
        StatisticsStorageScope::All => service.clear_all_statistics_storage().await?,
    };
    Ok(Json(storage))
}

#[derive(Deserialize)]
pub struct ClearStorageInput {
    #[serde(default)]
    pub scope: StatisticsStorageScope,
}

pub async fn get_proxy(State(service): State<ControlService>) -> Result<Json<ProxySettings>> {
    Ok(Json(service.proxy_settings().await?))
}

pub async fn update_proxy(
    State(service): State<ControlService>,
    Json(settings): Json<ProxySettingsInput>,
) -> Result<Json<ProxySettings>> {
    Ok(Json(service.set_proxy_settings(settings).await?))
}

pub async fn get_tab(State(service): State<ControlService>) -> Result<Json<TabSettings>> {
    Ok(Json(service.tab_settings().await?))
}

pub async fn update_tab(
    State(service): State<ControlService>,
    Json(settings): Json<TabSettings>,
) -> Result<Json<TabSettings>> {
    Ok(Json(service.set_tab_settings(settings).await?))
}

#[derive(Serialize)]
pub struct PromptFiles {
    directory: String,
    files: Vec<String>,
}

pub async fn compaction_prompt_files(
    State(service): State<ControlService>,
) -> Result<Json<PromptFiles>> {
    let selected = service
        .compaction_settings()
        .await?
        .auto_compaction_prompt_file;
    tokio::task::spawn_blocking(move || {
        let root = crate::config::compaction::directory()?;
        Ok(Json(PromptFiles {
            files: crate::config::compaction::list(&root, &selected)?,
            directory: root.display().to_string(),
        }))
    })
    .await
    .map_err(|error| crate::Error::Config(error.to_string()))?
}

pub async fn get_compaction(
    State(service): State<ControlService>,
) -> Result<Json<CompactionSettings>> {
    Ok(Json(service.compaction_settings().await?))
}

pub async fn update_compaction(
    State(service): State<ControlService>,
    Json(settings): Json<CompactionSettingsUpdate>,
) -> Result<Json<CompactionSettings>> {
    Ok(Json(service.set_compaction_settings(settings).await?))
}

#[derive(Deserialize)]
pub struct UpdateNoticeRequest {
    version: String,
}

pub async fn claim_update_notice(
    State(service): State<ControlService>,
    Json(request): Json<UpdateNoticeRequest>,
) -> Result<Json<bool>> {
    Ok(Json(service.claim_update_notice(&request.version).await?))
}

pub async fn get_desktop(State(service): State<ControlService>) -> Result<Json<DesktopSettings>> {
    Ok(Json(service.desktop_settings().await?))
}

pub async fn update_desktop(
    State(service): State<ControlService>,
    Json(settings): Json<DesktopSettings>,
) -> Result<Json<DesktopSettings>> {
    service.set_desktop_settings(settings).await?;
    get_desktop(State(service)).await
}

pub(super) async fn patch_desktop(
    State(service): State<ControlService>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<DesktopSettings>> {
    if !body.is_object() {
        return Err(crate::Error::Config(
            "Desktop settings changes must be a JSON object with named fields".into(),
        ));
    }
    let settings: DesktopSettingsPatch = serde_json::from_value(body)?;
    Ok(Json(service.patch_desktop_settings(settings).await?))
}

/// Settings view for commit message generation. Empty `model_id` means 直连
/// (forward the original Cursor RPC). A non-empty value is a configured
/// built-in or plugin model identifier. Empty `prompt` means "use the built-in default".
#[derive(Serialize)]
pub struct CommitSettingsView {
    pub model_id: String,
    pub prompt: String,
    pub prompt_locale: CommitPromptLocale,
    pub default_prompt: &'static str,
}

impl CommitSettingsView {
    fn new(settings: CommitSettings, default_locale: CommitPromptLocale) -> Self {
        Self {
            model_id: settings.model_id,
            prompt: settings.prompt,
            prompt_locale: settings.prompt_locale,
            default_prompt: default_locale.default_prompt(),
        }
    }
}

pub async fn get_commit(
    State(service): State<ControlService>,
    headers: HeaderMap,
) -> Result<Json<CommitSettingsView>> {
    let settings = service.commit_settings().await?;
    Ok(Json(CommitSettingsView::new(
        settings,
        requested_commit_locale(&headers),
    )))
}

pub async fn update_commit(
    State(service): State<ControlService>,
    Json(settings): Json<CommitSettings>,
) -> Result<Json<CommitSettingsView>> {
    let saved = service.set_commit_settings(settings).await?;
    let default_locale = saved.prompt_locale;
    Ok(Json(CommitSettingsView::new(saved, default_locale)))
}

pub(super) async fn patch_commit(
    State(service): State<ControlService>,
    headers: HeaderMap,
    Json(patch): Json<CommitSettingsPatch>,
) -> Result<Response> {
    Ok(match service.patch_commit_settings(patch).await? {
        Some(saved) => {
            Json(CommitSettingsView::new(saved, requested_commit_locale(&headers))).into_response()
        }
        None => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "code": "commit_model_unavailable",
                "message": "The selected commit model is no longer available. Refresh and choose an available model.",
            })),
        )
            .into_response(),
    })
}

pub async fn get_token_pricing_snapshot(
    State(service): State<ControlService>,
) -> Result<Json<TokenPricingSnapshot>> {
    Ok(Json(service.token_pricing_snapshot().await?))
}

pub async fn update_token_pricing_snapshot(
    State(service): State<ControlService>,
    Json(snapshot): Json<TokenPricingSnapshot>,
) -> Result<Json<TokenPricingSnapshot>> {
    Ok(Json(service.set_token_pricing_snapshot(snapshot).await?))
}

pub async fn get_pricing_settings(
    State(service): State<ControlService>,
) -> Result<Json<TokenPricingSettings>> {
    Ok(Json(service.pricing_settings().await?))
}

pub async fn update_pricing_settings(
    State(service): State<ControlService>,
    Json(settings): Json<TokenPricingSettings>,
) -> Result<Json<TokenPricingSettings>> {
    Ok(Json(service.set_pricing_settings(settings).await?))
}

pub async fn get_model_pricing_settings(
    State(service): State<ControlService>,
) -> Result<Json<Vec<ModelTokenPricing>>> {
    Ok(Json(service.model_pricing_settings().await?))
}

pub async fn update_model_pricing_settings(
    State(service): State<ControlService>,
    Json(settings): Json<Vec<ModelTokenPricing>>,
) -> Result<Json<Vec<ModelTokenPricing>>> {
    Ok(Json(service.set_model_pricing_settings(settings).await?))
}

fn requested_commit_locale(headers: &HeaderMap) -> CommitPromptLocale {
    headers
        .get(header::ACCEPT_LANGUAGE)
        .and_then(|value| value.to_str().ok())
        .map(CommitPromptLocale::from_interface_language)
        .unwrap_or(CommitPromptLocale::EnUs)
}

pub async fn get_theme(
    State(service): State<ControlService>,
) -> Result<Json<crate::store::ThemePreference>> {
    Ok(Json(service.theme_preference().await?))
}

pub async fn update_theme(
    State(service): State<ControlService>,
    Json(theme): Json<crate::store::ThemePreference>,
) -> Result<Json<crate::store::ThemePreference>> {
    Ok(Json(service.set_theme_preference(theme).await?))
}

/// A blocking head script provides the same preference to first paint and React.
/// Only the finite theme enum is serialized into executable content.
pub async fn theme_script(
    State(service): State<ControlService>,
) -> Result<impl axum::response::IntoResponse> {
    let theme = serde_json::to_string(&service.theme_preference().await?)?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/javascript"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        format!("document.documentElement.dataset.themePreference={theme};"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commit_default_prompt_locale_comes_from_interface_language() {
        let mut headers = HeaderMap::new();
        headers.insert(header::ACCEPT_LANGUAGE, "zh-CN".parse().unwrap());
        assert_eq!(requested_commit_locale(&headers), CommitPromptLocale::ZhCn);

        headers.insert(header::ACCEPT_LANGUAGE, "en-US".parse().unwrap());
        assert_eq!(requested_commit_locale(&headers), CommitPromptLocale::EnUs);

        headers.insert(header::ACCEPT_LANGUAGE, "pt-BR".parse().unwrap());
        assert_eq!(requested_commit_locale(&headers), CommitPromptLocale::EnUs);
    }
}
