use std::{borrow::Cow, str::FromStr};

use cursor_server::{
    alias::{catalog, AliasInput, AliasSource, AliasTargetInput, ReturnMode},
    model::ModelChannelSelection,
    store::Store,
};
use sqlx::{migrate::Migrator, sqlite::SqliteConnectOptions, SqlitePool};

const LEGACY: &str = "baba1234";

fn target(hash: &str) -> AliasTargetInput {
    AliasTargetInput {
        id: None,
        source: AliasSource::Api {
            model_hash: Some(hash.into()),
        },
        enabled: true,
    }
}

fn group(name: &str, hash: &str) -> AliasInput {
    AliasInput {
        display_name: name.into(),
        description: "Migration fixture".into(),
        enabled: true,
        sticky: true,
        return_mode: ReturnMode::NewSessions,
        targets: vec![target(hash)],
    }
}

#[tokio::test]
async fn only_an_exact_existing_legacy_source_can_join_and_keep_its_group_membership() {
    let temp = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", temp.path().join("upgraded.sqlite").display());
    let pool = SqlitePool::connect_with(
        SqliteConnectOptions::from_str(&url)
            .unwrap()
            .create_if_missing(true),
    )
    .await
    .unwrap();
    let all = sqlx::migrate!("./migrations");
    Migrator {
        migrations: Cow::Owned(all.iter().take(3).cloned().collect()),
        ..Migrator::DEFAULT
    }
    .run(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO provider_endpoints (provider_id, name, provider_type, base_url, api_key, created_at_ms, updated_at_ms) VALUES (1, 'Legacy provider', 'openai', 'https://migration-fixture.invalid', 'synthetic-only', 1, 2)")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO provider_models (model_hash, provider_id, model_id, display_name, endpoint_type, created_at_ms, updated_at_ms) VALUES (?, 1, 'legacy-model', 'Legacy model', 'openai-responses', 3, 4)")
        .bind(LEGACY)
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;

    let store = Store::connect(&url).await.unwrap();
    let old = store.model(LEGACY).await.unwrap().unwrap();
    assert_eq!(old.model_hash, LEGACY);
    let mut modern_config = old.to_input();
    modern_config.model_id = "modern-model".into();
    modern_config.display_name = "Modern model".into();
    let modern = store.create_model(&modern_config).await.unwrap();
    let prefix = &modern.model_hash[..8];
    assert_ne!(prefix, LEGACY);
    assert!(store.model(prefix).await.unwrap().is_none());
    for bad in [
        "00000000",
        prefix,
        "BABA1234",
        "baba123x",
        "baba123",
        "0000000000000000",
    ] {
        assert!(
            store.create_alias(&group("Bad source", bad)).await.is_err(),
            "{bad}"
        );
    }
    assert!(store.aliases().await.unwrap().is_empty());

    store
        .select_model_channel(&ModelChannelSelection::None)
        .await
        .unwrap();
    let modern_group = store
        .create_alias(&group("Modern group", &modern.model_hash))
        .await
        .unwrap();
    let old_group = store
        .create_alias(&group("Upgraded group", LEGACY))
        .await
        .unwrap();
    let original_id = old_group.config.targets[0].id.clone();
    assert_eq!(old_group.config.targets[0].source, target(LEGACY).source);
    let visibility = store.cursor_model_catalog().await.unwrap();
    assert!(
        visibility.published.is_empty(),
        "normal publication scope is unchanged"
    );
    let alias_capabilities =
        catalog::catalog(std::slice::from_ref(&old_group), &visibility.all, &[]);
    assert_eq!(
        alias_capabilities.len(),
        1,
        "model groups already resolve configured sources separately"
    );
    assert_eq!(alias_capabilities[0].id, old_group.id);

    let mut try_cross_group_id = old_group.config.clone();
    try_cross_group_id.display_name = "Must roll back".into();
    try_cross_group_id.targets[0].id = modern_group.config.targets[0].id.clone();
    assert!(store
        .update_alias(&old_group.id, &try_cross_group_id)
        .await
        .is_err());
    let mut try_retarget = old_group.config.clone();
    try_retarget.display_name = "Must also roll back".into();
    try_retarget.targets[0].source = target(&modern.model_hash).source;
    assert!(store
        .update_alias(&old_group.id, &try_retarget)
        .await
        .is_err());
    assert_eq!(
        store.alias(&old_group.id).await.unwrap().unwrap().config,
        old_group.config
    );

    let mut valid = old_group.config.clone();
    valid.description = "Updated legacy group".into();
    let updated = store.update_alias(&old_group.id, &valid).await.unwrap();
    assert_eq!(updated.config.targets[0].id, original_id);
    assert_eq!(
        store.model(LEGACY).await.unwrap().unwrap().to_input(),
        old.to_input()
    );
    drop(store);

    let store = Store::connect(&url).await.unwrap();
    let reopened = store.alias(&old_group.id).await.unwrap().unwrap();
    assert_eq!(reopened.config, valid);
    assert_eq!(reopened.config.targets[0].id, original_id);

    store.delete_model(LEGACY).await.unwrap();
    let mut retained = store.alias(&old_group.id).await.unwrap().unwrap().config;
    assert_eq!(
        retained.targets[0].source,
        AliasSource::Api { model_hash: None }
    );
    assert_eq!(retained.targets[0].id, original_id);
    retained.description = "The existing missing target remains editable".into();
    store.update_alias(&old_group.id, &retained).await.unwrap();
    assert!(store
        .create_alias(&group("Cannot reattach deleted source", LEGACY))
        .await
        .is_err());
    assert_eq!(store.aliases().await.unwrap().len(), 2);
}
