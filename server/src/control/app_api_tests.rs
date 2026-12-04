//! Real management routes and SQLite; no provider, account or native operation runs.
use std::sync::Arc;

use axum::{
    body::{to_bytes, Body},
    http::{header, HeaderMap, Request, StatusCode},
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

struct NoProvider;
impl Provider for NoProvider {
    fn stream(&self, _: ModelInvocation, _: tokio_util::sync::CancellationToken) -> ProviderStream {
        panic!("management tests must not call a model")
    }
}

#[tokio::test]
async fn model_groups_round_trip_through_management_routes_and_keep_api_authorization() {
    let fixture = fixture().await;
    let prefix = "/__byok-api__/api/aliases";
    let input = json!({
        "display_name":"工作模型", "enabled":true, "targets":[
            {"source":{"type":"plugin","model_id":"plugin:fixture/provider/a"}, "enabled":true},
            {"source":{"type":"plugin","model_id":"plugin:fixture/provider/b"}, "enabled":false}
        ]
    });
    let (status, created) = send(&fixture.router, "POST", prefix, HeaderMap::new(), input).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(created["display_name"], "工作模型");
    assert_eq!(created["sticky"], true);
    let path = format!("{prefix}/{}", created["id"].as_str().unwrap());
    let (_, listed) = send(&fixture.router, "GET", prefix, HeaderMap::new(), json!({})).await;
    assert_eq!(listed, json!([created]));
    let mut edited = json!({
        "display_name":"Renamed", "enabled":false, "targets":created["targets"],
        "sticky":false, "return_mode":"immediate"
    });
    edited["targets"].as_array_mut().unwrap().reverse();
    let (status, updated) = send(&fixture.router, "PUT", &path, HeaderMap::new(), edited).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["id"], created["id"]);
    assert_eq!(updated["targets"][0]["id"], created["targets"][1]["id"]);
    let (status, _) = send(
        &fixture.router,
        "PUT",
        &format!("{prefix}/order"),
        HeaderMap::new(),
        json!({"ids":[]}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &fixture.router,
        "GET",
        "/byok/app/v1/aliases",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, settings) = send(
        &fixture.router,
        "GET",
        &format!("{prefix}/settings"),
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settings["authorization_seconds"], 600);
    let (status, _) = send(
        &fixture.router,
        "PUT",
        &format!("{prefix}/settings"),
        HeaderMap::new(),
        json!({"first_token_timeout_seconds":0}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = send(
        &fixture.router,
        "DELETE",
        &path,
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _) = send(
        &fixture.router,
        "DELETE",
        &path,
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

struct Fixture {
    router: Router,
    store: Store,
    _directory: tempfile::TempDir,
}

async fn fixture() -> Fixture {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let plugins = PluginRegistry::for_test(store.clone(), directory.path()).unwrap();
    let service = super::ControlService::new(
        store.clone(),
        Arc::new(NoProvider),
        plugins.test_runtime(),
        plugins,
        NetworkClients::new(store.clone()),
    )
    .unwrap();
    Fixture {
        router: super::api_router(service),
        store,
        _directory: directory,
    }
}

async fn send(
    router: &Router,
    method: &str,
    path: &str,
    headers: HeaderMap,
    body: Value,
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::CONTENT_TYPE, "application/json");
    request.headers_mut().unwrap().extend(headers);
    let response = router
        .clone()
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn disabled_application_api_preserves_desktop_access() {
    let fixture = fixture().await;
    let (status, _) = send(
        &fixture.router,
        "GET",
        "/byok/app/v1/models",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = send(
        &fixture.router,
        "GET",
        "/__byok-api__/api/models",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(fixture.store.models().await.unwrap().is_empty());
}

const SETTINGS: &str = "/__byok-api__/api/settings/app-api";
const APP: &str = "/byok/app/v1";

fn headers(name: &str, value: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::HeaderName::from_bytes(name.as_bytes()).unwrap(),
        value.parse().unwrap(),
    );
    headers
}

impl Fixture {
    async fn configure(&self, input: Value) -> Value {
        let (status, body) = send(&self.router, "PUT", SETTINGS, HeaderMap::new(), input).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body.get("api_key").is_none());
        body
    }

    async fn get(&self, path: &str, headers: HeaderMap) -> (StatusCode, Value) {
        send(&self.router, "GET", path, headers, json!({})).await
    }
}

#[tokio::test]
async fn gate_covers_root_unknown_routes_and_methods() {
    let fixture = fixture().await;
    for suffix in ["", "/", "/unknown", "/models"] {
        for method in ["GET", "PUT", "POST", "PATCH", "DELETE"] {
            let (status, _) = send(
                &fixture.router,
                method,
                &format!("{APP}{suffix}"),
                HeaderMap::new(),
                json!({}),
            )
            .await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{method} {suffix}");
        }
    }
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key": "first-secret"})).await;
    assert_eq!(
        fixture
            .get(&format!("{APP}/unknown"), HeaderMap::new())
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        fixture
            .get(
                &format!("{APP}/unknown"),
                headers("authorization", "Bearer first-secret")
            )
            .await
            .0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn selected_header_rotation_and_disabling_apply_to_new_requests() {
    let fixture = fixture().await;
    let path = format!("{APP}/models");
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key": "first-secret"})).await;
    for value in [
        HeaderMap::new(),
        headers("authorization", "Bearer wrong"),
        headers("x-api-key", "first-secret"),
        headers("authorization", "Basic first-secret"),
    ] {
        assert_eq!(fixture.get(&path, value).await.0, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(
        fixture
            .get(&path, headers("authorization", "bEaReR first-secret"))
            .await
            .0,
        StatusCode::OK
    );
    let mut duplicate = headers("authorization", "Bearer first-secret");
    duplicate.append(
        header::AUTHORIZATION,
        "Bearer first-secret".parse().unwrap(),
    );
    assert_eq!(
        fixture.get(&path, duplicate).await.0,
        StatusCode::UNAUTHORIZED
    );

    let result = fixture
        .configure(json!({"enabled": true, "auth_required": true, "auth_method": "x_api_key"}))
        .await;
    assert_eq!(result["has_api_key"], true);
    assert_eq!(
        fixture
            .get(&path, headers("authorization", "Bearer first-secret"))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        fixture
            .get(&path, headers("x-api-key", "first-secret"))
            .await
            .0,
        StatusCode::OK
    );
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "x_api_key", "api_key": "second-secret"})).await;
    assert_eq!(
        fixture
            .get(&path, headers("x-api-key", "first-secret"))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        fixture
            .get(&path, headers("x-api-key", "second-secret"))
            .await
            .0,
        StatusCode::OK
    );
    fixture
        .configure(json!({"enabled": false, "auth_required": true, "auth_method": "x_api_key"}))
        .await;
    assert_eq!(
        fixture
            .get(&path, headers("x-api-key", "second-secret"))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        fixture
            .get("/__byok-api__/api/models", HeaderMap::new())
            .await
            .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn settings_redact_secrets_validate_updates_and_persist_after_reopen() {
    let fixture = fixture().await;
    let original = fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key": "persisted-secret"})).await;
    assert_eq!(fixture.get(SETTINGS, HeaderMap::new()).await.1, original);
    assert_eq!(
        fixture
            .get(
                &format!("{APP}/settings/app-api"),
                headers("authorization", "Bearer persisted-secret")
            )
            .await
            .1,
        original
    );
    for patch in [
        json!({"api_key": ""}),
        json!({"api_key": null}),
        json!({"api_key": "has spaces"}),
        json!({"api_key": "中文"}),
        json!({"api_key": "line\nbreak"}),
        json!({"auth_method": "unknown"}),
        json!({"extra": true}),
    ] {
        let mut input = json!({"enabled": true, "auth_required": true, "auth_method": "bearer"});
        input
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let (status, _) = send(&fixture.router, "PUT", SETTINGS, HeaderMap::new(), input).await;
        assert!(status.is_client_error(), "{status}");
        assert_eq!(fixture.get(SETTINGS, HeaderMap::new()).await.1, original);
    }
    let (status, _) = send(
        &fixture.router,
        "PUT",
        SETTINGS,
        HeaderMap::new(),
        json!({"enabled":true}),
    )
    .await;
    assert!(status.is_client_error());
    let directory = fixture._directory.path().to_owned();
    fixture.store.pool().close().await;
    let reopened = Store::connect(&format!("sqlite://{}", directory.join("test.db").display()))
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(reopened.app_api_settings().await.unwrap()).unwrap(),
        original
    );
    assert_eq!(
        reopened.app_api_config().await.unwrap().api_key,
        "persisted-secret"
    );
    reopened.pool().close().await;
}

#[tokio::test]
async fn open_mode_and_explicit_key_clearing_are_supported() {
    let fixture = fixture().await;
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key": "old-secret"})).await;
    let cleared = fixture.configure(json!({"enabled": true, "auth_required": false, "auth_method": "bearer", "api_key": ""})).await;
    assert_eq!(cleared["has_api_key"], false);
    assert_eq!(
        fixture
            .get(&format!("{APP}/models"), HeaderMap::new())
            .await
            .0,
        StatusCode::OK
    );
    let (status, _) = send(
        &fixture.router,
        "PUT",
        SETTINGS,
        HeaderMap::new(),
        json!({"enabled": true, "auth_required": true, "auth_method": "bearer"}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(fixture.get(SETTINGS, HeaderMap::new()).await.1, cleared);
}

#[tokio::test]
async fn malformed_persisted_settings_fail_closed_without_echoing_the_secret() {
    let fixture = fixture().await;
    fixture
        .configure(json!({"enabled": true, "auth_required": false, "auth_method": "bearer"}))
        .await;
    for value in [
        "{broken-secret",
        r#"{"enabled":true,"auth_required":true,"auth_method":"bearer","api_key":""}"#,
        r#"{"enabled":true,"api_key":"hidden-secret"}"#,
    ] {
        sqlx::query("UPDATE service_settings SET value_json = ? WHERE setting_key = 'app_api'")
            .bind(value)
            .execute(fixture.store.pool())
            .await
            .unwrap();
        for path in [SETTINGS, "/byok/app/v1/models"] {
            let (status, body) = fixture.get(path, HeaderMap::new()).await;
            assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
            assert!(!body.to_string().contains("secret"));
        }
    }
    assert_eq!(
        fixture
            .get("/__byok-api__/api/models", HeaderMap::new())
            .await
            .0,
        StatusCode::OK
    );
    // A complete, valid replacement can repair corrupt settings via the desktop.
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key":"replacement-secret"})).await;
    assert_eq!(
        fixture
            .get(
                &format!("{APP}/models"),
                headers("authorization", "Bearer replacement-secret")
            )
            .await
            .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn app_api_uses_the_same_crud_and_settings_handlers() {
    let fixture = fixture().await;
    fixture
        .configure(json!({"enabled": true, "auth_required": false, "auth_method": "bearer"}))
        .await;
    let mut model = json!({"display_name":"Local test", "type":"openai", "base_url":"https://example.invalid", "api_key":"fake-model-key", "tooltip_data":"Isolated fixture", "model_id":"test"});
    let (status, created) = send(
        &fixture.router,
        "POST",
        &format!("{APP}/models"),
        HeaderMap::new(),
        json!({"models":[model]}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    assert_eq!(
        fixture
            .get("/__byok-api__/api/models", HeaderMap::new())
            .await
            .1,
        created
    );
    let hash = created[0]["model_hash"].as_str().unwrap();
    model["display_name"] = json!("Updated test");
    let (status, updated) = send(
        &fixture.router,
        "PUT",
        &format!("{APP}/models/{hash}"),
        HeaderMap::new(),
        model,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let hash = updated["model_hash"].as_str().unwrap();
    assert_eq!(
        fixture.store.models().await.unwrap()[0].display_name,
        "Updated test"
    );
    let (status, settings) = send(
        &fixture.router,
        "PATCH",
        &format!("{APP}/settings/compaction"),
        HeaderMap::new(),
        json!({"auto_compaction_timeout_secs":300}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settings["auto_compaction_timeout_secs"], 300);
    let (status, _) = send(
        &fixture.router,
        "DELETE",
        &format!("{APP}/models/{hash}"),
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(fixture.store.models().await.unwrap().is_empty());
    assert_eq!(
        fixture
            .get(&format!("{APP}/llm-calls?limit=1"), HeaderMap::new())
            .await
            .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn app_api_cannot_bypass_native_plugin_install_authorization() {
    let fixture = fixture().await;
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key":"app-secret"})).await;
    let mut credentials = headers("authorization", "Bearer app-secret");
    credentials.insert(header::HOST, "127.0.0.1:3000".parse().unwrap());
    credentials.insert(header::ORIGIN, "http://127.0.0.1:3000".parse().unwrap());
    let path = fixture._directory.path().join("not-a-plugin");
    let (status, _) = send(
        &fixture.router,
        "POST",
        &format!("{APP}/plugins/install"),
        credentials,
        json!({"path":path,"ticket":"forged"}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(!path.exists());
}

#[tokio::test]
async fn concurrent_settings_updates_do_not_restore_a_rotated_key() {
    let fixture = fixture().await;
    fixture.configure(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key":"old-key"})).await;
    let rotate = serde_json::from_value(json!({"enabled": true, "auth_required": true, "auth_method": "bearer", "api_key":"new-key"})).unwrap();
    let toggle = serde_json::from_value(
        json!({"enabled": false, "auth_required": true, "auth_method": "bearer"}),
    )
    .unwrap();
    let (first, second) = tokio::join!(
        fixture.store.set_app_api_settings(rotate),
        fixture.store.set_app_api_settings(toggle)
    );
    first.unwrap();
    second.unwrap();
    assert_eq!(
        fixture.store.app_api_config().await.unwrap().api_key,
        "new-key"
    );
}

#[tokio::test]
async fn cursor_prompt_editor_validates_documents_and_persists_exact_bytes() {
    let fixture = fixture().await;
    let path = "/__byok-api__/api/settings/cursor-prompts";
    let (status, defaults) = send(&fixture.router, "GET", path, HeaderMap::new(), json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        defaults["settings"],
        json!({"enabled":false,"common_prefix":"","modes":{}})
    );
    assert_eq!(defaults["defaults"].as_object().unwrap().len(), 7);
    let saved = json!({"enabled":true,"common_prefix":"\n 前缀 \n","modes":{"agent":"","plan":"\n保留空白\n","compaction":"summary"}});
    let (status, result) = send(
        &fixture.router,
        "PUT",
        path,
        HeaderMap::new(),
        saved.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(result["settings"], saved);
    for invalid in [
        json!({"enabled":true,"common_prefix":"","modes":{"obsolete":"x"}}),
        json!({"enabled":true,"common_prefix":"中".repeat(21_846),"modes":{}}),
        json!({"enabled":false,"common_prefix":"","modes":{"agent":"x".repeat(65_537)}}),
        json!({"enabled":true,"common_prefix":"","modes":{},"runtime":"x"}),
    ] {
        let (status, _) = send(&fixture.router, "PUT", path, HeaderMap::new(), invalid).await;
        assert!(status.is_client_error());
        let (_, after) = send(&fixture.router, "GET", path, HeaderMap::new(), json!({})).await;
        assert_eq!(after["settings"], saved);
    }
    fixture.store.pool().close().await;
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        fixture._directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        serde_json::to_value(reopened.cursor_prompt_settings().await.unwrap()).unwrap(),
        saved
    );
    let mut disabled = reopened.cursor_prompt_settings().await.unwrap();
    disabled.enabled = false;
    reopened
        .set_cursor_prompt_settings(disabled.clone())
        .await
        .unwrap();
    assert_eq!(reopened.cursor_prompt_settings().await.unwrap(), disabled);
    let mut invalid = disabled.clone();
    invalid
        .modes
        .insert(crate::cursor::prompting::Mode::Agent, "x".repeat(65_537));
    assert!(reopened.set_cursor_prompt_settings(invalid).await.is_err());
    assert_eq!(reopened.cursor_prompt_settings().await.unwrap(), disabled);
    sqlx::query("CREATE TRIGGER reject_prompts BEFORE UPDATE ON service_settings WHEN NEW.setting_key = 'cursor_prompts' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END").execute(reopened.pool()).await.unwrap();
    assert!(reopened
        .set_cursor_prompt_settings(Default::default())
        .await
        .is_err());
    assert_eq!(reopened.cursor_prompt_settings().await.unwrap(), disabled);
}
