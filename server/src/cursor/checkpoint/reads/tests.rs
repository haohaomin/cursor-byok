//! Simulate a client holding the only copies of previous checkpoint entries.
use crate::cursor::{
    checkpoint::{messages, CheckpointBuilder},
    protocol::{connect, proto::agent::v1 as pb},
    services::{
        blob_sync::{BlobSynchronizer, MAX_BATCH_BLOBS},
        observability::CursorTraceService,
    },
    transport::{OutputHub, TransportHandle},
};
use crate::{
    model::ConversationId,
    store::{BlobId, Store},
};
use prost::Message;
use std::time::Duration;
use tokio::{sync::mpsc, time::timeout};

async fn checkpoint(
    items: &[pb::TodoItem],
) -> (CheckpointBuilder, mpsc::UnboundedReceiver<bytes::Bytes>) {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let handle = TransportHandle::new(
        "restore".into(),
        mpsc::channel(1).0,
        OutputHub::default().into(),
        CursorTraceService::new(store.clone()).recorder("restore"),
    );
    let output = handle.subscribe();
    let sync = BlobSynchronizer::new("restore".into(), store.clone(), handle);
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
        .expect("independent checkpoint GETs should overlap")
        .unwrap();
    let (_, data) = connect::decode_frames(&frame).unwrap().pop().unwrap();
    let Some(pb::agent_server_message::Message::KvServerMessage(kv)) =
        pb::AgentServerMessage::decode(data).unwrap().message
    else {
        panic!("expected KV request")
    };
    let Some(pb::kv_server_message::Message::GetBlobArgs(args)) = kv.message else {
        panic!("expected checkpoint GET")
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
    let (builder, mut output) = checkpoint(&items).await;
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
    let (builder, mut output) = checkpoint(&[item(0), item(0), item(1)]).await;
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
    let (builder, mut output) = checkpoint(&items).await;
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

#[tokio::test]
async fn message_history_accepts_reversed_replies_and_reuses_duplicate_roots() {
    let (mut builder, mut output) = checkpoint(&[]).await;
    let data: [&[u8]; 3] = [
        br#"{"role":"system","content":"Prompt"}"#,
        br#"{"role":"user","content":"Again"}"#,
        br#"{"role":"assistant","content":[{"type":"text","text":"Answer"}]}"#,
    ];
    let keys = data.map(|b| BlobId::digest(b).as_bytes().to_vec());
    builder.base.root_prompt_messages_json = [0, 1, 2, 1, 2]
        .into_iter()
        .map(|i| keys[i].clone())
        .collect();
    let client = async {
        let mut pending = Vec::new();
        for _ in &keys {
            let (id, key) = read(&mut output).await;
            pending.push((keys.iter().position(|k| *k == key).unwrap(), id));
        }
        pending.sort_unstable();
        for (i, id) in pending.into_iter().rev() {
            reply(&builder.sync, id, Some(data[i].to_vec())).await;
        }
    };
    let conversation = ConversationId::new("client-only");
    let history = messages::hydrate(&builder.store, &builder.sync, &conversation, &builder.base);
    let (loaded, ()) = tokio::join!(timeout(Duration::from_secs(5), history), client);
    let loaded = loaded.unwrap().unwrap();
    assert_eq!(loaded.len(), 5);
    for (i, message) in loaded.iter().enumerate() {
        let bytes = data[[0, 1, 2, 1, 2][i]];
        let id = format!("cursor-root:{}:{i}", BlobId::digest(bytes).to_base64());
        assert_eq!(message, &messages::decode(bytes, id).unwrap());
    }
    assert!(output.try_recv().is_err());
}

#[tokio::test]
async fn invalid_later_message_does_not_wait_for_a_stalled_prompt() {
    let (mut builder, mut output) = checkpoint(&[]).await;
    let prompt = br#"{"role":"system","content":"Prompt"}"#;
    let bad = br#"{"role":"unknown","content":"bad"}"#;
    let prompt_id = BlobId::digest(prompt);
    let bad_id = BlobId::digest(bad);
    builder.base.root_prompt_messages_json =
        vec![prompt_id.as_bytes().to_vec(), bad_id.as_bytes().to_vec()];
    let conversation = ConversationId::new("invalid-history");
    let history = messages::hydrate(&builder.store, &builder.sync, &conversation, &builder.base);
    let client = async {
        let mut requests = [read(&mut output).await, read(&mut output).await];
        requests.sort_by_key(|(_, key)| key == bad_id.as_bytes());
        reply(&builder.sync, requests[1].0, Some(bad.to_vec())).await;
        requests[0].0
    };
    let (result, late) = tokio::join!(timeout(Duration::from_secs(3), history), client);
    assert!(result
        .unwrap()
        .unwrap_err()
        .to_string()
        .contains("unknown Cursor message role"));
    reply(&builder.sync, late, Some(prompt.to_vec())).await;
    assert!(builder.store.get_blob(&prompt_id).await.unwrap().is_none());
    assert!(output.try_recv().is_err());
}
