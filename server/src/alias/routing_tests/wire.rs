//! Entry-point contracts with the real router and isolated HTTP model peers.
use super::*;
use axum::{body::to_bytes, http::Request};
use tower::ServiceExt;

#[tokio::test]
async fn external_catalog_and_all_three_protocols_route_stable_group_ids() {
    use crate::api::byok;
    let fixture = Fixture::new(vec![
        Reply::Status(503),
        Reply::Text("BACKUP"),
        Reply::Text("BACKUP"),
        Reply::Text("BACKUP"),
        Reply::Text("BACKUP"),
        Reply::Text("BACKUP"),
        Reply::Text("BACKUP"),
    ])
    .await;
    fixture
        .store
        .set_external_api_settings(crate::store::ExternalApiSettings {
            enabled: true,
            api_key: "fixture-key".into(),
        })
        .await
        .unwrap();
    let plugins =
        PluginRegistry::for_test(fixture.store.clone(), fixture._directory.path()).unwrap();
    let app = byok::router(
        fixture.store.clone(),
        plugins,
        Arc::new(fixture.router.clone()),
        Some(byok::NativeForwarder::new(
            fixture.store.clone(),
            NetworkClients::new(fixture.store.clone()),
            Duration::from_secs(3),
            Duration::from_secs(3),
        )),
        CancellationToken::new(),
    );
    let list = || {
        Request::get("/byok/v1/models")
            .header("authorization", "Bearer fixture-key")
            .body(axum::body::Body::empty())
            .unwrap()
    };
    for name in ["Test group", "Renamed group"] {
        let mut config = fixture.alias.config.clone();
        config.display_name = name.into();
        fixture
            .store
            .update_alias(&fixture.alias.id, &config)
            .await
            .unwrap();
        let response = app.clone().oneshot(list()).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let catalog: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 100_000).await.unwrap())
                .unwrap();
        let group = catalog["data"]
            .as_array()
            .unwrap()
            .iter()
            .find(|model| model["id"] == fixture.alias.id)
            .unwrap();
        assert_eq!(group["name"], name);
    }
    for (path, input) in [
        (
            "chat/completions",
            json!({"messages":[{"role":"user","content":"hello"}]}),
        ),
        ("responses", json!({"input":"hello"})),
        (
            "messages",
            json!({"messages":[{"role":"user","content":"hello"}], "max_tokens":100}),
        ),
    ] {
        for stream in [false, true] {
            let mut body = input.clone();
            body["model"] = json!(fixture.alias.id);
            body["stream"] = json!(stream);
            let response = app
                .clone()
                .oneshot(
                    Request::post(format!("/byok/v1/{path}"))
                        .header("authorization", "Bearer fixture-key")
                        .header("content-type", "application/json")
                        .body(axum::body::Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK, "{path}, stream={stream}");
            let bytes = to_bytes(response.into_body(), 100_000).await.unwrap();
            let body = String::from_utf8(bytes.to_vec()).unwrap();
            assert!(body.contains("BACKUP"), "{path}: {body}");
            assert!(
                body.contains(&fixture.alias.id),
                "public model identity changed: {body}"
            );
            if stream {
                assert!(!body.contains("\"error\""), "{body}");
            }
        }
    }
    assert_eq!(
        fixture.called_models(),
        ["primary", "backup", "backup", "backup", "backup", "backup", "backup"]
    );
    let metrics = fixture.store.alias_metrics().await.unwrap();
    assert_eq!(
        (
            metrics[0].calls,
            metrics[0].attempts,
            metrics[0].switches,
            metrics[0].succeeded
        ),
        (6, 7, 1, 6)
    );
    let mut config = fixture.alias.config.clone();
    config.enabled = false;
    fixture
        .store
        .update_alias(&fixture.alias.id, &config)
        .await
        .unwrap();
    let response = app.oneshot(list()).await.unwrap();
    let body = to_bytes(response.into_body(), 100_000).await.unwrap();
    assert!(!String::from_utf8_lossy(&body).contains(&fixture.alias.id));
}

#[tokio::test]
async fn commit_generation_routes_group_and_rejects_it_after_disabling() {
    use crate::{
        api::cursor,
        cursor::{
            prompting::{PromptAssets, PromptCompiler},
            protocol::{connect, proto::aiserver::v1 as ai},
            transport::TransportRegistry,
        },
    };
    use prost::Message;
    let fixture = Fixture::new(vec![
        Reply::Status(503),
        Reply::Text("feat: fixture commit"),
    ])
    .await;
    fixture
        .store
        .set_commit_settings(crate::store::CommitSettings {
            model_id: fixture.alias.id.clone(),
            prompt: String::new(),
            prompt_locale: crate::store::CommitPromptLocale::ZhCn,
        })
        .await
        .unwrap();
    let assets =
        PromptAssets::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"))
            .unwrap();
    let registry = TransportRegistry::new(
        fixture.store.clone(),
        Arc::new(fixture.router.clone()),
        PromptCompiler::new(assets),
    );
    let app = cursor::router(registry, NetworkClients::new(fixture.store.clone())).unwrap();
    let request = || {
        Request::post("/aiserver.v1.AiService/WriteGitCommitMessage")
            .header("content-type", "application/proto")
            .body(axum::body::Body::from(
                connect::encode_message(&ai::WriteGitCommitMessageRequest {
                    diffs: vec!["diff --git a/fixture.txt b/fixture.txt".into()],
                    ..Default::default()
                })
                .unwrap(),
            ))
            .unwrap()
    };
    let response = app.clone().oneshot(request()).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = to_bytes(response.into_body(), 100_000).await.unwrap();
    let response = ai::WriteGitCommitMessageResponse::decode(bytes).unwrap();
    assert_eq!(response.commit_message, "feat: fixture commit");
    assert_eq!(fixture.called_models(), ["primary", "backup"]);
    let mut config = fixture.alias.config.clone();
    config.enabled = false;
    fixture
        .store
        .update_alias(&fixture.alias.id, &config)
        .await
        .unwrap();
    let response = app.oneshot(request()).await.unwrap();
    assert_ne!(response.status(), StatusCode::OK);
    assert_eq!(fixture.called_models(), ["primary", "backup"]);
}
