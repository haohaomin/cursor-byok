use super::*;
use axum::{extract::Query, Json, Router};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

struct Catalog {
    base_url: String,
    requests: Arc<AtomicUsize>,
    after_ids: Arc<Mutex<Vec<Option<String>>>>,
    extra_request: Arc<tokio::sync::Notify>,
    server: tokio::task::JoinHandle<()>,
}

impl Drop for Catalog {
    fn drop(&mut self) {
        self.server.abort();
    }
}

async fn catalog(pages: Vec<Value>) -> Catalog {
    let requests = Arc::new(AtomicUsize::new(0));
    let after_ids = Arc::new(Mutex::new(Vec::new()));
    let extra_request = Arc::new(tokio::sync::Notify::new());
    let count = requests.clone();
    let queries = after_ids.clone();
    let signal = extra_request.clone();
    let router = Router::new().fallback(move |Query(query): Query<HashMap<String, String>>| {
        let index = count.fetch_add(1, Ordering::SeqCst);
        queries.lock().unwrap().push(query.get("after_id").cloned());
        if index >= pages.len() {
            signal.notify_one();
        }
        let page = pages[index.min(pages.len() - 1)].clone();
        async move { Json(page) }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}/v1", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    Catalog {
        base_url,
        requests,
        after_ids,
        extra_request,
        server,
    }
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap()
}

async fn discover(catalog: &Catalog, provider: ProviderType) -> Result<DiscoveredModels> {
    discover_models_from_endpoint(&client(), provider, &catalog.base_url, "", &json!({})).await
}

async fn assert_rejected_without_extra_page(catalog: &Catalog, reason: &str) {
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::select! {
            result = discover(catalog, ProviderType::Anthropic) => result,
            _ = catalog.extra_request.notified() => panic!("catalog made an extra request instead of stopping: {}", catalog.requests.load(Ordering::SeqCst)),
        }
    }).await.expect("discovery did not terminate");
    let error = match result {
        Err(error) => error.to_string(),
        Ok(_) => panic!("invalid catalog was accepted"),
    };
    assert!(error.contains(reason), "{error}");
}

#[tokio::test]
async fn repeated_and_cyclic_cursors_stop_without_replaying_pages() {
    for cursors in [vec!["a", "a"], vec!["a", "b", "a"]] {
        let pages = cursors
            .into_iter()
            .map(|cursor| json!({"data":[{"id":cursor}],"has_more":true,"last_id":cursor}))
            .collect();
        let catalog = catalog(pages).await;
        assert_rejected_without_extra_page(&catalog, "repeated").await;
    }
}

#[tokio::test]
async fn blank_or_missing_next_cursor_is_rejected() {
    for cursor in [Value::Null, json!(""), json!("   ")] {
        let catalog = catalog(vec![
            json!({"data":[{"id":"a"}],"has_more":true,"last_id":cursor}),
        ])
        .await;
        assert_rejected_without_extra_page(&catalog, "last_id").await;
    }
}

#[tokio::test]
async fn changing_cursors_cannot_exceed_the_page_budget() {
    let pages = (0..20).map(|index| json!({"data":[{"id":format!("model-{index}")}],"has_more":true,"last_id":format!("cursor-{index}")})).collect();
    let catalog = catalog(pages).await;
    assert_rejected_without_extra_page(&catalog, "page limit").await;
    assert_eq!(catalog.requests.load(Ordering::SeqCst), 20);
}

#[tokio::test]
async fn oversized_catalogs_are_errors_not_partial_success() {
    let catalog = catalog(vec![json!({"data":(0..5001).map(|index| json!({"id":format!("model-{index}")})).collect::<Vec<_>>()})]).await;
    for provider in [ProviderType::OpenAiResponses, ProviderType::Anthropic] {
        let result = discover(&catalog, provider).await;
        let error = match result {
            Err(error) => error.to_string(),
            Ok(_) => panic!("oversized model catalog was accepted"),
        };
        assert!(error.contains("model limit"), "{error}");
    }
}

#[tokio::test]
async fn oversized_response_body_is_rejected_before_accepting_ids() {
    let catalog = catalog(vec![json!({"data":[{"id":"x".repeat(4 * 1024 * 1024)}]})]).await;
    let result = discover(&catalog, ProviderType::OpenAiResponses).await;
    let error = match result {
        Err(error) => error.to_string(),
        Ok(_) => panic!("oversized response body was accepted"),
    };
    assert!(error.contains("size limit"), "{error}");
}

#[tokio::test]
async fn valid_pagination_preserves_cursors_and_returns_all_unique_ids() {
    let catalog = catalog(vec![
        json!({"data":[{"id":"b"},{"id":"a"}],"has_more":true,"last_id":"a"}),
        json!({"data":[{"id":"a"},{"id":"c"}],"has_more":false,"last_id":"c"}),
    ])
    .await;
    let models = discover(&catalog, ProviderType::Anthropic).await.unwrap();
    assert_eq!(models.models, vec!["a", "b", "c"]);
    assert_eq!(
        *catalog.after_ids.lock().unwrap(),
        vec![None, Some("a".into())]
    );
    assert_eq!(catalog.requests.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn model_limit_applies_across_pages_without_truncating_valid_catalogs() {
    for total in [5000, 5001] {
        let ids = |start, end| {
            (start..end)
                .map(|id| json!({"id":format!("model-{id}")}))
                .collect::<Vec<_>>()
        };
        let catalog = catalog(vec![
            json!({"data":ids(0, 3000),"has_more":true,"last_id":"model-2999"}),
            json!({"data":ids(3000, total),"has_more":false}),
        ])
        .await;
        let result = discover(&catalog, ProviderType::Anthropic).await;
        if total == 5000 {
            assert_eq!(result.unwrap().models.len(), total);
        } else {
            assert!(matches!(result, Err(error) if error.to_string().contains("model limit")));
        }
    }
    let pages = (0..20).map(|id| json!({"data":[{"id":format!("model-{id}")}],"has_more":id < 19,"last_id":format!("model-{id}")})).collect();
    let catalog = catalog(pages).await;
    assert_eq!(
        discover(&catalog, ProviderType::Anthropic)
            .await
            .unwrap()
            .models
            .len(),
        20
    );
}

#[tokio::test]
async fn chunked_bodies_cannot_bypass_the_byte_limit() {
    use axum::{
        body::{Body, Bytes},
        http::Response,
    };
    let router = Router::new().fallback(|| async {
        let chunk = Bytes::from(vec![b' '; 64 * 1024]);
        let stream =
            futures_util::stream::iter(std::iter::repeat_n(chunk, 65).map(Ok::<_, std::io::Error>));
        Response::new(Body::from_stream(stream))
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/models", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let result = read_page(client().get(url)).await;
    server.abort();
    assert!(matches!(result, Err(error) if error.to_string().contains("size limit")));
}

#[tokio::test]
async fn route_fallback_only_handles_missing_first_page_and_keeps_custom_headers() {
    use axum::http::{HeaderMap, StatusCode, Uri};
    use axum::response::IntoResponse;
    for (first_status, second_page_failure, expected_count) in [
        (StatusCode::NOT_FOUND, false, 2),
        (StatusCode::METHOD_NOT_ALLOWED, false, 2),
        (StatusCode::UNAUTHORIZED, false, 1),
        (StatusCode::TOO_MANY_REQUESTS, false, 1),
        (StatusCode::OK, true, 2),
    ] {
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let router = Router::new().fallback(move |uri: Uri, headers: HeaderMap| async move {
            count.fetch_add(1, Ordering::SeqCst);
            assert_eq!(headers.get("x-provider-key").unwrap(), "synthetic-header");
            assert_eq!(headers.get("x-api-key").unwrap(), "synthetic-api-key");
            if uri.path() == "/custom/v1/models" {
                if second_page_failure && uri.query().unwrap_or_default().contains("after_id") {
                    return (StatusCode::NOT_FOUND, "synthetic-remote-secret").into_response();
                }
                if !first_status.is_success() {
                    return (first_status, "synthetic-remote-secret").into_response();
                }
                return Json(json!({"data":[{"id":"a"}],"has_more":true,"last_id":"a"}))
                    .into_response();
            }
            assert_eq!(uri.path(), "/custom/models");
            Json(json!({"data":[{"id":"fallback-model"}]})).into_response()
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/custom", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let result = discover_models_from_endpoint(
            &client(),
            ProviderType::Anthropic,
            &base,
            "synthetic-api-key",
            &json!({"x-provider-key":"synthetic-header"}),
        )
        .await;
        server.abort();
        assert_eq!(calls.load(Ordering::SeqCst), expected_count);
        if matches!(
            first_status,
            StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED
        ) {
            assert_eq!(result.unwrap().models, vec!["fallback-model"]);
        } else {
            let error = match result {
                Err(error) => error.to_string(),
                Ok(_) => panic!("discovery hid an upstream error"),
            };
            assert!(!error.contains("synthetic"), "{error}");
        }
    }
}

#[test]
fn discovery_paths_keep_provider_prefixes_and_reject_invalid_catalogs() {
    for (input, expected) in [
        ("https://example.test", vec!["/v1/models", "/models"]),
        ("https://example.test/api/v4", vec!["/api/v4/models"]),
        (
            "https://example.test/coding/v1/messages",
            vec!["/coding/v1/models"],
        ),
        (
            "https://example.test/api/v4/chat/completions",
            vec!["/api/v4/models"],
        ),
        (
            "https://example.test/catalog/models",
            vec!["/catalog/models"],
        ),
    ] {
        let urls = model_discovery_urls(input).unwrap();
        assert_eq!(
            urls.iter().map(|url| url.path()).collect::<Vec<_>>(),
            expected
        );
    }
    assert!(model_ids(&json!([])).unwrap().is_empty());
    for value in [
        json!({"error":"synthetic-secret"}),
        json!([{}]),
        json!([""]),
    ] {
        let error = model_ids(&value).unwrap_err().to_string();
        assert!(!error.contains("synthetic"), "{error}");
    }
}

#[tokio::test]
async fn stalled_discovery_is_cancelled_by_the_total_deadline() {
    let router = Router::new().fallback(|| async {
        std::future::pending::<()>().await;
        Json(json!({"data":[]}))
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let result = tokio::time::timeout(
        Duration::from_secs(35),
        discover_models_from_endpoint(
            &client(),
            ProviderType::OpenAiResponses,
            &base,
            "",
            &json!({}),
        ),
    )
    .await;
    server.abort();
    assert!(matches!(result.unwrap(), Err(error) if error.to_string().contains("timed out")));
}

#[tokio::test]
async fn websocket_channels_discover_models_over_the_corresponding_http_endpoint() {
    let catalog = catalog(vec![json!({"data":[{"id":"local-model"}]})]).await;
    let models = discover_models_from_endpoint(
        &client(),
        ProviderType::OpenAiResponses,
        &catalog.base_url.replacen("http://", "ws://", 1),
        "",
        &json!({}),
    )
    .await
    .unwrap();
    assert_eq!(models.models, vec!["local-model"]);
    assert_eq!(catalog.requests.load(Ordering::SeqCst), 1);
    let urls = model_discovery_urls("wss://api.example.test/prefix/v1/responses?route=a").unwrap();
    assert_eq!(
        urls[0].as_str(),
        "https://api.example.test/prefix/v1/models"
    );
}
