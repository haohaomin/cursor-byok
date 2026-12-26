#[path = "support/fixtures.rs"]
mod fixtures;

use cursor_server::model::ModelType;
use std::fs;

const V0049_CONFIG: &str = r#"
modelAdapters:
  - sort: 3
    displayName: OpenAI compatible
    type: openai
    baseURL: https://openai.example/v1/responses
    apiKey: openai-secret
    tooltipData: OpenAI tooltip
    modelID: gpt-test
    reasoningEffort: high
    openAIEndpoint: /v1/chat/completions
    openAIExtraParamsEnabled: true
    openAIExtraParamsJSON: '{"temperature":0.2}'
    customHeadersEnabled: true
    customHeadersJSON: '{"x-tenant":"legacy"}'
    contextWindowTokens: 128000
    maxCompletionTokens: 8192
  - sort: 4
    displayName: Anthropic compatible
    type: anthropic
    baseURL: https://anthropic.example/v1/messages
    apiKey: anthropic-secret
    modelID: claude-test
    anthropicExtraParamsEnabled: true
    anthropicExtraParamsJSON: '{"temperature":0.1}'
    anthropicMaxTokens: 4096
    anthropicThinkingEffort: medium
    thinkingBudgetTokens: 2048
  - sort: 5
    displayName: OpenAI compatible
    type: openai
    baseURL: https://openai.example/v1/responses
    apiKey: openai-secret
    tooltipData: OpenAI tooltip
    modelID: gpt-test
    reasoningEffort: high
    openAIEndpoint: /v1/chat/completions
    openAIExtraParamsEnabled: true
    openAIExtraParamsJSON: '{"temperature":0.2}'
    customHeadersEnabled: true
    customHeadersJSON: '{"x-tenant":"legacy"}'
    contextWindowTokens: 128000
    maxCompletionTokens: 8192
"#;

#[tokio::test]
async fn v0049_import_preserves_model_configuration_and_is_idempotent() {
    let (directory, store) = fixtures::temp_store().await;
    let config_path = directory.path().join("config.yaml");
    fs::write(&config_path, V0049_CONFIG).unwrap();

    let preview = store
        .preview_v0049_model_config(&config_path)
        .await
        .unwrap();
    assert_eq!(
        preview.models.len(),
        2,
        "duplicate legacy entries are collapsed"
    );
    assert!(preview.models.iter().all(|model| !model.existing));

    let openai = preview
        .models
        .iter()
        .find(|model| model.input.model_id == "gpt-test")
        .unwrap();
    assert_eq!(openai.input.model_type, ModelType::OpenAi);
    assert_eq!(openai.input.base_url, "https://openai.example/v1/responses");
    assert!(openai.input.use_full_url);
    assert_eq!(openai.input.openai_endpoint, "/v1/responses");
    assert_eq!(openai.input.api_key, "openai-secret");
    assert_eq!(openai.input.tooltip_data, "OpenAI tooltip");
    assert_eq!(openai.input.reasoning_effort.as_deref(), Some("high"));
    assert_eq!(openai.input.openai_extra_params["temperature"], 0.2);
    assert_eq!(openai.input.custom_headers["x-tenant"], "legacy");
    assert_eq!(openai.input.context_window_tokens, Some(128000));
    assert_eq!(openai.input.max_completion_tokens, Some(8192));

    let anthropic = preview
        .models
        .iter()
        .find(|model| model.input.model_id == "claude-test")
        .unwrap();
    assert_eq!(anthropic.input.model_type, ModelType::Anthropic);
    assert_eq!(
        anthropic.input.base_url,
        "https://anthropic.example/v1/messages"
    );
    assert!(anthropic.input.use_full_url);
    assert_eq!(anthropic.input.api_key, "anthropic-secret");
    assert_eq!(anthropic.input.anthropic_extra_params["temperature"], 0.1);
    assert_eq!(anthropic.input.anthropic_max_tokens, Some(4096));
    assert_eq!(
        anthropic.input.anthropic_thinking_effort.as_deref(),
        Some("medium")
    );
    assert_eq!(anthropic.input.thinking_budget_tokens, Some(2048));

    // One existing entry should not block restoring the other missing model.
    store.create_model(&anthropic.input).await.unwrap();
    let preview = store
        .preview_v0049_model_config(&config_path)
        .await
        .unwrap();
    assert_eq!(
        preview.models.iter().filter(|model| model.existing).count(),
        1
    );
    let outcome = store.import_v0049_model_config(&config_path).await.unwrap();
    assert_eq!(outcome.imported, 1);
    assert_eq!(outcome.skipped, 1);
    assert_eq!(outcome.total, 2);

    // Repeating the import cannot duplicate or overwrite either configuration.
    let outcome = store.import_v0049_model_config(&config_path).await.unwrap();
    assert_eq!(outcome.imported, 0);
    assert_eq!(outcome.skipped, 2);
    let models = store.models().await.unwrap();
    assert_eq!(models.len(), 2);
    let stored_openai = models
        .iter()
        .find(|model| model.model_id == "gpt-test")
        .unwrap();
    assert_eq!(stored_openai.api_key, "openai-secret");
    assert_eq!(stored_openai.openai_extra_params["temperature"], 0.2);
}

#[tokio::test]
async fn v0049_keeps_valid_disabled_drafts_without_sending_or_enabling_them() {
    let (directory, store) = fixtures::temp_store().await;
    let config_path = directory.path().join("config.yaml");
    let disabled = V0049_CONFIG.replace("Enabled: true", "Enabled: false");
    fs::write(&config_path, &disabled).unwrap();
    let outcome = store.import_v0049_model_config(&config_path).await.unwrap();
    assert_eq!(outcome.imported, 2);
    for model in store.models().await.unwrap() {
        assert!(!model.custom_headers_enabled);
        assert!(!model.openai_extra_params_enabled);
        assert!(!model.anthropic_extra_params_enabled);
        assert_eq!(model.extra_params(), &serde_json::json!({}));
        match model.model_type {
            ModelType::OpenAi => {
                assert_eq!(model.openai_extra_params["temperature"], 0.2);
                assert_eq!(model.custom_headers["x-tenant"], "legacy");
            }
            ModelType::Anthropic => assert_eq!(model.anthropic_extra_params["temperature"], 0.1),
        }
    }
    assert_eq!(fs::read_to_string(&config_path).unwrap(), disabled);

    // The old editor allowed incomplete text while the corresponding switch was off.
    let unfinished = disabled
        .replace(r#"{"x-tenant":"legacy"}"#, r#"{"x-tenant":1}"#)
        .replace(r#"{"temperature":0.2}"#, "{")
        .replace(r#"{"temperature":0.1}"#, "[]");
    fs::write(&config_path, &unfinished).unwrap();
    let plan = store
        .preview_v0049_model_config(&config_path)
        .await
        .unwrap();
    for model in plan.models {
        assert!(model.existing);
        assert_eq!(model.input.custom_headers, serde_json::json!({}));
        assert_eq!(model.input.openai_extra_params, serde_json::json!({}));
        assert_eq!(model.input.anthropic_extra_params, serde_json::json!({}));
    }
}

#[tokio::test]
async fn v0049_invalid_later_model_preserves_existing_models_and_source() {
    let (directory, store) = fixtures::temp_store().await;
    let config_path = directory.path().join("config.yaml");
    fs::write(&config_path, V0049_CONFIG).unwrap();
    let plan = store
        .preview_v0049_model_config(&config_path)
        .await
        .unwrap();
    let mut existing = plan.models[0].input.clone();
    existing.model_id = "existing-model".into();
    store.create_model(&existing).await.unwrap();
    let before = serde_json::to_value(store.models().await.unwrap()).unwrap();

    // A valid first entry must not be imported when a later entry is invalid.
    let invalid = V0049_CONFIG.replace(
        "anthropicExtraParamsJSON: '{\"temperature\":0.1}'",
        "anthropicExtraParamsJSON: '[]'",
    );
    fs::write(&config_path, &invalid).unwrap();
    let error = store
        .import_v0049_model_config(&config_path)
        .await
        .err()
        .unwrap();
    assert!(error.to_string().contains("JSON fields must be objects"));
    assert_eq!(
        serde_json::to_value(store.models().await.unwrap()).unwrap(),
        before
    );
    assert_eq!(fs::read_to_string(&config_path).unwrap(), invalid);
}

#[tokio::test]
async fn v0049_later_insert_failure_rolls_back_and_can_retry_after_reopen() {
    let (directory, store) = fixtures::temp_store().await;
    let config_path = directory.path().join("config.yaml");
    fs::write(&config_path, V0049_CONFIG).unwrap();
    let plan = store
        .preview_v0049_model_config(&config_path)
        .await
        .unwrap();
    let mut existing = plan.models[0].input.clone();
    existing.model_id = "existing-model".into();
    let existing = store.create_model(&existing).await.unwrap();
    let before = serde_json::to_value(store.models().await.unwrap()).unwrap();

    // Fail only after the first imported model is visible inside the transaction.
    sqlx::query(
        "CREATE TRIGGER fail_legacy_import BEFORE INSERT ON model_configs
         WHEN NEW.model_id = 'claude-test'
           AND EXISTS (SELECT 1 FROM model_configs WHERE model_id = 'gpt-test')
         BEGIN SELECT RAISE(ABORT, 'fixture second model failure'); END",
    )
    .execute(store.pool())
    .await
    .unwrap();
    let error = store
        .import_v0049_model_config(&config_path)
        .await
        .err()
        .unwrap();
    assert!(error.to_string().contains("fixture second model failure"));
    assert_eq!(
        serde_json::to_value(store.models().await.unwrap()).unwrap(),
        before
    );
    assert_eq!(fs::read_to_string(&config_path).unwrap(), V0049_CONFIG);

    store.pool().close().await;
    let store = cursor_server::store::Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        serde_json::to_value(store.models().await.unwrap()).unwrap(),
        before
    );
    sqlx::query("DROP TRIGGER fail_legacy_import")
        .execute(store.pool())
        .await
        .unwrap();
    let outcome = store.import_v0049_model_config(&config_path).await.unwrap();
    assert_eq!(
        (outcome.imported, outcome.skipped, outcome.total),
        (2, 0, 2)
    );
    assert_eq!(store.models().await.unwrap().len(), 3);
    assert_eq!(
        serde_json::to_value(store.model(&existing.model_hash).await.unwrap().unwrap()).unwrap(),
        serde_json::to_value(existing).unwrap()
    );
    let restored = serde_json::to_value(store.models().await.unwrap()).unwrap();
    let outcome = store.import_v0049_model_config(&config_path).await.unwrap();
    assert_eq!(
        (outcome.imported, outcome.skipped, outcome.total),
        (0, 2, 2)
    );
    assert_eq!(
        serde_json::to_value(store.models().await.unwrap()).unwrap(),
        restored
    );
    assert_eq!(fs::read_to_string(&config_path).unwrap(), V0049_CONFIG);
}
