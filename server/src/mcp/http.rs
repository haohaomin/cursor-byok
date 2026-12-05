//! Mount only on the actual loopback listener; bind credentials to that endpoint.
use std::net::SocketAddr;

use axum::{
    body::Body,
    extract::{Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{from_fn_with_state, Next},
    response::{IntoResponse, Response},
    Router,
};
use futures_util::StreamExt;
use rmcp::transport::streamable_http_server::{
    session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tokio_util::sync::CancellationToken;

use super::{handler::Handler, Gateway};

pub const GATEWAY_PATH: &str = "/byok/mcp";

#[derive(Clone)]
struct Boundary {
    origins: Vec<String>,
}

pub fn router(mut gateway: Gateway, address: SocketAddr, shutdown: CancellationToken) -> Router {
    if !address.ip().is_loopback() {
        return Router::new();
    }
    gateway.address = Some(address);
    let bound_host = match address.ip() {
        std::net::IpAddr::V6(ip) => format!("[{ip}]"),
        ip => ip.to_string(),
    };
    let hosts = [
        "127.0.0.1".into(),
        "localhost".into(),
        "[::1]".into(),
        bound_host,
    ];
    let mut authorities: Vec<_> = hosts
        .iter()
        .map(|host| format!("{host}:{}", address.port()))
        .collect();
    let origins: Vec<_> = authorities
        .iter()
        .filter_map(|host| canonical_origin(&format!("http://{host}")))
        .collect();
    if address.port() == 80 {
        authorities.extend(hosts);
    }
    let boundary = Boundary {
        origins: origins.clone(),
    };
    let config = StreamableHttpServerConfig::default()
        .with_allowed_hosts(authorities)
        .with_allowed_origins(origins)
        .enforce_origin_validation()
        .with_max_request_body_bytes(1024 * 1024)
        .with_cancellation_token(shutdown);
    let factory = gateway.clone();
    let mut sessions = LocalSessionManager::default();
    // SDK idle expiry also applies while a quiet tool is executing. It must
    // exceed our complete call budget, otherwise a valid call dies at 5 minutes.
    sessions.session_config.keep_alive =
        Some(super::CALL_TIMEOUT + std::time::Duration::from_secs(30));
    sessions.session_config.init_timeout = Some(std::time::Duration::from_secs(20));
    sessions.session_config.completed_cache_ttl = std::time::Duration::from_secs(5);
    let service = StreamableHttpService::new(
        move || {
            let permit = factory
                .sessions
                .clone()
                .try_acquire_owned()
                .map_err(std::io::Error::other)?;
            Ok(Handler {
                gateway: factory.clone(),
                _session: permit,
            })
        },
        sessions.into(),
        config,
    );
    Router::new()
        .route_service(GATEWAY_PATH, service)
        .route_layer(from_fn_with_state(gateway.clone(), authorize))
        .merge(crate::control::mcp::router(gateway, address))
        .layer(from_fn_with_state(boundary, validate_local_request))
}

fn single_header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

fn canonical_origin(value: &str) -> Option<String> {
    let url = url::Url::parse(value).ok()?;
    (value.trim() == value
        && url.scheme() == "http"
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none())
    .then(|| url.origin().ascii_serialization())
}

async fn validate_local_request(
    State(boundary): State<Boundary>,
    request: Request,
    next: Next,
) -> Response {
    let host = single_header(request.headers(), "host").or_else(|| {
        (!request.headers().contains_key("host"))
            .then(|| request.uri().authority().map(|a| a.as_str()))
            .flatten()
    });
    let host_origin = host.and_then(|host| {
        host.parse::<axum::http::uri::Authority>().ok()?;
        canonical_origin(&format!("http://{host}"))
    });
    if !host_origin.is_some_and(|origin| boundary.origins.contains(&origin)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if request.headers().contains_key(header::ORIGIN)
        && !single_header(request.headers(), "origin")
            .and_then(canonical_origin)
            .is_some_and(|origin| boundary.origins.contains(&origin))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    next.run(request).await
}

async fn authorize(State(gateway): State<Gateway>, request: Request, next: Next) -> Response {
    let config = match gateway.store.mcp_config().await {
        Ok(config) => config,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    if !config.enabled {
        return StatusCode::NOT_FOUND.into_response();
    }
    let token = single_header(request.headers(), "authorization")
        .and_then(|value| {
            let (scheme, token) = value.split_once(' ')?;
            scheme.eq_ignore_ascii_case("Bearer").then_some(token)
        })
        .unwrap_or_default();
    if config.token.is_empty()
        || !bool::from(Sha256::digest(token).ct_eq(&Sha256::digest(config.token)))
    {
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer")],
        )
            .into_response();
    }
    let Ok(permit) = gateway.requests.clone().try_acquire_owned() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let (parts, body) = next.run(request).await.into_parts();
    // Hold the admission slot until the response stream is consumed or dropped.
    let body = Body::from_stream(async_stream::stream! {
        let _permit = permit;
        let mut stream = body.into_data_stream();
        while let Some(chunk) = stream.next().await { yield chunk; }
    });
    Response::from_parts(parts, body)
}
