use super::*;
use axum::{http::StatusCode, response::IntoResponse, Router};
use std::sync::atomic::{AtomicUsize, Ordering};

impl OfficialImages {
    pub(crate) async fn test_store() -> crate::store::Store {
        use crate::store::{ProxyMode, ProxySettingsInput, Store};

        let store = Store::connect("sqlite::memory:").await.unwrap();
        // The custom route excludes loopback. Keep fixture RPCs off the host
        // proxy without changing process-wide settings for concurrent tests.
        store
            .set_proxy_settings(ProxySettingsInput {
                mode: ProxyMode::Custom,
                address: "http://127.0.0.1:1".into(),
                ..Default::default()
            })
            .await
            .unwrap();
        store
    }
}

struct Server {
    client: OfficialImages,
    worker: tokio::task::JoinHandle<()>,
    requests: Arc<AtomicUsize>,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.worker.abort();
    }
}

async fn server(status: StatusCode, body: Vec<u8>, slow: bool) -> Server {
    let requests = Arc::new(AtomicUsize::new(0));
    let count = requests.clone();
    let router = Router::new().fallback(move || {
        let body = body.clone();
        let count = count.clone();
        async move {
            count.fetch_add(1, Ordering::Relaxed);
            if slow {
                tokio::time::sleep(Duration::from_secs(60)).await;
            }
            (
                status,
                [("location", "http://127.0.0.1:1/must-not-follow")],
                body,
            )
                .into_response()
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let worker = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let store = OfficialImages::test_store().await;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        "Bearer test-only-official-identity".parse().unwrap(),
    );
    let client = OfficialImages::from_request(
        CursorProxy::test_upstream(crate::network::NetworkClients::new(store), address),
        &headers,
        crate::store::ImageGenerationSettings {
            enabled: true,
            ..Default::default()
        },
    )
    .unwrap();
    client
        .0
        .model
        .set(ai::GetDefaultModelResponse {
            model: "official-fixture-model".into(),
            ..Default::default()
        })
        .unwrap();
    Server {
        client,
        worker,
        requests,
    }
}

#[tokio::test]
async fn image_http_failures_do_not_expose_remote_bodies_or_follow_redirects() {
    for status in [
        StatusCode::UNAUTHORIZED,
        StatusCode::FORBIDDEN,
        StatusCode::TOO_MANY_REQUESTS,
        StatusCode::INTERNAL_SERVER_ERROR,
        StatusCode::FOUND,
    ] {
        let server = server(status, b"private-token-and-account-data".to_vec(), false).await;
        let error = server
            .client
            .generate("description".into(), vec![], None)
            .await
            .err()
            .unwrap()
            .to_string();
        assert!(
            error.contains(&status.as_u16().to_string()),
            "{status}: {error}"
        );
        assert!(!error.contains("private-token"));
        assert_eq!(server.requests.load(Ordering::Relaxed), 1);
    }
}

#[tokio::test]
async fn image_provider_errors_remain_typed_and_sanitized() {
    for (restricted, blocked, code, expected) in [
        (true, false, None, "not permitted"),
        (false, true, None, "content policy"),
        (false, false, Some(429), "429"),
    ] {
        let response = ai::RunGenerateImageResponse {
            result: Some(ai::run_generate_image_response::Result::Error(
                ai::RunGenerateImageError {
                    error: "private-prompt-and-credential".into(),
                    model_restricted: restricted,
                    content_safety_blocked: blocked,
                    provider_status_code: code,
                },
            )),
        };
        let server = server(StatusCode::OK, response.encode_to_vec(), false).await;
        let error = server
            .client
            .generate("description".into(), vec![], None)
            .await
            .err()
            .unwrap()
            .to_string();
        assert!(error.contains(expected));
        assert!(!error.contains("private-prompt"));
    }
}

#[tokio::test]
async fn image_empty_corrupt_oversized_and_missing_responses_are_rejected() {
    for encoded in [
        String::new(),
        "invalid base64".into(),
        STANDARD.encode(vec![0; MAX_IMAGE_BYTES + 1]),
    ] {
        let response = ai::RunGenerateImageResponse {
            result: Some(ai::run_generate_image_response::Result::Success(
                ai::RunGenerateImageSuccess {
                    image_data: encoded,
                    mime_type: "image/png".into(),
                },
            )),
        };
        let server = server(StatusCode::OK, response.encode_to_vec(), false).await;
        assert!(server
            .client
            .generate("description".into(), vec![], None)
            .await
            .is_err());
    }
    for body in [vec![0xff], Vec::new(), vec![0; MAX_RPC_BYTES + 1]] {
        let server = server(StatusCode::OK, body, false).await;
        assert!(server
            .client
            .generate("description".into(), vec![], None)
            .await
            .is_err());
    }
}

#[tokio::test]
async fn image_rpc_has_a_bounded_deadline() {
    let server = server(StatusCode::OK, Vec::new(), true).await;
    let error = tokio::time::timeout(
        Duration::from_secs(5),
        server.client.rpc::<_, ai::RunGenerateImageResponse>(
            "/aiserver.v1.AiService/RunGenerateImage",
            ai::RunGenerateImageRequest::default(),
            Duration::from_millis(50),
        ),
    )
    .await
    .expect("the RPC deadline must finish before the stalled server")
    .unwrap_err()
    .to_string();
    assert!(error.contains("timed out"));
    // The deadline includes client initialization and connection setup. Under
    // CI load it can legitimately expire before the server receives a request.
    // Other tests assert actual delivery; here require timeout without retries.
    assert!(server.requests.load(Ordering::Relaxed) <= 1);
}
