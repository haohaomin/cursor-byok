use super::*;
use crate::plugin::state::ResourceStateInput;
use futures_util::StreamExt;

async fn fixture(states: Vec<Option<ResourceStateInput>>) -> (tempfile::TempDir, PluginRegistry) {
    let root = tempfile::tempdir().unwrap();
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let registry = PluginRegistry::for_test(store, root.path()).unwrap();
    registry
        .inner
        .state
        .upsert_resources(
            "dev.availability",
            "account",
            states
                .into_iter()
                .enumerate()
                .map(|(index, state)| ResourceDraft {
                    key: index.to_string(),
                    private_data: serde_json::json!({}),
                    state,
                })
                .collect(),
        )
        .await
        .unwrap();
    (root, registry)
}

#[tokio::test]
async fn persisted_account_choice_is_used_and_survives_later_imports() {
    let (root, registry) = fixture(vec![None, None]).await;
    let records = registry
        .inner
        .state
        .resources("dev.availability", "account")
        .await
        .unwrap();
    PluginDataStore::for_test(root.path().join("data")).unwrap().update(
        "dev.availability", "resource-selection-account",
        &serde_json::json!({"resourceId": records[1].id, "autoSwitch": false, "revision": "choice-1"}),
    ).await.unwrap();
    registry
        .inner
        .state
        .upsert_resources(
            "dev.availability",
            "account",
            vec![ResourceDraft {
                key: "later".into(),
                private_data: serde_json::json!({}),
                state: None,
            }],
        )
        .await
        .unwrap();
    assert_eq!(
        registry
            .select_resource("dev.availability", "account")
            .await
            .unwrap()
            .id,
        records[1].id
    );
    let reopened = PluginRegistry::for_test(
        Store::connect("sqlite::memory:").await.unwrap(),
        root.path(),
    )
    .unwrap();
    assert_eq!(
        reopened
            .select_resource("dev.availability", "account")
            .await
            .unwrap()
            .id,
        records[1].id
    );
}

#[tokio::test]
async fn default_manual_choice_does_not_silently_replace_an_unavailable_account() {
    let (_root, registry) = fixture(vec![
        Some(ResourceStateInput::Invalid { message: None }),
        None,
    ])
    .await;
    assert!(
        registry
            .select_resource("dev.availability", "account")
            .await
            .is_err(),
        "manual mode must report the selected account's state instead of changing accounts"
    );
}

#[tokio::test]
async fn invalid_account_is_not_a_selection_fallback() {
    let (_root, registry) =
        fixture(vec![Some(ResourceStateInput::Invalid { message: None })]).await;
    assert!(registry
        .select_resource("dev.availability", "account")
        .await
        .is_err());
}

#[tokio::test]
async fn cooling_account_is_not_used_before_its_deadline() {
    let (_root, registry) = fixture(vec![Some(ResourceStateInput::Cooling {
        retry_at_ms: Some(now_ms() + 3_600_000),
        message: None,
    })])
    .await;
    assert!(registry
        .select_resource("dev.availability", "account")
        .await
        .is_err());
}

#[tokio::test]
async fn cooling_without_a_deadline_requires_refresh() {
    let (_root, registry) = fixture(vec![Some(ResourceStateInput::Cooling {
        retry_at_ms: None,
        message: None,
    })])
    .await;
    assert!(registry
        .select_resource("dev.availability", "account")
        .await
        .is_err());
}

#[tokio::test]
async fn selection_skips_invalid_and_future_cooling_but_accepts_expired_cooling() {
    let (_root, registry) = fixture(vec![
        Some(ResourceStateInput::Invalid { message: None }),
        Some(ResourceStateInput::Cooling {
            retry_at_ms: Some(now_ms() + 3_600_000),
            message: None,
        }),
        Some(ResourceStateInput::Cooling {
            retry_at_ms: Some(now_ms() - 1),
            message: None,
        }),
        None,
    ])
    .await;
    registry
        .set_resource_auto_switch("dev.availability", "account", true)
        .await
        .unwrap();
    assert_eq!(
        registry
            .select_resource("dev.availability", "account")
            .await
            .unwrap()
            .key,
        "2"
    );
}

#[tokio::test]
async fn disabled_accounts_are_skipped_and_selection_reports_all_disabled() {
    let (_root, registry) = fixture(vec![None, None]).await;
    registry
        .set_resource_auto_switch("dev.availability", "account", true)
        .await
        .unwrap();
    let first = registry
        .select_resource("dev.availability", "account")
        .await
        .unwrap();
    registry
        .set_resource_enabled("dev.availability", "account", &first.id, false)
        .await
        .unwrap();
    let second = registry
        .select_resource("dev.availability", "account")
        .await
        .unwrap();
    assert_eq!(second.key, "1");
    registry
        .set_resource_enabled("dev.availability", "account", &second.id, false)
        .await
        .unwrap();
    assert!(registry
        .select_resource("dev.availability", "account")
        .await
        .is_err());
    registry
        .set_resource_enabled("dev.availability", "account", &first.id, true)
        .await
        .unwrap();
    assert_eq!(
        registry
            .select_resource("dev.availability", "account")
            .await
            .unwrap()
            .id,
        first.id
    );
}

#[tokio::test]
async fn enabling_preserves_cooldown_and_invalid_health_after_restart() {
    for health in [
        ResourceStateInput::Cooling {
            retry_at_ms: Some(now_ms() + 3_600_000),
            message: Some("quota exhausted".into()),
        },
        ResourceStateInput::Invalid {
            message: Some("sign in again".into()),
        },
    ] {
        let (root, registry) = fixture(vec![Some(health)]).await;
        let original = registry
            .inner
            .state
            .resources("dev.availability", "account")
            .await
            .unwrap()
            .remove(0);
        registry
            .set_resource_enabled("dev.availability", "account", &original.id, false)
            .await
            .unwrap();
        let reopened =
            PluginStateStore::new(PluginDataStore::for_test(root.path().join("data")).unwrap());
        let stored = reopened
            .resources("dev.availability", "account")
            .await
            .unwrap()
            .remove(0);
        assert!(!stored.enabled);
        assert_eq!(stored.state, original.state);
        registry
            .set_resource_enabled("dev.availability", "account", &original.id, true)
            .await
            .unwrap();
        let enabled = reopened
            .resources("dev.availability", "account")
            .await
            .unwrap()
            .remove(0);
        assert!(enabled.enabled);
        assert_eq!(enabled.state, original.state);
        assert!(registry
            .select_resource("dev.availability", "account")
            .await
            .is_err());
    }
}

#[tokio::test]
async fn disable_does_not_discard_rotation_or_allow_plugin_and_import_to_reenable() {
    let (_root, registry) = fixture(vec![None]).await;
    let selected = registry
        .select_resource("dev.availability", "account")
        .await
        .unwrap();
    registry
        .set_resource_enabled("dev.availability", "account", &selected.id, false)
        .await
        .unwrap();
    assert!(registry
        .inner
        .state
        .apply_patch_if_current(
            "dev.availability",
            "account",
            &selected,
            ResourcePatch {
                private_data: Some(serde_json::json!({"refreshToken":"rotated"})),
                state: Some(ResourceStateInput::Ready),
            }
        )
        .await
        .unwrap()
        .is_some());
    let rotated = registry
        .find_record("dev.availability", "account", &selected.id)
        .await
        .unwrap();
    assert!(!rotated.enabled);
    assert_eq!(rotated.private_data["refreshToken"], "rotated");
    registry
        .inner
        .state
        .upsert_resources(
            "dev.availability",
            "account",
            vec![ResourceDraft {
                key: selected.key,
                private_data: serde_json::json!({"refreshToken":"reimported"}),
                state: None,
            }],
        )
        .await
        .unwrap();
    let reimported = registry
        .find_record("dev.availability", "account", &selected.id)
        .await
        .unwrap();
    assert!(!reimported.enabled);
    assert_eq!(reimported.private_data["refreshToken"], "reimported");
    assert!(serde_json::from_value::<ResourcePatch>(serde_json::json!({"enabled":true})).is_err());
}

#[tokio::test]
async fn management_route_persists_toggle_and_rejects_non_boolean_payloads() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;
    let (_root, registry) = fixture(vec![None]).await;
    let record = registry
        .select_resource("dev.availability", "account")
        .await
        .unwrap();
    let store = registry.inner.store.clone();
    let clients = crate::network::NetworkClients::new(store.clone());
    let provider = Arc::new(crate::provider::ProviderRouter::new(
        store.clone(),
        registry.clone(),
        clients.clone(),
        Duration::from_secs(5),
        Duration::from_secs(5),
    ));
    let service = crate::control::ControlService::new(
        store,
        provider,
        registry.inner.runtime.clone(),
        registry.clone(),
        clients,
    )
    .unwrap();
    let router = crate::control::api_router(service);
    let path = format!(
        "/__byok-api__/api/plugins/dev.availability/resources/account/{}/enabled",
        record.id
    );
    for (body, status) in [
        (serde_json::json!({"enabled":false}), StatusCode::NO_CONTENT),
        (
            serde_json::json!({"enabled":"true"}),
            StatusCode::UNPROCESSABLE_ENTITY,
        ),
        (serde_json::json!({}), StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(&path)
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), status);
        assert!(
            !registry
                .find_record("dev.availability", "account", &record.id)
                .await
                .unwrap()
                .enabled
        );
    }
    let response = router
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(&path)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"enabled":true}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert!(
        registry
            .find_record("dev.availability", "account", &record.id)
            .await
            .unwrap()
            .enabled
    );
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn disabling_during_initial_and_auth_retry_preparation_saves_rotation_without_invoking() {
    use super::auth_retry_tests::{
        fixture, model_stream, stop_workers, wait_for_exchange, worker_observations,
    };
    for (scenario, exchanges, invocations) in [("plain", 1, 0), ("retry", 2, 1)] {
        let (_root, registry, entry, executable, record) = fixture().await;
        let stream = model_stream(&registry, scenario, CancellationToken::new()).await;
        let task = tokio::spawn(stream.collect::<Vec<_>>());
        wait_for_exchange(&registry, &entry, &executable, exchanges).await;
        registry
            .set_resource_enabled("dev.refresh", "account", &record.id, false)
            .await
            .unwrap();
        let events = task.await.unwrap();
        assert!(events.iter().any(|event| event
            .as_ref()
            .is_err_and(|error| error.to_string().contains("disabled"))));
        let current = registry
            .find_record("dev.refresh", "account", &record.id)
            .await
            .unwrap();
        assert!(!current.enabled);
        assert_eq!(
            current.private_data["refreshToken"],
            format!("rotated-{exchanges}")
        );
        let observed = worker_observations(&registry, &entry, &executable).await;
        assert_eq!(observed["exchanges"], exchanges);
        assert_eq!(
            observed["invocations"].as_array().unwrap().len(),
            invocations
        );
        stop_workers(&registry).await;
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn selection_is_rechecked_even_without_a_prepare_hook() {
    let (_root, registry, mut entry, executable, record) = super::auth_retry_tests::fixture().await;
    entry
        .definition
        .resources
        .iter_mut()
        .find(|resource| resource.resource_type == "account")
        .unwrap()
        .can_prepare = false;
    registry
        .set_resource_enabled("dev.refresh", "account", &record.id, false)
        .await
        .unwrap();
    assert!(registry
        .prepare_invocation_resource(&entry, &executable, "account", record, None)
        .await
        .is_err());
    super::auth_retry_tests::stop_workers(&registry).await;
}
