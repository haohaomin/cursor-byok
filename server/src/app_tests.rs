//! Ensures management routes never reach a network listener or upstream proxy.
use super::router_for_listener;
use axum::{
    body::Body,
    http::{Request, StatusCode},
    routing::{any, get},
    Router,
};
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

#[tokio::test]
async fn quit_rejects_an_incomplete_upload_but_drains_an_accepted_save() {
    use axum::{body::Bytes, routing::post, Json};
    use tokio::time::{timeout, Duration};

    let shutdown = CancellationToken::new();
    let release = CancellationToken::new();
    let saved = release.clone();
    let path = "/__byok-api__/api/models";
    let control = Router::new().route(
        path,
        post(move |Json(input): Json<serde_json::Value>| async move {
            assert_eq!(input["name"], "accepted");
            saved.cancelled().await;
            StatusCode::CREATED
        }),
    );
    let router = router_for_listener(
        Router::new(),
        control,
        "127.0.0.1:3000".parse().unwrap(),
        shutdown.clone(),
    );
    let send = |body| {
        Box::pin(
            router.clone().oneshot(
                Request::post(path)
                    .header("Content-Type", "application/json")
                    .body(body)
                    .unwrap(),
            ),
        )
    };
    let mut complete = send(Body::from(r#"{"name":"accepted"}"#));
    assert!(futures_util::poll!(&mut complete).is_pending());
    // A well-formed prefix is still not a complete request. Returning EOF on
    // cancellation would silently submit it to the handler.
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Bytes, std::io::Error>>(1);
    tx.send(Ok(Bytes::from_static(br#"{"name":"unfinished"}"#)))
        .await
        .unwrap();
    let mut partial = send(Body::from_stream(
        tokio_stream::wrappers::ReceiverStream::new(rx),
    ));
    assert!(futures_util::poll!(&mut partial).is_pending());
    shutdown.cancel();
    let response = timeout(Duration::from_secs(1), partial)
        .await
        .expect("unfinished upload held server shutdown")
        .unwrap();
    assert!(response.status().is_client_error());
    assert!(tx.is_closed());
    assert!(futures_util::poll!(&mut complete).is_pending());
    release.cancel();
    assert_eq!(complete.await.unwrap().status(), StatusCode::CREATED);
}

#[tokio::test]
async fn management_routes_require_an_actual_loopback_listener() {
    for (address, expected) in [
        ("127.0.0.1:3000", StatusCode::NO_CONTENT),
        ("[::1]:3000", StatusCode::NO_CONTENT),
        ("0.0.0.0:3000", StatusCode::FORBIDDEN),
        ("[::]:3000", StatusCode::FORBIDDEN),
        ("192.168.1.2:3000", StatusCode::FORBIDDEN),
    ] {
        let router = Router::new()
            .route(
                "/byok/v1/models",
                get(|| async { StatusCode::UNAUTHORIZED }),
            )
            .route(
                "/__byok-api__/healthz",
                get(|| async { StatusCode::NO_CONTENT }),
            )
            .fallback(|| async { StatusCode::BAD_GATEWAY });
        let mut control = Router::new();
        let management_paths = [
            "/byok/mcp",
            "/byok/mcp/child",
            "/__byok-api__",
            "/__byok-api__/",
            "/__byok-api__/api/settings/compaction",
            "/__byok-api__/api/settings/compaction/prompt-files",
            "/__byok-api__/api/desktop/compaction-prompts/open",
            "/__byok-api__/api/desktop/open-external-url",
            "/__byok-api__/assets/index.js",
            "/byok/app/v1",
            "/byok/app/v1/",
            "/byok/app/v1/models",
            "/byok/app/v1/settings/app-api",
        ];
        for path in management_paths {
            control = control.route(path, any(|| async { StatusCode::NO_CONTENT }));
        }
        let router = router_for_listener(
            router,
            control,
            address.parse().unwrap(),
            CancellationToken::new(),
        );
        for path in management_paths {
            for method in ["GET", "PUT", "POST", "DELETE"] {
                let response = router
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(path)
                            .method(method)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(response.status(), expected, "{address} {method} {path}");
            }
        }
        for (path, status) in [
            ("/byok/v1/models", StatusCode::UNAUTHORIZED),
            ("/__byok-api__/healthz", StatusCode::NO_CONTENT),
        ] {
            let response = router
                .clone()
                .oneshot(Request::get(path).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), status, "{address} {path}");
        }
    }
}
