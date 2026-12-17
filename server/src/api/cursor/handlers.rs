//! Implements Cursor HTTP endpoints outside the Agent Run stream.
use axum::{
    body::{to_bytes, Body, Bytes},
    extract::{DefaultBodyLimit, Extension, State},
    http::{header, HeaderMap, HeaderValue, Request, Response, StatusCode},
    middleware::from_fn,
    routing::{get, post},
    Router,
};
use tower_http::decompression::RequestDecompressionLayer;

use crate::{
    api::cursor::{
        bidi,
        proxy::{self, CursorProxy},
        request_body, run_sse,
    },
    cursor::{
        protocol::{
            connect,
            proto::{agent::v1 as agent, aiserver::v1 as ai},
        },
        services::{
            account, analytics, commit_message, compatibility, conversation_title,
            entitlement::FreeEntitlementCache, knowledge, model_catalog, repository, server_config,
            tab,
        },
        transport::{
            TransportHandle, TransportParent, TransportRegistry, TransportRoute, APPEND_WAIT,
        },
    },
    Result,
};

#[cfg(test)]
#[path = "title_tests.rs"]
mod title_tests;

#[cfg(test)]
#[path = "team_tests.rs"]
mod team_tests;

pub fn router(
    registry: TransportRegistry,
    clients: crate::network::NetworkClients,
) -> Result<Router> {
    let proxy = CursorProxy::cursor(clients);
    let knowledge = knowledge::KnowledgeService::managed()?;
    Ok(router_with_proxy(registry, proxy, knowledge))
}

pub(crate) fn router_with_proxy(
    registry: TransportRegistry,
    proxy: CursorProxy,
    knowledge_service: knowledge::KnowledgeService,
) -> Router {
    let free_entitlements = FreeEntitlementCache::default();
    Router::new()
        .route("/agent.v1.AgentService/RunSSE", post(run_sse_handler))
        .route("/aiserver.v1.BidiService/BidiAppend", post(bidi_handler))
        .route(
            "/aiserver.v1.AiService/AvailableDocs",
            post(compatibility::available_docs),
        )
        .route(
            "/aiserver.v1.DashboardService/GetEffectiveUserPlugins",
            post(compatibility::effective_user_plugins),
        )
        .route(
            "/aiserver.v1.DashboardService/GetUserPrivacyMode",
            post(compatibility::user_privacy_mode),
        )
        .route(
            "/aiserver.v1.DashboardService/GetTeamReposOrEmptyIfNotInTeam",
            post(compatibility::team_configuration),
        )
        .route(
            "/aiserver.v1.DashboardService/GetTeamAdminSettingsOrEmptyIfNotInTeam",
            post(compatibility::team_configuration),
        )
        .route(
            "/agent.v1.AgentService/UpdateConversationMetadata",
            post(conversation_title::update_metadata),
        )
        .route(
            "/aiserver.v1.AiService/NameTab",
            post(conversation_title::name_tab),
        )
        .route(
            "/aiserver.v1.AiService/GetServerConfig",
            post(server_config::get),
        )
        .route(
            "/aiserver.v1.ServerConfigService/GetServerConfig",
            post(server_config::get),
        )
        .route(
            "/aiserver.v1.AiService/AvailableModels",
            post(model_catalog::available_models),
        )
        .route(
            "/agent.v1.AgentService/GetUsableModels",
            post(model_catalog::usable_models),
        )
        .route(
            "/aiserver.v1.AiService/GetUsableModels",
            post(model_catalog::usable_models),
        )
        .route(
            "/aiserver.v1.AiService/WriteGitCommitMessage",
            post(commit_message::write_git_commit_message),
        )
        .route(
            "/agent.v1.AgentService/GetDefaultModelForCli",
            post(model_catalog::default_model_for_cli),
        )
        .route(
            "/aiserver.v1.AiService/GetDefaultModelForCli",
            post(model_catalog::default_model_for_cli),
        )
        .route(
            "/aiserver.v1.AiService/GetDefaultModel",
            post(model_catalog::default_model),
        )
        .route(
            "/aiserver.v1.AiService/GetDefaultModelNudgeData",
            post(model_catalog::default_model_nudge),
        )
        .route(
            "/aiserver.v1.AuthService/GetEmail",
            post(account::get_email),
        )
        .route(
            "/aiserver.v1.AuthService/GetUserMeta",
            post(account::get_user_meta),
        )
        .route("/aiserver.v1.DashboardService/GetMe", post(account::get_me))
        .route(
            "/aiserver.v1.DashboardService/GetTeams",
            post(account::get_teams),
        )
        .route(
            "/aiserver.v1.DashboardService/GetUserProfile",
            post(account::get_user_profile),
        )
        .route(
            "/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
            post(account::current_period_usage),
        )
        .route(
            "/aiserver.v1.DashboardService/GetUsageLimitStatusAndActiveGrants",
            post(account::usage_limit_status),
        )
        .route(
            "/aiserver.v1.AiService/KnowledgeBaseAdd",
            post(knowledge::add),
        )
        .route(
            "/aiserver.v1.AiService/KnowledgeBaseList",
            post(knowledge::list),
        )
        .route(
            "/aiserver.v1.AiService/KnowledgeBaseUpdate",
            post(knowledge::update),
        )
        .route(
            "/aiserver.v1.AiService/KnowledgeBaseRemove",
            post(knowledge::remove),
        )
        .route(
            "/aiserver.v1.AiService/FetchRelevantKnowledgeForConversation",
            post(knowledge::relevant),
        )
        .route(
            analytics::BOOTSTRAP_STATSIG_PATH,
            post(analytics::bootstrap_statsig),
        )
        .route("/auth/full_stripe_profile", get(account::stripe_profile))
        .route("/auth/stripe_profile", get(account::stripe_profile))
        .route(
            "/aiserver.v1.RepositoryService/{method}",
            post(repository::handle),
        )
        .route_layer(DefaultBodyLimit::disable())
        // Requests enter layers from bottom to top: bound wire bytes, decompress,
        // then bound decoded bytes before any handler can parse or dispatch them.
        .route_layer(from_fn(request_body::buffer))
        .route_layer(RequestDecompressionLayer::new())
        .route_layer(from_fn(request_body::buffer))
        // Bidirectional Connect uploads stay open while Cursor consumes responses.
        .route("/agent.v1.AgentService/Run", post(super::run::handle))
        // Probes ignore request bodies and must answer even if an upload stalls.
        .route("/__byok-api__/healthz", get(health))
        .route(
            "/aiserver.v1.NetworkService/IsConnected",
            post(is_connected),
        )
        .merge(
            tab::router()
                .route_layer(DefaultBodyLimit::disable())
                .route_layer(RequestDecompressionLayer::new()),
        )
        .fallback(proxy::forward)
        .method_not_allowed_fallback(proxy::forward)
        .layer(Extension(proxy))
        .layer(Extension(knowledge_service))
        .layer(Extension(free_entitlements))
        .with_state(registry)
}

async fn health() -> StatusCode {
    StatusCode::NO_CONTENT
}

/// `NetworkService/IsConnected` probe. Cursor's always-local extension checks
/// connectivity roughly 10s after any slow request starts; a 404/error here is
/// treated as "network disconnected" and aborts in-flight work (e.g. commit
/// message generation) even while the model is still streaming. Always answer
/// connected with an empty `IsConnectedResponse` so local BYOK generation is
/// never cancelled by this probe.
async fn is_connected() -> Result<Response<Body>> {
    let payload = connect::encode_message(&ai::IsConnectedResponse {})?;
    let mut response = Response::new(Body::from(payload));
    *response.status_mut() = StatusCode::OK;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/proto"),
    );
    Ok(response)
}

async fn initial_route(registry: &TransportRegistry, request_id: &str) -> Result<TransportRoute> {
    tokio::time::timeout(APPEND_WAIT, registry.wait_route(request_id))
        .await
        .map_err(|_| {
            crate::Error::Protocol(
                "timed out waiting for the initial BidiAppend model selection".into(),
            )
        })?
}

async fn run_sse_handler(
    State(registry): State<TransportRegistry>,
    Extension(proxy): Extension<CursorProxy>,
    request: Request<Body>,
) -> Result<Response<Body>> {
    let (parts, body) = buffered(request).await?;
    let request: agent::BidiRequestId = connect::decode_unary(&body)?;
    if request.request_id.is_empty() {
        return Err(crate::Error::Protocol(
            "RunSSE request_id is required".into(),
        ));
    }
    let route = initial_route(&registry, &request.request_id).await?;
    let trace = registry.trace(&request.request_id);
    trace.resume();
    trace.request(
        "run_sse_request",
        body.clone(),
        serde_json::json!({"request_id": request.request_id}),
    );
    match route {
        TransportRoute::Local(generation) => {
            run_sse::stream(registry.local_at(&request.request_id, generation)?)
        }
        TransportRoute::Upstream(generation) => {
            let guard =
                run_sse::UpstreamRunGuard::subscribe(registry, request.request_id, generation)?;
            let response = proxy::forward(
                Extension(proxy),
                Request::from_parts(parts, Body::from(body)),
            )
            .await?;
            Ok(run_sse::upstream(guard, response, Some(trace)))
        }
    }
}

pub(super) async fn is_local_model(registry: &TransportRegistry, model_id: &str) -> Result<bool> {
    // Local IDs stay local even after a plugin or group was removed.
    Ok(model_id.starts_with(crate::plugin::ADAPTER_ID_PREFIX)
        || model_id.starts_with(crate::alias::ALIAS_ID_PREFIX)
        || registry.store().model(model_id).await?.is_some())
}

async fn bidi_handler(
    State(registry): State<TransportRegistry>,
    Extension(proxy): Extension<CursorProxy>,
    request: Request<Body>,
) -> Result<Response<Body>> {
    let (parts, body) = buffered(request).await?;
    let request: ai::BidiAppendRequest = connect::decode_unary(&body)?;
    let decoded = bidi::decode(&request)?;
    let first_model = decoded.model_id().map(str::to_owned);
    let conversation_id = decoded.conversation_id().map(str::to_owned);
    let trace_metadata = decoded.trace_metadata();
    let trace = registry.trace(&decoded.request_id);
    // A follow-up belongs to the route it observed. It must never recreate
    // a closed transport or attach to a later reuse of the request ID.
    let mut continuation = None;
    let local = if let Some(model_id) = first_model.as_deref() {
        if is_local_model(&registry, model_id).await? {
            tracing::info!(
                request_id = decoded.request_id,
                model_id,
                "routing Cursor Run to BYOK provider"
            );
            true
        } else {
            tracing::info!(
                request_id = decoded.request_id,
                model_id,
                "routing Cursor Run to Cursor upstream"
            );
            false
        }
    } else {
        let route = match registry.route(&decoded.request_id) {
            Some(route) => route,
            None if decoded.seqno > 0 => initial_route(&registry, &decoded.request_id).await?,
            None => {
                trace.resume();
                trace.request(
                    "bidi_request",
                    body,
                    trace_outcome(trace_metadata, false, "missing_transport", None),
                );
                return Err(crate::Error::Protocol(
                    "first BidiAppend message must select a model".into(),
                ));
            }
        };
        match route {
            TransportRoute::Local(generation) => {
                continuation = Some(registry.local_at(&decoded.request_id, generation)?);
                true
            }
            TransportRoute::Upstream(_) => false,
        }
    };
    if first_model.is_some() {
        trace.begin(
            conversation_id.as_deref(),
            if local {
                "local_byok"
            } else {
                "cursor_official"
            },
            first_model.as_deref(),
        );
    } else {
        trace.resume();
    }
    if !local {
        let pending = if first_model.is_some() {
            Some(run_sse::UpstreamRunGuard::upload(
                &registry,
                &decoded.request_id,
            )?)
        } else {
            None
        };
        trace.request(
            "bidi_request",
            body.clone(),
            trace_outcome(trace_metadata, true, "upstream", None),
        );
        let response = proxy::forward(
            Extension(proxy),
            Request::from_parts(parts, Body::from(body)),
        )
        .await?;
        if let Some(guard) = pending {
            if response.status().is_success() {
                guard.handoff_to_stream(APPEND_WAIT);
            }
        }
        return Ok(response);
    }
    // Only a valid initial append may publish a local route to waiting
    // RunSSE subscribers. Existing bindings are checked at append admission.
    let parent = match parent_headers(&parts.headers).and_then(|parent| {
        if decoded.seqno < 0 {
            return Err(crate::Error::Protocol(
                "BidiAppend sequence must be non-negative".into(),
            ));
        }
        if continuation.is_none() {
            TransportHandle::validate_ids(decoded.conversation_id(), parent.as_ref())?;
        }
        Ok(parent)
    }) {
        Ok(parent) => parent,
        Err(error) => {
            trace.request(
                "bidi_request",
                body,
                trace_outcome(
                    trace_metadata,
                    false,
                    "invalid_append",
                    Some(error.to_string()),
                ),
            );
            return Err(error);
        }
    };
    let images = if first_model.is_some() {
        let settings = registry.store().image_generation_settings().await?;
        crate::cursor::services::image_generation::OfficialImages::from_request(
            proxy,
            &parts.headers,
            settings,
        )
    } else {
        None
    };
    let handle = match continuation {
        Some(handle) => handle,
        None => {
            registry
                .get_or_create_for_append(&decoded.request_id, true)
                .await?
        }
    };
    match bidi::append(&handle, decoded, parent, images).await {
        Ok(_) => trace.request(
            "bidi_request",
            body,
            trace_outcome(trace_metadata, true, "local", None),
        ),
        Err(error) => {
            trace.request(
                "bidi_request",
                body,
                trace_outcome(
                    trace_metadata,
                    false,
                    "command_rejected",
                    Some(error.to_string()),
                ),
            );
            return Err(error);
        }
    }
    let mut response = Response::new(axum::body::Body::empty());
    *response.status_mut() = StatusCode::OK;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/proto"),
    );
    Ok(response)
}

fn trace_outcome(
    mut metadata: serde_json::Value,
    accepted: bool,
    route_outcome: &str,
    error: Option<String>,
) -> serde_json::Value {
    if let Some(metadata) = metadata.as_object_mut() {
        metadata.insert("accepted".into(), accepted.into());
        metadata.insert("route_outcome".into(), route_outcome.into());
        if let Some(error) = error {
            metadata.insert("error".into(), error.into());
        }
    }
    metadata
}

async fn buffered(request: Request<Body>) -> Result<(axum::http::request::Parts, Bytes)> {
    let (parts, body) = request.into_parts();
    let body = to_bytes(body, usize::MAX)
        .await
        .map_err(|error| crate::Error::Protocol(format!("cannot read request body: {error}")))?;
    Ok((parts, body))
}

pub(super) fn parent_headers(headers: &HeaderMap) -> Result<Option<TransportParent>> {
    let request_id = header_text(headers, "x-parent-request-id")?;
    let tool_call_id = header_text(headers, "x-parent-agent-tool-call-id")?;
    match (request_id, tool_call_id) {
        (None, None) => Ok(None),
        (request_id, tool_call_id) => Ok(Some(TransportParent {
            request_id: request_id.map(str::to_owned),
            tool_call_id: tool_call_id.map(str::to_owned),
        })),
    }
}

pub(super) fn header_text<'a>(headers: &'a HeaderMap, name: &str) -> Result<Option<&'a str>> {
    headers
        .get(name)
        .map(|value| value.to_str())
        .transpose()
        .map_err(|error| crate::Error::Protocol(format!("invalid {name} header: {error}")))
}
