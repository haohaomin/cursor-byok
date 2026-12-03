//! Real isolated Deno worker + SQLite + localhost HTTP model, without accounts.
use super::*;
use crate::{
    alias::{AliasInput, AliasSource, AliasTargetInput, ReturnMode},
    model::{ModelRequest, ModelSpec, PromptSpec},
    provider::{Provider, ProviderRouter},
};
use futures_util::StreamExt;
use std::sync::atomic::{AtomicUsize, Ordering};

async fn scenario(
    name: &str,
    plugin_first: bool,
    strict: bool,
    two_accounts: bool,
) -> (Vec<Result<ModelEvent>>, usize, serde_json::Value) {
    let (_root, registry, entry, executable, _) = super::auth_retry_tests::fixture().await;
    let store = registry.inner.store.clone();
    registry.inner.state.replace_models("dev.refresh", "fake", &[StoredModel::from_definition(&serde_json::json!({"id":"model","displayName":"Plugin fixture","maxOutputTokens":256})).unwrap()]).await.unwrap();
    if two_accounts {
        registry
            .inner
            .state
            .upsert_resources(
                "dev.refresh",
                "account",
                vec![ResourceDraft {
                    key: "two".into(),
                    private_data: serde_json::json!({"token":"second-account"}),
                    state: None,
                }],
            )
            .await
            .unwrap();
        registry
            .set_resource_auto_switch("dev.refresh", "account", true)
            .await
            .unwrap();
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let count = Arc::new(AtomicUsize::new(0));
    let requests = count.clone();
    let http = axum::Router::new().route("/v1/chat/completions", axum::routing::post(move || {
        let requests = requests.clone();
        async move {
            use axum::response::IntoResponse;
            requests.fetch_add(1, Ordering::SeqCst);
            if plugin_first {
                ([("content-type", "text/event-stream")], "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"API_BACKUP\"}}]}\n\ndata: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n").into_response()
            } else { (axum::http::StatusCode::SERVICE_UNAVAILABLE, "isolated unavailable").into_response() }
        }
    }));
    let server = tokio::spawn(async move {
        axum::serve(listener, http).await.unwrap();
    });
    let api = store.create_model(&serde_json::from_value(serde_json::json!({
        "display_name":"API fixture", "type":"openai", "base_url":format!("http://{address}"), "api_key":"fixture", "model_id":"test", "tooltip_data":"fixture", "openai_endpoint":"/v1/chat/completions", "max_completion_tokens":128
    })).unwrap()).await.unwrap();
    let mut sources = vec![
        AliasSource::Plugin {
            model_id: "plugin:dev.refresh/fake/model".into(),
        },
        AliasSource::Api {
            model_hash: Some(api.model_hash),
        },
    ];
    if !plugin_first {
        sources.reverse();
    }
    let alias = store
        .create_alias(&AliasInput {
            display_name: "Mixed fixture".into(),
            description: String::new(),
            enabled: true,
            sticky: true,
            return_mode: ReturnMode::NewSessions,
            targets: sources
                .into_iter()
                .map(|source| AliasTargetInput {
                    id: None,
                    source,
                    enabled: true,
                })
                .collect(),
        })
        .await
        .unwrap();
    let router = ProviderRouter::new(
        store.clone(),
        registry.clone(),
        NetworkClients::new(store.clone()),
        Duration::from_secs(5),
        Duration::from_secs(5),
    );
    let invocation = ModelInvocation {
        require_explicit_completion: strict,
        call_state: Default::default(),
        call_id: "mixed-call".into(),
        run_id: "mixed-run".into(),
        conversation_id: "mixed-chat".into(),
        prompt_cache_enabled: false,
        provider_call_index: 0,
        request: ModelRequest {
            model: ModelSpec::new(alias.id),
            prompt: PromptSpec {
                instructions: match name {
                    "network" | "uncaught-network" => format!("{name}:https://{address}/reset"),
                    "blocked-network" => "blocked-network:https://forbidden.invalid/".into(),
                    _ => name.into(),
                },
                tools: vec![],
            },
            history: vec![crate::model::ProjectedMessage {
                message_id: "image-fixture".into(),
                role: crate::model::Role::User,
                content: crate::model::ProjectedContent::Parts(vec![
                    crate::model::ContentPart::Text {
                        text: "fixture question".into(),
                    },
                    crate::model::ContentPart::Image {
                        mime_type: "image/png".into(),
                        data: vec![1, 2, 3],
                    },
                ]),
            }],
        },
    };
    let result = tokio::time::timeout(
        Duration::from_secs(10),
        router
            .stream(invocation, CancellationToken::new())
            .collect::<Vec<_>>(),
    )
    .await;
    if two_accounts {
        let metrics = store.alias_metrics().await.unwrap();
        assert_eq!(metrics.len(), 1);
        assert_eq!(metrics[0].calls, 1);
        assert_eq!(
            metrics[0].attempts, 2,
            "both plugin account attempts belong to the group"
        );
        assert_eq!(
            metrics[0].switches, 0,
            "account retry is not a model switch"
        );
        assert_eq!(metrics[0].succeeded, 1);
    }
    let observed =
        super::auth_retry_tests::worker_observations(&registry, &entry, &executable).await;
    super::auth_retry_tests::stop_workers(&registry).await;
    server.abort();
    (
        result.expect("bounded model group invocation"),
        count.load(Ordering::SeqCst),
        observed,
    )
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn mixed_groups_fail_over_on_status_but_preserve_output_and_approval_boundaries() {
    for (name, strict, expected_api_calls, success) in [
        ("request-503", false, 1, true),
        ("network", false, 1, true),
        ("uncaught-network", false, 1, true),
        ("blocked-network", false, 0, false),
        ("request-400", false, 0, false),
        ("partial-request-503", false, 0, false),
        ("normal", true, 0, false),
    ] {
        let (events, calls, observed) = scenario(name, true, strict, false).await;
        assert_eq!(calls, expected_api_calls, "{name}: {events:?}");
        assert_eq!(
            events.iter().all(Result::is_ok),
            success,
            "{name}: {events:?}"
        );
        if strict {
            assert!(observed["invocations"].as_array().unwrap().is_empty());
        }
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn mixed_groups_keep_plugin_account_switching_and_api_to_plugin_routing() {
    let (events, calls, observed) = scenario("exhausted-one", true, false, true).await;
    assert!(events.iter().all(Result::is_ok), "{events:?}");
    assert_eq!(
        calls, 0,
        "plugin account recovery should precede the next model target"
    );
    let invocations = observed["invocations"].as_array().unwrap();
    assert_eq!(invocations.len(), 2);
    assert_eq!(invocations[0]["resource"]["key"], "one");
    assert_eq!(invocations[1]["resource"]["key"], "two");
    assert_eq!(invocations[1]["request"]["maxOutputTokens"], 128);
    assert!(
        invocations
            .iter()
            .all(|invocation| invocation["request"]["messages"][0]["content"]
                .as_array()
                .unwrap()
                .iter()
                .all(|part| part["type"] != "image")),
        "a group with an image-disabled candidate strips images for plugin attempts too"
    );
    let (events, calls, observed) = scenario("normal", false, false, false).await;
    assert!(events.iter().all(Result::is_ok), "{events:?}");
    assert_eq!(calls, 1);
    assert_eq!(observed["invocations"].as_array().unwrap().len(), 1);
}
