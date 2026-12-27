//! External HTTP requests must use the selected model's WebSocket transport.
use super::*;
use futures_util::{SinkExt, StreamExt};
use hudsucker::tokio_tungstenite::{accept_async, tungstenite::Message};

#[tokio::test]
async fn websocket_models_use_the_provider_router_for_external_responses_and_chat() {
    let (_directory, store) = fixtures::temp_store().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    store
        .set_proxy_settings(cursor_server::store::ProxySettingsInput {
            mode: cursor_server::store::ProxyMode::Custom,
            address: "http://127.0.0.1:9".into(),
            ..Default::default()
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
    let provider = Arc::new(ProviderRouter::new(
        store.clone(),
        plugins.clone(),
        clients.clone(),
        Duration::from_secs(5),
        Duration::from_secs(5),
    ));
    let router = byok::router(
        store.clone(),
        plugins,
        provider,
        Some(byok::NativeForwarder::new(
            store.clone(),
            clients,
            Duration::from_secs(5),
            Duration::from_secs(5),
        )),
        CancellationToken::new(),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut input = model_input();
    input.base_url = format!("ws://{}", listener.local_addr().unwrap());
    input.openai_endpoint = OPENAI_RESPONSES_ENDPOINT.into();
    input.reasoning_effort = Some("low".into());
    store.create_model(&input).await.unwrap();
    let (sent, mut received) = tokio::sync::mpsc::unbounded_channel();
    let server = tokio::spawn(async move {
        for index in 0..8 {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut socket = accept_async(tcp).await.unwrap();
            let Message::Text(text) = socket.next().await.unwrap().unwrap() else {
                panic!("expected request")
            };
            sent.send(serde_json::from_str::<Value>(&text).unwrap())
                .unwrap();
            for event in [
                json!({"type":"response.created","response":{"id":format!("resp_{index}"),"status":"in_progress"}}),
                json!({"type":"response.completed","response":{"id":format!("resp_{index}"),"status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"websocket answer"}]}],"usage":{"input_tokens":2,"output_tokens":3}}}),
            ] {
                socket
                    .send(Message::Text(event.to_string().into()))
                    .await
                    .unwrap();
            }
        }
    });
    for (key, value) in [
        ("previous_response_id", json!("previous-http-call")),
        ("conversation", json!("previous-http-conversation")),
        ("background", json!(true)),
    ] {
        let mut request = json!({"model":"work/qwen/model","input":"hello"});
        request[key] = value;
        let (status, body) = send(
            router.clone(),
            "POST",
            "/byok/v1/responses",
            Some("secret"),
            request,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "stateful {key} was silently ignored: {body}"
        );
        assert!(
            received.try_recv().is_err(),
            "invalid stateful request reached upstream"
        );
    }
    for path in ["/byok/v1/responses", "/byok/v1/chat/completions"] {
        for (stream, explicit) in [(false, false), (false, true), (true, false), (true, true)] {
            let mut request = json!({"model":"work/qwen/model","stream":stream,"max_output_tokens":128,"max_completion_tokens":128});
            if path.ends_with("/responses") {
                request["input"] = json!("hello");
                if explicit {
                    request["reasoning"] = json!({"effort":"high"});
                }
            } else {
                request["messages"] = json!([{"role":"user","content":"hello"}]);
                if explicit {
                    request["reasoning_effort"] = json!("high");
                }
            }
            if explicit {
                request["service_tier"] = json!("fast");
            }
            let (status, body) = tokio::time::timeout(
                Duration::from_secs(10),
                send(router.clone(), "POST", path, Some("secret"), request),
            )
            .await
            .unwrap();
            assert_eq!(status, StatusCode::OK, "{path}: {body}");
            assert!(body.contains("websocket answer"), "{body}");
            let frame = received.recv().await.unwrap();
            assert_eq!(frame["type"], "response.create");
            assert_eq!(frame["model"], "qwen/model");
            assert_eq!(frame["max_output_tokens"], 128);
            assert_eq!(
                frame["reasoning"]["effort"],
                if explicit { "high" } else { "low" }
            );
            assert_eq!(
                frame.get("service_tier").and_then(Value::as_str),
                explicit.then_some("fast")
            );
            assert!(
                frame.get("previous_response_id").is_none(),
                "external HTTP requests must not share a Run"
            );
        }
    }
    server.await.unwrap();
}
