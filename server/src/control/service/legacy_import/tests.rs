//! Real management routes, an isolated legacy file, and a temporary SQLite store.
use std::{fs, path::PathBuf, sync::Arc};

use axum::{
    body::{to_bytes, Body},
    http::{header, Method, Request, StatusCode},
    Router,
};
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::{
    model::ModelInvocation,
    network::NetworkClients,
    plugin::PluginRegistry,
    provider::{Provider, ProviderStream},
    store::Store,
};

use super::*;

const IMPORT: &str = "/__byok-api__/api/models/import-v0049";
const CONFIRM: &str = "/__byok-api__/api/models/import-v0049/confirm";
const OLD_KEY: &str = "fixture-non-secret-old-key";
const NEW_KEY: &str = "fixture-non-secret-new-key";

struct NoProvider;

impl Provider for NoProvider {
    fn stream(&self, _: ModelInvocation, _: tokio_util::sync::CancellationToken) -> ProviderStream {
        panic!("legacy import tests must not call a provider")
    }
}

struct Fixture {
    _directory: tempfile::TempDir,
    source: PathBuf,
    store: Store,
    router: Router,
}

async fn fixture() -> Fixture {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let source = directory.path().join("config.yaml");
    let plugins = PluginRegistry::for_test(store.clone(), directory.path()).unwrap();
    let mut service = ControlService::new(
        store.clone(),
        Arc::new(NoProvider),
        plugins.test_runtime(),
        plugins,
        NetworkClients::new(store.clone()),
    )
    .unwrap();
    service.legacy_import = Arc::new(LegacyModelImport::new(source.clone()));
    Fixture {
        _directory: directory,
        source,
        store,
        router: crate::control::api_router(service),
    }
}

fn config_model(id: &str, stored_key: &str) -> String {
    format!(
        "  - type: openai\n    displayName: {id}\n    baseURL: https://example.invalid/v1\n    modelID: {id}\n    apiKey: {stored_key}\n"
    )
}

fn source_config(models: &[String]) -> String {
    format!("modelAdapters:\n{}", models.concat())
}

async fn send(
    router: &Router,
    method: Method,
    path: &str,
    data: Option<Value>,
) -> (StatusCode, Value) {
    let check_preview_headers = method == Method::GET && path == IMPORT;
    let mut request = Request::builder().method(method).uri(path);
    let body = if let Some(data) = data {
        request = request.header(header::CONTENT_TYPE, "application/json");
        Body::from(data.to_string())
    } else {
        Body::empty()
    };
    let response = router
        .clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    if check_preview_headers && status == StatusCode::OK {
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
    }
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

async fn preview(fixture: &Fixture) -> Value {
    let (status, preview) = send(&fixture.router, Method::GET, IMPORT, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(preview["source"], config::v0049_config_label());
    assert!(Uuid::parse_str(preview["preview_ticket"].as_str().unwrap()).is_ok());
    let rendered = preview.to_string();
    assert!(!rendered.contains(OLD_KEY) && !rendered.contains(NEW_KEY));
    assert!(!rendered.contains(fixture.source.to_str().unwrap()));
    assert!(!rendered.contains("fingerprint"));
    for row in preview["models"].as_array().unwrap() {
        assert!(row["row_id"].as_u64().is_some());
        assert!(row.get("model_hash").is_none());
    }
    preview
}

async fn confirm(fixture: &Fixture, preview: &Value) -> (StatusCode, Value) {
    send(
        &fixture.router,
        Method::POST,
        CONFIRM,
        Some(json!({"preview_ticket": preview["preview_ticket"]})),
    )
    .await
}

fn assert_stale(status: StatusCode, body: &Value) {
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["code"], "legacy_import_preview_stale");
}

#[tokio::test]
async fn changed_legacy_source_requires_new_preview_without_writing_models() {
    let fixture = fixture().await;
    // Preserve an existing model through the failed confirmation.
    fs::write(
        &fixture.source,
        source_config(&[config_model("existing", OLD_KEY)]),
    )
    .unwrap();
    assert_eq!(
        send(&fixture.router, Method::POST, IMPORT, None).await.0,
        StatusCode::OK
    );
    let initial = source_config(&[config_model("first", OLD_KEY)]);
    let changed = source_config(&[config_model("later", NEW_KEY)]);
    assert_eq!(initial.len(), changed.len());
    fs::write(&fixture.source, initial).unwrap();
    let first = preview(&fixture).await;
    assert_eq!(first["models"][0]["display_name"], "first");
    assert_eq!(first["models"][0]["row_id"], 0);

    fs::write(&fixture.source, changed).unwrap();
    let (status, body) = confirm(&fixture, &first).await;
    assert_stale(status, &body);
    assert_eq!(fixture.store.models().await.unwrap().len(), 1);
    assert_eq!(
        fixture.store.models().await.unwrap()[0].model_id,
        "existing"
    );

    let next = preview(&fixture).await;
    assert_ne!(first["preview_ticket"], next["preview_ticket"]);
    assert_eq!(next["models"][0]["display_name"], "later");
    let (status, body) = confirm(&fixture, &next).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({"imported": 1, "skipped": 0, "total": 1}));
    let models = fixture.store.models().await.unwrap();
    assert_eq!(models.len(), 2);
    assert!(models.iter().any(|model| model.model_id == "later"));
    assert!(models.iter().all(|model| model.model_id != "first"));
    let (status, body) = confirm(&fixture, &next).await;
    assert_stale(status, &body);
    assert_eq!(fixture.store.models().await.unwrap().len(), 2);
}

#[tokio::test]
async fn legacy_review_cannot_restore_a_removed_model_even_when_counts_match() {
    let fixture = fixture().await;
    let first = config_model("first", OLD_KEY);
    let second = config_model("second", NEW_KEY);
    let both = source_config(&[first.clone(), second.clone()]);
    fs::write(&fixture.source, source_config(&[first])).unwrap();
    let initial = preview(&fixture).await;
    assert_eq!(confirm(&fixture, &initial).await.0, StatusCode::OK);

    fs::write(&fixture.source, &both).unwrap();
    let reviewed = preview(&fixture).await;
    assert_eq!(reviewed["new_models"], 1);
    assert_eq!(reviewed["models"][0]["existing"], true);
    let model = fixture.store.models().await.unwrap().remove(0);
    fixture.store.delete_model(&model.model_hash).await.unwrap();
    fs::write(&fixture.source, source_config(&[second])).unwrap();
    assert_eq!(
        send(&fixture.router, Method::POST, IMPORT, None).await.0,
        StatusCode::OK
    );
    fs::write(&fixture.source, both).unwrap();

    let (status, body) = confirm(&fixture, &reviewed).await;
    assert_stale(status, &body);
    let remaining = fixture.store.models().await.unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].model_id, "second");
    let refreshed = preview(&fixture).await;
    assert_eq!(refreshed["new_models"], 1);
    assert_eq!(refreshed["models"][0]["existing"], false);
    assert_eq!(
        confirm(&fixture, &refreshed).await.1,
        json!({"imported":1,"skipped":1,"total":2})
    );
}

#[tokio::test]
async fn changes_not_visible_in_the_legacy_preview_are_also_bound() {
    let fixture = fixture().await;
    fs::write(
        &fixture.source,
        source_config(&[config_model("same-label", OLD_KEY)]),
    )
    .unwrap();
    let first = preview(&fixture).await;
    fs::write(
        &fixture.source,
        source_config(&[config_model("same-label", NEW_KEY)]),
    )
    .unwrap();
    let (status, body) = confirm(&fixture, &first).await;
    assert_stale(status, &body);
    assert!(fixture.store.models().await.unwrap().is_empty());
    let next = preview(&fixture).await;
    assert_eq!(first["models"], next["models"]);
    assert!(!body.to_string().contains(OLD_KEY) && !body.to_string().contains(NEW_KEY));
}

#[tokio::test]
async fn legacy_direct_post_still_works_and_errors_do_not_echo_the_source() {
    let fixture = fixture().await;
    fs::write(
        &fixture.source,
        source_config(&[config_model("direct", OLD_KEY)]),
    )
    .unwrap();
    for (imported, skipped) in [(1, 0), (0, 1)] {
        let (status, body) = send(&fixture.router, Method::POST, IMPORT, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            body,
            json!({"imported": imported, "skipped": skipped, "total": 1})
        );
    }
    let (status, body) = send(&fixture.router, Method::POST, CONFIRM, Some(json!({}))).await;
    assert_stale(status, &body);

    fs::write(&fixture.source, format!("modelAdapters: {OLD_KEY}")).unwrap();
    for method in [Method::GET, Method::POST] {
        let (status, body) = send(&fixture.router, method, IMPORT, None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let rendered = body.to_string();
        assert!(!rendered.contains(OLD_KEY));
        assert!(!rendered.contains(fixture.source.to_str().unwrap()));
    }
    assert_eq!(fixture.store.models().await.unwrap().len(), 1);
}

#[tokio::test]
async fn confirmed_legacy_import_rolls_back_when_a_later_insert_fails() {
    let fixture = fixture().await;
    fs::write(
        &fixture.source,
        source_config(&[
            config_model("first", OLD_KEY),
            config_model("second", NEW_KEY),
        ]),
    )
    .unwrap();
    let confirmed = preview(&fixture).await;
    sqlx::query(
        "CREATE TRIGGER fail_confirmed_legacy_import BEFORE INSERT ON model_configs
         WHEN NEW.model_id = 'second'
           AND EXISTS (SELECT 1 FROM model_configs WHERE model_id = 'first')
         BEGIN SELECT RAISE(ABORT, 'synthetic later insert failure'); END",
    )
    .execute(fixture.store.pool())
    .await
    .unwrap();
    let (status, body) = confirm(&fixture, &confirmed).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(!body.to_string().contains(OLD_KEY) && !body.to_string().contains(NEW_KEY));
    assert!(fixture.store.models().await.unwrap().is_empty());
    let (status, body) = confirm(&fixture, &confirmed).await;
    assert_stale(status, &body);

    sqlx::query("DROP TRIGGER fail_confirmed_legacy_import")
        .execute(fixture.store.pool())
        .await
        .unwrap();
    let confirmed = preview(&fixture).await;
    let (status, body) = confirm(&fixture, &confirmed).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({"imported": 2, "skipped": 0, "total": 2}));
}

#[test]
fn preview_tickets_are_bounded_and_expire_without_a_sleep() {
    let import = LegacyModelImport::new(PathBuf::from("synthetic-config.yaml"));
    let oldest = import.issue([0; 32]);
    for _ in 0..MAX_PREVIEWS {
        import.issue([1; 32]);
    }
    assert_eq!(import.tickets.lock().len(), MAX_PREVIEWS);
    assert!(import.take(&oldest, Instant::now()).is_none());

    let recent = import.issue([2; 32]);
    let issued = import.tickets.lock().back().unwrap().issued_at;
    assert!(import.take(&recent, issued + PREVIEW_TTL).is_none());
    assert!(import.tickets.lock().is_empty());
}
