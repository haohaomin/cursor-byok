use super::*;
use crate::{
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::connect,
        transport::TransportRegistry,
    },
    model::ModelInvocation,
    provider::{Provider, ProviderStream},
    store::Store,
};
use prost::Message;
use std::{sync::Arc, time::Duration};

struct NoProvider;
impl Provider for NoProvider {
    fn stream(&self, _: ModelInvocation, _: tokio_util::sync::CancellationToken) -> ProviderStream {
        panic!("file history must not call the model")
    }
}

#[tokio::test]
async fn history_checks_independent_turns_and_steps_in_any_reply_order() {
    history(false).await;
}

#[tokio::test]
async fn missing_history_cancels_pending_lookups_and_ignores_late_data() {
    history(true).await;
}

async fn history(missing: bool) {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("files").await.unwrap();
    let mut output = handle.subscribe();
    let sync = BlobSynchronizer::new("files".into(), store.clone(), handle);
    let key = |bytes: &[u8]| BlobId::digest(bytes).as_bytes().to_vec();
    let delete = pb::DeleteToolCall {
        result: Some(pb::DeleteResult {
            result: Some(pb::delete_result::Result::Success(pb::DeleteSuccess {
                path: "deleted".into(),
                file_size: 42,
                ..Default::default()
            })),
        }),
        ..Default::default()
    };
    let step = pb::ConversationStep {
        message: Some(pb::conversation_step::Message::ToolCall(pb::ToolCall {
            tool: Some(pb::tool_call::Tool::DeleteToolCall(delete)),
            ..Default::default()
        })),
    }
    .encode_to_vec();
    let other = pb::ConversationStep {
        message: Some(pb::conversation_step::Message::AssistantMessage(
            Default::default(),
        )),
    }
    .encode_to_vec();
    let turn = pb::ConversationTurnStructure {
        turn: Some(
            pb::conversation_turn_structure::Turn::AgentConversationTurn(
                pb::AgentConversationTurnStructure {
                    steps: vec![key(&step), key(&other), key(&step)],
                    ..Default::default()
                },
            ),
        ),
    }
    .encode_to_vec();
    let empty = pb::ConversationTurnStructure::default().encode_to_vec();
    let base = pb::ConversationStateStructure {
        turns: vec![key(&turn), key(&empty)],
        ..Default::default()
    };
    let mut scan = Box::pin(unknown_originals(&sync, &base));
    let mut pair = async || {
        let mut ids = std::collections::HashMap::new();
        for _ in 0..2 {
            let frame = tokio::time::timeout(Duration::from_secs(2), async {
                tokio::select! {
                    done = &mut scan => panic!("incomplete history: {done:?}"),
                    frame = output.recv() => frame.unwrap(),
                }
            })
            .await
            .expect("independent lookups should overlap");
            let (_, data) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            let Some(pb::agent_server_message::Message::KvServerMessage(kv)) =
                pb::AgentServerMessage::decode(data).unwrap().message
            else {
                panic!("missing KV")
            };
            let Some(pb::kv_server_message::Message::GetBlobArgs(args)) = kv.message else {
                panic!("expected GET")
            };
            ids.insert(args.blob_id, kv.id);
        }
        ids
    };
    let reply = |id, blob_data| {
        sync.handle_client(pb::KvClientMessage {
            id,
            message: Some(pb::kv_client_message::Message::GetBlobResult(
                pb::GetBlobResult {
                    blob_data,
                    error: None,
                },
            )),
        })
    };
    let turns = pair().await;
    reply(turns[&key(&empty)], (!missing).then_some(empty))
        .await
        .unwrap();
    if missing {
        let error = tokio::time::timeout(Duration::from_secs(2), scan)
            .await
            .unwrap()
            .unwrap_err();
        assert!(error.to_string().contains("missing file history turn"));
        let id = BlobId::digest(&turn);
        reply(turns[&key(&turn)], Some(turn)).await.unwrap();
        assert!(store.get_blob(&id).await.unwrap().is_none());
    } else {
        reply(turns[&key(&turn)], Some(turn)).await.unwrap();
        let steps = pair().await;
        reply(steps[&key(&other)], Some(other)).await.unwrap();
        reply(steps[&key(&step)], Some(step)).await.unwrap();
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(2), scan)
                .await
                .unwrap()
                .unwrap(),
            HashSet::from(["deleted".into()])
        );
    }
    assert!(output.try_recv().is_err());
    registry.shutdown().await;
}
