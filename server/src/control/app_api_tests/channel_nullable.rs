//! Preserves the distinction between omission and intentional null on the local API.
use super::{fixture, headers, send, Fixture};
use axum::http::{HeaderMap, StatusCode};
use serde_json::json;

const APP: &str = "/byok/app/v1";

fn app_headers() -> HeaderMap {
    headers("authorization", "Bearer local-fixture-only")
}

async fn seeded_channel(fixture: &Fixture) -> (String, Vec<String>) {
    fixture
        .configure(json!({
            "enabled": true, "auth_required": true,
            "auth_method": "bearer", "api_key": "local-fixture-only"
        }))
        .await;
    let (status, channel) = send(
        &fixture.router,
        "POST",
        &format!("{APP}/channels"),
        app_headers(),
        json!({
            "name":"Fixture channel", "type":"openai", "base_url":"https://fixture.invalid",
            "api_key":"synthetic-placeholder"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{channel}");
    let id = channel["id"].as_str().unwrap().to_owned();
    let models = ["a", "b"]
        .map(|tag| json!({
            "display_name":format!("Fixture {tag}"), "type":"openai", "base_url":"https://fixture.invalid",
            "api_key":"synthetic-placeholder", "model_id":tag, "tooltip_data":"fixture", "reasoning_effort":"high"
        }));
    let (status, created) = send(
        &fixture.router,
        "POST",
        &format!("{APP}/channels/{id}/models"),
        app_headers(),
        json!({"models":models}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let hashes = created
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["model_hash"].as_str().unwrap().to_owned())
        .collect();
    (id, hashes)
}

#[tokio::test]
async fn deleting_a_channel_requires_the_reviewed_members_even_after_another_writer() {
    use crate::model::ModelChannelSelection;
    let fixture = fixture().await;
    let (id, reviewed) = seeded_channel(&fixture).await;
    let path = format!("{APP}/channels/{id}");
    let store = &fixture.store;
    let selection = ModelChannelSelection::Channel {
        channel_id: id.clone(),
    };
    store.select_model_channel(&selection).await.unwrap();
    let channel = store.model_channel(&id).await.unwrap();
    let added = store
        .create_channel_models(&id, &[channel.config.model_input("added")])
        .await
        .unwrap()
        .remove(0);
    for detached in 0..=reviewed.len() {
        let current = store.model_channel(&id).await.unwrap();
        assert_eq!(current.model_hashes.len(), 3 - detached);
        let (status, body) = send(
            &fixture.router,
            "DELETE",
            &path,
            app_headers(),
            json!({"model_hashes":reviewed}),
        )
        .await;
        assert_eq!(status, StatusCode::CONFLICT, "{body}");
        assert_eq!(body["code"], "channel_members_changed");
        assert_eq!(
            store.model_channel(&id).await.unwrap().model_hashes,
            current.model_hashes
        );
        assert_eq!(store.model_channels().await.unwrap().selection, selection);
        if let Some(hash) = reviewed.get(detached) {
            store
                .move_channel_models(None, std::slice::from_ref(hash))
                .await
                .unwrap();
        }
    }
    let (status, _) = send(
        &fixture.router,
        "DELETE",
        &path,
        app_headers(),
        json!({"model_hashes":[added.model_hash]}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let catalog = store.model_channels().await.unwrap();
    assert_eq!(catalog.selection, ModelChannelSelection::None);
    assert!(catalog.channels.is_empty());
    for hash in reviewed {
        assert!(store.model(&hash).await.unwrap().is_some());
    }
}

#[tokio::test]
async fn deleting_a_channel_accepts_reordering_but_not_missing_or_duplicated_ids() {
    let fixture = fixture().await;
    let (id, mut hashes) = seeded_channel(&fixture).await;
    let path = format!("{APP}/channels/{id}");
    let before = fixture.store.model_channel(&id).await.unwrap().model_hashes;
    for input in [
        json!({}),
        json!({"model_hashes":null}),
        json!({"model_hashes":[]}),
        json!({"model_hashes":[hashes[0], hashes[0]]}),
    ] {
        let (status, _) = send(&fixture.router, "DELETE", &path, app_headers(), input).await;
        assert!(status.is_client_error());
        assert_eq!(
            fixture.store.model_channel(&id).await.unwrap().model_hashes,
            before
        );
    }
    hashes.reverse();
    let (status, _) = send(
        &fixture.router,
        "DELETE",
        &path,
        app_headers(),
        json!({"model_hashes":hashes}),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn move_channel_requires_an_explicit_destination_but_null_still_detaches() {
    let fixture = fixture().await;
    let (channel, hashes) = seeded_channel(&fixture).await;
    let selection = crate::model::ModelChannelSelection::Channel {
        channel_id: channel.clone(),
    };
    fixture
        .store
        .select_model_channel(&selection)
        .await
        .unwrap();
    let path = format!("{APP}/channels/move-models");
    for input in [
        json!({"model_hashes":hashes}),
        json!({"channelId":channel,"model_hashes":hashes}),
        json!({"channel_id":false,"model_hashes":hashes}),
        json!([]),
    ] {
        let (status, body) =
            send(&fixture.router, "POST", &path, app_headers(), input.clone()).await;
        assert!(status.is_client_error(), "{input} {status}: {body}");
        assert_eq!(
            fixture
                .store
                .model_channel(&channel)
                .await
                .unwrap()
                .model_hashes,
            hashes
        );
        assert_eq!(
            fixture.store.model_channels().await.unwrap().selection,
            selection
        );
    }
    let (status, moved) = send(
        &fixture.router,
        "POST",
        &path,
        app_headers(),
        json!({"channel_id": null, "model_hashes": hashes}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{moved}");
    assert!(fixture
        .store
        .model_channel(&channel)
        .await
        .unwrap()
        .model_hashes
        .is_empty());
    let (status, restored) = send(
        &fixture.router,
        "POST",
        &path,
        app_headers(),
        json!({"channel_id":channel,"model_hashes":hashes}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{restored}");
    assert_eq!(
        fixture
            .store
            .model_channel(&channel)
            .await
            .unwrap()
            .model_hashes,
        hashes,
    );
}

async fn efforts(fixture: &Fixture) -> Vec<Option<String>> {
    fixture
        .store
        .models()
        .await
        .unwrap()
        .into_iter()
        .map(|m| m.reasoning_effort)
        .collect()
}

#[tokio::test]
async fn bulk_channel_effort_requires_an_explicit_value_but_accepts_null_and_strings() {
    let fixture = fixture().await;
    let (channel, _) = seeded_channel(&fixture).await;
    let path = format!("{APP}/channels/{channel}/reasoning");
    for input in [
        json!({}),
        json!({"reasoning_effort":"medium"}),
        json!({"effort":12}),
        json!([]),
    ] {
        let (status, body) =
            send(&fixture.router, "PUT", &path, app_headers(), input.clone()).await;
        assert!(status.is_client_error(), "{input} {status}: {body}");
        assert_eq!(efforts(&fixture).await, vec![Some("high".to_owned()); 2]);
    }
    for (input, expected) in [
        (json!({"effort":"medium"}), Some("medium".into())),
        (json!({"effort":null}), None),
    ] {
        let (status, body) = send(&fixture.router, "PUT", &path, app_headers(), input).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(efforts(&fixture).await, vec![expected; 2]);
    }
}
