use super::{auth_retry_tests::*, *};
use futures_util::StreamExt;

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn model_discovery_uses_the_selected_account_and_discards_late_results() {
    let (_root, registry, entry, executable, _) = fixture().await;
    let records = accounts(
        &registry,
        serde_json::json!({"token":"fresh-one", "discoveryDelayMs":300}),
    )
    .await;
    registry
        .set_resource_selection("dev.refresh", "account", &records[1].id)
        .await
        .unwrap();
    registry.sync_models("dev.refresh", "fake").await.unwrap();
    assert_eq!(
        registry
            .inner
            .state
            .models("dev.refresh", "fake")
            .await
            .unwrap()[0]
            .id,
        "two"
    );
    registry
        .set_resource_selection("dev.refresh", "account", &records[0].id)
        .await
        .unwrap();
    let task = tokio::spawn({
        let registry = registry.clone();
        async move { registry.sync_models("dev.refresh", "fake").await }
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if worker_observations(&registry, &entry, &executable).await["discoveries"] == 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    registry
        .set_resource_selection("dev.refresh", "account", &records[1].id)
        .await
        .unwrap();
    registry
        .set_resource_selection("dev.refresh", "account", &records[0].id)
        .await
        .unwrap();
    let result = task.await.unwrap();
    stop_workers(&registry).await;
    assert!(
        matches!(result, Err(Error::Provider(message)) if message.contains("changed during model discovery"))
    );
    assert_eq!(
        registry
            .inner
            .state
            .models("dev.refresh", "fake")
            .await
            .unwrap()[0]
            .id,
        "two"
    );
}

#[tokio::test]
async fn management_routes_validate_and_persist_account_selection() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;
    let root = tempfile::tempdir().unwrap();
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let registry = PluginRegistry::for_test(store.clone(), root.path()).unwrap();
    let records = accounts(&registry, serde_json::json!({"token":"fresh-one"})).await;
    let clients = crate::network::NetworkClients::new(store.clone());
    let provider = Arc::new(crate::provider::ProviderRouter::new(
        store.clone(),
        registry.clone(),
        clients.clone(),
        Duration::from_secs(1),
        Duration::from_secs(1),
    ));
    let control = crate::control::ControlService::new(
        store,
        provider,
        registry.inner.runtime.clone(),
        registry.clone(),
        clients,
    )
    .unwrap();
    let router = crate::control::api_router(control);
    for (path, body, expected) in [
        (
            "selection",
            serde_json::json!({"resourceId": records[1].id}),
            StatusCode::NO_CONTENT,
        ),
        (
            "auto-switch",
            serde_json::json!({"enabled":true}),
            StatusCode::NO_CONTENT,
        ),
        (
            "selection",
            serde_json::json!({"resourceId":"missing"}),
            StatusCode::NOT_FOUND,
        ),
        (
            "selection",
            serde_json::json!({"resourceId":3}),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            "selection",
            serde_json::json!({"resourceId":records[0].id,"enabled":true}),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            "auto-switch",
            serde_json::json!({"enabled":"yes"}),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (
            "auto-switch",
            serde_json::json!({"enabled":false,"resourceId":"one"}),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
    ] {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!(
                        "/__byok-api__/api/plugins/dev.refresh/resources/account/{path}"
                    ))
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), expected, "{path}: {body}");
    }
    let snapshot = registry
        .inner
        .state
        .selection_snapshot("dev.refresh", "account")
        .await
        .unwrap();
    assert_eq!(snapshot.record.unwrap().id, records[1].id);
    assert!(snapshot.auto_switch);
}

async fn accounts(registry: &PluginRegistry, first: serde_json::Value) -> Vec<ResourceRecord> {
    registry
        .inner
        .state
        .upsert_resources(
            "dev.refresh",
            "account",
            vec![
                ResourceDraft {
                    key: "one".into(),
                    private_data: first,
                    state: None,
                },
                ResourceDraft {
                    key: "two".into(),
                    private_data: serde_json::json!({"token":"fresh-two"}),
                    state: None,
                },
            ],
        )
        .await
        .unwrap();
    registry
        .inner
        .state
        .resources("dev.refresh", "account")
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn preparation_failure_can_switch_only_in_automatic_mode() {
    for (automatic, scenario, data) in [
        (
            true,
            "normal",
            serde_json::json!({"token":"expired", "rejectPrepare":true}),
        ),
        (
            true,
            "reject-one",
            serde_json::json!({"token":"fresh-one", "rejectRefresh":true}),
        ),
        (
            false,
            "normal",
            serde_json::json!({"token":"expired", "rejectPrepare":true}),
        ),
    ] {
        let (_root, registry, entry, executable, _) = fixture().await;
        let records = accounts(&registry, data).await;
        registry
            .set_resource_auto_switch("dev.refresh", "account", automatic)
            .await
            .unwrap();
        let events = model_stream(&registry, scenario, CancellationToken::new())
            .await
            .collect::<Vec<_>>()
            .await;
        let observed = worker_observations(&registry, &entry, &executable).await;
        let chosen = registry
            .inner
            .state
            .selection_snapshot("dev.refresh", "account")
            .await
            .unwrap();
        stop_workers(&registry).await;
        if automatic {
            assert!(events.iter().all(Result::is_ok), "{scenario}: {events:?}");
            assert!(events.iter().any(
                |event| matches!(event, Ok(ModelEvent::TextDelta(text)) if text == "fresh-two")
            ));
            assert_eq!(chosen.record.unwrap().id, records[1].id);
        } else {
            assert!(matches!(
                events.last(),
                Some(Err(Error::ProviderAccount(_)))
            ));
            assert_eq!(chosen.record.unwrap().id, records[0].id);
            assert!(observed["invocations"].as_array().unwrap().is_empty());
        }
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn exhausted_quota_remains_terminal_for_the_outer_model_cycle() {
    let (_root, registry, _entry, _executable, _) = fixture().await;
    accounts(&registry, serde_json::json!({"token":"fresh-one"})).await;
    let stream = model_stream(&registry, "exhausted-one", CancellationToken::new()).await;
    let (events, _received) = tokio::sync::mpsc::channel(32);
    let failure = crate::run::consume_model_cycle(
        stream,
        &events,
        &CancellationToken::new(),
        &Default::default(),
    )
    .await
    .unwrap_err();
    stop_workers(&registry).await;
    assert!(
        !failure.retryable,
        "account quota failure would be replayed: {failure:?}"
    );
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn account_errors_switch_before_output_only_when_enabled_and_never_loop() {
    for (automatic, scenario, expected_keys, success) in [
        (true, "exhausted-one", vec!["one", "two"], true),
        (false, "exhausted-one", vec!["one"], false),
        (true, "exhausted-all", vec!["one", "two"], false),
        (true, "reject-one", vec!["one", "one", "two"], true),
        (
            true,
            "always-reject",
            vec!["one", "one", "two", "two"],
            false,
        ),
    ] {
        let (_root, registry, entry, executable, _) = fixture().await;
        accounts(&registry, serde_json::json!({"token":"fresh-one"})).await;
        registry
            .set_resource_auto_switch("dev.refresh", "account", automatic)
            .await
            .unwrap();
        let events = model_stream(&registry, scenario, CancellationToken::new())
            .await
            .collect::<Vec<_>>()
            .await;
        let observed = worker_observations(&registry, &entry, &executable).await;
        stop_workers(&registry).await;
        assert_eq!(
            events.iter().all(Result::is_ok),
            success,
            "{scenario}: {events:?}"
        );
        let calls = observed["invocations"].as_array().unwrap();
        assert_eq!(
            calls
                .iter()
                .map(|call| call["resource"]["key"].as_str().unwrap())
                .collect::<Vec<_>>(),
            expected_keys
        );
        for call in calls {
            assert_eq!(call["request"], calls[0]["request"]);
        }
        if !success {
            assert!(matches!(
                events.last(),
                Some(Err(Error::ProviderAccount(_)))
            ));
        }
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn any_provider_output_pins_the_account_across_outer_retries() {
    for kind in ["text", "thinking", "tool", "usage"] {
        let (_root, registry, entry, executable, _) = fixture().await;
        accounts(&registry, serde_json::json!({"token":"fresh-one"})).await;
        registry
            .set_resource_auto_switch("dev.refresh", "account", true)
            .await
            .unwrap();
        let call_state = Arc::new(crate::model::ModelCallState::default());
        let scenario = format!("event-before-error:{kind}");
        for call in ["first", "retry"] {
            let events = model_stream_with_state(
                &registry,
                &scenario,
                CancellationToken::new(),
                call_state.clone(),
                call,
            )
            .await
            .collect::<Vec<_>>()
            .await;
            assert!(
                matches!(events.last(), Some(Err(Error::ProviderAccount(_)))),
                "{kind}: {events:?}"
            );
        }
        let observed = worker_observations(&registry, &entry, &executable).await;
        stop_workers(&registry).await;
        let calls = observed["invocations"].as_array().unwrap();
        assert_eq!(calls.len(), 2);
        assert!(
            calls.iter().all(|call| call["resource"]["key"] == "one"),
            "{kind}: {calls:?}"
        );
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn late_account_error_cannot_overwrite_a_manual_choice_even_after_reversion() {
    for revert in [false, true] {
        let (_root, registry, entry, executable, _) = fixture().await;
        let records = accounts(&registry, serde_json::json!({"token":"fresh-one"})).await;
        registry
            .set_resource_auto_switch("dev.refresh", "account", true)
            .await
            .unwrap();
        let stream = model_stream(&registry, "delayed-exhausted", CancellationToken::new()).await;
        let task = tokio::spawn(stream.collect::<Vec<_>>());
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if !worker_observations(&registry, &entry, &executable).await["invocations"]
                    .as_array()
                    .unwrap()
                    .is_empty()
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        registry
            .set_resource_selection("dev.refresh", "account", &records[1].id)
            .await
            .unwrap();
        if revert {
            registry
                .set_resource_selection("dev.refresh", "account", &records[0].id)
                .await
                .unwrap();
        }
        let events = task.await.unwrap();
        let observed = worker_observations(&registry, &entry, &executable).await;
        let chosen = registry
            .inner
            .state
            .selection_snapshot("dev.refresh", "account")
            .await
            .unwrap();
        stop_workers(&registry).await;
        assert!(matches!(
            events.last(),
            Some(Err(Error::ProviderAccount(_)))
        ));
        assert_eq!(observed["invocations"].as_array().unwrap().len(), 1);
        assert_eq!(chosen.record.unwrap().id, records[usize::from(!revert)].id);
    }
}
