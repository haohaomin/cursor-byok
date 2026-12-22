#[path = "support/fixtures.rs"]
mod fixtures;

use cursor_server::{
    model::{model_hash, ModelConfig, ModelConfigInput, NewLlmCall, Overview, Usage},
    store::{CommitSettings, ModelTokenPricing, Store, TokenPricingSettings},
};
use serde_json::{json, Value};

fn input(base_url: &str) -> ModelConfigInput {
    serde_json::from_value(json!({
        "display_name": "Shared model",
        "type": "openai",
        "base_url": base_url,
        "api_key": "synthetic",
        "tooltip_data": "test",
        "model_id": "shared-model"
    }))
    .unwrap()
}

fn price(hash: &str, input_per_million: f64) -> ModelTokenPricing {
    ModelTokenPricing {
        model_hash: hash.into(),
        pricing: TokenPricingSettings {
            input_per_million,
            ..TokenPricingSettings::default()
        },
    }
}

async fn record_synthetic_call(
    store: &Store,
    model: &ModelConfig,
    call_id: &str,
    completed: bool,
    input_tokens: u64,
) {
    let url = model.request_url().unwrap();
    let provider_type = model.provider_type();
    store
        .start_llm_call(&NewLlmCall {
            alias: None,
            call_id: call_id.into(),
            run_id: "fixture-run".into(),
            conversation_id: "fixture-conversation".into(),
            provider_call_index: 0,
            model_hash: model.model_hash.clone(),
            provider_type,
            provider_url: url.clone(),
            request_type: provider_type,
            request_url: url,
            model_id: model.model_id.clone(),
            display_name: model.display_name.clone(),
            reasoning_effort: None,
            fast: false,
            message_count: 1,
            tool_count: 0,
            detailed: true,
        })
        .await
        .unwrap();
    store
        .record_llm_request(call_id, &json!({}), &json!({"fixture":true}), true)
        .await
        .unwrap();
    store
        .record_llm_usage(
            call_id,
            Usage {
                input_tokens: Some(input_tokens),
                output_tokens: Some(3),
                total_tokens: Some(input_tokens + 3),
                cache_read_tokens: Some(2),
                cache_write_tokens: Some(1),
                reasoning_tokens: Some(1),
                ..Usage::default()
            },
        )
        .await
        .unwrap();
    if completed {
        store
            .finish_llm_call(call_id, "completed", Some("stop"), 11, None, None)
            .await
            .unwrap();
    }
}

async fn history(store: &Store, id: &str) -> Value {
    serde_json::to_value(store.llm_call(id).await.unwrap().unwrap()).unwrap()
}

async fn filtered_usage(store: &Store, model_hash: &str) -> Overview {
    let filter = json!([model_hash]).to_string();
    let (start, end): (i64, i64) =
        sqlx::query_as("SELECT MIN(created_at_ms), MAX(created_at_ms) FROM llm_calls")
            .fetch_one(store.pool())
            .await
            .unwrap();
    store
        .overview(Some(start), Some(end + 1), Some(&filter), None)
        .await
        .unwrap()
}

#[tokio::test]
async fn same_model_on_distinct_urls_keeps_separate_configurations() {
    let (_directory, store) = fixtures::temp_store().await;
    let first = store
        .create_model(&input("https://first.example/v1"))
        .await
        .unwrap();
    let second = store
        .create_model(&input("https://second.example/v1"))
        .await
        .unwrap();

    assert_ne!(first.model_hash, second.model_hash);
    assert_eq!(first.model_hash.len(), 16);
    assert_eq!(second.model_hash.len(), 16);
    assert_eq!(store.models().await.unwrap().len(), 2);
}

#[tokio::test]
async fn display_name_change_keeps_the_explicit_price_on_the_new_model_hash() {
    let (_directory, store) = fixtures::temp_store().await;
    let original = store
        .create_model(&input("https://first.example/v1"))
        .await
        .unwrap();
    let other = store
        .create_model(&input("https://second.example/v1"))
        .await
        .unwrap();
    let unrelated = price(&other.model_hash, 13.0);
    store
        .set_model_pricing_settings(vec![price(&original.model_hash, 0.4), unrelated.clone()])
        .await
        .unwrap();

    let mut renamed = original.to_input();
    renamed.display_name = "A different label".into();
    let updated = store
        .update_model(&original.model_hash, &renamed)
        .await
        .unwrap();
    assert_ne!(updated.model_hash, original.model_hash);
    let mut expected = vec![price(&updated.model_hash, 0.4), unrelated];
    expected.sort_by(|left, right| left.model_hash.cmp(&right.model_hash));
    assert_eq!(store.model_pricing_settings().await.unwrap(), expected);
}

#[tokio::test]
async fn model_pricing_does_not_overwrite_an_existing_override_or_follow_connection_changes() {
    let (_directory, store) = fixtures::temp_store().await;
    let original = store
        .create_model(&input("https://first.example/v1"))
        .await
        .unwrap();
    let mut renamed = original.to_input();
    renamed.display_name = "New label".into();
    let rename_hash = model_hash(&renamed).unwrap();
    let explicit = store
        .set_model_pricing_settings(vec![
            price(&original.model_hash, 0.4),
            price(&rename_hash, 8.0),
        ])
        .await
        .unwrap();
    let renamed = store
        .update_model(&original.model_hash, &renamed)
        .await
        .unwrap();
    assert_eq!(renamed.model_hash, rename_hash);
    assert_eq!(store.model_pricing_settings().await.unwrap(), explicit);

    let mut different_connection = renamed.to_input();
    different_connection.base_url = "https://different.example/v1".into();
    different_connection.display_name = "Other account".into();
    let updated = store
        .update_model(&renamed.model_hash, &different_connection)
        .await
        .unwrap();
    assert_ne!(updated.model_hash, renamed.model_hash);
    assert_eq!(store.model_pricing_settings().await.unwrap(), explicit);
}

#[tokio::test]
async fn display_name_change_keeps_completed_and_running_calls_in_the_model_filter() {
    let (directory, store) = fixtures::temp_store().await;
    let original = store
        .create_model(&input("https://fixture.invalid"))
        .await
        .unwrap();
    let peer = store
        .create_model(&input("https://another-fixture.invalid"))
        .await
        .unwrap();
    record_synthetic_call(&store, &original, "already-completed", true, 1_000_000).await;
    record_synthetic_call(&store, &original, "already-running", false, 12).await;
    record_synthetic_call(&store, &peer, "different-endpoint", true, 20).await;
    record_synthetic_call(&store, &original, "previously-detached", true, 8).await;
    sqlx::query("UPDATE llm_calls SET model_hash = NULL WHERE call_id = 'previously-detached'")
        .execute(store.pool())
        .await
        .unwrap();
    let peer_before = history(&store, "different-endpoint").await;
    let detached_before = history(&store, "previously-detached").await;
    let detail_before = serde_json::to_value(
        store
            .llm_call_request("already-completed")
            .await
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    let mut completed_before = history(&store, "already-completed").await;
    let mut running_before = history(&store, "already-running").await;
    let before = filtered_usage(&store, &original.model_hash).await;

    let mut edit = original.to_input();
    edit.display_name = "New display label".into();
    let renamed = store
        .update_model(&original.model_hash, &edit)
        .await
        .unwrap();
    assert_ne!(renamed.model_hash, original.model_hash);
    let after = filtered_usage(&store, &renamed.model_hash).await;
    assert_eq!(after.metrics.llm_calls, 1); // The running call is not yet counted.
    assert_eq!(
        serde_json::to_value(&after.metrics).unwrap(),
        serde_json::to_value(&before.metrics).unwrap()
    );
    assert_eq!(
        serde_json::to_value(&after.token_usage_series).unwrap(),
        serde_json::to_value(&before.token_usage_series).unwrap()
    );
    assert_eq!(
        after
            .token_usage_series
            .iter()
            .map(|bucket| bucket.input_tokens)
            .sum::<i64>(),
        after.metrics.input_tokens,
    );
    assert_eq!(after.model_usage.len(), 1);
    assert_eq!(after.model_usage[0].display_name, original.display_name);
    assert!(filtered_usage(&store, &original.model_hash)
        .await
        .model_usage
        .is_empty());
    assert_eq!(
        filtered_usage(&store, &peer.model_hash)
            .await
            .metrics
            .llm_calls,
        1
    );
    assert_eq!(history(&store, "different-endpoint").await, peer_before);
    assert_eq!(
        history(&store, "previously-detached").await,
        detached_before
    );

    completed_before["model_hash"] = json!(renamed.model_hash);
    running_before["model_hash"] = json!(renamed.model_hash);
    assert_eq!(history(&store, "already-completed").await, completed_before);
    assert_eq!(history(&store, "already-running").await, running_before);
    let detail_after = serde_json::to_value(
        store
            .llm_call_request("already-completed")
            .await
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(detail_after, detail_before);

    // This row was already created before the rename; normal completion only
    // updates by call ID and must not restore the old model association.
    store
        .record_llm_usage(
            "already-running",
            Usage {
                input_tokens: Some(33),
                output_tokens: Some(3),
                ..Usage::default()
            },
        )
        .await
        .unwrap();
    store
        .finish_llm_call("already-running", "completed", Some("stop"), 36, None, None)
        .await
        .unwrap();
    let finished = history(&store, "already-running").await;
    assert_eq!(finished["model_hash"], renamed.model_hash);
    assert_eq!(finished["input_tokens"], 33);

    store.pool().close().await;
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        filtered_usage(&reopened, &renamed.model_hash)
            .await
            .metrics
            .llm_calls,
        2
    );
    assert_eq!(
        history(&reopened, "already-completed").await,
        completed_before
    );
}

#[tokio::test]
async fn semantic_model_rekeys_dont_associate_previous_calls_with_the_new_config() {
    for semantic_change in ["base-url", "api-key", "upstream-id", "custom-headers"] {
        let (_directory, store) = fixtures::temp_store().await;
        let original = store
            .create_model(&input("https://fixture.invalid"))
            .await
            .unwrap();
        record_synthetic_call(&store, &original, "call-for-original", true, 13).await;
        let mut before = history(&store, "call-for-original").await;
        let mut edit = original.to_input();
        edit.display_name = "A new label in addition to configuration changes".into();
        match semantic_change {
            "base-url" => edit.base_url = "https://other-fixture.invalid".into(),
            "api-key" => edit.api_key = "different-synthetic-placeholder".into(),
            "upstream-id" => edit.model_id = "a-distinct-upstream-model".into(),
            "custom-headers" => {
                edit.custom_headers_enabled = true;
                edit.custom_headers = json!({"X-Fixture-Account":"alternate-fixture"});
            }
            _ => unreachable!(),
        }
        let updated = store
            .update_model(&original.model_hash, &edit)
            .await
            .unwrap();
        assert_ne!(updated.model_hash, original.model_hash);
        assert_eq!(
            filtered_usage(&store, &updated.model_hash)
                .await
                .metrics
                .llm_calls,
            0,
            "{semantic_change}"
        );
        assert_eq!(
            store
                .overview(None, None, None, None)
                .await
                .unwrap()
                .metrics
                .llm_calls,
            1
        );
        before["model_hash"] = Value::Null;
        assert_eq!(
            history(&store, "call-for-original").await,
            before,
            "{semantic_change}"
        );
    }
}

#[tokio::test]
async fn duplicate_display_rename_does_not_move_either_models_history() {
    let (_directory, store) = fixtures::temp_store().await;
    let original = store
        .create_model(&input("https://fixture.invalid"))
        .await
        .unwrap();
    let mut next = original.to_input();
    next.display_name = "Existing destination label".into();
    let existing = store.create_model(&next).await.unwrap();
    record_synthetic_call(&store, &original, "source-call", true, 31).await;
    record_synthetic_call(&store, &existing, "destination-call", true, 91).await;
    let source_before = history(&store, "source-call").await;
    let destination_before = history(&store, "destination-call").await;
    assert!(store
        .update_model(&original.model_hash, &next)
        .await
        .is_err());
    assert_eq!(history(&store, "source-call").await, source_before);
    assert_eq!(
        history(&store, "destination-call").await,
        destination_before
    );
    assert_eq!(
        filtered_usage(&store, &original.model_hash)
            .await
            .metrics
            .llm_calls,
        1
    );
    assert_eq!(
        filtered_usage(&store, &existing.model_hash)
            .await
            .metrics
            .llm_calls,
        1
    );
}

#[tokio::test]
async fn rejected_price_move_rolls_back_the_model_and_commit_selection() {
    let (_directory, store) = fixtures::temp_store().await;
    let original = store
        .create_model(&input("https://first.example/v1"))
        .await
        .unwrap();
    let prices = store
        .set_model_pricing_settings(vec![price(&original.model_hash, 0.4)])
        .await
        .unwrap();
    record_synthetic_call(&store, &original, "rollback-history", true, 100).await;
    let historical_before = history(&store, "rollback-history").await;
    let selected = store
        .set_commit_settings(CommitSettings {
            model_id: original.model_hash.clone(),
            prompt: "Preserve this prompt".into(),
            ..CommitSettings::default()
        })
        .await
        .unwrap();
    sqlx::query(
        "CREATE TRIGGER reject_price_move BEFORE UPDATE ON service_settings
         WHEN NEW.setting_key = 'model_token_pricing'
         BEGIN SELECT RAISE(ABORT, 'synthetic price move failure'); END",
    )
    .execute(store.pool())
    .await
    .unwrap();

    let mut renamed = original.to_input();
    renamed.display_name = "This update must roll back".into();
    let after_hash = model_hash(&renamed).unwrap();
    let error = store
        .update_model(&original.model_hash, &renamed)
        .await
        .unwrap_err();
    assert!(error.to_string().contains("synthetic price move failure"));
    assert!(store.model(&after_hash).await.unwrap().is_none());
    assert_eq!(
        store
            .model(&original.model_hash)
            .await
            .unwrap()
            .unwrap()
            .to_input(),
        original.to_input()
    );
    assert_eq!(store.model_pricing_settings().await.unwrap(), prices);
    assert_eq!(store.commit_settings().await.unwrap(), selected);
    assert_eq!(history(&store, "rollback-history").await, historical_before);
    assert_eq!(
        filtered_usage(&store, &original.model_hash)
            .await
            .metrics
            .llm_calls,
        1
    );
    assert_eq!(
        filtered_usage(&store, &after_hash).await.metrics.llm_calls,
        0
    );
}
