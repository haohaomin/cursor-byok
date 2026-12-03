//! Production CodeBuddy functions + real host persistence, with synthetic network responses.
use super::{
    auth_retry_tests::{fixture, model_stream_on_provider, stop_workers, worker_observations},
    *,
};
use futures_util::StreamExt;

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn codebuddy_rotations_are_durable_before_downstream_failure_on_every_path() {
    for path in ["catalog", "quota", "check-in", "chat"] {
        let (_root, registry, entry, executable, _) = fixture().await;
        registry.inner.state.upsert_resources("dev.refresh", "codebuddy-cn-account", vec![ResourceDraft {
            key: "codebuddy:synthetic".into(), private_data: serde_json::json!({
                "accessToken": "old-access", "refreshToken": "old-refresh", "expiresAtMs": 1,
                "refreshExpiresAtMs": now_ms() + 86_400_000, "uid": "synthetic",
            }), state: None,
        }]).await.unwrap();
        let record = registry
            .inner
            .state
            .resources("dev.refresh", "codebuddy-cn-account")
            .await
            .unwrap()
            .remove(0);
        match path {
            "catalog" => {
                assert!(registry
                    .sync_models("dev.refresh", "codebuddy-cn")
                    .await
                    .is_err());
            }
            "quota" => {
                assert!(registry
                    .refresh_resource("dev.refresh", "codebuddy-cn-account", &record.id)
                    .await
                    .is_err());
            }
            "check-in" => {
                assert!(registry
                    .resource_action(
                        "dev.refresh",
                        "codebuddy-cn-account",
                        &record.id,
                        "check-in",
                        serde_json::Value::Null
                    )
                    .await
                    .is_err());
            }
            _ => {
                let output = model_stream_on_provider(
                    &registry,
                    "codebuddy-cn",
                    "synthetic-chat",
                    CancellationToken::new(),
                    Default::default(),
                    "codebuddy-test",
                )
                .await
                .collect::<Vec<_>>()
                .await;
                assert!(output.iter().any(Result::is_err));
            }
        }
        let reopened = PluginStateStore::new(
            PluginDataStore::for_test(registry.inner.root.join("data")).unwrap(),
        );
        let saved = reopened
            .resources("dev.refresh", "codebuddy-cn-account")
            .await
            .unwrap()
            .remove(0);
        let observed = worker_observations(&registry, &entry, &executable).await;
        stop_workers(&registry).await;
        assert_eq!(saved.private_data["refreshToken"], "new-refresh", "{path}");
        let calls = observed["codeBuddyCalls"].as_array().unwrap();
        assert_eq!(calls.len(), 2, "{path}: {calls:?}");
        assert_eq!(calls[0], "refresh:old-access");
        assert!(calls[1].as_str().unwrap().ends_with(":new-access"));
    }
}
