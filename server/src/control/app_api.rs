//! Authorize each App API request against the current persisted settings.
use axum::{
    body::Body,
    extract::State,
    http::{header, HeaderMap, Request, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use subtle::ConstantTimeEq;

use super::ControlService;
use crate::store::AppApiAuthMethod;

pub(super) async fn authorize(
    State(service): State<ControlService>,
    request: Request<Body>,
    next: Next,
) -> Response {
    let config = match service.app_api_config().await {
        Ok(config) => config,
        Err(_) => {
            return reject(
                StatusCode::INTERNAL_SERVER_ERROR,
                "App API settings unavailable",
            )
        }
    };
    if !config.enabled {
        return reject(StatusCode::FORBIDDEN, "App API is disabled");
    }
    if config.auth_required {
        let key = credential(request.headers(), config.auth_method);
        if !key.is_some_and(|key| bool::from(key.as_bytes().ct_eq(config.api_key.as_bytes()))) {
            return reject(StatusCode::UNAUTHORIZED, "Invalid App API credential");
        }
    }
    next.run(request).await
}

fn credential(headers: &HeaderMap, method: AppApiAuthMethod) -> Option<&str> {
    let name = match method {
        AppApiAuthMethod::Bearer => header::AUTHORIZATION,
        AppApiAuthMethod::XApiKey => header::HeaderName::from_static("x-api-key"),
    };
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    if values.next().is_some() {
        return None;
    }
    match method {
        AppApiAuthMethod::Bearer => {
            let (scheme, key) = value.split_once(' ')?;
            scheme.eq_ignore_ascii_case("bearer").then_some(key)
        }
        AppApiAuthMethod::XApiKey => Some(value),
    }
}

fn reject(status: StatusCode, message: &str) -> Response {
    (status, Json(serde_json::json!({ "message": message }))).into_response()
}
