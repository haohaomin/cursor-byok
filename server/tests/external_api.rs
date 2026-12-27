#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;

#[path = "external_api/channels.rs"]
mod channels;
#[path = "external_api/responses_input.rs"]
mod responses_input;
#[path = "external_api/responses_output.rs"]
mod responses_output;
#[path = "external_api/shutdown.rs"]
mod shutdown;
#[path = "external_api/token_pricing.rs"]
mod token_pricing;
#[path = "external_api/tool_result_images.rs"]
mod tool_result_images;
#[path = "external_api/websocket.rs"]
mod websocket;

use std::{collections::HashSet, sync::Arc, time::Duration};

use axum::{
    body::{to_bytes, Body},
    http::{header, HeaderMap, Request, StatusCode},
    response::IntoResponse,
    routing::post,
    Json, Router,
};
use cursor_server::{
    api::byok,
    control,
    model::{
        ModelConfigInput, ModelType, ProjectedContent, ProviderReplayState, Usage,
        OPENAI_CHAT_ENDPOINT, OPENAI_RESPONSES_ENDPOINT,
    },
    network::NetworkClients,
    plugin::{PluginRegistry, PluginRuntime},
    provider::{FinishReason, ModelEvent, ProviderRouter},
    store::{ExternalApiSettings, TokenPricingSettings},
};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

fn model_input() -> ModelConfigInput {
    ModelConfigInput {
        sort_order: 0,
        display_name: "Example".into(),
        group_name: Some("work".into()),
        model_type: ModelType::OpenAi,
        base_url: "https://example.com/v1".into(),
        use_full_url: false,
        api_key: "upstream".into(),
        tooltip_data: "test".into(),
        model_id: "qwen/model".into(),
        reasoning_effort: None,
        openai_endpoint: OPENAI_CHAT_ENDPOINT.into(),
        openai_extra_params_enabled: false,
        openai_extra_params: json!({}),
        custom_headers_enabled: false,
        strip_images: false,
        custom_headers: json!({}),
        anthropic_extra_params_enabled: false,
        anthropic_extra_params: json!({}),
        context_window_tokens: None,
        max_completion_tokens: None,
        anthropic_max_tokens: None,
        anthropic_thinking_effort: None,
        thinking_budget_tokens: None,
        system_prompt: Default::default(),
    }
}

async fn setup() -> (
    axum::Router,
    fake_provider::FakeProvider,
    cursor_server::store::Store,
    tempfile::TempDir,
) {
    let (directory, store) = fixtures::temp_store().await;
    store.create_model(&model_input()).await.unwrap();
    let runtime = PluginRuntime::managed().unwrap();
    let plugins = PluginRegistry::managed(
        store.clone(),
        NetworkClients::new(store.clone()),
        runtime.clone(),
        "0.1.0".into(),
    )
    .unwrap();
    let provider = fake_provider::FakeProvider::default();
    let shared_provider = Arc::new(provider.clone());
    let control = control::ControlService::new(
        store.clone(),
        shared_provider.clone(),
        runtime,
        plugins.clone(),
        NetworkClients::new(store.clone()),
    )
    .unwrap();
    let router = byok::router(
        store.clone(),
        plugins,
        shared_provider,
        None,
        CancellationToken::new(),
    )
    .merge(control::api_router(control));
    (router, provider, store, directory)
}

#[tokio::test]
async fn model_discovery_does_not_redirect_custom_credentials() {
    use cursor_server::store::{ProxyMode, ProxySettingsInput};
    use std::sync::atomic::{AtomicUsize, Ordering};

    let (router, _, store, _directory) = setup().await;
    store
        .set_proxy_settings(ProxySettingsInput {
            mode: ProxyMode::Custom,
            address: "http://127.0.0.1:9".into(),
            auth_enabled: false,
            username: String::new(),
            password: None,
        })
        .await
        .unwrap();
    let destination_count = Arc::new(AtomicUsize::new(0));
    let received = destination_count.clone();
    let destination = Router::new().fallback(move || {
        received.fetch_add(1, Ordering::SeqCst);
        async { Json(json!({"data":[{"id":"redirected-model"}]})) }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let target = format!("http://{}/models", listener.local_addr().unwrap());
    let destination =
        tokio::spawn(async move { axum::serve(listener, destination).await.unwrap() });
    let redirect = Router::new().fallback(move || {
        let target = target.clone();
        async move { (StatusCode::FOUND, [("location", target)]) }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base_url = format!("http://{}/v1", listener.local_addr().unwrap());
    let source = tokio::spawn(async move { axum::serve(listener, redirect).await.unwrap() });
    let (status, body) = send(router, "POST", "/__byok-api__/api/models/discover", None, json!({
        "type":"openai", "base_url":base_url, "api_key":"synthetic-key",
        "custom_headers_enabled":true, "custom_headers":{"x-provider-key":"synthetic-custom-key"}
    })).await;
    source.abort();
    destination.abort();
    assert_eq!(
        destination_count.load(Ordering::SeqCst),
        0,
        "model discovery followed a redirect"
    );
    assert!(!status.is_success(), "{body}");
    assert!(body.contains("redirect"), "{body}");
    assert!(!body.contains("synthetic"), "{body}");
}

#[tokio::test]
async fn compaction_reserve_api_updates_preserves_and_resets_the_fixed_value() {
    let (router, _, store, _directory) = setup().await;
    let path = "/__byok-api__/api/settings/compaction";
    let (status, body) = send(
        router.clone(),
        "PATCH",
        path,
        None,
        json!({"auto_compaction_reserve_tokens":150_000}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()["auto_compaction_reserve_tokens"],
        150_000
    );
    let (status, body) = send(
        router.clone(),
        "PATCH",
        path,
        None,
        json!({"auto_compaction_timeout_secs":600}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()["auto_compaction_reserve_tokens"],
        150_000
    );
    assert_eq!(
        serde_json::to_value(store.compaction_settings().await.unwrap()).unwrap()
            ["auto_compaction_reserve_tokens"],
        150_000
    );
    let (status, body) = send(
        router.clone(),
        "PATCH",
        path,
        None,
        json!({"auto_compaction_reserve_tokens":null}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let value: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["auto_compaction_reserve_tokens"], Value::Null);
    assert_eq!(value["auto_compaction_timeout_secs"], 600);
}

#[tokio::test]
async fn compaction_reserve_api_rejects_invalid_values_without_partial_updates() {
    let (router, _, store, _directory) = setup().await;
    let path = "/__byok-api__/api/settings/compaction";
    let before = store.compaction_settings().await.unwrap();
    for (invalid, expected) in [
        (json!(0), StatusCode::BAD_REQUEST),
        (json!(1_000_001), StatusCode::BAD_REQUEST),
        (json!(-1), StatusCode::UNPROCESSABLE_ENTITY),
        (json!(1.5), StatusCode::UNPROCESSABLE_ENTITY),
        (json!("150000"), StatusCode::UNPROCESSABLE_ENTITY),
        (json!(true), StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        let (status, body) = send(router.clone(), "PATCH", path, None,
            json!({"auto_compaction_reserve_tokens":invalid,"auto_compaction_timeout_secs":600,"auto_compaction_output_tokens":8192})
        ).await;
        assert_eq!(status, expected, "{invalid}: {body}");
        assert_eq!(store.compaction_settings().await.unwrap(), before);
    }
}

#[tokio::test]
async fn compaction_prompt_selection_is_validated_before_any_settings_are_saved() {
    let (app, _, store, _directory) = setup().await;
    let path = "/__byok-api__/api/settings/compaction";
    let (status, body) = send(
        app.clone(),
        "PATCH",
        path,
        None,
        json!({
            "auto_compaction_prompt_file": "项目记录.md",
            "auto_compaction_timeout_secs": 420
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()["auto_compaction_prompt_file"],
        "项目记录.md"
    );
    let saved = store.compaction_settings().await.unwrap();
    for invalid in [
        json!(null),
        json!(true),
        json!("sub/file.md"),
        json!("..\\file.md"),
        json!("."),
        json!(".private"),
        json!("file.md:secret"),
        json!("NuL.md"),
        json!("COM1.txt"),
        json!("AUX .md"),
        json!("lpt².md"),
        json!(" name.md"),
        json!("bad\nname.md"),
        json!("/absolute.md"),
    ] {
        let (status, _) = send(
            app.clone(),
            "PATCH",
            path,
            None,
            json!({
                "auto_compaction_prompt_file": invalid, "auto_compaction_timeout_secs": 900
            }),
        )
        .await;
        assert!(status.is_client_error(), "{invalid}");
        assert_eq!(store.compaction_settings().await.unwrap(), saved);
    }
    for (changes, expected) in [
        (
            json!({"auto_compaction_output_tokens": 8192}),
            "项目记录.md",
        ),
        (json!({"auto_compaction_prompt_file": ""}), ""),
    ] {
        let (status, body) = send(app.clone(), "PATCH", path, None, changes).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let value = serde_json::from_str::<Value>(&body).unwrap();
        assert_eq!(value["auto_compaction_prompt_file"], expected);
        assert_eq!(value["auto_compaction_output_tokens"], 8192);
        assert_eq!(value["auto_compaction_timeout_secs"], 420);
    }
}

#[tokio::test]
async fn compaction_settings_round_trip_and_reject_invalid_types() {
    let (router, _provider, store, _directory) = setup().await;
    let path = "/__byok-api__/api/settings/compaction";
    let (status, body) = send(router.clone(), "GET", path, None, json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap(),
        json!({"auto_compaction_timeout_secs":180,"auto_compaction_output_tokens":16384,"auto_compaction_reserve_tokens":null,"auto_compaction_prompt_file":""})
    );
    for (requested, expected) in [(600, 600), (0, 30), (7200, 3600)] {
        let (status, body) = send(
            router.clone(),
            "PATCH",
            path,
            None,
            json!({"auto_compaction_timeout_secs":requested}),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            serde_json::from_str::<Value>(&body).unwrap(),
            json!({"auto_compaction_timeout_secs":expected,"auto_compaction_output_tokens":16384,"auto_compaction_reserve_tokens":null,"auto_compaction_prompt_file":""})
        );
        assert_eq!(
            store
                .compaction_settings()
                .await
                .unwrap()
                .auto_compaction_timeout_secs,
            expected
        );
        let (status, body) = send(router.clone(), "GET", path, None, json!({})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            serde_json::from_str::<Value>(&body).unwrap(),
            json!({"auto_compaction_timeout_secs":expected,"auto_compaction_output_tokens":16384,"auto_compaction_reserve_tokens":null,"auto_compaction_prompt_file":""})
        );
    }
    for invalid in [json!(-1), json!(30.5), json!("600"), Value::Null] {
        let (status, _) = send(
            router.clone(),
            "PATCH",
            path,
            None,
            json!({"auto_compaction_timeout_secs":invalid}),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            store
                .compaction_settings()
                .await
                .unwrap()
                .auto_compaction_timeout_secs,
            3600
        );
    }
}

#[tokio::test]
async fn compaction_patch_updates_only_named_fields_and_rejects_invalid_output() {
    let (router, _, _, _directory) = setup().await;
    let path = "/__byok-api__/api/settings/compaction";
    let (status, _) = send(
        router.clone(),
        "PATCH",
        path,
        None,
        json!({"auto_compaction_timeout_secs":600}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    for (requested, expected) in [(1, 1024), (999_999, 65_536), (24_000, 24_000)] {
        let (status, body) = send(
            router.clone(),
            "PATCH",
            path,
            None,
            json!({"auto_compaction_output_tokens":requested}),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            serde_json::from_str::<Value>(&body).unwrap(),
            json!({"auto_compaction_timeout_secs":600,"auto_compaction_output_tokens":expected,"auto_compaction_reserve_tokens":null,"auto_compaction_prompt_file":""})
        );
    }
    for invalid in [json!(-1), json!(1.5), json!("8192"), Value::Null] {
        let (status, _) = send(
            router.clone(),
            "PATCH",
            path,
            None,
            json!({"auto_compaction_timeout_secs":900,"auto_compaction_output_tokens":invalid}),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    }
    let (status, _) = send(router.clone(), "PATCH", path, None, json!({"unknown":8192})).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = send(
        router.clone(),
        "PUT",
        path,
        None,
        json!({"auto_compaction_timeout_secs":900}),
    )
    .await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
    let (status, body) = send(router, "GET", path, None, json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap(),
        json!({"auto_compaction_timeout_secs":600,"auto_compaction_output_tokens":24_000,"auto_compaction_reserve_tokens":null,"auto_compaction_prompt_file":""})
    );
}

#[tokio::test]
async fn management_settings_enable_the_external_route_without_restart() {
    let (router, _provider, _store, _directory) = setup().await;
    let (status, body) = send(
        router.clone(),
        "GET",
        "/__byok-api__/api/settings/external-api",
        None,
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()["enabled"],
        false
    );
    let (status, _) = send(
        router.clone(),
        "PUT",
        "/__byok-api__/api/settings/external-api",
        None,
        json!({"enabled":true,"api_key":"changed-key"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        send(
            router,
            "GET",
            "/byok/v1/models",
            Some("changed-key"),
            json!({})
        )
        .await
        .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn model_backup_import_skips_existing_models_and_is_idempotent() {
    let (router, _provider, store, _directory) = setup().await;
    let mut new_model = model_input();
    new_model.display_name = "Imported".into();
    new_model.model_id = "imported-model".into();
    new_model.system_prompt = cursor_server::model::SystemPromptConfig {
        enabled: true,
        text: "Backup prompt".into(),
        position: cursor_server::model::SystemPromptPosition::Before,
    };
    let payload = json!({
        "format": "cursor-byok-models",
        "version": 2, "channels": [], "selection": {"mode":"all"},
        "models": [model_input(), new_model]
    });

    let (status, body) = send(
        router.clone(),
        "POST",
        "/__byok-api__/api/models/backup/import",
        None,
        payload.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap(),
        json!({"imported": 1, "skipped": 1, "total": 2})
    );
    let models = store.models().await.unwrap();
    assert_eq!(models.len(), 2);
    let imported = models
        .iter()
        .find(|model| model.display_name == "Imported")
        .unwrap();
    assert_eq!(imported.system_prompt.text, "Backup prompt");
    assert!(imported.system_prompt.enabled);
    assert_eq!(
        imported.system_prompt.position,
        cursor_server::model::SystemPromptPosition::Before
    );

    let (status, body) = send(
        router,
        "POST",
        "/__byok-api__/api/models/backup/import",
        None,
        payload,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap(),
        json!({"imported": 0, "skipped": 2, "total": 2})
    );
}

#[tokio::test]
async fn model_backup_import_rejects_unknown_format_and_empty_backups() {
    let (router, _provider, _store, _directory) = setup().await;
    let (status, body) = send(
        router.clone(),
        "POST",
        "/__byok-api__/api/models/backup/import",
        None,
        json!({"format": "other", "version": 2, "channels": [], "selection": {"mode":"all"}, "models": [model_input()]}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body.contains("unsupported model backup format"));

    let (status, body) = send(
        router,
        "POST",
        "/__byok-api__/api/models/backup/import",
        None,
        json!({"format": "cursor-byok-models", "version": 2, "channels": [], "selection": {"mode":"all"}, "models": []}),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body.contains("model backup contains no models"));
}

#[tokio::test]
async fn model_backup_import_appends_models_in_backup_order() {
    let (router, _provider, store, _directory) = setup().await;
    let mut first = model_input();
    first.display_name = "First imported".into();
    first.model_id = "imported-first".into();
    first.sort_order = 99;
    let mut second = first.clone();
    second.display_name = "Second imported".into();
    second.model_id = "imported-second".into();
    second.sort_order = 1;

    let (status, _) = send(
        router,
        "POST",
        "/__byok-api__/api/models/backup/import",
        None,
        json!({"format": "cursor-byok-models", "version": 2, "channels": [], "selection": {"mode":"all"}, "models": [first, second]}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let model_ids = store
        .models()
        .await
        .unwrap()
        .into_iter()
        .map(|model| model.model_id)
        .collect::<Vec<_>>();
    assert_eq!(
        model_ids,
        ["qwen/model", "imported-first", "imported-second"]
    );
}

#[tokio::test]
async fn model_backup_import_accepts_payloads_larger_than_the_default_json_limit() {
    let (router, _provider, store, _directory) = setup().await;
    let mut imported = model_input();
    imported.display_name = "Large backup".into();
    imported.model_id = "large-backup".into();
    let payload = json!({
        "format": "cursor-byok-models",
        "version": 2, "channels": [], "selection": {"mode":"all"},
        "models": [imported],
        "padding": "x".repeat(2 * 1024 * 1024),
    });

    let (status, body) = send(
        router,
        "POST",
        "/__byok-api__/api/models/backup/import",
        None,
        payload,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap(),
        json!({"imported": 1, "skipped": 0, "total": 1})
    );
    assert_eq!(store.models().await.unwrap().len(), 2);
}

#[tokio::test]
async fn duplicate_model_configuration_rejects_the_whole_batch_and_reports_the_model() {
    let (router, _provider, store, _directory) = setup().await;
    let existing = model_input();
    let mut other = existing.clone();
    other.base_url = "https://other.example.test/v1".into();
    for models in [
        vec![other.clone(), existing.clone()],
        vec![other.clone(), other.clone()],
    ] {
        let (status, body) = send(
            router.clone(),
            "POST",
            "/__byok-api__/api/models",
            None,
            json!({"models":models}),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        let error: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(error["code"], "invalid_argument");
        assert!(body.contains("qwen/model"), "{body}");
        assert!(!body.contains("model_configs") && !body.contains("upstream"));
        assert_eq!(store.models().await.unwrap().len(), 1);
    }
    let second = store.create_model(&other).await.unwrap();
    let (status, body) = send(
        router,
        "PUT",
        &format!("/__byok-api__/api/models/{}", second.model_hash),
        None,
        json!(existing),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert!(body.contains("qwen/model") && !body.contains("model_configs"));
    assert_eq!(
        store
            .model(&second.model_hash)
            .await
            .unwrap()
            .unwrap()
            .base_url,
        other.base_url
    );
    assert_eq!(store.models().await.unwrap().len(), 2);
}

#[tokio::test]
async fn model_create_accepts_a_batch_of_discovered_models() {
    let (router, _provider, store, _directory) = setup().await;
    let mut first = model_input();
    first.display_name = "Batch one".into();
    first.model_id = "batch/one".into();
    let mut second = first.clone();
    second.display_name = "Batch two".into();
    second.model_id = "batch/two".into();

    let (status, body) = send(
        router.clone(),
        "POST",
        "/__byok-api__/api/models",
        None,
        json!({
            "models": [serde_json::to_value(first).unwrap(), serde_json::to_value(second).unwrap()]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let created = serde_json::from_str::<Vec<Value>>(&body).unwrap();
    assert_eq!(created.len(), 2);
    assert_eq!(
        created
            .iter()
            .map(|model| model["model_id"].as_str().unwrap())
            .collect::<HashSet<_>>(),
        HashSet::from(["batch/one", "batch/two"])
    );

    let saved = store.models().await.unwrap();
    assert_eq!(saved.len(), 3);
}

#[tokio::test]
async fn model_pricing_settings_round_trip_through_control_api() {
    let (router, _provider, _store, _directory) = setup().await;
    let (status, body) = send(
        router.clone(),
        "GET",
        "/__byok-api__/api/settings/model-pricing",
        None,
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap(), json!([]));

    let payload = json!([
        {
            "model_hash": "z-model",
            "input_per_million": 3.0,
            "output_per_million": 15.0,
            "cache_read_per_million": 0.3,
            "cache_write_per_million": 3.75
        },
        {
            "model_hash": "a-model",
            "input_per_million": 5.0,
            "output_per_million": 25.0,
            "cache_read_per_million": 0.5,
            "cache_write_per_million": 6.25
        }
    ]);
    let (status, body) = send(
        router.clone(),
        "PUT",
        "/__byok-api__/api/settings/model-pricing",
        None,
        payload,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let saved =
        serde_json::from_str::<Vec<cursor_server::store::ModelTokenPricing>>(&body).unwrap();
    assert_eq!(saved[0].model_hash, "a-model");
    assert_eq!(saved[1].model_hash, "z-model");
    assert_eq!(
        saved[1].pricing,
        TokenPricingSettings {
            input_per_million: 3.0,
            output_per_million: 15.0,
            cache_read_per_million: 0.3,
            cache_write_per_million: 3.75,
        }
    );

    let (status, body) = send(
        router.clone(),
        "PUT",
        "/__byok-api__/api/settings/model-pricing",
        None,
        json!([
            {"model_hash":"same","input_per_million":1,"output_per_million":1,"cache_read_per_million":1,"cache_write_per_million":1},
            {"model_hash":"same","input_per_million":1,"output_per_million":1,"cache_read_per_million":1,"cache_write_per_million":1}
        ]),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body.contains("duplicate model pricing"));

    let (status, body) = send(
        router,
        "GET",
        "/__byok-api__/api/settings/model-pricing",
        None,
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()[0]["model_hash"],
        "a-model"
    );
}

async fn send(
    router: axum::Router,
    method: &str,
    path: &str,
    key: Option<&str>,
    body: Value,
) -> (StatusCode, String) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(key) = key {
        request = request.header(header::AUTHORIZATION, format!("Bearer {key}"));
    }
    let response = router
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    (status, String::from_utf8(bytes.to_vec()).unwrap())
}

#[tokio::test]
async fn disabled_and_unauthorized_requests_cannot_list_models() {
    let (router, _provider, store, _directory) = setup().await;
    assert_eq!(
        send(
            router.clone(),
            "GET",
            "/byok/v1/models",
            Some("secret"),
            json!({})
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    assert_eq!(
        send(router.clone(), "GET", "/byok/v1/models", None, json!({}))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(
            router.clone(),
            "GET",
            "/byok/v1/models",
            Some("wrong"),
            json!({})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    let (status, body) = send(router, "GET", "/byok/v1/models", Some("secret"), json!({})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()["data"][0]["id"],
        "work/qwen/model"
    );
}

#[tokio::test]
async fn duplicate_public_model_ids_use_the_first_configured_model() {
    let (router, provider, store, _directory) = setup().await;
    let first = store.models().await.unwrap().remove(0);
    let mut duplicate = model_input();
    duplicate.sort_order = 1;
    duplicate.display_name = "Backup".into();
    duplicate.base_url = "https://backup.example.com/v1".into();
    store.create_model(&duplicate).await.unwrap();
    let mut distinct = model_input();
    distinct.sort_order = 2;
    distinct.model_id = "qwen/other".into();
    store.create_model(&distinct).await.unwrap();
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();

    let (status, body) = send(
        router.clone(),
        "GET",
        "/byok/v1/models",
        Some("secret"),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let models = serde_json::from_str::<Value>(&body).unwrap();
    let ids = models["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|model| model["id"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(ids, ["work/qwen/model", "work/qwen/other"]);

    provider.push(vec![
        ModelEvent::TextDelta("ok".into()),
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let (status, body) = send(
        router,
        "POST",
        "/byok/v1/chat/completions",
        Some("secret"),
        json!({"model":"work/qwen/model","messages":[{"role":"user","content":"hello"}]}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(provider.requests()[0].model.model_id, first.model_hash);
}

#[tokio::test]
async fn converted_chat_retains_legacy_token_limit_when_new_limit_is_null() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "synthetic-test-key".into(),
        })
        .await
        .unwrap();
    for (settings, expected) in [
        (
            json!({"max_completion_tokens":null,"max_tokens":64}),
            Some(64),
        ),
        (json!({"max_tokens":64}), Some(64)),
        (
            json!({"max_completion_tokens":32,"max_tokens":64}),
            Some(32),
        ),
        (json!({"max_completion_tokens":32}), Some(32)),
        (json!({"max_completion_tokens":null}), None),
        (json!({}), None),
    ] {
        for stream in [false, true] {
            let mut request = json!({
                "model":"work/qwen/model",
                "stream":stream,
                "messages":[{"role":"user","content":"Explain drizzle."}]
            });
            request
                .as_object_mut()
                .unwrap()
                .extend(settings.as_object().unwrap().clone());
            provider.push(vec![
                ModelEvent::TextDelta("Light rain.".into()),
                ModelEvent::Done(FinishReason::Stop),
            ]);
            let (status, body) = send(
                router.clone(),
                "POST",
                "/byok/v1/chat/completions",
                Some("synthetic-test-key"),
                request,
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{body}");
            assert_eq!(
                provider.requests().last().unwrap().model.max_output_tokens,
                expected,
                "{settings}, stream={stream}",
            );
        }
    }
}

#[tokio::test]
async fn all_three_protocols_use_the_public_model_id() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    for (path, body) in [
        (
            "/byok/v1/chat/completions",
            json!({"model":"work/qwen/model","messages":[{"role":"user","content":"hello"}]}),
        ),
        (
            "/byok/v1/responses",
            json!({"model":"work/qwen/model","input":"hello"}),
        ),
        (
            "/byok/v1/messages",
            json!({"model":"work/qwen/model","max_tokens":100,"messages":[{"role":"user","content":"hello"}]}),
        ),
    ] {
        provider.push(vec![
            ModelEvent::TextStart,
            ModelEvent::TextDelta("world".into()),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let (status, response) = send(router.clone(), "POST", path, Some("secret"), body).await;
        assert_eq!(status, StatusCode::OK, "{path}: {response}");
        assert!(response.contains("world"), "{path}: {response}");
    }
    assert_eq!(provider.requests().len(), 3);
    assert!(provider
        .requests()
        .iter()
        .all(|request| request.model.model_id != "work/qwen/model"));
}

#[tokio::test]
async fn streaming_chat_returns_incremental_sse_and_tool_calls() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    provider.push(vec![
        ModelEvent::TextStart,
        ModelEvent::TextDelta("hello".into()),
        ModelEvent::TextEnd,
        ModelEvent::ToolCallStart {
            index: 0,
            call_id: "call_1".into(),
            name: "lookup".into(),
        },
        ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: "{\"q\":1}".into(),
        },
        ModelEvent::ToolCallEnd { index: 0 },
        ModelEvent::Done(FinishReason::ToolUse),
    ]);
    let (status, body) = send(router, "POST", "/byok/v1/chat/completions", Some("secret"),
        json!({"model":"work/qwen/model","stream":true,"messages":[{"role":"user","content":"hello"}]})).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.contains("chat.completion.chunk"));
    assert!(body.contains("lookup"));
    assert!(body.contains("tool_calls"));
    assert!(body.contains("[DONE]"));
}

// Only the converted Chat stream uses this option. Existing callers without it
// still get the usage trailer, and complete responses still carry usage.
#[tokio::test]
async fn chat_stream_honors_explicit_usage_opt_out() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "synthetic-test-key".into(),
        })
        .await
        .unwrap();
    for (setting, stream, expected) in [
        (Some(false), true, false),
        (Some(true), true, true),
        (None, true, true),
        (Some(false), false, true),
    ] {
        provider.push(vec![
            ModelEvent::TextDelta("hello".into()),
            ModelEvent::Usage(Usage {
                input_tokens: Some(5),
                output_tokens: Some(2),
                total_tokens: Some(7),
                ..Usage::default()
            }),
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let mut request = json!({
            "model": "work/qwen/model",
            "stream": stream,
            "messages": [{"role": "user", "content": "hello"}],
        });
        if let Some(include_usage) = setting {
            request["stream_options"] = json!({"include_usage": include_usage});
        }
        let (status, body) = send(
            router.clone(),
            "POST",
            "/byok/v1/chat/completions",
            Some("synthetic-test-key"),
            request,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        if stream {
            let frames: Vec<_> = body
                .lines()
                .filter_map(|line| line.strip_prefix("data: "))
                .collect();
            assert_eq!(frames.last().copied(), Some("[DONE]"));
            let chunks: Vec<Value> = frames[..frames.len() - 1]
                .iter()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect();
            assert_eq!(chunks[1]["choices"][0]["delta"]["content"], "hello");
            assert_eq!(chunks[2]["choices"][0]["finish_reason"], "stop");
            assert_eq!(
                chunks.len(),
                if expected { 4 } else { 3 },
                "{setting:?}: unexpected usage trailer"
            );
            if expected {
                assert_eq!(chunks[3]["choices"], json!([]));
                assert_eq!(chunks[3]["usage"]["total_tokens"], 7);
            }
        } else {
            let reply: Value = serde_json::from_str(&body).unwrap();
            assert_eq!(reply["usage"]["total_tokens"], 7);
        }
    }
}

#[tokio::test]
async fn chat_tool_result_keeps_the_assistant_function_name_and_native_reasoning() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    for (mut assistant, expected) in [
        (json!({}), None),
        (json!({"reasoning_content":null}), None),
        (json!({"reasoning_content":false}), None),
        (
            json!({"reasoning_content":"","reasoning":"ignored"}),
            Some(""),
        ),
        (json!({"reasoning_content":"native"}), Some("native")),
        (json!({"reasoning":""}), Some("")),
    ] {
        provider.push(vec![
            ModelEvent::TextDelta("done".into()),
            ModelEvent::Done(FinishReason::Stop),
        ]);
        assistant["role"] = json!("assistant");
        assistant["thinking"] = json!("display only");
        assistant["tool_calls"] = json!([{"id":"call_1","type":"function",
            "function":{"name":"lookup","arguments":"{\"q\":1}"}}]);
        let body = json!({"model":"work/qwen/model","messages":[
            {"role":"user","content":"find it"}, assistant,
            {"role":"tool","tool_call_id":"call_1","content":"found"}
        ]});
        let (status, reply) = send(
            router.clone(),
            "POST",
            "/byok/v1/chat/completions",
            Some("secret"),
            body,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{reply}");
        let requests = provider.requests();
        let history = &requests.last().unwrap().history;
        let ProjectedContent::ToolResult(result) = &history[2].content else {
            panic!("expected tool result");
        };
        assert_eq!(result.name, "lookup");
        let ProjectedContent::Assistant {
            replay_state,
            calls,
            thinking,
            ..
        } = &history[1].content
        else {
            panic!("expected assistant");
        };
        assert_eq!(calls[0].call_id, result.call_id);
        assert!(thinking.is_empty());
        assert_eq!(
            *replay_state,
            expected.map(|text| ProviderReplayState {
                provider_kind: "openai_chat".into(),
                value: json!({"reasoning_content":text}),
            })
        );
    }
}

#[tokio::test]
async fn converted_messages_keep_tool_rounds_without_native_thinking() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    let thought =
        json!({"type":"thinking","thinking":"private text","signature":"private signature"});
    let redacted = json!({"type":"redacted_thinking","data":"private bytes"});
    for stream in [false, true] {
        let request = json!({
            "model":"work/qwen/model","max_tokens":100,"stream":stream,
            "messages":[
                {"role":"user","content":"inspect"},
                {"role":"assistant","content":[thought,redacted]},
                {"role":"user","content":"continue"},
                {"role":"assistant","content":[thought,{"type":"text","text":"reading"},redacted,
                    {"type":"tool_use","id":"read1","name":"Read","input":{"path":"file"}}]},
                {"role":"user","content":[{"type":"tool_result","tool_use_id":"read1","content":"missing","is_error":true}]}
            ]
        });
        provider.push(vec![
            ModelEvent::TextDelta("done".into()),
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let (status, body) = send(
            router.clone(),
            "POST",
            "/byok/v1/messages",
            Some("secret"),
            request,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let requests = provider.requests();
        let history = &requests.last().unwrap().history;
        assert_eq!(history.len(), 4);
        assert!(!serde_json::to_string(history).unwrap().contains("private"));
        let ProjectedContent::Assistant {
            text,
            thinking,
            replay_state,
            calls,
        } = &history[2].content
        else {
            panic!("expected assistant");
        };
        assert_eq!(text, "reading");
        assert!(thinking.is_empty() && replay_state.is_none());
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].arguments, json!({"path":"file"}));
        let ProjectedContent::ToolResult(result) = &history[3].content else {
            panic!("expected result");
        };
        assert_eq!(result.call_id, calls[0].call_id);
        assert_eq!(result.name, "Read");
        assert!(result.is_error);
    }
    for (role, block) in [
        ("user", thought),
        ("user", redacted),
        ("assistant", json!({"type":"unknown"})),
    ] {
        let request = json!({"model":"work/qwen/model","messages":[
            {"role":"user","content":"inspect"},{"role":role,"content":[block]}
        ]});
        let (status, _) = send(
            router.clone(),
            "POST",
            "/byok/v1/messages",
            Some("secret"),
            request,
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
    assert_eq!(provider.requests().len(), 2);
}

#[tokio::test]
async fn responses_and_messages_stream_with_protocol_end_events() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    for (path, request, terminal) in [
        (
            "/byok/v1/responses",
            json!({"model":"work/qwen/model","input":"hello","stream":true}),
            "response.completed",
        ),
        (
            "/byok/v1/messages",
            json!({"model":"work/qwen/model","max_tokens":100,"messages":[{"role":"user","content":"hello"}],"stream":true}),
            "message_stop",
        ),
    ] {
        provider.push(vec![
            ModelEvent::TextDelta("world".into()),
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let (status, body) = send(router.clone(), "POST", path, Some("secret"), request).await;
        assert_eq!(status, StatusCode::OK);
        assert!(body.contains(terminal), "{path}: {body}");
    }
}

#[tokio::test]
async fn responses_stream_emits_complete_text_and_tool_item_lifecycles() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    provider.push(vec![
        ModelEvent::TextStart,
        ModelEvent::TextDelta("hello".into()),
        ModelEvent::TextEnd,
        ModelEvent::ToolCallStart {
            index: 0,
            call_id: "call_1".into(),
            name: "lookup".into(),
        },
        ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: "{\"q\":1}".into(),
        },
        ModelEvent::ToolCallEnd { index: 0 },
        ModelEvent::Done(FinishReason::ToolUse),
    ]);
    let (status, body) = send(
        router,
        "POST",
        "/byok/v1/responses",
        Some("secret"),
        json!({"model":"work/qwen/model","input":"hello","stream":true}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let events = body
        .lines()
        .filter_map(|line| line.strip_prefix("event: "))
        .collect::<Vec<_>>();
    assert_eq!(
        events,
        [
            "response.created",
            "response.in_progress",
            "response.output_item.added",
            "response.content_part.added",
            "response.output_text.delta",
            "response.output_text.done",
            "response.content_part.done",
            "response.output_item.done",
            "response.output_item.added",
            "response.function_call_arguments.delta",
            "response.function_call_arguments.done",
            "response.output_item.done",
            "response.completed",
        ]
    );
    assert!(body.contains("\"output_index\":1"), "{body}");
}

#[tokio::test]
async fn messages_stream_closes_each_content_block_before_stopping() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    provider.push(vec![
        ModelEvent::TextStart,
        ModelEvent::TextDelta("hello".into()),
        ModelEvent::TextEnd,
        ModelEvent::ToolCallStart {
            index: 0,
            call_id: "call_1".into(),
            name: "lookup".into(),
        },
        ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: "{\"q\":1}".into(),
        },
        ModelEvent::ToolCallEnd { index: 0 },
        ModelEvent::Done(FinishReason::ToolUse),
    ]);
    let (status, body) = send(router, "POST", "/byok/v1/messages", Some("secret"),
        json!({"model":"work/qwen/model","max_tokens":100,"messages":[{"role":"user","content":"hello"}],"stream":true})).await;
    assert_eq!(status, StatusCode::OK);
    let events = body
        .lines()
        .filter_map(|line| line.strip_prefix("event: "))
        .collect::<Vec<_>>();
    assert_eq!(
        events,
        [
            "message_start",
            "content_block_start",
            "content_block_delta",
            "content_block_stop",
            "content_block_start",
            "content_block_delta",
            "content_block_stop",
            "message_delta",
            "message_stop",
        ]
    );
    assert!(body.contains("\"index\":1"), "{body}");
}

#[tokio::test]
async fn all_protocols_preserve_cached_usage_in_streaming_and_complete_responses() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    let usage = Usage {
        input_tokens: Some(1_000),
        context_input_tokens: Some(1_000),
        output_tokens: Some(50),
        total_tokens: Some(1_050),
        cache_read_tokens: Some(800),
        cache_write_tokens: Some(20),
        reasoning_tokens: Some(10),
    };
    for (path, request, usage_pointer, cached_pointer, expected_input) in [
        (
            "/byok/v1/chat/completions",
            json!({"model":"work/qwen/model","messages":[{"role":"user","content":"hello"}]}),
            "/usage",
            "/prompt_tokens_details/cached_tokens",
            1_000,
        ),
        (
            "/byok/v1/responses",
            json!({"model":"work/qwen/model","input":"hello"}),
            "/response/usage",
            "/input_tokens_details/cached_tokens",
            1_000,
        ),
        (
            "/byok/v1/messages",
            json!({"model":"work/qwen/model","max_tokens":100,"messages":[{"role":"user","content":"hello"}]}),
            "/usage",
            "/cache_read_input_tokens",
            180,
        ),
    ] {
        for stream in [false, true] {
            provider.push(vec![
                ModelEvent::TextDelta("world".into()),
                ModelEvent::Usage(usage),
                ModelEvent::Done(FinishReason::Stop),
            ]);
            let mut request = request.clone();
            request["stream"] = json!(stream);
            let (status, body) = send(router.clone(), "POST", path, Some("secret"), request).await;
            assert_eq!(status, StatusCode::OK, "{path}: {body}");
            let response = if stream {
                body.lines()
                    .filter_map(|line| line.strip_prefix("data: "))
                    .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                    .find(|event| match path {
                        "/byok/v1/chat/completions" => event.get("usage").is_some(),
                        "/byok/v1/responses" => event["type"] == "response.completed",
                        _ => event["type"] == "message_delta",
                    })
                    .unwrap_or_else(|| panic!("missing usage event in {path}: {body}"))
            } else {
                serde_json::from_str::<Value>(&body).unwrap()
            };
            let usage = response
                .pointer(if stream { usage_pointer } else { "/usage" })
                .unwrap();
            assert_eq!(
                usage.pointer(cached_pointer),
                Some(&json!(800)),
                "{path} stream={stream}: {body}"
            );
            let input_field = if path == "/byok/v1/chat/completions" {
                "prompt_tokens"
            } else {
                "input_tokens"
            };
            assert_eq!(
                usage[input_field], expected_input,
                "{path} stream={stream}: {body}"
            );
            if path == "/byok/v1/messages" {
                assert_eq!(usage["cache_creation_input_tokens"], 20, "{body}");
            } else {
                let details = format!("{input_field}_details");
                assert_eq!(usage[details]["cache_write_tokens"], 20, "{body}");
            }
            if stream && path == "/byok/v1/chat/completions" {
                let finished = body.find("\"finish_reason\":\"stop\"").unwrap();
                let usage_position = body.find("\"cached_tokens\":800").unwrap();
                let done = body.find("[DONE]").unwrap();
                assert!(finished < usage_position && usage_position < done, "{body}");
            }
        }
    }
}

#[tokio::test]
async fn all_entry_and_upstream_protocol_pairs_preserve_cache_usage_and_isolate_chat_replay() {
    let (_directory, store) = fixtures::temp_store().await;
    store.create_model(&model_input()).await.unwrap();
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    let runtime = PluginRuntime::managed().unwrap();
    let plugins = PluginRegistry::managed(
        store.clone(),
        NetworkClients::new(store.clone()),
        runtime,
        "0.1.0".into(),
    )
    .unwrap();
    let fake = fake_provider::FakeProvider::default();
    let inner = byok::router(
        store.clone(),
        plugins.clone(),
        Arc::new(fake.clone()),
        None,
        CancellationToken::new(),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move { axum::serve(listener, inner).await.unwrap() });

    for (order, group, model_type, endpoint) in [
        (1, "bridge-chat", ModelType::OpenAi, OPENAI_CHAT_ENDPOINT),
        (
            2,
            "bridge-responses",
            ModelType::OpenAi,
            OPENAI_RESPONSES_ENDPOINT,
        ),
        (3, "bridge-messages", ModelType::Anthropic, ""),
    ] {
        let mut model = model_input();
        model.sort_order = order;
        model.display_name = format!("Bridge {group}");
        model.group_name = Some(group.into());
        model.model_type = model_type;
        model.openai_endpoint = endpoint.into();
        model.base_url = format!("http://127.0.0.1:{port}/byok/v1");
        model.model_id = "work/qwen/model".into();
        model.api_key = "secret".into();
        store.create_model(&model).await.unwrap();
    }
    let provider = ProviderRouter::new(
        store.clone(),
        plugins.clone(),
        NetworkClients::new(store.clone()),
        Duration::from_secs(10),
        Duration::from_secs(10),
    );
    let outer = byok::router(
        store.clone(),
        plugins,
        Arc::new(provider),
        Some(byok::NativeForwarder::new(
            store.clone(),
            NetworkClients::new(store.clone()),
            Duration::from_secs(10),
            Duration::from_secs(10),
        )),
        CancellationToken::new(),
    );
    for (path, request) in [
        (
            "/byok/v1/chat/completions",
            json!({"messages":[{"role":"user","content":"hello"}],
                "tools":[{"type":"function","function":{"name":"lookup","description":"Look up a value","parameters":{"type":"object","properties":{"q":{"type":"string"}}}}}]}),
        ),
        (
            "/byok/v1/responses",
            json!({"input":"hello",
            "tools":[{"type":"function","name":"lookup","description":"Look up a value","parameters":{"type":"object","properties":{"q":{"type":"string"}}}}]}),
        ),
        (
            "/byok/v1/messages",
            json!({"max_tokens":100,"messages":[{"role":"user","content":"hello"}],
                "tools":[{"name":"lookup","description":"Look up a value","input_schema":{"type":"object","properties":{"q":{"type":"string"}}}}]}),
        ),
    ] {
        for group in ["bridge-chat", "bridge-responses", "bridge-messages"] {
            for stream in [false, true] {
                let prior_calls: HashSet<_> = store
                    .llm_calls(100)
                    .await
                    .unwrap()
                    .into_iter()
                    .map(|call| call.call_id)
                    .collect();
                fake.push(vec![
                    ModelEvent::TextStart,
                    ModelEvent::TextDelta("world".into()),
                    ModelEvent::TextEnd,
                    ModelEvent::ThinkingDelta("display only".into()),
                    ModelEvent::ProviderReplayState(ProviderReplayState {
                        provider_kind: "openai_responses".into(),
                        value: json!({"reasoning_content":"private", "encrypted_content":"private"}),
                    }),
                    ModelEvent::ProviderReplayState(ProviderReplayState {
                        provider_kind: "openai_chat".into(),
                        value: json!({"reasoning_content":if stream { "" } else { "native reasoning" }, "other":"private"}),
                    }),
                    ModelEvent::ToolCallStart {
                        index: 0,
                        call_id: "call_1".into(),
                        name: "lookup".into(),
                    },
                    ModelEvent::ToolCallArgumentsDelta {
                        index: 0,
                        delta: "{\"q\":\"x\"}".into(),
                    },
                    ModelEvent::ToolCallEnd { index: 0 },
                    ModelEvent::Usage(Usage {
                        input_tokens: Some(1_000),
                        context_input_tokens: Some(1_000),
                        output_tokens: Some(50),
                        total_tokens: Some(1_050),
                        cache_read_tokens: Some(800),
                        cache_write_tokens: Some(20),
                        ..Usage::default()
                    }),
                    ModelEvent::Done(FinishReason::ToolUse),
                ]);
                let mut request = request.clone();
                request["model"] = json!(format!("{group}/work/qwen/model"));
                request["stream"] = json!(stream);
                let (status, body) =
                    send(outer.clone(), "POST", path, Some("secret"), request).await;
                assert_eq!(
                    status,
                    StatusCode::OK,
                    "{path} -> {group} stream={stream}: {body}"
                );
                assert!(
                    body.contains("world"),
                    "{path} -> {group} stream={stream}: {body}"
                );
                assert!(
                    body.contains("lookup") && body.contains("call_1"),
                    "{path} -> {group} stream={stream}: {body}"
                );
                assert!(
                    !body.contains("display only") && !body.contains("private"),
                    "{body}"
                );
                if path.ends_with("/chat/completions") && group == "bridge-chat" {
                    if stream {
                        let chunks: Vec<Value> = body
                            .lines()
                            .filter_map(|line| line.strip_prefix("data: "))
                            .filter(|data| *data != "[DONE]")
                            .map(|data| serde_json::from_str(data).unwrap())
                            .collect();
                        let values: Vec<_> = chunks
                            .iter()
                            .filter_map(|chunk| chunk.pointer("/choices/0/delta/reasoning_content"))
                            .collect();
                        assert_eq!(values, [&json!("")]);
                    } else {
                        let reply: Value = serde_json::from_str(&body).unwrap();
                        assert_eq!(
                            reply["choices"][0]["message"]["reasoning_content"],
                            "native reasoning"
                        );
                    }
                } else {
                    assert!(
                        !body.contains("reasoning_content") && !body.contains("native reasoning"),
                        "{body}"
                    );
                }
                let requests = fake.requests();
                let forwarded = requests.last().unwrap();
                assert_eq!(
                    forwarded.prompt.tools.len(),
                    1,
                    "{path} -> {group} stream={stream}"
                );
                assert_eq!(
                    forwarded.prompt.tools[0].name, "lookup",
                    "{path} -> {group} stream={stream}"
                );
                let calls = store.llm_calls(100).await.unwrap();
                let call = calls
                    .iter()
                    .find(|call| {
                        call.display_name == format!("Bridge {group}")
                            && !prior_calls.contains(&call.call_id)
                    })
                    .unwrap();
                assert_eq!(
                    call.cache_read_tokens,
                    Some(800),
                    "{path} -> {group} stream={stream}"
                );
                assert_eq!(
                    call.cache_write_tokens,
                    Some(20),
                    "{path} -> {group} stream={stream}"
                );
            }
        }
    }
    assert_eq!(fake.requests().len(), 18);
    server.abort();
}

#[tokio::test]
async fn matching_http_protocols_forward_native_requests_and_responses() {
    let (directory, store) = fixtures::temp_store().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    let runtime = PluginRuntime::managed().unwrap();
    let plugins = PluginRegistry::managed(
        store.clone(),
        NetworkClients::new(store.clone()),
        runtime,
        "0.1.0".into(),
    )
    .unwrap();
    let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel::<(HeaderMap, Value)>();
    let upstream = Router::new().route(
        "/{*path}",
        post(move |headers: HeaderMap, Json(body): Json<Value>| {
            let sender = sender.clone();
            async move {
                sender.send((headers, body.clone())).unwrap();
                if body["native_error"] == true {
                    return (
                        StatusCode::TOO_MANY_REQUESTS,
                        Json(json!({"error":"native-rate-limit"})),
                    )
                        .into_response();
                }
                if body["stream"] == true {
                    (
                        [(header::CONTENT_TYPE, "text/event-stream")],
                        "data: {\"native_marker\":\"untouched-stream\"}\n\n",
                    )
                        .into_response()
                } else {
                    Json(json!({"native_marker":"untouched-complete","echo":body})).into_response()
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let mut seen = HashSet::new();
    for (order, group, model_type, endpoint, path, request) in [
        (
            1,
            "chat",
            ModelType::OpenAi,
            OPENAI_CHAT_ENDPOINT,
            "/byok/v1/chat/completions",
            json!({"messages":[{"role":"user","content":"hi"}],"native_extension":{"keep":1}}),
        ),
        (
            2,
            "responses",
            ModelType::OpenAi,
            OPENAI_RESPONSES_ENDPOINT,
            "/byok/v1/responses",
            json!({"input":[{"type":"native_unsupported","value":1}],"native_extension":{"keep":2}}),
        ),
        (
            3,
            "messages",
            ModelType::Anthropic,
            "",
            "/byok/v1/messages",
            json!({"max_tokens":100,"messages":[
                {"role":"user","content":[{"type":"document","source":{"type":"url","url":"https://example.com"}}]},
                {"role":"assistant","content":[{"type":"thinking","thinking":"native","signature":"opaque"},
                    {"type":"redacted_thinking","data":"bytes"},{"type":"text","text":"done"}]},
                {"role":"user","content":"continue"}
            ],"native_extension":{"keep":3}}),
        ),
    ] {
        let mut model = model_input();
        model.sort_order = order;
        model.group_name = Some(group.into());
        model.model_type = model_type;
        model.openai_endpoint = endpoint.into();
        model.base_url = format!("http://127.0.0.1:{port}/byok/v1");
        model.model_id = "native-model".into();
        model.reasoning_effort = Some("low".into());
        store.create_model(&model).await.unwrap();
        for (stream, explicit) in [(false, false), (false, true), (true, false), (true, true)] {
            let mut request = request.clone();
            request["model"] = json!(format!("{group}/native-model"));
            request["stream"] = json!(stream);
            if explicit {
                match group {
                    "chat" => {
                        request["reasoning_effort"] = json!("high");
                        request["service_tier"] = json!("fast");
                    }
                    "responses" => {
                        request["reasoning"] = json!({"effort":"high"});
                        request["service_tier"] = json!("priority");
                    }
                    _ => {
                        request["output_config"] = json!({"effort":"high"});
                        request["speed"] = json!("fast");
                    }
                }
            }
            let (status, body) = send(
                byok::router(
                    store.clone(),
                    plugins.clone(),
                    Arc::new(fake_provider::FakeProvider::default()),
                    Some(byok::NativeForwarder::new(
                        store.clone(),
                        NetworkClients::new(store.clone()),
                        Duration::from_secs(10),
                        Duration::from_secs(10),
                    )),
                    CancellationToken::new(),
                ),
                "POST",
                path,
                Some("secret"),
                request.clone(),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{path} stream={stream}: {body}");
            if stream {
                assert_eq!(body, "data: {\"native_marker\":\"untouched-stream\"}\n\n");
            } else {
                assert_eq!(
                    serde_json::from_str::<Value>(&body).unwrap()["native_marker"],
                    "untouched-complete"
                );
            }
            let (upstream_headers, forwarded) = receiver.recv().await.unwrap();
            request["model"] = json!("native-model");
            assert_eq!(forwarded, request);
            let calls = store.llm_calls(20).await.unwrap();
            let call = calls
                .iter()
                .find(|call| seen.insert(call.call_id.clone()))
                .unwrap();
            assert_eq!(
                call.reasoning_effort.as_deref(),
                explicit.then_some("high"),
                "{path}"
            );
            assert_eq!(call.fast, Some(explicit), "{path}");
            if model_type == ModelType::Anthropic {
                assert_eq!(upstream_headers["x-api-key"], "upstream");
                assert_eq!(upstream_headers["anthropic-version"], "2023-06-01");
                assert!(!upstream_headers.contains_key(header::AUTHORIZATION));
            } else {
                assert_eq!(upstream_headers[header::AUTHORIZATION], "Bearer upstream");
                assert!(!upstream_headers.contains_key("x-api-key"));
            }
        }
    }
    let mut error_request = json!({"model":"chat/native-model","messages":[],"native_error":true});
    let (status, body) = send(
        byok::router(
            store.clone(),
            plugins,
            Arc::new(fake_provider::FakeProvider::default()),
            Some(byok::NativeForwarder::new(
                store.clone(),
                NetworkClients::new(store.clone()),
                Duration::from_secs(10),
                Duration::from_secs(10),
            )),
            CancellationToken::new(),
        ),
        "POST",
        "/byok/v1/chat/completions",
        Some("secret"),
        error_request.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()["error"],
        "native-rate-limit"
    );
    error_request["model"] = json!("native-model");
    assert_eq!(receiver.recv().await.unwrap().1, error_request);
    server.abort();
    drop(directory);
}

#[tokio::test]
async fn update_notice_uses_shared_storage_across_management_ports() {
    let (router, _, _store, _directory) = setup().await;
    for (port, version, expected) in [
        (3100, "1.2.66", true),
        (3101, "1.2.66", false),
        (3101, "1.2.67", true),
        (3100, "1.2.67", false),
    ] {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/__byok-api__/api/settings/update-notice")
                    .header(header::HOST, format!("127.0.0.1:{port}"))
                    .header(header::ORIGIN, format!("http://127.0.0.1:{port}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "version": version }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(serde_json::from_slice::<bool>(&body).unwrap(), expected);
    }
}

#[tokio::test]
async fn theme_survives_management_origin_changes_and_bootstraps_before_react() {
    let (router, _, _store, _directory) = setup().await;
    for (method, port, path, body, expected) in [
        ("GET", 3100, "theme", "", "\"system\""),
        (
            "PUT",
            3100,
            "theme",
            "\"default-light\"",
            "\"default-light\"",
        ),
        ("GET", 3101, "theme", "", "\"default-light\""),
        (
            "GET",
            3101,
            "theme.js",
            "",
            "document.documentElement.dataset.themePreference=\"default-light\";",
        ),
        ("PUT", 3101, "theme", "\"system\"", "\"system\""),
        (
            "GET",
            3100,
            "theme.js",
            "",
            "document.documentElement.dataset.themePreference=\"system\";",
        ),
    ] {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(format!("/__byok-api__/api/settings/{path}"))
                    .header(header::HOST, format!("127.0.0.1:{port}"))
                    .header(header::ORIGIN, format!("http://127.0.0.1:{port}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{method} {path}");
        if path == "theme.js" {
            assert_eq!(
                response.headers()[header::CONTENT_TYPE],
                "application/javascript"
            );
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(std::str::from_utf8(&bytes).unwrap(), expected);
    }
    let response = router
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/__byok-api__/api/settings/theme")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("\"invalid-theme\""))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
}
