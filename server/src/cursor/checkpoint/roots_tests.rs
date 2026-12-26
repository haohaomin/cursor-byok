use super::*;
use crate::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        services::{blob_sync::BlobSynchronizer, observability::CursorTraceService},
        transport::{OutputHub, TransportHandle},
    },
    model::{Origin, Role},
    store::Store,
};
use std::sync::Arc;

#[tokio::test]
async fn projected_roots_preserve_the_client_prefix_and_recheck_this_runs_suffix() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let (commands, _receiver) = tokio::sync::mpsc::channel(1);
    let handle = TransportHandle::new(
        "roots".into(),
        commands,
        Arc::new(OutputHub::default()),
        CursorTraceService::new(store.clone()).recorder("roots"),
    );
    let mut sync = BlobSynchronizer::new("roots".into(), store.clone(), handle);
    sync.defer_sets(Default::default());
    let client = BlobId::digest(b"client-specific wire representation");
    let base = pb::ConversationStateStructure {
        root_prompt_messages_json: vec![
            BlobId::digest(b"old instructions").as_bytes().to_vec(),
            client.as_bytes().to_vec(),
        ],
        ..Default::default()
    };
    let mut builder = CheckpointBuilder::new(store, sync, Some(base));
    builder.instructions = "configured".into();
    let mut history = [
        CanonicalMessage::text("client", Role::User, Origin::User, "old"),
        CanonicalMessage::text("new", Role::User, Origin::User, "new"),
    ];
    let ids = builder.project_roots(&history).await.unwrap();
    let fresh = messages::stable_messages("configured", &history[1..], "").unwrap();
    assert_eq!(
        ids,
        [BlobId::digest(&fresh[0]), client, BlobId::digest(&fresh[1])]
    );
    builder.instructions = "bound member".into();
    let changed = builder.project_roots(&history).await.unwrap();
    assert_ne!(ids[0], changed[0]);
    assert_eq!(ids[1..], changed[1..]);
    let error = builder.project_roots(&history[..1]).await.unwrap_err();
    assert!(error.to_string().contains("shrank from 3 to 2"));
    history[1] = CanonicalMessage::text("new", Role::User, Origin::User, "different");
    let error = builder.project_roots(&history).await.unwrap_err();
    assert!(error.to_string().contains("changed at index 2"));
}
