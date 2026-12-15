//! Real management routes and SQLite; no provider, account or native operation runs.
use std::{path::PathBuf, sync::Arc};

use axum::{
    body::{to_bytes, Body},
    http::{header, HeaderMap, Request, StatusCode},
    Router,
};
use base64::Engine as _;
use serde_json::{json, Value};
use sqlx::Connection;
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
    fixture_with_cursor_state_db(None).await
}

async fn fixture_with_cursor_state_db(cursor_state_db: Option<PathBuf>) -> Fixture {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let plugins = PluginRegistry::for_test(store.clone(), directory.path()).unwrap();
    let mut service = super::ControlService::new(
        store.clone(),
        Arc::new(NoProvider),
        plugins.test_runtime(),
        plugins,
        NetworkClients::new(store.clone()),
    )
    .unwrap();
    if let Some(path) = cursor_state_db {
        service = service.with_cursor_state_db(path);
    }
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

async fn create_cursor_state_db(path: &std::path::Path, request_id: &str, include_state: bool) {
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true);
    let mut connection = sqlx::SqliteConnection::connect_with(&options)
        .await
        .unwrap();
    sqlx::query("CREATE TABLE cursorDiskKV (key TEXT UNIQUE, value BLOB)")
        .execute(&mut connection)
        .await
        .unwrap();
    let headers = vec![
        json!({"bubbleId": "u1", "type": 1, "createdAt": "2026-12-15T08:00:00.000Z"}),
        json!({"bubbleId": "u1/s:0", "type": 2, "createdAt": "2026-12-15T08:00:01.000Z"}),
        json!({"bubbleId": "u1/t:call_a", "type": 2, "createdAt": "2026-12-15T08:00:01.500Z",
               "grouping": {"toolCallId": "call_a"}}),
        json!({"bubbleId": "u2", "type": 1, "createdAt": "2026-12-15T08:00:09.000Z"}),
    ];
    let mut composer = json!({
        "composerId": "conv-1",
        "fullConversationHeadersOnly": headers.clone()
    });
    if include_state {
        let user_hash = "0000000000000000000000000000000000000000000000000000000000000000";
        let assistant_hash = "1111111111111111111111111111111111111111111111111111111111111111";
        let raw = {
            let mut bytes = Vec::new();
            for hash in [0x00_u8, 0x11] {
                bytes.extend([0x0a, 32]);
                bytes.extend([hash; 32]);
            }
            base64::engine::general_purpose::STANDARD.encode(bytes)
        };
        composer["conversationState"] = json!(format!("~{raw}"));
        let user_blob = json!({
            "role": "user",
            "id": "u1",
            "content": [{"type": "text", "text": "question"}]
        });
        let blob = json!({
            "role": "assistant",
            "id": "1",
            "content": [
                {"type": "reasoning", "text": "why"},
                {"type": "tool-call", "toolCallId": "call_a", "toolName": "Shell", "args": {"cmd": "ls"}},
                {"type": "text", "text": "answer"}
            ]
        });
        for (hash, value) in [(user_hash, user_blob), (assistant_hash, blob)] {
            sqlx::query("INSERT INTO cursorDiskKV(key, value) VALUES(?, ?)")
                .bind(format!("agentKv:blob:{hash}"))
                .bind(serde_json::to_vec(&value).unwrap())
                .execute(&mut connection)
                .await
                .unwrap();
        }
    }
    sqlx::query("INSERT INTO cursorDiskKV(key, value) VALUES(?, ?)")
        .bind("composerData:conv-1")
        .bind(serde_json::to_vec(&composer).unwrap())
        .execute(&mut connection)
        .await
        .unwrap();
    let bubbles = [
        (
            "u1",
            json!({
                "type": 1,
                "bubbleId": "u1",
                "requestId": request_id,
                "text": "question",
                "modelInfo": {"modelName": "model-hash"}
            }),
        ),
        (
            "u1/s:0",
            json!({"type": 2, "bubbleId": "u1/s:0", "thinking": {"text": "why"}, "text": "answer"}),
        ),
        (
            "u1/t:call_a",
            json!({
                "type": 2,
                "bubbleId": "u1/t:call_a",
                "capabilityType": 15,
                "toolFormerData": {"toolCallId": "call_a", "name": "run_terminal_command_v2", "params": "{\"cmd\":\"ls\"}"}
            }),
        ),
    ];
    for (id, value) in bubbles {
        sqlx::query("INSERT INTO cursorDiskKV(key, value) VALUES(?, ?)")
            .bind(format!("bubbleId:conv-1:{id}"))
            .bind(serde_json::to_vec(&value).unwrap())
            .execute(&mut connection)
            .await
            .unwrap();
    }
}

async fn insert_provider_call(
    store: &Store,
    call_id: &str,
    run_id: &str,
    provider_call_index: i64,
    created_at_ms: i64,
    cursor_request_id: Option<&str>,
    detailed: bool,
) {
    let mut connection = store.pool().acquire().await.unwrap();
    sqlx::query("PRAGMA foreign_keys = OFF")
        .execute(&mut *connection)
        .await
        .unwrap();
    sqlx::query(
        "INSERT OR IGNORE INTO runs
         (run_id, cursor_request_id, conversation_id, base_checkpoint_id, head_checkpoint_id,
          run_kind, status, created_at_ms, updated_at_ms)
         VALUES (?, ?, 'conv-1', 0, 0, 'root', 'completed', ?, ?)",
    )
    .bind(run_id)
    .bind(cursor_request_id)
    .bind(created_at_ms)
    .bind(created_at_ms)
    .execute(&mut *connection)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO llm_calls
         (call_id, run_id, conversation_id, provider_call_index, model_hash, provider_type,
          provider_url, request_type, request_url, model_id, display_name, status,
          created_at_ms, request_started_at_ms, message_count, tool_count, detailed)
         VALUES (?, ?, 'conv-1', ?, 'model-hash', 'openai', 'https://one.example/v1',
                 'openai', 'https://one.example/v1', 'model-id', 'Model', 'completed',
                 ?, ?, 1, 0, ?)",
    )
    .bind(call_id)
    .bind(run_id)
    .bind(provider_call_index)
    .bind(created_at_ms)
    .bind(created_at_ms)
    .bind(detailed)
    .execute(&mut *connection)
    .await
    .unwrap();
}

#[tokio::test]
async fn cursor_history_fills_only_missing_sides_and_keeps_byok_priority() {
    let directory = tempfile::tempdir().unwrap();
    let cursor_path = directory.path().join("state.vscdb");
    create_cursor_state_db(&cursor_path, "req-1", false).await;
    let fixture = fixture_with_cursor_state_db(Some(cursor_path)).await;
    let created_at_ms = chrono::DateTime::parse_from_rfc3339("2026-12-15T08:00:00.500Z")
        .unwrap()
        .timestamp_millis();

    insert_provider_call(
        &fixture.store,
        "fallback-call",
        "run-1",
        0,
        created_at_ms,
        Some("req-1"),
        false,
    )
    .await;
    let path = "/__byok-api__/api/llm-calls/fallback-call/cursor-history";
    let (status, body) = send(&fixture.router, "GET", path, HeaderMap::new(), json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "matched");
    assert_eq!(body["match_kind"], "request_id");
    assert_eq!(body["request"]["reconstructed_from"], "user_bubble");
    assert_eq!(body["request"]["messages"][0]["content"], "question");
    assert_eq!(body["response"]["reconstructed_from"], "assistant_bubbles");
    assert_eq!(
        body["response"]["parts"],
        json!([
            {"type": "thinking", "text": "why"},
            {"type": "text", "text": "answer"},
            {"type": "tool_call", "id": "call_a", "name": "run_terminal_command_v2", "arguments": {"cmd": "ls"}}
        ])
    );

    // A call with full BYOK detail must keep its own request and chunks.
    insert_provider_call(
        &fixture.store,
        "detailed-call",
        "run-2",
        0,
        created_at_ms,
        Some("req-1"),
        true,
    )
    .await;
    sqlx::query(
        "INSERT INTO llm_call_requests(call_id, headers_json, body_json, byte_count)
         VALUES('detailed-call', '{\"x\":\"1\"}', '{\"model\":\"byok\"}', 10)",
    )
    .execute(fixture.store.pool())
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO llm_call_response_chunks(call_id, seq, received_offset_ms, data, byte_count)
         VALUES('detailed-call', 1, 5, '{\"delta\":\"x\"}', 7)",
    )
    .execute(fixture.store.pool())
    .await
    .unwrap();
    let (status, body) = send(
        &fixture.router,
        "GET",
        "/__byok-api__/api/llm-calls/detailed-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "byok_available");
    assert!(body["request"].is_null());
    assert!(body["response"].is_null());
    let (status, detail) = send(
        &fixture.router,
        "GET",
        "/__byok-api__/api/llm-calls/detailed-call",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["request"]["body"]["model"], "byok");
    assert_eq!(detail["response_chunks"][0]["data"], "{\"delta\":\"x\"}");

    // Only the missing side is returned when BYOK already saved the request.
    insert_provider_call(
        &fixture.store,
        "partial-call",
        "run-3",
        0,
        created_at_ms,
        Some("req-1"),
        true,
    )
    .await;
    sqlx::query(
        "INSERT INTO llm_call_requests(call_id, headers_json, body_json, byte_count)
         VALUES('partial-call', '{\"x\":\"1\"}', '{\"model\":\"byok\"}', 10)",
    )
    .execute(fixture.store.pool())
    .await
    .unwrap();
    let (_, body) = send(
        &fixture.router,
        "GET",
        "/__byok-api__/api/llm-calls/partial-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(body["status"], "matched");
    assert!(body["request"].is_null());
    assert_eq!(body["response"]["parts"][1]["text"], "answer");

    let (status, _) = send(
        &fixture.router,
        "GET",
        "/__byok-api__/api/llm-calls/not-a-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn cursor_history_reports_missing_history_and_missing_database() {
    let directory = tempfile::tempdir().unwrap();
    let cursor_path = directory.path().join("state.vscdb");
    create_cursor_state_db(&cursor_path, "req-1", true).await;
    let fixture = fixture_with_cursor_state_db(Some(cursor_path)).await;
    let created_at_ms = chrono::DateTime::parse_from_rfc3339("2026-12-15T08:00:00.500Z")
        .unwrap()
        .timestamp_millis();

    insert_provider_call(
        &fixture.store,
        "matched-call",
        "run-4",
        0,
        created_at_ms,
        Some("req-1"),
        false,
    )
    .await;
    let (_, body) = send(
        &fixture.router,
        "GET",
        "/__byok-api__/api/llm-calls/matched-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(body["status"], "matched");
    assert_eq!(body["request"]["reconstructed_from"], "conversation_state");
    assert_eq!(body["request"]["messages"][0]["content"], "question");
    assert_eq!(body["response"]["reconstructed_from"], "conversation_state");
    assert_eq!(body["response"]["parts"][0]["text"], "why");
    assert_eq!(body["response"]["parts"][1]["type"], "tool_call");
    assert_eq!(body["response"]["parts"][2]["text"], "answer");

    insert_provider_call(
        &fixture.store,
        "unknown-request-call",
        "run-5",
        0,
        created_at_ms,
        Some("req-other"),
        false,
    )
    .await;
    let (_, body) = send(
        &fixture.router,
        "GET",
        "/__byok-api__/api/llm-calls/unknown-request-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(body["status"], "not_found");
    assert_eq!(body["reason"], "request_id_not_found");

    let missing_fixture =
        fixture_with_cursor_state_db(Some(directory.path().join("missing.vscdb"))).await;
    insert_provider_call(
        &missing_fixture.store,
        "missing-db-call",
        "run-6",
        0,
        created_at_ms,
        Some("req-1"),
        false,
    )
    .await;
    let (_, body) = send(
        &missing_fixture.router,
        "GET",
        "/__byok-api__/api/llm-calls/missing-db-call/cursor-history",
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(body["status"], "unavailable");
    assert_eq!(body["reason"], "database_missing");
}
