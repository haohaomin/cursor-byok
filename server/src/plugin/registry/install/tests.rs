use super::*;
use crate::plugin::{state::ResourceStateInput, user_install::tests::plugin};
use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

pub(super) async fn fixture() -> (tempfile::TempDir, PluginRegistry, std::path::PathBuf) {
    let (root, registry, _, _, _) = super::super::auth_retry_tests::fixture().await;
    // Reuse only the isolated runtime/store. The refresh fixture intentionally
    // blocks startup preparation and is unrelated to installation tests.
    std::fs::remove_dir_all(registry.inner.root.join("installed/test")).unwrap();
    *registry.inner.entries.write().await = None;
    let source = root.path().canonicalize().unwrap().join("source");
    plugin(&source, "dev.install", "Original");
    (root, registry, source)
}

pub(super) async fn install(
    registry: &PluginRegistry,
    source: &Path,
    replace: bool,
) -> InstallPluginResponse {
    registry
        .install_plugin(source.into(), replace.then(|| "dev.install".into()))
        .await
        .unwrap()
}

pub(super) async fn name(registry: &PluginRegistry) -> String {
    registry
        .entries(&registry.executable().unwrap())
        .await
        .into_iter()
        .find(|entry| entry.manifest.id == "dev.install")
        .unwrap()
        .manifest
        .name
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn replacement_requires_matching_confirmation_and_preserves_saved_state() {
    let (_root, registry, source) = fixture().await;
    assert!(matches!(
        install(&registry, &source, false).await,
        InstallPluginResponse::Installed {
            replaced: false,
            ..
        }
    ));
    assert_eq!(name(&registry).await, "Original");
    registry
        .inner
        .state
        .upsert_resources(
            "dev.install",
            "account",
            vec![ResourceDraft {
                key: "account".into(),
                private_data: json!({"refreshToken":"saved-test-token"}),
                state: Some(ResourceStateInput::Cooling {
                    retry_at_ms: Some(i64::MAX),
                    message: Some("quota".into()),
                }),
            }],
        )
        .await
        .unwrap();
    let record = registry
        .inner
        .state
        .resources("dev.install", "account")
        .await
        .unwrap()
        .remove(0);
    registry
        .inner
        .state
        .set_resource_enabled("dev.install", "account", &record.id, false)
        .await
        .unwrap();
    registry
        .inner
        .state
        .replace_models(
            "dev.install",
            "test",
            &[StoredModel::from_definition(
                &json!({"id":"saved-model","displayName":"Saved model"}),
            )
            .unwrap()],
        )
        .await
        .unwrap();
    let before = serde_json::to_value(
        registry
            .inner
            .state
            .resources("dev.install", "account")
            .await
            .unwrap(),
    )
    .unwrap();
    registry.inner.oauth_sessions.lock().await.insert(
        "old-login".into(),
        OAuthSession {
            plugin_id: "dev.install".into(),
            resource_type: "account".into(),
            method_id: "oauth".into(),
            session: json!({}),
            expires_at_ms: i64::MAX,
            poll_interval_ms: 1000,
            next_poll_at_ms: 0,
            flow: OAuthFlow::DeviceCode,
        },
    );
    plugin(&source, "dev.install", "Replacement");
    assert!(
        matches!(install(&registry, &source, false).await, InstallPluginResponse::Exists { name, .. } if name == "Original")
    );
    assert_eq!(name(&registry).await, "Original");
    // Changing the selected directory after the dialog must not authorize another ID.
    plugin(&source, "dev.other", "Other");
    assert!(registry
        .install_plugin(source.clone(), Some("dev.install".into()))
        .await
        .is_err());
    assert!(!registry.inner.root.join("installed/dev.other").exists());
    plugin(&source, "dev.install", "Replacement");
    assert!(matches!(
        install(&registry, &source, true).await,
        InstallPluginResponse::Installed { replaced: true, .. }
    ));
    assert_eq!(name(&registry).await, "Replacement");
    assert!(!registry
        .inner
        .oauth_sessions
        .lock()
        .await
        .contains_key("old-login"));
    // Re-open persisted data to test more than a surviving in-memory snapshot.
    let reopened =
        PluginStateStore::new(PluginDataStore::for_test(registry.inner.root.join("data")).unwrap());
    assert_eq!(
        serde_json::to_value(reopened.resources("dev.install", "account").await.unwrap()).unwrap(),
        before
    );
    assert_eq!(
        reopened.models("dev.install", "test").await.unwrap().len(),
        1
    );
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn concurrent_installs_require_confirmation_and_busy_replacement_keeps_old_files() {
    let (_root, registry, source) = fixture().await;
    let second = source.with_file_name("second");
    plugin(&second, "dev.install", "Second");
    let (first, next) = tokio::join!(
        install(&registry, &source, false),
        install(&registry, &second, false)
    );
    let (installed_name, existing_name) = match (first, next) {
        (
            InstallPluginResponse::Installed { name, .. },
            InstallPluginResponse::Exists { name: existing, .. },
        )
        | (
            InstallPluginResponse::Exists { name: existing, .. },
            InstallPluginResponse::Installed { name, .. },
        ) => (name, existing),
        other => panic!("one installation and one confirmation expected: {other:?}"),
    };
    assert_eq!(installed_name, existing_name);
    assert_eq!(name(&registry).await, installed_name);
    let operation = registry.begin_operation().unwrap();
    plugin(&source, "dev.install", "Confirmed");
    assert!(matches!(
        install(&registry, &source, true).await,
        InstallPluginResponse::Busy
    ));
    assert_eq!(name(&registry).await, installed_name);
    assert!(!registry.cancellation().is_cancelled());
    drop(operation);
    assert!(matches!(
        install(&registry, &source, true).await,
        InstallPluginResponse::Installed { replaced: true, .. }
    ));
    assert_eq!(name(&registry).await, "Confirmed");
    let directories = std::fs::read_dir(registry.inner.root.join("installed")).unwrap();
    assert!(directories.into_iter().all(|entry| !entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with('.')));
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn disconnected_install_completes_before_reset_and_leaves_no_stale_cache() {
    let (_root, registry, source) = fixture().await;
    // Stop immediately before the file commit, with the lifecycle writer held.
    // This is an observed synchronization point, not a scheduler delay.
    let gate = registry.inner.workers.lock().await;
    let installing = registry.clone();
    let caller = tokio::spawn(async move { installing.install_plugin(source, None).await });
    tokio::time::timeout(Duration::from_secs(15), async {
        while registry.inner.operations.try_read().is_ok() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    caller.abort();
    assert!(caller.await.unwrap_err().is_cancelled());
    let queued = registry.clone();
    let reset = tokio::spawn(async move { queued.reset().await });
    drop(gate);
    tokio::time::timeout(Duration::from_secs(15), reset)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(!registry.inner.root.exists());
    assert!(registry.inner.entries.read().await.is_none());
    assert!(registry.begin_operation().is_ok());
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn replacement_persists_a_rotated_credential_journal() {
    let (_root, registry, source) = fixture().await;
    install(&registry, &source, false).await;
    registry
        .inner
        .state
        .upsert_resources(
            "dev.install",
            "account",
            vec![ResourceDraft {
                key: "saved".into(),
                private_data: json!({"refreshToken":"old"}),
                state: None,
            }],
        )
        .await
        .unwrap();
    let record = registry
        .inner
        .state
        .resources("dev.install", "account")
        .await
        .unwrap()
        .remove(0);
    registry.inner.pending_preparations.lock().await.insert(
        format!("dev.install/account/{}", record.id),
        (
            record.clone(),
            json!({"privateData":{"refreshToken":"rotated"}}),
        ),
    );
    plugin(&source, "dev.install", "Updated");
    install(&registry, &source, true).await;
    assert!(registry.inner.pending_preparations.lock().await.is_empty());
    assert_eq!(
        registry
            .find_record("dev.install", "account", &record.id)
            .await
            .unwrap()
            .private_data["refreshToken"],
        "rotated"
    );
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn replacement_restarts_an_idle_worker_with_the_new_plugin_code() {
    let (_root, registry, source) = fixture().await;
    for (model, replace) in [("old-model", false), ("new-model", true)] {
        plugin(&source, "dev.install", "Worker fixture");
        let path = source.join("main.ts");
        let code = std::fs::read_to_string(&path).unwrap().replace("async invoke()", &format!(
            "models: {{ async list() {{ return [{{ id: '{model}', displayName: '{model}' }}]; }} }}, async invoke()"
        ));
        std::fs::write(path, code).unwrap();
        assert!(matches!(
            install(&registry, &source, replace).await,
            InstallPluginResponse::Installed { .. }
        ));
        assert!(!registry
            .inner
            .workers
            .lock()
            .await
            .contains_key("dev.install"));
        assert_eq!(
            registry.sync_models("dev.install", "test").await.unwrap(),
            1
        );
        let models = registry
            .inner
            .state
            .models("dev.install", "test")
            .await
            .unwrap();
        assert_eq!(models[0].id, model);
        assert!(registry
            .inner
            .workers
            .lock()
            .await
            .contains_key("dev.install"));
    }
    super::super::auth_retry_tests::stop_workers(&registry).await;
}

fn router(registry: &PluginRegistry) -> (Router, crate::control::PluginInstallAuthorizer) {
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
    let authorizer = service.plugin_install_authorizer();
    (crate::control::api_router(service), authorizer)
}

async fn request(router: &Router, body: Value) -> (StatusCode, Value) {
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/__byok-api__/api/plugins/install")
                .header("content-type", "application/json")
                .header("host", "127.0.0.1:3000")
                .header("origin", "http://127.0.0.1:3000")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn management_install_rejects_cross_origin_install_and_replacement() {
    let (_root, registry, source) = fixture().await;
    let (router, _authorizer) = router(&registry);
    for replacing in [false, true] {
        if replacing {
            install(&registry, &source, false).await;
            plugin(&source, "dev.install", "Untrusted replacement");
        }
        for origin in [
            Some("http://192.168.1.50:8080"),
            None,
            Some("http://localhost:9000"),
            Some("http://127.0.0.1:9000"),
            Some("null"),
        ] {
            let mut request = Request::builder()
                .method("POST")
                .uri("/__byok-api__/api/plugins/install")
                .header("host", "127.0.0.1:3000")
                .header("content-type", "application/json");
            if let Some(origin) = origin {
                request = request.header("origin", origin);
            }
            let response = router.clone().oneshot(request.body(Body::from(json!({"path":source,"ticket":"cross-origin-test","replacePluginId":replacing.then_some("dev.install")}).to_string())).unwrap()).await.unwrap();
            assert_eq!(
                response.status(),
                StatusCode::FORBIDDEN,
                "origin={origin:?}, replacement={replacing}"
            );
        }
        if replacing {
            assert_eq!(name(&registry).await, "Original");
        } else {
            assert!(!registry.inner.root.join("installed/dev.install").exists());
        }
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn management_install_route_validates_payload_and_confirmation_contract() {
    let (_root, registry, source) = fixture().await;
    let (router, authorizer) = router(&registry);
    for invalid in [
        json!({}),
        json!({"path":source,"replacePluginId":true}),
        json!({"path":source,"replace":true}),
    ] {
        assert_eq!(
            request(&router, invalid).await.0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    let first_ticket = authorizer.issue(&source).unwrap();
    let (status, first) = request(&router, json!({"path":source,"ticket":first_ticket})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        first,
        json!({"status":"installed","id":"dev.install","name":"Original","replaced":false})
    );
    assert_eq!(
        request(
            &router,
            json!({"path":source,"ticket":first_ticket.clone()})
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    plugin(&source, "dev.install", "New");
    let exists_ticket = authorizer.issue(&source).unwrap();
    let exists = request(&router, json!({"path":source,"ticket":exists_ticket}))
        .await
        .1;
    assert_eq!(exists["status"], "exists");
    assert!(exists["ticket"].as_str().is_some());
    let replacement_ticket = authorizer.issue(&source).unwrap();
    assert_eq!(
        request(
            &router,
            json!({"path":source,"ticket":replacement_ticket,"replacePluginId":"dev.install"})
        )
        .await
        .1,
        json!({"status":"installed","id":"dev.install","name":"New","replaced":true})
    );
}
