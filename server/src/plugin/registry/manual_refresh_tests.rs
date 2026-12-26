//! Exercise the actual built-in resource functions through the host refresh entry point.
use super::{
    auth_retry_tests::{fixture, stop_workers, worker_observations},
    *,
};

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn codex_card_expiry_survives_worker_storage_and_public_projection() {
    let (_root, registry, entry, executable, _) = fixture().await;
    registry.inner.state.upsert_resources("dev.refresh", "chatgpt-account", vec![ResourceDraft {
        key: "codex:test".into(),
        private_data: serde_json::json!({
            "accessToken": "expiry-test-secret", "refreshToken": null, "accountId": "acct-test",
            "displayName": "Codex expiry test", "quota": null,
        }),
        state: None,
    }]).await.unwrap();
    let record = registry
        .inner
        .state
        .resources("dev.refresh", "chatgpt-account")
        .await
        .unwrap()
        .remove(0);
    registry
        .refresh_resource("dev.refresh", "chatgpt-account", &record.id)
        .await
        .unwrap();
    let reopened =
        PluginStateStore::new(PluginDataStore::for_test(registry.inner.root.join("data")).unwrap());
    let saved = reopened
        .resources("dev.refresh", "chatgpt-account")
        .await
        .unwrap()
        .remove(0);
    let deadline = chrono::DateTime::parse_from_rfc3339("2099-03-01T00:00:00Z")
        .unwrap()
        .timestamp_millis();
    assert_eq!(
        saved.private_data["quota"]["resetCreditsNextExpiryAtMs"],
        deadline
    );
    assert_eq!(saved.private_data["quota"]["resetCreditsAvailable"], 7);
    assert_eq!(saved.private_data["quota"]["limitReached"], false);
    let plugins = registry.plugins().await;
    let observations = worker_observations(&registry, &entry, &executable).await;
    stop_workers(&registry).await;
    let view = plugins
        .iter()
        .find(|plugin| plugin.id == "dev.refresh")
        .unwrap()
        .resources
        .iter()
        .find(|resource| resource.resource_type == "chatgpt-account")
        .unwrap()
        .resources
        .iter()
        .find(|resource| resource.id == record.id)
        .unwrap();
    let weekly = view
        .metrics
        .iter()
        .find(|metric| metric.id == "weekly")
        .unwrap();
    assert_eq!(weekly.reset_at_ms, Some(deadline));
    assert_eq!(weekly.value, 75.0);
    let short = view
        .metrics
        .iter()
        .find(|metric| metric.id == "five-hour")
        .unwrap();
    assert_eq!(short.value, 0.0);
    let short_deadline = chrono::DateTime::parse_from_rfc3339("2099-02-01T00:00:00Z")
        .unwrap()
        .timestamp_millis();
    assert_eq!(short.reset_at_ms, Some(short_deadline));
    let cards = view
        .metrics
        .iter()
        .find(|metric| metric.id == "reset-credits")
        .unwrap();
    assert_eq!(cards.value, 7.0);
    assert_eq!(cards.next_expiry_at_ms, Some(deadline));
    assert_eq!(
        serde_json::to_value(cards).unwrap()["nextExpiryAtMs"],
        deadline
    );
    assert!(!serde_json::to_string(view)
        .unwrap()
        .contains("expiry-test-secret"));
    assert_eq!(
        observations["codexCalls"],
        serde_json::json!(["usage", "rate-limit-reset-credits"])
    );
}

async fn add_grok_account(registry: &PluginRegistry, mode: &str) -> ResourceRecord {
    registry.inner.state.upsert_resources("dev.refresh", "grok-account", vec![ResourceDraft {
        key: "grok:test".into(),
        private_data: serde_json::json!({
            "accessToken": format!("opaque-{mode}"), "refreshToken": format!("refresh-{mode}"),
            "displayName": "test", "quota": null,
        }),
        state: None,
    }]).await.unwrap();
    registry
        .inner
        .state
        .resources("dev.refresh", "grok-account")
        .await
        .unwrap()
        .remove(0)
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn opaque_token_manual_refresh_recovers_credentials_and_quota_in_one_action() {
    let (_root, registry, entry, executable, _) = fixture().await;
    let record = add_grok_account(&registry, "ok").await;
    let result = registry
        .refresh_resource("dev.refresh", "grok-account", &record.id)
        .await;
    let saved = registry
        .find_record("dev.refresh", "grok-account", &record.id)
        .await
        .unwrap();
    let observations = worker_observations(&registry, &entry, &executable).await;
    stop_workers(&registry).await;
    result.unwrap();
    assert!(saved.state.is_ready(now_ms()), "{:?}", saved.state);
    assert_eq!(saved.private_data["accessToken"], "opaque-ok-rotated");
    assert_eq!(saved.private_data["refreshToken"], "rotated-ok");
    assert_eq!(saved.private_data["quota"]["remainingPercent"], 75.0);
    assert_eq!(
        observations["grokCalls"],
        serde_json::json!(["Bearer opaque-ok", "token", "Bearer opaque-ok-rotated"])
    );
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn quota_retry_failure_keeps_rotation_and_stops_after_one_refresh() {
    for mode in ["reject", "unavailable"] {
        let (_root, registry, entry, executable, _) = fixture().await;
        let record = add_grok_account(&registry, mode).await;
        let result = registry
            .refresh_resource("dev.refresh", "grok-account", &record.id)
            .await;
        let saved = registry
            .find_record("dev.refresh", "grok-account", &record.id)
            .await
            .unwrap();
        let observations = worker_observations(&registry, &entry, &executable).await;
        stop_workers(&registry).await;
        assert!(result.is_err(), "quota failure must be reported");
        assert_eq!(
            saved.private_data["refreshToken"],
            format!("rotated-{mode}")
        );
        assert_eq!(
            observations["grokCalls"],
            serde_json::json!([
                format!("Bearer opaque-{mode}"),
                "token",
                format!("Bearer opaque-{mode}-rotated")
            ])
        );
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn concurrent_manual_refreshes_do_not_rotate_the_same_rejected_token_twice() {
    let (_root, registry, entry, executable, _) = fixture().await;
    let record = add_grok_account(&registry, "ok").await;
    let mut tasks = Vec::new();
    for _ in 0..8 {
        let (registry, id) = (registry.clone(), record.id.clone());
        tasks.push(tokio::spawn(async move {
            registry
                .refresh_resource("dev.refresh", "grok-account", &id)
                .await
        }));
    }
    for task in tasks {
        task.await.unwrap().unwrap();
    }
    let observed = worker_observations(&registry, &entry, &executable).await;
    stop_workers(&registry).await;
    assert_eq!(
        observed["grokCalls"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|call| *call == "token")
            .count(),
        1
    );
}

async fn add_google_account(
    registry: &PluginRegistry,
    mode: &str,
    invalid: bool,
) -> ResourceRecord {
    registry
        .inner
        .state
        .upsert_resources(
            "dev.refresh",
            "antigravity-account",
            vec![ResourceDraft {
                key: "google:test".into(),
                private_data: serde_json::json!({
                    "accessToken": format!("opaque-google-{mode}"),
                    "refreshToken": format!("refresh-google-{mode}"),
                    "displayName": "test", "quota": { "buckets": { "gemini-5h": { "remainingPercent": 30, "resetAtMs": null, "label": null } } },
                }),
                state: invalid.then(|| super::super::state::ResourceStateInput::Invalid {
                    message: Some("Access token expired".into()),
                }),
            }],
        )
        .await
        .unwrap();
    registry
        .inner
        .state
        .resources("dev.refresh", "antigravity-account")
        .await
        .unwrap()
        .remove(0)
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn google_manual_refresh_recovers_project_and_quota_authentication_errors() {
    for (mode, invalid) in [("project", false), ("quota", false), ("expired", true)] {
        let (_root, registry, entry, executable, _) = fixture().await;
        let record = add_google_account(&registry, mode, invalid).await;
        let result = registry
            .refresh_resource("dev.refresh", "antigravity-account", &record.id)
            .await;
        let saved = registry
            .find_record("dev.refresh", "antigravity-account", &record.id)
            .await
            .unwrap();
        let observed = worker_observations(&registry, &entry, &executable).await;
        stop_workers(&registry).await;
        result.unwrap();
        assert!(saved.state.is_ready(now_ms()));
        assert_eq!(saved.id, record.id);
        assert_eq!(
            saved.private_data["accessToken"],
            format!("opaque-google-{mode}-rotated")
        );
        assert_eq!(
            saved.private_data["refreshToken"],
            format!("rotated-google-{mode}")
        );
        assert_eq!(
            saved.private_data["quota"]["buckets"]["gemini-5h"]["remainingPercent"],
            75
        );
        let mut calls = Vec::new();
        if !invalid {
            calls.push(format!("project:Bearer opaque-google-{mode}"));
            if mode == "quota" {
                calls.push(format!("quota:Bearer opaque-google-{mode}"));
            }
        }
        calls.extend([
            "token".into(),
            format!("project:Bearer opaque-google-{mode}-rotated"),
            format!("quota:Bearer opaque-google-{mode}-rotated"),
        ]);
        assert_eq!(observed["googleCalls"], serde_json::json!(calls));
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn google_manual_refresh_failure_preserves_rotation_and_previous_quota() {
    for mode in ["reject", "unavailable", "revoked"] {
        let (_root, registry, entry, executable, _) = fixture().await;
        let record = add_google_account(&registry, mode, false).await;
        let result = registry
            .refresh_resource("dev.refresh", "antigravity-account", &record.id)
            .await;
        if mode == "revoked" {
            assert!(registry
                .refresh_resource("dev.refresh", "antigravity-account", &record.id)
                .await
                .is_err());
        }
        let saved = registry
            .find_record("dev.refresh", "antigravity-account", &record.id)
            .await
            .unwrap();
        let observed = worker_observations(&registry, &entry, &executable).await;
        stop_workers(&registry).await;
        assert!(result.is_err(), "{mode}: quota failure must be reported");
        assert_eq!(
            saved.private_data["quota"], record.private_data["quota"],
            "failed refresh must retain every saved quota field"
        );
        if mode == "revoked" {
            assert!(!saved.state.is_ready(now_ms()));
        } else {
            assert_eq!(
                saved.private_data["refreshToken"],
                format!("rotated-google-{mode}")
            );
        }
        assert_eq!(
            observed["googleCalls"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|call| *call == "token")
                .count(),
            1
        );
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn google_quota_windows_survive_storage_and_desktop_projection() {
    let (_root, registry, _, _, _) = fixture().await;
    let record = add_google_account(&registry, "quota", false).await;
    registry
        .refresh_resource("dev.refresh", "antigravity-account", &record.id)
        .await
        .unwrap();
    let reopened =
        PluginStateStore::new(PluginDataStore::for_test(registry.inner.root.join("data")).unwrap());
    let saved = reopened
        .resources("dev.refresh", "antigravity-account")
        .await
        .unwrap()
        .remove(0);
    assert_eq!(saved.private_data["refreshToken"], "rotated-google-quota");
    let expected = [
        ("gemini-5h", 75.0),
        ("gemini-weekly", 50.0),
        ("3p-5h", 0.0),
        ("3p-weekly", 0.4),
    ];
    let buckets = saved.private_data["quota"]["buckets"].as_object().unwrap();
    assert_eq!(buckets.len(), expected.len());
    for (id, percent) in expected {
        assert_eq!(buckets[id]["remainingPercent"].as_f64(), Some(percent));
    }
    let reset_at_ms = chrono::DateTime::parse_from_rfc3339("2027-01-01T05:00:00Z")
        .unwrap()
        .timestamp_millis();
    assert_eq!(buckets["gemini-5h"]["resetAtMs"], reset_at_ms);
    let plugins = registry.plugins().await;
    stop_workers(&registry).await;
    let view = plugins
        .iter()
        .find(|plugin| plugin.id == "dev.refresh")
        .unwrap()
        .resources
        .iter()
        .find(|resource| resource.resource_type == "antigravity-account")
        .unwrap()
        .resources
        .iter()
        .find(|resource| resource.id == record.id)
        .unwrap();
    assert!(
        view.state.is_ready(now_ms()),
        "one exhausted bucket must not disable all models"
    );
    assert_eq!(
        view.metrics
            .iter()
            .map(|metric| (metric.id.as_str(), metric.value))
            .collect::<Vec<_>>(),
        expected
    );
    assert_eq!(view.metrics[0].reset_at_ms, Some(reset_at_ms));
    assert_eq!(view.metrics[0].label["zh-CN"], "Gemini（5 小时）");
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn google_token_rotation_persists_without_releasing_inference_cooldown() {
    let (_root, registry, entry, executable, _) = fixture().await;
    let record = add_google_account(&registry, "quota", false).await;
    let retry_at_ms = now_ms() + 3_600_000;
    let mut data = record.private_data.clone();
    data["expiresAtMs"] = serde_json::json!(1);
    data["quota"]["limitReached"] = serde_json::json!(true);
    data["quota"]["coolingUntilMs"] = serde_json::json!(retry_at_ms);
    registry
        .inner
        .state
        .upsert_resources(
            "dev.refresh",
            "antigravity-account",
            vec![ResourceDraft {
                key: record.key.clone(),
                private_data: data.clone(),
                state: Some(super::super::state::ResourceStateInput::Cooling {
                    retry_at_ms: Some(retry_at_ms),
                    message: None,
                }),
            }],
        )
        .await
        .unwrap();
    let result = registry
        .refresh_resource("dev.refresh", "antigravity-account", &record.id)
        .await;
    let saved = registry
        .find_record("dev.refresh", "antigravity-account", &record.id)
        .await
        .unwrap();
    let observed = worker_observations(&registry, &entry, &executable).await;
    stop_workers(&registry).await;
    assert!(
        result.is_err(),
        "host must retain its post-preparation availability check"
    );
    assert!(!saved.state.is_ready(retry_at_ms - 1));
    assert!(saved.state.is_ready(retry_at_ms));
    assert_eq!(saved.private_data["refreshToken"], "rotated-google-quota");
    assert_eq!(saved.private_data["quota"], data["quota"]);
    assert_eq!(observed["googleCalls"], serde_json::json!(["token"]));
}
