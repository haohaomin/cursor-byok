use super::*;

const PLUGIN: &str = "dev.choice";
const KIND: &str = "account";

async fn fixture() -> (tempfile::TempDir, PluginStateStore, Vec<ResourceRecord>) {
    let root = tempfile::tempdir().unwrap();
    let state = PluginStateStore::new(PluginDataStore::for_test(root.path().join("data")).unwrap());
    for key in ["one", "two"] {
        import(&state, key, key).await;
    }
    let records = state.resources(PLUGIN, KIND).await.unwrap();
    (root, state, records)
}

async fn import(state: &PluginStateStore, key: &str, token: &str) {
    state
        .upsert_resources(
            PLUGIN,
            KIND,
            vec![ResourceDraft {
                key: key.into(),
                private_data: serde_json::json!({"token":token}),
                state: None,
            }],
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn choice_survives_import_refresh_disable_restart_and_delete() {
    let (root, state, records) = fixture().await;
    let default = state
        .selection_snapshot(PLUGIN, KIND)
        .await
        .unwrap()
        .public();
    assert_eq!(default.resource_id, Some(records[0].id.clone()));
    assert!(!default.auto_switch);
    state
        .set_resource_selection(PLUGIN, KIND, &records[1].id)
        .await
        .unwrap();
    state
        .set_resource_enabled(PLUGIN, KIND, &records[1].id, false)
        .await
        .unwrap();
    import(&state, "two", "rotated").await;
    import(&state, "three", "new").await;
    let reopened =
        PluginStateStore::new(PluginDataStore::for_test(root.path().join("data")).unwrap());
    let chosen = reopened.selection_snapshot(PLUGIN, KIND).await.unwrap();
    let record = chosen.record.unwrap();
    assert_eq!(record.id, records[1].id);
    assert!(!record.enabled);
    assert_eq!(record.private_data["token"], "rotated");
    assert!(matches!(
        reopened.choose_resource(PLUGIN, KIND).await,
        Err(Error::ProviderAccount(_))
    ));
    reopened
        .remove_resource(PLUGIN, KIND, &record.id)
        .await
        .unwrap();
    assert_eq!(
        reopened
            .selection_snapshot(PLUGIN, KIND)
            .await
            .unwrap()
            .public(),
        default
    );
    for record in reopened.resources(PLUGIN, KIND).await.unwrap() {
        reopened
            .remove_resource(PLUGIN, KIND, &record.id)
            .await
            .unwrap();
    }
    assert!(reopened
        .selection_snapshot(PLUGIN, KIND)
        .await
        .unwrap()
        .record
        .is_none());
    import(&reopened, "last", "new").await;
    assert_eq!(
        reopened
            .choose_resource(PLUGIN, KIND)
            .await
            .unwrap()
            .record
            .unwrap()
            .key,
        "last"
    );
}

#[tokio::test]
async fn invalid_choice_or_failed_policy_read_preserves_credentials_and_choice() {
    let (root, state, records) = fixture().await;
    state
        .set_resource_selection(PLUGIN, KIND, &records[1].id)
        .await
        .unwrap();
    let before = state.selection_snapshot(PLUGIN, KIND).await.unwrap();
    assert!(state
        .set_resource_selection(PLUGIN, KIND, "missing")
        .await
        .is_err());
    assert!(before.matches(&state.selection_snapshot(PLUGIN, KIND).await.unwrap()));
    let path = root
        .path()
        .join("data")
        .join(PLUGIN)
        .join("resource-selection-account.json");
    let saved = std::fs::read(&path).unwrap();
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert!(state
        .set_resource_selection(PLUGIN, KIND, &records[0].id)
        .await
        .is_err());
    assert!(state
        .set_resource_auto_switch(PLUGIN, KIND, true)
        .await
        .is_err());
    std::fs::remove_dir(&path).unwrap();
    std::fs::write(&path, saved).unwrap();
    assert!(before.matches(&state.selection_snapshot(PLUGIN, KIND).await.unwrap()));
    assert_eq!(
        state.resources(PLUGIN, KIND).await.unwrap()[0].private_data,
        records[0].private_data
    );
}

#[tokio::test]
async fn stale_discovery_cannot_replace_catalog_after_choice_reversion_or_credential_refresh() {
    for change in [
        "choice",
        "reversion",
        "credentials",
        "disable",
        "delete",
        "auto-switch",
    ] {
        let (_root, state, records) = fixture().await;
        let models = |id| {
            vec![
                StoredModel::from_definition(&serde_json::json!({"id":id,"displayName":id}))
                    .unwrap(),
            ]
        };
        state
            .replace_models(PLUGIN, "fake", &models("kept"))
            .await
            .unwrap();
        let snapshot = state.selection_snapshot(PLUGIN, KIND).await.unwrap();
        let prepared = snapshot.record.clone().unwrap();
        match change {
            "choice" | "reversion" => {
                state
                    .set_resource_selection(PLUGIN, KIND, &records[1].id)
                    .await
                    .unwrap();
                if change == "reversion" {
                    state
                        .set_resource_selection(PLUGIN, KIND, &records[0].id)
                        .await
                        .unwrap();
                }
            }
            "credentials" => import(&state, "one", "rotated").await,
            "disable" => state
                .set_resource_enabled(PLUGIN, KIND, &records[0].id, false)
                .await
                .unwrap(),
            "delete" => {
                state
                    .remove_resource(PLUGIN, KIND, &records[0].id)
                    .await
                    .unwrap();
            }
            "auto-switch" => state
                .set_resource_auto_switch(PLUGIN, KIND, true)
                .await
                .unwrap(),
            _ => unreachable!(),
        }
        assert!(
            !state
                .replace_models_if_selected(
                    PLUGIN,
                    "fake",
                    &models("stale"),
                    KIND,
                    &snapshot,
                    &prepared
                )
                .await
                .unwrap(),
            "{change}"
        );
        assert_eq!(state.models(PLUGIN, "fake").await.unwrap()[0].id, "kept");
        if !matches!(change, "disable") {
            let current = state.selection_snapshot(PLUGIN, KIND).await.unwrap();
            assert!(state
                .replace_models_if_selected(
                    PLUGIN,
                    "fake",
                    &models("fresh"),
                    KIND,
                    &current,
                    current.record.as_ref().unwrap()
                )
                .await
                .unwrap());
        }
    }
}

#[tokio::test]
async fn late_switch_cannot_override_new_credentials_or_disable_automatic_mode() {
    for change in ["credentials", "automatic", "choice-reversion"] {
        let (_root, state, records) = fixture().await;
        state
            .set_resource_auto_switch(PLUGIN, KIND, true)
            .await
            .unwrap();
        let snapshot = state.selection_snapshot(PLUGIN, KIND).await.unwrap();
        match change {
            "credentials" => import(&state, "one", "rotated").await,
            "automatic" => state
                .set_resource_auto_switch(PLUGIN, KIND, false)
                .await
                .unwrap(),
            _ => {
                state
                    .set_resource_selection(PLUGIN, KIND, &records[1].id)
                    .await
                    .unwrap();
                state
                    .set_resource_selection(PLUGIN, KIND, &records[0].id)
                    .await
                    .unwrap();
            }
        }
        assert!(state
            .switch_resource(
                PLUGIN,
                KIND,
                &snapshot,
                std::slice::from_ref(&records[0].id)
            )
            .await
            .unwrap()
            .is_none());
        assert_eq!(
            state
                .selection_snapshot(PLUGIN, KIND)
                .await
                .unwrap()
                .record
                .unwrap()
                .id,
            records[0].id
        );
    }
}

#[tokio::test]
async fn import_between_health_patch_and_switch_supersedes_the_failed_call() {
    let (_root, state, records) = fixture().await;
    state
        .set_resource_auto_switch(PLUGIN, KIND, true)
        .await
        .unwrap();
    let mut snapshot = state.selection_snapshot(PLUGIN, KIND).await.unwrap();
    snapshot.record = state
        .apply_patch_if_current(
            PLUGIN,
            KIND,
            &records[0],
            ResourcePatch {
                private_data: None,
                state: Some(ResourceStateInput::Cooling {
                    retry_at_ms: None,
                    message: None,
                }),
            },
        )
        .await
        .unwrap();
    import(&state, "one", "new-authorization").await;
    assert!(state
        .switch_resource(
            PLUGIN,
            KIND,
            &snapshot,
            std::slice::from_ref(&records[0].id)
        )
        .await
        .unwrap()
        .is_none());
    let current = state
        .selection_snapshot(PLUGIN, KIND)
        .await
        .unwrap()
        .record
        .unwrap();
    assert_eq!(current.id, records[0].id);
    assert_eq!(current.private_data["token"], "new-authorization");
}
