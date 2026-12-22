//! Additive backup restore keeps a destination's existing model ordering.
use cursor_server::{
    model::{model_hash, ModelBackup, ModelChannelInput},
    store::Store,
};
use serde_json::json;

async fn partially_populated_target() -> (ModelBackup, Store) {
    let source = Store::connect("sqlite::memory:").await.unwrap();
    let target = Store::connect("sqlite::memory:").await.unwrap();
    let input: ModelChannelInput = serde_json::from_value(json!({
        "name": "workspace", "type": "openai", "base_url": "http://127.0.0.1:1/unused", "api_key": "fixture-unused",
        "openai_endpoint": "/v1/responses", "custom_headers_enabled": false, "custom_headers": {}
    })).unwrap();
    let channel = source.create_model_channel(&input).await.unwrap();
    source
        .create_channel_models(
            &channel.id,
            &[
                channel.config.model_input("A"),
                channel.config.model_input("B"),
            ],
        )
        .await
        .unwrap();
    let backup = source.export_model_backup().await.unwrap();
    assert_eq!(
        backup
            .models
            .iter()
            .map(|m| m.model_id.as_str())
            .collect::<Vec<_>>(),
        ["A", "B"]
    );
    target.create_model(&backup.models[1]).await.unwrap();
    assert_eq!(target.import_model_backup(&backup).await.unwrap(), 1);
    (backup, target)
}

#[tokio::test]
async fn identical_channel_backup_is_repeatable_after_adopting_an_existing_member() {
    let (backup, target) = partially_populated_target().await;
    let before = target.export_model_backup().await.unwrap();
    assert_eq!(
        before
            .models
            .iter()
            .map(|m| m.model_id.as_str())
            .collect::<Vec<_>>(),
        ["B", "A"]
    );
    assert_ne!(
        before.channels[0].model_hashes,
        backup.channels[0].model_hashes
    );
    assert_eq!(target.import_model_backup(&backup).await.unwrap(), 0);
    let after = target.export_model_backup().await.unwrap();
    assert_eq!(
        serde_json::to_value(after).unwrap(),
        serde_json::to_value(before).unwrap()
    );
}

#[tokio::test]
async fn changing_channel_members_still_rejects_the_entire_backup() {
    let (backup, target) = partially_populated_target().await;
    let before = serde_json::to_value(target.export_model_backup().await.unwrap()).unwrap();
    let mut missing = backup.clone();
    missing.channels[0].model_hashes.pop();
    let mut substituted = backup;
    let extra = substituted.channels[0].config.model_input("C");
    substituted.channels[0].model_hashes[1] = model_hash(&extra).unwrap();
    substituted.models.push(extra);
    for conflict in [missing, substituted] {
        let error = target.import_model_backup(&conflict).await.unwrap_err();
        assert!(
            error.to_string().contains("backup channel conflicts"),
            "{error}"
        );
        assert_eq!(
            serde_json::to_value(target.export_model_backup().await.unwrap()).unwrap(),
            before
        );
    }
}
