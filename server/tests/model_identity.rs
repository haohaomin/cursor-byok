#[path = "support/fixtures.rs"]
mod fixtures;

use cursor_server::{
    model::{model_hash, ModelConfigInput},
    store::{CommitSettings, ModelTokenPricing, TokenPricingSettings},
};
use serde_json::json;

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
}
