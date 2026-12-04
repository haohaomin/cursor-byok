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
