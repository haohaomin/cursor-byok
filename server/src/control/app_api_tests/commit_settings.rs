//! Commit settings edits use the real management router and temporary stores.
use super::{fixture, headers, send, Fixture};
use axum::http::{header, HeaderMap, StatusCode};
use serde_json::{json, Value};

const COMMIT: &str = "/__byok-api__/api/settings/commit";
const MODELS: &str = "/__byok-api__/api/models";

fn sample_model(name: &str) -> Value {
    json!({
        "display_name": name,
        "type": "openai",
        "base_url": "https://example.invalid",
        "api_key": "fixture-key",
        "tooltip_data": "Synthetic fixture",
        "model_id": "fixture-model"
    })
}

async fn create_model(fixture: &Fixture, name: &str) -> String {
    let (status, created) = send(
        &fixture.router,
        "POST",
        MODELS,
        HeaderMap::new(),
        json!({"models":[sample_model(name)]}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    created[0]["model_hash"].as_str().unwrap().into()
}

async fn save_legacy(fixture: &Fixture, settings: Value) -> Value {
    let (status, saved) = send(&fixture.router, "PUT", COMMIT, HeaderMap::new(), settings).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    saved
}

async fn patch(fixture: &Fixture, settings: Value) -> (StatusCode, Value) {
    send(
        &fixture.router,
        "PATCH",
        COMMIT,
        headers("accept-language", "en-US"),
        settings,
    )
    .await
}

#[tokio::test]
async fn commit_patch_preserves_the_selection_after_a_normal_model_rename() {
    let fixture = fixture().await;
    let old_hash = create_model(&fixture, "Old label").await;
    let old_view = save_legacy(&fixture, json!({"model_id":old_hash, "prompt":"original"})).await;

    let (status, renamed) = send(
        &fixture.router,
        "PUT",
        &format!("{MODELS}/{old_hash}"),
        HeaderMap::new(),
        sample_model("New label"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{renamed}");
    let new_hash = &renamed["model_hash"];
    assert_ne!(&old_view["model_id"], new_hash);
    assert_eq!(
        fixture.get(COMMIT, HeaderMap::new()).await.1["model_id"],
        *new_hash
    );

    let (status, saved) = patch(
        &fixture,
        json!({"prompt":"edited in the still-open dialog", "prompt_locale":"en-US"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["model_id"], *new_hash);
    assert_eq!(saved["prompt"], "edited in the still-open dialog");

    let settings_before_conflict = fixture.get(COMMIT, HeaderMap::new()).await.1;
    let (status, conflict) = patch(
        &fixture,
        json!({"model_id":old_view["model_id"], "prompt":"do not save"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{conflict}");
    assert_eq!(conflict["code"], "commit_model_unavailable");
    assert_eq!(
        fixture.get(COMMIT, HeaderMap::new()).await.1,
        settings_before_conflict
    );
}

#[tokio::test]
async fn commit_patch_preserves_custom_prompt_and_legacy_put_wire_behavior() {
    let fixture = fixture().await;
    let hash = create_model(&fixture, "Fixture").await;
    let (status, legacy) = send(
        &fixture.router,
        "PUT",
        COMMIT,
        headers("accept-language", "en-US"),
        json!({"model_id":"older-client-selection", "prompt":"  custom text  ", "prompt_locale":"zh-CN"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(legacy["model_id"], "older-client-selection");
    assert_eq!(legacy["prompt"], "custom text");
    assert_eq!(
        legacy["default_prompt"],
        crate::store::DEFAULT_COMMIT_PROMPT_ZH_CN.trim()
    );

    // The old settings snapshot is replaced only to the extent the caller edited it.
    let (status, saved) = patch(&fixture, json!({"model_id":hash})).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["model_id"], hash);
    assert_eq!(saved["prompt"], "custom text");
    assert_eq!(saved["prompt_locale"], "zh-CN");
    assert_eq!(
        saved["default_prompt"],
        crate::store::DEFAULT_COMMIT_PROMPT_EN_US.trim()
    );
    let (status, unchanged) = patch(&fixture, json!({"prompt_locale":"en-US"})).await;
    assert_eq!(status, StatusCode::OK, "{unchanged}");
    assert_eq!(unchanged, saved);

    let (status, reset) = patch(&fixture, json!({"prompt":"", "prompt_locale":"zh-CN"})).await;
    assert_eq!(status, StatusCode::OK, "{reset}");
    assert_eq!(reset["prompt"], "");
    assert_eq!(reset["model_id"], hash);
    let (status, localized) = patch(&fixture, json!({"prompt_locale":"en-US"})).await;
    assert_eq!(status, StatusCode::OK, "{localized}");
    assert_eq!(localized["prompt"], "");
    assert_eq!(localized["model_id"], hash);
    assert_eq!(localized["prompt_locale"], "en-US");
    assert_eq!(fixture.get(COMMIT, HeaderMap::new()).await.1, localized);

    let old_update = save_legacy(
        &fixture,
        json!({"prompt":"old client replaces the whole view"}),
    )
    .await;
    assert_eq!(old_update["model_id"], "");
    assert_eq!(old_update["prompt"], "old client replaces the whole view");
    assert_eq!(old_update["prompt_locale"], "zh-CN");
}

#[tokio::test]
async fn commit_patch_keeps_a_deleted_model_unavailable_until_an_explicit_choice() {
    let fixture = fixture().await;
    let hash = create_model(&fixture, "Temporary").await;
    let (status, saved) = patch(
        &fixture,
        json!({"model_id":hash, "prompt":"retain this prompt"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    let (status, _) = send(
        &fixture.router,
        "DELETE",
        &format!("{MODELS}/{hash}"),
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let (status, unavailable) = patch(&fixture, json!({"model_id":hash})).await;
    assert_eq!(status, StatusCode::CONFLICT, "{unavailable}");
    assert_eq!(unavailable["code"], "commit_model_unavailable");
    assert_eq!(fixture.get(COMMIT, HeaderMap::new()).await.1, saved);
    let (status, changed) = patch(&fixture, json!({"prompt":"other independent text"})).await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    assert_eq!(changed["model_id"], hash);
    assert!(!fixture.store.commit_settings().await.unwrap().is_direct());

    let (status, direct) = patch(&fixture, json!({"model_id":""})).await;
    assert_eq!(status, StatusCode::OK, "{direct}");
    assert_eq!(direct["prompt"], "other independent text");
    assert_eq!(direct["model_id"], "");
    assert!(fixture.store.commit_settings().await.unwrap().is_direct());
}

#[tokio::test]
async fn commit_patch_accepts_enabled_aliases_but_not_disabled_ones() {
    let fixture = fixture().await;
    let alias = fixture
        .store
        .create_alias(&serde_json::from_value(json!({
            "display_name":"Fixture group",
            "enabled":true,
            "targets":[{"source":{"type":"plugin","model_id":"plugin:fixture/import/model"},"enabled":true}]
        })).unwrap())
        .await
        .unwrap();
    let (status, saved) = patch(&fixture, json!({"model_id":alias.id})).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["model_id"], alias.id);

    let mut disabled = alias.config;
    disabled.enabled = false;
    fixture
        .store
        .update_alias(&alias.id, &disabled)
        .await
        .unwrap();
    let (status, unavailable) =
        patch(&fixture, json!({"model_id":alias.id, "prompt":"not saved"})).await;
    assert_eq!(status, StatusCode::CONFLICT, "{unavailable}");
    assert_eq!(unavailable["code"], "commit_model_unavailable");
    assert_eq!(fixture.get(COMMIT, HeaderMap::new()).await.1, saved);
}

#[tokio::test]
async fn commit_patch_rejects_an_empty_group_without_replacing_the_saved_selection() {
    let fixture = fixture().await;
    let gone = create_model(&fixture, "Removing the last live source").await;
    let remaining = create_model(&fixture, "Another configured source").await;
    let api_target = |hash: &str| json!({"source":{"type":"api","model_hash":hash},"enabled":true});
    let only = fixture
        .store
        .create_alias(
            &serde_json::from_value(json!({
                "display_name":"One source",
                "enabled":true,
                "targets":[api_target(&gone)]
            }))
            .unwrap(),
        )
        .await
        .unwrap();
    let mixed = fixture
        .store
        .create_alias(
            &serde_json::from_value(json!({
                "display_name":"One source survives",
                "enabled":true,
                "targets":[api_target(&gone),api_target(&remaining)]
            }))
            .unwrap(),
        )
        .await
        .unwrap();
    let (status, before) = patch(
        &fixture,
        json!({"model_id":only.id,"prompt":"keep this custom text"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{before}");

    let (status, _) = send(
        &fixture.router,
        "DELETE",
        &format!("{MODELS}/{gone}"),
        HeaderMap::new(),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let retained = fixture.store.alias(&only.id).await.unwrap().unwrap();
    assert!(retained.config.enabled);
    assert_eq!(retained.config.targets[0].id, only.config.targets[0].id);
    assert_eq!(
        retained.config.targets[0].source,
        crate::alias::AliasSource::Api { model_hash: None }
    );

    // Even attempting to save the same unavailable selection must not replace
    // related fields. Unrelated edits and an explicitly selected direct mode
    // still work; losing the final source never redirects on its own.
    let (status, blocked) = patch(
        &fixture,
        json!({"model_id":only.id,"prompt":"must not save"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{blocked}");
    assert_eq!(blocked["code"], "commit_model_unavailable");
    let config = fixture.store.commit_settings().await.unwrap();
    assert_eq!(config.model_id, only.id);
    assert_eq!(config.prompt, "keep this custom text");
    let (status, prompt_only) = patch(&fixture, json!({"prompt":"changed independently"})).await;
    assert_eq!(status, StatusCode::OK, "{prompt_only}");
    assert_eq!(prompt_only["model_id"], only.id);
    assert_eq!(prompt_only["prompt"], "changed independently");

    let (status, direct) = patch(&fixture, json!({"model_id":""})).await;
    assert_eq!(status, StatusCode::OK, "{direct}");
    assert_eq!(direct["model_id"], "");
    let (status, blocked) = patch(&fixture, json!({"model_id":only.id})).await;
    assert_eq!(status, StatusCode::CONFLICT, "{blocked}");
    assert!(fixture.store.commit_settings().await.unwrap().is_direct());

    // A group with one removed target is still usable if another is enabled.
    let (status, surviving) = patch(&fixture, json!({"model_id":mixed.id})).await;
    assert_eq!(status, StatusCode::OK, "{surviving}");
    assert_eq!(surviving["model_id"], mixed.id);
    let mut disabled = fixture
        .store
        .alias(&mixed.id)
        .await
        .unwrap()
        .unwrap()
        .config;
    disabled.targets[1].enabled = false;
    fixture
        .store
        .update_alias(&mixed.id, &disabled)
        .await
        .unwrap();
    let (status, blocked) = patch(&fixture, json!({"model_id":mixed.id})).await;
    assert_eq!(status, StatusCode::CONFLICT, "{blocked}");
    assert_eq!(
        fixture.store.commit_settings().await.unwrap().model_id,
        mixed.id
    );

    let mut repaired = retained.config;
    repaired
        .targets
        .push(serde_json::from_value(api_target(&remaining)).unwrap());
    let saved_alias = fixture
        .store
        .update_alias(&only.id, &repaired)
        .await
        .unwrap();
    assert_eq!(saved_alias.config.targets[0].id, only.config.targets[0].id);
    let (status, repaired_view) = patch(&fixture, json!({"model_id":only.id})).await;
    assert_eq!(status, StatusCode::OK, "{repaired_view}");
    assert_eq!(repaired_view["model_id"], only.id);
}

#[tokio::test]
async fn commit_patch_accepts_catalog_models_without_starting_the_plugin_runtime() {
    let fixture = fixture().await;
    let root = fixture._directory.path();
    let installed = root.join("catalog/installed/fixture");
    std::fs::create_dir_all(&installed).unwrap();
    std::fs::write(
        installed.join("plugin.json"),
        r#"{"apiVersion":2,"id":"fixture","name":"Fixture","version":"0.1.0","icon":"icon.svg","entry":"plugin.ts"}"#,
    )
    .unwrap();
    std::fs::write(installed.join("icon.svg"), "<svg/>").unwrap();
    // There is no executable plugin or resource account behind these catalog rows.
    std::fs::write(installed.join("plugin.ts"), "// metadata fixture only").unwrap();
    let models = root.join("data/fixture");
    std::fs::create_dir_all(&models).unwrap();
    std::fs::write(
        models.join("models-local.json"),
        r#"[{"id":"model/with/slashes","display_name":"Fixture model","enabled":true},{"id":"off","display_name":"Disabled model","enabled":false}]"#,
    )
    .unwrap();

    let model_id = "plugin:fixture/local/model/with/slashes";
    let (status, saved) = patch(&fixture, json!({"model_id":model_id})).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    assert_eq!(saved["model_id"], model_id);
    for unavailable in ["plugin:fixture/local/off", "plugin:fixture/local/missing"] {
        let (status, body) = patch(&fixture, json!({"model_id":unavailable})).await;
        assert_eq!(status, StatusCode::CONFLICT, "{body}");
        assert_eq!(body["code"], "commit_model_unavailable");
    }
    // An uninstalled plugin is unavailable even if its old data directory remains.
    std::fs::remove_dir_all(&installed).unwrap();
    let (status, unavailable) = patch(&fixture, json!({"model_id":model_id})).await;
    assert_eq!(status, StatusCode::CONFLICT, "{unavailable}");
    assert_eq!(unavailable["code"], "commit_model_unavailable");
    assert_eq!(fixture.get(COMMIT, HeaderMap::new()).await.1, saved);
}

#[tokio::test]
async fn commit_patch_rejects_invalid_fields_without_saving_anything() {
    let fixture = fixture().await;
    let before = save_legacy(
        &fixture,
        json!({"model_id":"old-client-id", "prompt":"leave this"}),
    )
    .await;
    for input in [
        json!({"model_id":null, "prompt":"new"}),
        json!({"prompt":null, "model_id":""}),
        json!({"prompt_locale":null}),
        json!({"prompt_locale":"unknown"}),
        json!({"unexpected":true}),
        json!({"model_id":"   ", "prompt":"new"}),
    ] {
        let (status, result) = patch(&fixture, input.clone()).await;
        assert!(status.is_client_error(), "{input}: {status} {result}");
        assert_eq!(
            fixture.store.commit_settings().await.unwrap().model_id,
            "old-client-id"
        );
        assert_eq!(
            fixture.store.commit_settings().await.unwrap().prompt,
            "leave this"
        );
    }
    let (status, after) = send(
        &fixture.router,
        "PATCH",
        COMMIT,
        headers("accept-language", "zh-CN"),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{after}");
    assert_eq!(after, before);
}

#[tokio::test]
async fn commit_patch_uses_existing_desktop_cors_and_app_api_authorization() {
    use axum::{body::Body, http::Request};
    use tower::ServiceExt;

    let fixture = fixture().await;
    let response = fixture
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("OPTIONS")
                .uri(COMMIT)
                .header(header::ORIGIN, "tauri://localhost")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "PATCH")
                .header(
                    header::ACCESS_CONTROL_REQUEST_HEADERS,
                    "content-type,accept-language",
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .unwrap(),
        "tauri://localhost"
    );
    assert!(response.headers()[header::ACCESS_CONTROL_ALLOW_METHODS]
        .to_str()
        .unwrap()
        .contains("PATCH"));

    let app = "/byok/app/v1/settings/commit";
    let (status, _) = send(
        &fixture.router,
        "PATCH",
        app,
        HeaderMap::new(),
        json!({"prompt":"blocked"}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(fixture
        .store
        .commit_settings()
        .await
        .unwrap()
        .prompt
        .is_empty());
    fixture
        .configure(json!({"enabled":true, "auth_required":false, "auth_method":"bearer"}))
        .await;
    let (status, body) = send(
        &fixture.router,
        "PATCH",
        app,
        HeaderMap::new(),
        json!({"prompt":"allowed"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["prompt"], "allowed");
}
