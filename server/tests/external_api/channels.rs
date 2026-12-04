use super::*;

fn channel_input(name: &str) -> Value {
    json!({
        "name": name, "type": "openai", "base_url": "https://example.test/v1",
        "use_full_url": false, "api_key": "synthetic-channel-key",
        "openai_endpoint": "/v1/responses", "custom_headers_enabled": true,
        "custom_headers": {"x-tenant": "synthetic"}
    })
}

#[tokio::test]
async fn explicit_empty_channel_survives_activation_and_rename() {
    let (router, provider, store, _directory) = setup().await;
    let before = serde_json::to_value(store.models().await.unwrap()).unwrap();
    let (status, body) = send(
        router.clone(),
        "POST",
        "/__byok-api__/api/channels",
        None,
        channel_input("Empty"),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    let created: Value = serde_json::from_str(&body).unwrap();
    let id = created["id"].as_str().expect("channel ID");
    assert_eq!(created["model_hashes"], json!([]));
    let (status, body) = send(
        router.clone(),
        "PUT",
        "/__byok-api__/api/channels/selection",
        None,
        json!({"mode":"channel","channel_id":id}),
    )
    .await;
    assert!(status.is_success(), "{body}");
    let (status, body) = send(
        router.clone(),
        "PUT",
        &format!("/__byok-api__/api/channels/{id}"),
        None,
        channel_input("Renamed"),
    )
    .await;
    assert!(status.is_success(), "{body}");
    let (status, body) = send(
        router,
        "GET",
        "/__byok-api__/api/channels",
        None,
        Value::Null,
    )
    .await;
    assert!(status.is_success(), "{body}");
    let catalog: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(
        catalog["selection"],
        json!({"mode":"channel","channel_id":id})
    );
    assert_eq!(catalog["channels"][0]["id"], id);
    assert_eq!(catalog["channels"][0]["name"], "Renamed");
    assert_eq!(catalog["channels"][0]["model_hashes"], json!([]));
    assert_eq!(
        serde_json::to_value(store.models().await.unwrap()).unwrap(),
        before
    );
    assert!(provider.requests().is_empty());
}

#[tokio::test]
async fn channel_catalog_measurement_preserves_config_and_never_invokes_a_model() {
    use cursor_server::store::{ProxyMode, ProxySettingsInput};
    use std::sync::atomic::{AtomicUsize, Ordering};
    let (router, provider, store, _directory) = setup().await;
    store
        .set_proxy_settings(ProxySettingsInput {
            mode: ProxyMode::Custom,
            address: "http://127.0.0.1:9".into(),
            auth_enabled: false,
            username: String::new(),
            password: None,
        })
        .await
        .unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let catalog = Router::new().fallback(move |uri: axum::http::Uri, headers: HeaderMap| {
        count.fetch_add(1, Ordering::SeqCst);
        assert_eq!(uri.path(), "/tenant/v1/models");
        assert_eq!(headers.get("x-tenant").unwrap(), "synthetic");
        async { Json(json!({"data":[{"id":"a"},{"id":"b"}]})) }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/tenant", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, catalog).await.unwrap() });
    let mut input = channel_input("Catalog only");
    input["base_url"] = json!(base);
    let (status, body) = send(
        router.clone(),
        "POST",
        "/__byok-api__/api/channels",
        None,
        input,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    let created: Value = serde_json::from_str(&body).unwrap();
    let before = serde_json::to_value(store.models().await.unwrap()).unwrap();
    let channels_before = serde_json::to_value(store.model_channels().await.unwrap()).unwrap();
    let (status, body) = send(
        router,
        "POST",
        &format!(
            "/__byok-api__/api/channels/{}/discover",
            created["id"].as_str().unwrap()
        ),
        None,
        Value::Null,
    )
    .await;
    server.abort();
    assert!(status.is_success(), "{body}");
    let result: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(result["models"], json!(["a", "b"]));
    assert!(result["elapsed_ms"].is_u64());
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        serde_json::to_value(store.models().await.unwrap()).unwrap(),
        before
    );
    assert_eq!(
        serde_json::to_value(store.model_channels().await.unwrap()).unwrap(),
        channels_before
    );
    assert!(provider.requests().is_empty());
}
