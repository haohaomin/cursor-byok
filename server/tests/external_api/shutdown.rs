//! A shutdown must interrupt both passthrough and converted external calls.
use super::*;
use futures_util::future::join_all;
use tokio::time::timeout;

#[tokio::test]
async fn shutdown_ends_pending_requests_without_sending_success() {
    let (_dir, store) = fixtures::temp_store().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut model = model_input();
    model.base_url = format!("http://{}", listener.local_addr().unwrap());
    store.create_model(&model).await.unwrap();
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    let clients = NetworkClients::new(store.clone());
    let plugins = PluginRegistry::managed(
        store.clone(),
        clients.clone(),
        PluginRuntime::managed().unwrap(),
        "0.1.0".into(),
    )
    .unwrap();
    let wait = Duration::from_secs(30);
    let provider = ProviderRouter::new(store.clone(), plugins.clone(), clients.clone(), wait, wait);
    let shutdown = CancellationToken::new();
    let router = byok::router(
        store.clone(),
        plugins,
        Arc::new(provider),
        Some(byok::NativeForwarder::new(
            store.clone(),
            clients,
            wait,
            wait,
        )),
        shutdown.clone(),
    );
    let mut calls = Vec::new();
    let mut converted_streams = Vec::new();
    for path in [
        "/byok/v1/chat/completions",
        "/byok/v1/responses",
        "/byok/v1/messages",
    ] {
        for stream in [false, true] {
            let mut body = json!({"model":"work/qwen/model", "stream":stream});
            if path.ends_with("responses") {
                body["input"] = json!("hello");
            } else {
                body["messages"] = json!([{"role":"user","content":"hello"}]);
                body["max_tokens"] = json!(100);
            }
            calls.push(send(router.clone(), "POST", path, Some("secret"), body));
            converted_streams.push(stream && !path.ends_with("chat/completions"));
        }
    }
    // Hold all upstream connections before the first response header.
    let mut peers = Vec::new();
    let total = calls.len();
    let stop = async {
        for _ in 0..total {
            peers.push(listener.accept().await.unwrap().0);
        }
        shutdown.cancel();
    };
    let results = timeout(Duration::from_secs(5), async {
        tokio::join!(stop, join_all(calls))
    })
    .await
    .expect("external calls held shutdown")
    .1;
    for ((status, body), converted) in results.iter().zip(converted_streams) {
        if converted {
            // Converted SSE has already opened with a protocol start event.
            assert_eq!(*status, StatusCode::OK);
            assert!(body.contains("event: error"), "{body}");
            assert!(!body.contains("response.completed") && !body.contains("message_stop"));
        } else {
            assert_eq!(*status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
        }
        assert!(body.contains("server shutting down"), "{body}");
    }
    timeout(Duration::from_secs(2), async {
        loop {
            let records = store.llm_calls(10).await.unwrap();
            if records.len() == total && records.iter().all(|call| call.status == "cancelled") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("pending calls were not cancelled");
}
