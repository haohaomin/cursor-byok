//! Exposes the local control API.
mod aliases;
mod app_api;
mod calls;
mod channels;
mod harness;
pub(crate) mod mcp;
mod models;
mod overview;
mod plugins;
mod prompts;
mod service;
mod settings;

#[cfg(test)]
mod app_api_tests;

use axum::{
    body::{to_bytes, Body},
    extract::{DefaultBodyLimit, State},
    http::{header, header::CONTENT_TYPE, HeaderValue, Method, Request, Response, StatusCode},
    routing::{any, get, post, put},
    Router,
};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    services::ServeDir,
};
use url::{Host, Url};

pub use service::{
    CallDetail, CallSummary, ControlService, DiscoveredModels, LegacyModelImportPreview,
    LegacyModelImportResult, ModelConnectivityResult, ModelDiscoveryInput, ObservabilitySettings,
    PluginInstallAuthorizer,
};

pub fn web_router(service: ControlService, assets: impl AsRef<std::path::Path>) -> Router {
    Router::new()
        .nest_service(
            "/__byok-api__",
            ServeDir::new(assets).append_index_html_on_directories(true),
        )
        .merge(api_router(service))
}

pub fn proxy_web_router(service: ControlService, target: Url) -> Router {
    frontend_proxy_router(target).merge(api_router(service))
}

fn frontend_proxy_router(target: Url) -> Router {
    let state = FrontendProxy {
        client: reqwest::Client::builder()
            .http1_only()
            .build()
            .expect("build frontend proxy client"),
        target: target.as_str().trim_end_matches('/').to_string(),
    };
    Router::new()
        .route("/__byok-api__/", any(proxy_frontend))
        .route("/__byok-api__/{*path}", any(proxy_frontend))
        .with_state(state)
}

#[derive(Clone)]
struct FrontendProxy {
    client: reqwest::Client,
    target: String,
}

async fn proxy_frontend(
    State(proxy): State<FrontendProxy>,
    request: Request<Body>,
) -> Response<Body> {
    let (parts, body) = request.into_parts();
    let path = parts
        .uri
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/__byok-api__/");
    let mut upstream = proxy
        .client
        .request(parts.method, format!("{}{path}", proxy.target));
    for (name, value) in &parts.headers {
        if name != header::HOST && name != header::CONNECTION {
            upstream = upstream.header(name, value);
        }
    }
    let body = match to_bytes(body, 64 * 1024 * 1024).await {
        Ok(body) => body,
        Err(error) => return proxy_error(error),
    };
    let upstream = match upstream.body(body).send().await {
        Ok(response) => response,
        Err(error) => return proxy_error(error),
    };
    let status = upstream.status();
    let headers = upstream.headers().clone();
    let body = match upstream.bytes().await {
        Ok(body) => body,
        Err(error) => return proxy_error(error),
    };
    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    for (name, value) in &headers {
        if name != header::CONNECTION
            && name != header::TRANSFER_ENCODING
            && name != header::CONTENT_LENGTH
        {
            response.headers_mut().insert(name, value.clone());
        }
    }
    response
}

fn proxy_error(error: impl std::fmt::Display) -> Response<Body> {
    tracing::warn!(%error, "frontend development proxy failed");
    Response::builder()
        .status(StatusCode::BAD_GATEWAY)
        .body(Body::from("frontend development server is unavailable"))
        .expect("static proxy error response")
}

pub fn api_router(service: ControlService) -> Router {
    let authorization = axum::middleware::from_fn_with_state(service.clone(), app_api::authorize);
    let app_routes = management_routes(service.clone())
        .route("/", any(|| async { StatusCode::NOT_FOUND }))
        .fallback(|| async { StatusCode::NOT_FOUND })
        .layer(authorization.clone());
    Router::new()
        .nest(
            "/__byok-api__/api",
            management_routes(service.clone())
                .merge(
                    Router::new()
                        .route(
                            "/llm-calls/{call_id}/cursor-history",
                            post(calls::cursor_history),
                        )
                        .route(
                            "/settings/storage/conversations",
                            get(settings::conversation_storage)
                                .delete(settings::clear_conversations),
                        )
                        .with_state(service.clone()),
                )
                .merge(service::gallery::routes(service)),
        )
        .nest("/byok/app/v1", app_routes)
        // Axum's nest without a trailing slash does not match this exact path.
        .route(
            "/byok/app/v1/",
            any(|| async { StatusCode::NOT_FOUND }).layer(authorization),
        )
        .layer(desktop_cors())
}

fn management_routes(service: ControlService) -> Router {
    Router::new()
        .route("/models", get(models::list).post(models::create))
        .route("/channels", get(channels::list).post(channels::create))
        .route("/channels/order", put(channels::reorder))
        .route("/channels/selection", put(channels::select))
        .route("/channels/move-models", post(channels::move_models))
        .route("/channels/{id}", put(channels::update).delete(channels::remove))
        .route("/channels/{id}/models", post(channels::create_models))
        .route("/channels/{id}/reasoning", put(channels::reasoning))
        .route("/channels/{id}/discover", post(channels::discover))
        .route("/aliases", get(aliases::list).post(aliases::create))
        .route("/aliases/metrics", get(aliases::metrics))
        .route("/aliases/order", put(aliases::reorder))
        .route(
            "/aliases/settings",
            get(aliases::settings)
                .put(aliases::save_settings)
                .patch(aliases::patch_settings),
        )
        .route(
            "/aliases/{id}",
            put(aliases::update).delete(aliases::remove),
        )
        .route(
            "/models/backup/import",
            post(models::import_backup).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route("/models/backup", get(models::export_backup))
        .route("/models/discover", post(models::discover))
        .route(
            "/models/import-v0049",
            get(models::preview_v0049).post(models::import_v0049),
        )
        .route("/models/import-v0049/confirm", post(models::confirm_v0049))
        .route("/models/order", put(models::reorder))
        .route("/overview", get(overview::get))
        .route(
            "/models/{model_hash}",
            put(models::update).delete(models::remove),
        )
        .route(
            "/models/{model_hash}/test/{test_id}",
            post(models::test).delete(models::cancel),
        )
        .route("/llm-calls", get(calls::list))
        .route("/llm-calls/{call_id}", get(calls::detail))
        .route("/plugins", get(plugins::list).delete(plugins::reset))
        .route("/plugins/install", post(plugins::install))
        .route(
            "/plugins/runtime",
            get(plugins::runtime_status)
                .post(plugins::initialize_runtime)
                .delete(plugins::cancel_runtime_initialization),
        )
        .route(
            "/plugins/oauth/{session_id}/poll",
            post(plugins::oauth_poll),
        )
        .route(
            "/plugins/{plugin_id}",
            axum::routing::delete(plugins::remove),
        )
        .route(
            "/plugins/{plugin_id}/resources/{resource_type}/add/{method_id}/begin",
            post(plugins::oauth_begin),
        )
        .route(
            "/plugins/{plugin_id}/resources/{resource_type}/import",
            post(plugins::import),
        )
        .route(
            "/plugins/{plugin_id}/resources/{resource_type}/export",
            get(plugins::export_resources),
        )
        .route(
            "/plugins/{plugin_id}/resources/{resource_type}/selection",
            put(plugins::set_resource_selection),
        )
        .route(
            "/plugins/{plugin_id}/resources/{resource_type}/auto-switch",
            put(plugins::set_resource_auto_switch),
        )
        .route(
            "/plugins/{plugin_id}/resources/{resource_type}/{resource_id}",
            axum::routing::delete(plugins::delete_resource),
        )
        .route(
            "/plugins/{plugin_id}/resources/{resource_type}/{resource_id}/actions/{action_id}",
            post(plugins::action),
        )
        .route(
            "/plugins/{plugin_id}/resources/{resource_type}/{resource_id}/actions/{action_id}/automation",
            put(plugins::set_daily_action_enabled),
        )
        .route(
            "/plugins/{plugin_id}/resources/{resource_type}/{resource_id}/enabled",
            put(plugins::set_resource_enabled),
        )
        .route(
            "/plugins/{plugin_id}/resources/{resource_type}/{resource_id}/refresh",
            post(plugins::refresh_resource),
        )
        .route(
            "/plugins/{plugin_id}/providers/{provider_id}/models/sync",
            post(plugins::sync_models),
        )
        .route(
            "/plugins/{plugin_id}/providers/{provider_id}/models/enabled",
            put(plugins::set_model_enabled),
        )
        .route(
            "/settings/observability",
            get(settings::get).put(settings::update),
        )
        .route(
            "/settings/ports",
            get(settings::get_ports).put(settings::update_ports),
        )
        .route(
            "/settings/app-api",
            get(settings::get_app_api).put(settings::update_app_api),
        )
        .route(
            "/settings/external-api",
            get(settings::get_external_api).put(settings::update_external_api),
        )
        .route(
            "/settings/storage/statistics",
            get(settings::get_storage).delete(settings::clear_storage),
        )
        .route(
            "/settings/proxy",
            get(settings::get_proxy).put(settings::update_proxy),
        )
        .route(
            "/settings/tab",
            get(settings::get_tab).put(settings::update_tab),
        )
        .route("/settings/cursor-prompts", get(prompts::get).put(prompts::update))
        .route("/settings/image-generation", get(settings::get_image_generation).put(settings::update_image_generation))
        .route(
            "/settings/compaction/prompt-files",
            get(settings::compaction_prompt_files),
        )
        .route(
            "/settings/compaction",
            get(settings::get_compaction).patch(settings::update_compaction),
        )
        .route("/settings/update-notice", post(settings::claim_update_notice))
        .route("/settings/theme", get(settings::get_theme).put(settings::update_theme))
        .route("/settings/theme.js", get(settings::theme_script))
        .route(
            "/settings/desktop",
            get(settings::get_desktop)
                .put(settings::update_desktop)
                .patch(settings::patch_desktop),
        )
        .route(
            "/settings/commit",
            get(settings::get_commit)
                .put(settings::update_commit)
                .patch(settings::patch_commit),
        )
        .route(
            "/settings/cheaper-explore",
            get(settings::get_cheaper_explore).put(settings::set_cheaper_explore),
        )
        .route(
            "/settings/token-pricing",
            get(settings::get_token_pricing_snapshot).put(settings::update_token_pricing_snapshot),
        )
        .route(
            "/settings/pricing",
            get(settings::get_pricing_settings).put(settings::update_pricing_settings),
        )
        .route(
            "/settings/model-pricing",
            get(settings::get_model_pricing_settings).put(settings::update_model_pricing_settings),
        )
        .route("/harness/cursor/status", get(harness::status))
        .route(
            "/harness/cursor/ca/initialize",
            post(harness::initialize_ca),
        )
        .route("/harness/cursor/enabled", put(harness::set_enabled))
        .with_state(service)
}

fn desktop_cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin, _| local_origin(origin)))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
        ])
        .allow_headers([
            CONTENT_TYPE,
            header::AUTHORIZATION,
            header::HeaderName::from_static("x-api-key"),
            header::ACCEPT_LANGUAGE,
            header::HeaderName::from_static("disable-ad-ids"),
        ])
}

fn local_origin(origin: &HeaderValue) -> bool {
    let Ok(origin) = origin.to_str() else {
        return false;
    };
    if origin.eq_ignore_ascii_case("tauri://localhost") {
        return true;
    }
    let Ok(origin) = Url::parse(origin) else {
        return false;
    };
    if !matches!(origin.scheme(), "http" | "https")
        || !origin.username().is_empty()
        || origin.password().is_some()
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
    {
        return false;
    }
    match origin.host() {
        Some(Host::Domain(host)) => {
            host.eq_ignore_ascii_case("localhost") || host.eq_ignore_ascii_case("tauri.localhost")
        }
        Some(Host::Ipv4(address)) => {
            address.is_loopback() || address.is_private() || address.is_link_local()
        }
        Some(Host::Ipv6(address)) => {
            address.is_loopback() || address.is_unique_local() || address.is_unicast_link_local()
        }
        None => false,
    }
}
