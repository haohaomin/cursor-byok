#[path = "support/fixtures.rs"]
mod fixtures;

use cursor_server::model::ModelConfigInput;
use serde_json::json;

#[tokio::test]
async fn same_model_on_distinct_urls_keeps_separate_configurations() {
    let (_directory, store) = fixtures::temp_store().await;
    let input = |base_url: &str| {
        serde_json::from_value::<ModelConfigInput>(json!({
            "display_name": "Shared model",
            "type": "openai",
            "base_url": base_url,
            "api_key": "shared-key",
            "tooltip_data": "test",
            "model_id": "shared-model"
        }))
        .unwrap()
    };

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
