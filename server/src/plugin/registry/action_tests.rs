use super::{
    auth_retry_tests::{fixture, stop_workers, worker_observations},
    *,
};

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn stalled_daily_account_does_not_block_other_accounts_or_plugin_reset() {
    let (_root, registry, entry, executable, record) = fixture().await;
    registry
        .inner
        .state
        .upsert_resources(
            "dev.refresh",
            "account",
            vec![
                ResourceDraft {
                    key: "one".into(),
                    private_data: serde_json::json!({"token": "fresh-2"}),
                    state: None,
                },
                ResourceDraft {
                    key: "stalled".into(),
                    private_data: serde_json::json!({"token": "fresh-stalled"}),
                    state: None,
                },
            ],
        )
        .await
        .unwrap();
    let scheduler = registry.clone();
    let running = tokio::spawn(async move { scheduler.run_due_actions().await });
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let saved = registry
                .find_record("dev.refresh", "account", &record.id)
                .await
                .unwrap();
            let observed = worker_observations(&registry, &entry, &executable).await;
            if saved
                .automations
                .get("check-in")
                .is_some_and(|state| state.last_run_succeeded == Some(true))
                && observed["actionCalls"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|value| value == "fresh-stalled")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert!(!running.is_finished());
    tokio::time::timeout(Duration::from_secs(3), registry.reset())
        .await
        .unwrap()
        .unwrap();
    tokio::time::timeout(Duration::from_secs(3), running)
        .await
        .unwrap()
        .unwrap();
    assert!(!registry.inner.root.exists());
    registry.run_due_actions().await;
    assert!(
        !registry.inner.root.exists(),
        "cancelled schedule must not restore deleted plugin state"
    );
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn dropping_a_unary_action_cancels_its_worker_request() {
    let (_root, registry, entry, executable, record) = fixture().await;
    let worker = registry.worker(&entry, &executable).await;
    let running = tokio::spawn(async move {
        worker
            .invoke(
                "resource.action",
                serde_json::json!({
                    "resourceType": "account", "actionId": "check-in",
                    "resource": record.snapshot("account"), "input": "wait-cancel",
                }),
                CancellationToken::new(),
            )
            .await
    });
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if !worker_observations(&registry, &entry, &executable).await["actionCalls"]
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
    running.abort();
    let _ = running.await;
    let cancelled = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if worker_observations(&registry, &entry, &executable).await["actionCancellations"] == 1
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await;
    stop_workers(&registry).await;
    cancelled.expect("dropped unary request must abort the plugin context");
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn daily_actions_isolate_accounts_and_retries_and_survive_reopening() {
    let (_root, registry, entry, executable, record) = fixture().await;
    registry
        .inner
        .state
        .upsert_resources(
            "dev.refresh",
            "account",
            vec![
                ResourceDraft {
                    key: "one".into(),
                    private_data: serde_json::json!({"token": "fresh-2"}),
                    state: None,
                },
                ResourceDraft {
                    key: "failed".into(),
                    private_data: serde_json::json!({"token": "fresh-fail"}),
                    state: None,
                },
                ResourceDraft {
                    key: "disabled".into(),
                    private_data: serde_json::json!({"token": "fresh-disabled"}),
                    state: None,
                },
            ],
        )
        .await
        .unwrap();
    let records = registry
        .inner
        .state
        .resources("dev.refresh", "account")
        .await
        .unwrap();
    let failed = records
        .iter()
        .find(|record| record.key == "failed")
        .unwrap();
    let disabled = records
        .iter()
        .find(|record| record.key == "disabled")
        .unwrap();
    registry
        .set_resource_enabled("dev.refresh", "account", &disabled.id, false)
        .await
        .unwrap();
    tokio::join!(registry.run_due_actions(), registry.run_due_actions());
    let reopened =
        PluginStateStore::new(PluginDataStore::for_test(registry.inner.root.join("data")).unwrap());
    let saved = reopened.resources("dev.refresh", "account").await.unwrap();
    assert_eq!(
        saved
            .iter()
            .find(|item| item.id == record.id)
            .unwrap()
            .automations["check-in"]
            .last_run_succeeded,
        Some(true)
    );
    assert_eq!(
        saved
            .iter()
            .find(|item| item.id == failed.id)
            .unwrap()
            .automations["check-in"]
            .last_run_succeeded,
        Some(false)
    );
    assert!(saved
        .iter()
        .find(|item| item.id == disabled.id)
        .unwrap()
        .automations
        .is_empty());
    registry
        .inner
        .state
        .update_daily_action("dev.refresh", "account", &failed.id, "check-in", |state| {
            state.next_attempt_at_ms = Some(0)
        })
        .await
        .unwrap();
    registry.run_due_actions().await;
    let observed = worker_observations(&registry, &entry, &executable).await;
    stop_workers(&registry).await;
    let calls = observed["actionCalls"].as_array().unwrap();
    assert_eq!(calls.iter().filter(|value| *value == "fresh-2").count(), 1);
    assert_eq!(
        calls.iter().filter(|value| *value == "fresh-fail").count(),
        2
    );
    assert_eq!(calls.len(), 3);
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn deletion_waits_for_action_and_removes_daily_state_with_the_account() {
    let (_root, registry, entry, executable, _) = fixture().await;
    registry
        .inner
        .state
        .upsert_resources(
            "dev.refresh",
            "account",
            vec![ResourceDraft {
                key: "slow".into(),
                private_data: serde_json::json!({"token": "fresh-2"}),
                state: None,
            }],
        )
        .await
        .unwrap();
    let record = registry
        .inner
        .state
        .resources("dev.refresh", "account")
        .await
        .unwrap()
        .into_iter()
        .find(|item| item.key == "slow")
        .unwrap();
    let (running, id) = (registry.clone(), record.id.clone());
    let action = tokio::spawn(async move {
        running
            .resource_action(
                "dev.refresh",
                "account",
                &id,
                "check-in",
                serde_json::Value::Null,
            )
            .await
    });
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if !worker_observations(&registry, &entry, &executable).await["actionCalls"]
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
        .delete_resource("dev.refresh", "account", &record.id)
        .await
        .unwrap();
    action.await.unwrap().unwrap();
    assert!(registry
        .find_record("dev.refresh", "account", &record.id)
        .await
        .is_err());
    registry.run_due_actions().await;
    assert!(registry
        .find_record("dev.refresh", "account", &record.id)
        .await
        .is_err());
    stop_workers(&registry).await;
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn resource_action_prepares_and_recovers_once_before_persisting_result() {
    let (_root, registry, entry, executable, record) = fixture().await;
    let result = registry
        .resource_action(
            "dev.refresh",
            "account",
            &record.id,
            "check-in",
            serde_json::Value::Null,
        )
        .await;
    let saved = registry
        .find_record("dev.refresh", "account", &record.id)
        .await
        .unwrap();
    let observed = worker_observations(&registry, &entry, &executable).await;
    stop_workers(&registry).await;
    let result = result.unwrap();
    assert_eq!(saved.private_data["refreshToken"], "rotated-2");
    assert_eq!(saved.private_data["checkedIn"], true);
    assert_eq!(
        observed["actionCalls"],
        serde_json::json!(["fresh-1", "fresh-2"])
    );
    assert!(result.get("patch").is_none());
    assert!(!result.to_string().contains("rotated-2"));
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn resource_action_failure_keeps_rotated_credentials_and_limits_auth_retry() {
    for scenario in ["fail-after-refresh", "always-reject"] {
        let (_root, registry, entry, executable, record) = fixture().await;
        let result = registry
            .resource_action(
                "dev.refresh",
                "account",
                &record.id,
                "check-in",
                serde_json::json!(scenario),
            )
            .await;
        let reopened = PluginStateStore::new(
            PluginDataStore::for_test(registry.inner.root.join("data")).unwrap(),
        );
        let saved = reopened
            .resources("dev.refresh", "account")
            .await
            .unwrap()
            .remove(0);
        let observed = worker_observations(&registry, &entry, &executable).await;
        stop_workers(&registry).await;
        assert!(result.is_err());
        assert_eq!(
            saved.private_data["refreshToken"], "rotated-2",
            "{scenario}"
        );
        assert_eq!(
            observed["actionCalls"],
            serde_json::json!(["fresh-1", "fresh-2"])
        );
        assert_eq!(observed["exchanges"], 2);
    }
}
