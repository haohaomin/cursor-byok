//! Replacing a transport must retain text already delivered by the predecessor.
use super::*;
use cursor_server::{
    model::{ConversationId, ProjectedContent},
    store::Store,
};

#[tokio::test]
async fn replacement_transport_preserves_visible_partial_text() {
    exercise(false).await;
}

#[tokio::test]
async fn replacement_transport_preserves_completed_work_and_cancels_pending_tool() {
    exercise(true).await;
}

async fn exercise(waiting_tool: bool) {
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_and_read());
    let mut partial = vec![
        ModelEvent::Start {
            model_call_id: "before-handoff".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("VISIBLE_BEFORE_HANDOFF_172".into()),
    ];
    if waiting_tool {
        partial.extend([
            ModelEvent::TextEnd,
            ModelEvent::ToolCallStart {
                index: 0,
                call_id: "pending-read".into(),
                name: "Read".into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index: 0,
                delta: r#"{"path":"/tmp/pending"}"#.into(),
            },
            ModelEvent::ToolCallEnd { index: 0 },
            ModelEvent::Done(FinishReason::ToolUse),
        ]);
        provider.push(partial);
    } else {
        provider.push_events_then_pending(partial);
    }
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "after-handoff".into(),
        },
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let old = registry.get_or_create("first-run").await.unwrap();
    let mut old_output = old.subscribe();
    let mut seq = 0;
    send(&old, &mut seq, start_request()).await;
    let mut executions = 0;
    let mut saw_marker = false;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), old_output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        assert_eq!(flags & connect::END_STREAM_FLAG, 0);
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                acknowledge(&old, &mut seq, kv.id).await
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                executions += 1;
                if waiting_tool && executions == 2 {
                    break;
                }
                send(&old, &mut seq, read_result(exec.id)).await;
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::TextDelta(delta)) = update.message {
                    if delta.text.contains("VISIBLE_BEFORE_HANDOFF_172") {
                        saw_marker = true;
                        if !waiting_tool {
                            break;
                        }
                    }
                }
            }
            _ => {}
        }
    }
    assert!(saw_marker);
    assert_eq!(executions, if waiting_tool { 2 } else { 1 });
    let next = registry.get_or_create("resumed-run").await.unwrap();
    let mut output = next.subscribe();
    let mut request = resume_request(pb::ConversationStateStructure::default());
    let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
        unreachable!()
    };
    run.conversation_state = None;
    let mut seq = 0;
    send(&next, &mut seq, request).await;
    // Intentionally stop acknowledging the old connection. The replacement
    // must recover durable history without waiting for the old client.
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(payload.as_ref(), b"{}");
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                acknowledge(&next, &mut seq, kv.id).await
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(_)) => {
                panic!("completed tool executed after handoff")
            }
            _ => {}
        }
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    assert!(requests[2].history.starts_with(&requests[1].history));
    let history = serde_json::to_string(&requests[2].history).unwrap();
    for marker in [
        "COMPLETED_TEXT_172",
        "READ_RESULT_172",
        "VISIBLE_BEFORE_HANDOFF_172",
    ] {
        assert_eq!(
            history.matches(marker).count(),
            1,
            "missing or repeated {marker}"
        );
    }
    let committed = store
        .load_current_messages(&ConversationId::new("conversation"))
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_string(&committed)
            .unwrap()
            .matches("VISIBLE_BEFORE_HANDOFF_172")
            .count(),
        1
    );
    let verify_results = |history: &[cursor_server::model::ProjectedMessage]| {
        let results = history
            .iter()
            .filter_map(|m| match &m.content {
                ProjectedContent::ToolResult(result) => Some(result),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(results.len(), if waiting_tool { 2 } else { 1 });
        let completed = results.iter().find(|r| r.call_id == "read-1").unwrap();
        assert!(!completed.is_error);
        assert_eq!(completed.content, "READ_RESULT_172");
        if waiting_tool {
            let cancelled = results
                .iter()
                .find(|r| r.call_id == "pending-read")
                .unwrap();
            assert!(cancelled.is_error);
            assert!(cancelled.content.contains("cancelled"));
        }
    };
    verify_results(&requests[2].history);
    assert_eq!(
        requests[2].prompt.instructions,
        requests[1].prompt.instructions
    );
    registry.shutdown().await;
    drop(old_output);
    drop(output);
    drop(old);
    drop(next);
    drop(registry);
    drop(store);

    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        reopened
            .load_current_messages(&ConversationId::new("conversation"))
            .await
            .unwrap(),
        committed
    );
    let registry = TransportRegistry::new(
        reopened,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "reopened".into(),
        },
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let handle = registry.get_or_create("reopened-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut request = resume_request(pb::ConversationStateStructure::default());
    let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
        unreachable!()
    };
    run.run_id = Some("reopened-run".into());
    run.conversation_state = None;
    let mut seq = 0;
    send(&handle, &mut seq, request).await;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(payload.as_ref(), b"{}");
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                acknowledge(&handle, &mut seq, kv.id).await
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(_)) => {
                panic!("tool executed after database reopen")
            }
            _ => {}
        }
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    assert!(requests[3].history.starts_with(&requests[2].history));
    assert_eq!(
        requests[3].prompt.instructions,
        requests[2].prompt.instructions
    );
    verify_results(&requests[3].history);
    let history = serde_json::to_string(&requests[3].history).unwrap();
    for marker in [
        "COMPLETED_TEXT_172",
        "READ_RESULT_172",
        "VISIBLE_BEFORE_HANDOFF_172",
    ] {
        assert_eq!(history.matches(marker).count(), 1);
    }
    registry.shutdown().await;
}
