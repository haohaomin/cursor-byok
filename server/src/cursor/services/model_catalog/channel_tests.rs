//! Real catalog handlers retain independent aliases while filtering API models.
use super::*;
use crate::{
    alias::{AliasInput, AliasSource, AliasTargetInput, ReturnMode},
    cursor::prompting::{PromptAssets, PromptCompiler},
    model::{ModelChannelInput, ModelChannelSelection, ModelInvocation},
    provider::{Provider, ProviderStream},
    store::Store,
};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;
struct NoCalls;
impl Provider for NoCalls {
    fn stream(&self, _: ModelInvocation, _: CancellationToken) -> ProviderStream {
        panic!("catalog must not invoke a provider")
    }
}
async fn decode<M: Message + Default>(response: Response<Body>) -> M {
    M::decode(
        axum::body::to_bytes(response.into_body(), 1000000)
            .await
            .unwrap(),
    )
    .unwrap()
}
#[tokio::test]
async fn channel_selection_filters_all_cursor_catalogs_and_defaults_but_keeps_aliases() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let input: ModelChannelInput = serde_json::from_value(serde_json::json!({"name":"Channel", "type":"openai", "base_url":"https://example.test", "api_key":"synthetic"})).unwrap();
    let hidden = store
        .create_model(&input.model_input("unassigned"))
        .await
        .unwrap();
    let channel = store.create_model_channel(&input).await.unwrap();
    let visible = store
        .create_channel_models(&channel.id, &[input.model_input("member")])
        .await
        .unwrap()
        .remove(0);
    let alias = store
        .create_alias(&AliasInput {
            display_name: "Alias".into(),
            description: String::new(),
            enabled: true,
            sticky: true,
            return_mode: ReturnMode::NewSessions,
            targets: vec![AliasTargetInput {
                id: None,
                source: AliasSource::Api {
                    model_hash: Some(hidden.model_hash.clone()),
                },
                enabled: true,
            }],
        })
        .await
        .unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(NoCalls),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = CursorProxy::test_upstream(
        crate::network::NetworkClients::new(store.clone()),
        listener.local_addr().unwrap(),
    );
    let worker = tokio::spawn(async move {
        axum::serve(
            listener,
            axum::Router::new().fallback(|| async { Body::empty() }),
        )
        .await
        .unwrap()
    });
    for (selection, expected) in [
        (
            ModelChannelSelection::Channel {
                channel_id: channel.id.clone(),
            },
            vec![visible.model_hash.clone()],
        ),
        (ModelChannelSelection::None, vec![]),
        (
            ModelChannelSelection::All,
            vec![hidden.model_hash.clone(), visible.model_hash.clone()],
        ),
    ] {
        store.select_model_channel(&selection).await.unwrap();
        let available: AvailableModelsAddition = decode(
            available_models(
                State(registry.clone()),
                Extension(proxy.clone()),
                Request::new(Body::empty()),
            )
            .await
            .unwrap(),
        )
        .await;
        let mut ids = expected.clone();
        ids.push(alias.id.clone());
        assert_eq!(available.model_names, ids);
        let usable: UsableModelsAddition = decode(
            usable_models(
                State(registry.clone()),
                Extension(proxy.clone()),
                Request::new(Body::empty()),
            )
            .await
            .unwrap(),
        )
        .await;
        assert_eq!(
            usable
                .models
                .iter()
                .map(|m| m.model_id.clone())
                .collect::<Vec<_>>(),
            ids
        );
        // CLI selection errors list display_model_id, not model_id.
        let group = usable.models.last().unwrap();
        assert_eq!(group.display_model_id, alias.id);
        assert_eq!(group.display_name_short, "Alias");
        let cli: agent::GetDefaultModelForCliResponse = decode(
            default_model_for_cli(State(registry.clone()))
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(cli.model.map(|m| m.model_id), expected.first().cloned());
        let default: DefaultModelResponse =
            decode(default_model(State(registry.clone())).await.unwrap()).await;
        assert_eq!(default.model, expected.first().cloned().unwrap_or_default());
        let nudge: DefaultModelNudgeDataResponse =
            decode(default_model_nudge(State(registry.clone())).await.unwrap()).await;
        assert_eq!(nudge.models_with_no_default_switch, expected);
        assert_eq!(store.models().await.unwrap().len(), 2);
        assert_eq!(store.aliases().await.unwrap().len(), 1);
    }
    worker.abort();
    registry.shutdown().await;
}

async fn catalog_with_upstream(
    endpoint: axum::Router,
) -> (
    TransportRegistry,
    CursorProxy,
    String,
    tokio::task::JoinHandle<()>,
) {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let channel: ModelChannelInput = serde_json::from_value(serde_json::json!({
        "name":"Channel", "type":"openai", "base_url":"https://example.test", "api_key":"synthetic"
    }))
    .unwrap();
    let model = store
        .create_model(&channel.model_input("deepseek-chat"))
        .await
        .unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(NoCalls),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = CursorProxy::test_upstream(
        crate::network::NetworkClients::new(store),
        listener.local_addr().unwrap(),
    );
    let worker = tokio::spawn(async move { axum::serve(listener, endpoint).await.unwrap() });
    (registry, proxy, model.model_hash, worker)
}

#[tokio::test]
async fn stalled_catalog_cannot_consume_the_cursor_request_deadline() {
    use std::time::Duration;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let endpoint = axum::Router::new().fallback(move || {
        tx.send(()).unwrap();
        async { std::future::pending::<Body>().await }
    });
    let (registry, proxy, id, worker) = catalog_with_upstream(endpoint).await;
    let request = || {
        Request::post("/")
            .header("connect-timeout-ms", "1000")
            .body(Body::empty())
            .unwrap()
    };
    let (available, usable) = tokio::time::timeout(Duration::from_secs(1), async {
        tokio::join!(
            available_models(State(registry.clone()), Extension(proxy.clone()), request()),
            usable_models(State(registry.clone()), Extension(proxy), request())
        )
    })
    .await
    .expect("local models must arrive before Cursor gives up");
    assert_eq!(rx.try_recv(), Ok(()));
    assert_eq!(rx.try_recv(), Ok(()));
    let available: AvailableModelsAddition = decode(available.unwrap()).await;
    let usable: UsableModelsAddition = decode(usable.unwrap()).await;
    assert_eq!(available.model_names, std::slice::from_ref(&id));
    assert_eq!(usable.models[0].model_id, id);
    worker.abort();
    registry.shutdown().await;
}

#[tokio::test]
async fn invalid_success_response_cannot_corrupt_local_models() {
    let endpoint = axum::Router::new()
        .route(
            "/html",
            axum::routing::get(|| async { axum::response::Html("<html>offline</html>") }),
        )
        .route(
            "/truncated",
            axum::routing::get(|| async { Body::from(vec![10, 99, 1]) }),
        );
    let (registry, proxy, id, worker) = catalog_with_upstream(endpoint).await;
    for path in ["/html", "/truncated"] {
        let request = || Request::get(path).body(Body::empty()).unwrap();
        let available =
            available_models(State(registry.clone()), Extension(proxy.clone()), request())
                .await
                .unwrap();
        assert_eq!(
            available.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/proto"
        );
        let available: AvailableModelsAddition = decode(available).await;
        let usable: UsableModelsAddition = decode(
            usable_models(State(registry.clone()), Extension(proxy.clone()), request())
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(available.model_names, std::slice::from_ref(&id));
        assert_eq!(usable.models[0].model_id, id);
    }
    worker.abort();
    registry.shutdown().await;
}

#[tokio::test]
async fn official_catalog_keeps_unknown_fields_and_framing_when_appending_local_models() {
    #[derive(Clone, PartialEq, Message)]
    struct Official {
        #[prost(string, repeated, tag = "1")]
        names: Vec<String>,
        #[prost(string, tag = "100")]
        extension: String,
    }
    let official = Official {
        names: vec!["official".into()],
        extension: "retained".into(),
    };
    let bare = official.encode_to_vec();
    let framed = crate::cursor::protocol::connect::encode_message(&official).unwrap();
    let endpoint = axum::Router::new()
        .route(
            "/plain",
            axum::routing::get(move || async move { Body::from(bare) }),
        )
        .route(
            "/frame",
            axum::routing::get(move || async move { Body::from(framed) }),
        );
    let (registry, proxy, id, worker) = catalog_with_upstream(endpoint).await;
    for path in ["/plain", "/frame"] {
        let response = available_models(
            State(registry.clone()),
            Extension(proxy.clone()),
            Request::get(path).body(Body::empty()).unwrap(),
        )
        .await
        .unwrap();
        let len = response.headers()[header::CONTENT_LENGTH]
            .to_str()
            .unwrap()
            .parse::<usize>()
            .unwrap();
        let body = axum::body::to_bytes(response.into_body(), 1_000_000)
            .await
            .unwrap();
        assert_eq!(body.len(), len);
        let (framed, payload) = unary_payload(&body).unwrap();
        assert_eq!(framed, path == "/frame");
        let merged = Official::decode(payload).unwrap();
        assert_eq!(merged.names, ["official", &id]);
        assert_eq!(merged.extension, "retained");
    }

    registry
        .store()
        .select_model_channel(&ModelChannelSelection::None)
        .await
        .unwrap();
    let response = available_models(
        State(registry.clone()),
        Extension(proxy),
        Request::get("/plain").body(Body::empty()).unwrap(),
    )
    .await
    .unwrap();
    let only_official: Official = decode(response).await;
    assert_eq!(only_official, official);
    worker.abort();
    registry.shutdown().await;
}

#[tokio::test]
async fn available_catalog_follows_the_saved_image_input_setting() {
    let endpoint = axum::Router::new().fallback(|| async { Body::empty() });
    let (registry, proxy, mut id, worker) = catalog_with_upstream(endpoint).await;
    for strip in [false, true, false] {
        let mut input = registry
            .store()
            .model(&id)
            .await
            .unwrap()
            .unwrap()
            .to_input();
        input.strip_images = strip;
        id = registry
            .store()
            .update_model(&id, &input)
            .await
            .unwrap()
            .model_hash;
        let catalog: AvailableModelsAddition = decode(
            available_models(
                State(registry.clone()),
                Extension(proxy.clone()),
                Request::new(Body::empty()),
            )
            .await
            .unwrap(),
        )
        .await;
        let model = catalog
            .models
            .iter()
            .find(|entry| entry.name == id)
            .unwrap();
        assert_eq!(model.supports_images, Some(!strip), "strip_images={strip}");
    }
    worker.abort();
    registry.shutdown().await;
}
