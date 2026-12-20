#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;

use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};

use axum::{
    body::{to_bytes, Body},
    http::{header, Request, StatusCode, Uri},
    response::IntoResponse,
    Json, Router,
};
use cursor_server::{
    control::{api_router, ControlService},
    network::NetworkClients,
    plugin::{PluginRegistry, PluginRuntime},
};
use serde_json::{json, Value};
use tower::ServiceExt;

fn management_api(store: &cursor_server::store::Store) -> Router {
    let runtime = PluginRuntime::managed().unwrap();
    let clients = NetworkClients::new(store.clone());
    let plugins = PluginRegistry::managed(
        store.clone(),
        clients.clone(),
        runtime.clone(),
        "0.1.0".into(),
    )
    .unwrap();
    api_router(
        ControlService::new(
            store.clone(),
            Arc::new(fake_provider::FakeProvider::default()),
            runtime,
            plugins,
            clients,
        )
        .unwrap(),
    )
}

async fn discover(app: &Router, provider_type: &str, url: String) -> (StatusCode, Value) {
    let request = Request::builder()
        .method("POST")
        .uri("/__byok-api__/api/models/discover")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"type":provider_type,"base_url":url,"api_key":"synthetic"}).to_string(),
        ))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 8192).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn explicit_catalog_url_preserves_queries_without_copying_them_to_derived_paths() {
    let (_directory, store) = fixtures::temp_store().await;
    let app = management_api(&store);
    let query = "catalog=vision%2Fpreview&tag=red&tag=blue";
    let upstream = Router::new().fallback(move |uri: Uri| async move {
        match (uri.path(), uri.query()) {
            ("/explicit/models", Some(received)) if received == query => {
                Json(json!({"data":[{"id":"preview-model"}]})).into_response()
            }
            ("/derived/v1/models", None) | ("/ws/models", None) => {
                Json(json!({"data":[{"id":"derived-model"}]})).into_response()
            }
            _ => StatusCode::BAD_REQUEST.into_response(),
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });

    for (scheme, path, expected) in [
        ("http", "/explicit/models", "preview-model"),
        ("http", "/derived", "derived-model"),
        ("ws", "/ws/models", "derived-model"),
    ] {
        let (status, body) =
            discover(&app, "openai", format!("{scheme}://{addr}{path}?{query}")).await;
        assert_eq!(status, StatusCode::OK, "{path}: {body}");
        assert_eq!(body["models"], json!([expected]), "{path}: {body}");
    }
    server.abort();
}

#[tokio::test]
async fn explicit_messages_catalog_retains_filters_through_pagination() {
    let (_directory, store) = fixtures::temp_store().await;
    let app = management_api(&store);
    let requests = Arc::new(Mutex::new(Vec::new()));
    let received = requests.clone();
    let upstream = Router::new().fallback(move |uri: Uri| {
        let received = received.clone();
        async move {
            assert_eq!(uri.path(), "/explicit/models");
            let query = uri.query().unwrap_or_default().to_owned();
            received.lock().unwrap().push(query.clone());
            match query.as_str() {
                "catalog=vision&limit=100" => {
                    Json(json!({"data":[{"id":"first"}],"has_more":true,"last_id":"first"}))
                        .into_response()
                }
                "catalog=vision&limit=100&after_id=first" => {
                    Json(json!({"data":[{"id":"second"}],"has_more":false})).into_response()
                }
                _ => StatusCode::BAD_REQUEST.into_response(),
            }
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let (status, body) = discover(
        &app,
        "anthropic",
        format!(
            "http://{addr}/explicit/models?catalog=vision&limit=1&after_id=stale&before_id=stale"
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["models"], json!(["first", "second"]));
    assert_eq!(requests.lock().unwrap().len(), 2);
    server.abort();
}

#[tokio::test]
async fn explicit_catalog_filters_are_not_forwarded_or_visible_in_error_responses() {
    let (_directory, store) = fixtures::temp_store().await;
    let app = management_api(&store);
    let targets = Arc::new(AtomicUsize::new(0));
    let calls = targets.clone();
    let redirect_target = Router::new().fallback(move || {
        calls.fetch_add(1, Ordering::SeqCst);
        async { StatusCode::NOT_FOUND }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let location = format!("http://{}/models", listener.local_addr().unwrap());
    let target = tokio::spawn(async move { axum::serve(listener, redirect_target).await.unwrap() });

    let upstream = Router::new().fallback(move |uri: Uri| {
        let location = location.clone();
        async move {
            match uri.query() {
                Some("catalog=preview-a") => {
                    (StatusCode::FOUND, [(header::LOCATION, location)]).into_response()
                }
                Some("catalog=preview-b") => {
                    (StatusCode::SERVICE_UNAVAILABLE, "fixture upstream detail").into_response()
                }
                _ => StatusCode::BAD_REQUEST.into_response(),
            }
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    for (filter, expected) in [
        ("preview-a", "redirects are not allowed"),
        ("preview-b", "503 Service Unavailable"),
    ] {
        let (status, body) = discover(
            &app,
            "openai",
            format!("http://{addr}/models?catalog={filter}"),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
        let message = body["message"].as_str().unwrap();
        assert!(message.contains(expected), "{body}");
        assert!(!message.contains(filter), "{body}");
        assert!(!message.contains("fixture upstream detail"), "{body}");
        assert!(!message.contains("http://"), "{body}");
    }
    assert_eq!(targets.load(Ordering::SeqCst), 0);
    target.abort();
    server.abort();
}
