//! Simulate a client holding the only copies of the previous checklist.
use super::*;
use crate::cursor::{
    protocol::connect,
    services::{
        blob_sync::{BlobSynchronizer, MAX_BATCH_BLOBS},
        observability::CursorTraceService,
    },
    transport::{OutputHub, TransportHandle},
};
use crate::store::Store;
use std::time::Duration;
use tokio::{sync::mpsc, time::timeout};

async fn checklist(
    items: &[pb::TodoItem],
) -> (CheckpointBuilder, mpsc::UnboundedReceiver<bytes::Bytes>) {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let handle = TransportHandle::new(
        "todos".into(),
        mpsc::channel(1).0,
        OutputHub::default().into(),
        CursorTraceService::new(store.clone()).recorder("todos"),
    );
    let output = handle.subscribe();
    let sync = BlobSynchronizer::new("todos".into(), store.clone(), handle);
    let state = pb::ConversationStateStructure {
        todos: items
            .iter()
            .map(|t| BlobId::digest(&t.encode_to_vec()).as_bytes().to_vec())
            .collect(),
        ..Default::default()
    };
    (CheckpointBuilder::new(store, sync, Some(state)), output)
}

fn item(i: usize) -> pb::TodoItem {
    pb::TodoItem {
        id: i.to_string(),
        content: format!("Item {i}"),
        dependencies: i
            .checked_sub(1)
            .map(|n| n.to_string())
            .into_iter()
            .collect(),
        status: pb::TodoStatus::Pending as i32,
        ..Default::default()
    }
}

async fn read(output: &mut mpsc::UnboundedReceiver<bytes::Bytes>) -> (u32, Vec<u8>) {
    let frame = timeout(Duration::from_secs(2), output.recv())
        .await
        .expect("independent Todo GETs should overlap")
        .unwrap();
    let (_, data) = connect::decode_frames(&frame).unwrap().pop().unwrap();
    let Some(pb::agent_server_message::Message::KvServerMessage(kv)) =
        pb::AgentServerMessage::decode(data).unwrap().message
    else {
        panic!("expected KV request")
    };
    let Some(pb::kv_server_message::Message::GetBlobArgs(args)) = kv.message else {
        panic!("expected Todo GET")
    };
    (kv.id, args.blob_id)
}

async fn reply(sync: &BlobSynchronizer, id: u32, blob_data: Option<Vec<u8>>) {
    sync.handle_client(pb::KvClientMessage {
        id,
        message: Some(pb::kv_client_message::Message::GetBlobResult(
            pb::GetBlobResult {
                blob_data,
                error: None,
            },
        )),
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn client_todos_load_in_bounded_groups_and_keep_order_and_dependencies() {
    let items: Vec<_> = (0..2 * MAX_BATCH_BLOBS + 1).map(item).collect();
    let (builder, mut output) = checklist(&items).await;
    assert!(builder.compaction_context(2000).await.unwrap().is_none());
    assert!(output.try_recv().is_err());
    let client = async {
        for batch in builder.base.todos.chunks(MAX_BATCH_BLOBS) {
            let mut pending = Vec::new();
            for _ in batch {
                let (id, key) = read(&mut output).await;
                assert!(batch.contains(&key));
                let i = builder.base.todos.iter().position(|k| *k == key).unwrap();
                pending.push((i, id));
            }
            assert!(output.try_recv().is_err());
            pending.sort_unstable();
            for (i, id) in pending.into_iter().rev() {
                reply(&builder.sync, id, Some(items[i].encode_to_vec())).await;
            }
        }
    };
    let (loaded, ()) = tokio::join!(
        timeout(Duration::from_secs(5), builder.todo_state(&[])),
        client
    );
    let state = loaded.unwrap().unwrap();
    assert_eq!(crate::cursor::todos::checked_items(&state).unwrap(), items);
    assert_eq!(
        timeout(Duration::from_secs(2), builder.todo_state(&[]))
            .await
            .unwrap()
            .unwrap(),
        state
    );
    assert!(output.try_recv().is_err());
}

#[tokio::test]
async fn repeated_reference_is_read_once_but_still_reaches_duplicate_id_validation() {
    let (builder, mut output) = checklist(&[item(0), item(0), item(1)]).await;
    let client = async {
        for i in 0..2 {
            let (id, key) = read(&mut output).await;
            let data = item(i).encode_to_vec();
            assert_eq!(key, BlobId::digest(&data).as_bytes());
            reply(&builder.sync, id, Some(data)).await;
        }
    };
    let (result, ()) = tokio::join!(
        timeout(Duration::from_secs(3), builder.todo_state(&[])),
        client
    );
    let state = result.unwrap().unwrap();
    let error = crate::cursor::todos::checked_items(&state).unwrap_err();
    assert!(error.contains("unique item ids"));
    assert!(output.try_recv().is_err());
}

#[tokio::test]
async fn missing_later_todo_drops_outstanding_get_and_ignores_its_late_reply() {
    let items = [item(0), item(1)];
    let (builder, mut output) = checklist(&items).await;
    let client = async {
        let mut pending = [read(&mut output).await, read(&mut output).await];
        pending.sort_by_key(|(_, key)| *key == builder.base.todos[1]);
        reply(&builder.sync, pending[1].0, None).await;
        pending[0].0
    };
    let (result, late) = tokio::join!(
        timeout(Duration::from_secs(3), builder.todo_state(&[])),
        client
    );
    let err = result.unwrap().unwrap_err();
    assert!(err.to_string().contains("Cursor Todo Blob is missing"));
    let data = items[0].encode_to_vec();
    let key = BlobId::digest(&data);
    reply(&builder.sync, late, Some(data)).await;
    assert!(builder.store.get_blob(&key).await.unwrap().is_none());
    assert!(output.try_recv().is_err());
}
