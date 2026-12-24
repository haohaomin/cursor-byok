//! Completed non-edit results survive loss of the checkpoint acknowledgement.
use super::*;
use cursor_server::{
    model::{ConversationId, MessageContent, ProjectedContent},
    store::Store,
};

#[tokio::test]
async fn followup_after_process_exit_keeps_only_the_matching_staged_base() {
    let (dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_and_read());
    let mut pending = text_and_read();
    pending[2] = ModelEvent::TextDelta("WAITING_FOR_TOOL".into());
    pending[4] = ModelEvent::ToolCallStart {
        index: 0,
        call_id: "still-pending".into(),
        name: "Read".into(),
    };
    provider.push(pending);
    let first = registry(store.clone(), &provider);
    let handle = first.get_or_create("first-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, start_request()).await;
    let mut staged = loop {
        match receive(&mut output, &handle, &mut seq).await.unwrap() {
            Frame::ExecServerMessage(exec) if provider.requests().len() == 1 => {
                send(&handle, &mut seq, read_result(exec.id)).await;
            }
            Frame::ConversationCheckpointUpdate(state)
                if state
                    .pending_tool_calls
                    .iter()
                    .any(|raw| raw.contains("still-pending")) =>
            {
                break state;
            }
            _ => {}
        }
    };
    // The second invocation has fresh usage but no committed result.
    staged.token_details.get_or_insert_default().used_tokens += 77;
    let head = store
        .conversation(&ConversationId::new("conversation"))
        .await
        .unwrap()
        .unwrap()
        .current_checkpoint_id;
    for changed in [true, false] {
        let path = dir.path().join(format!("pending-{changed}.db"));
        sqlx::query("VACUUM INTO ?")
            .bind(path.to_str().unwrap())
            .execute(store.pool())
            .await
            .unwrap();
        let db = Store::connect(&format!("sqlite://{}", path.display()))
            .await
            .unwrap();
        let mut state = staged.clone();
        if changed {
            state.active_branch_name = Some("other".into());
        }
        let mut request = next_user_request();
        let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
            unreachable!()
        };
        let turns = state.turns.clone();
        run.conversation_state = Some(state);
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: "answer".into(),
            },
            ModelEvent::TextStart,
            ModelEvent::TextDelta("answered".into()),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let next = registry(db.clone(), &provider);
        let followup = next.get_or_create("next-turn").await.unwrap();
        let mut replies = followup.subscribe();
        let mut seq = 0;
        send(&followup, &mut seq, request).await;
        while let Some(frame) = receive(&mut replies, &followup, &mut seq).await {
            assert!(!matches!(frame, Frame::ExecServerMessage(_)));
            if let Frame::ConversationCheckpointUpdate(state) = frame {
                assert!(state.turns.starts_with(&turns));
            }
        }
        let base: i64 = sqlx::query_scalar(
            "SELECT base_checkpoint_id FROM runs WHERE cursor_request_id='next-turn'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(
            base == head.0,
            !changed,
            "original head {head:?}, selected {base}"
        );
        next.shutdown().await;
    }
    handle.disconnect().await;
    first.shutdown().await;
}

#[tokio::test]
async fn resending_pre_compaction_tool_stays_on_the_compacted_turn() {
    resume_compacted_tool(false).await;
}

#[tokio::test]
async fn returning_the_latest_wire_state_keeps_pre_compaction_tool_commits() {
    resume_compacted_tool(true).await;
}

async fn resume_compacted_tool(return_latest: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let reply = |text: &str| {
        vec![
            ModelEvent::Start {
                model_call_id: text.into(),
            },
            ModelEvent::TextStart,
            ModelEvent::TextDelta(text.into()),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]
    };
    provider.push(text_and_read());
    provider.push_error(cursor_server::Error::Provider(
        "context_length_exceeded".into(),
    ));
    provider.push(reply("COMPACTED_READ"));
    provider.push(reply("ANSWER_AFTER_COMPACTION"));
    if return_latest {
        provider.push(reply("ADDITIONAL_ANSWER"));
    }
    provider.push(reply("REPLAY_ANSWER"));
    provider.push(reply("NEXT_TURN"));
    let registry = registry(store.clone(), &provider);
    let handle = registry.get_or_create("first-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, start_request()).await;
    let mut staged = None;
    let mut current = None;
    let mut reads = 0;
    while let Some(frame) = receive(&mut output, &handle, &mut seq).await {
        match frame {
            Frame::ExecServerMessage(exec) => {
                reads += 1;
                send(&handle, &mut seq, read_result(exec.id)).await;
            }
            Frame::ConversationCheckpointUpdate(state) => {
                if !state.pending_tool_calls.is_empty() && staged.is_none() {
                    staged = Some(state.clone());
                }
                current = Some(state);
            }
            _ => {}
        }
    }
    let current = current.unwrap();
    assert_eq!(current.self_summary_count, 1);
    assert_eq!(reads, 1);
    let staged = staged.unwrap();
    assert!(staged.pending_tool_calls[0].contains("read-1"));
    if return_latest {
        let mut continuation = resume_request(current.clone());
        let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut continuation.message
        else {
            unreachable!();
        };
        run.run_id = Some("intermediate".into());
        let handle = registry.get_or_create("intermediate").await.unwrap();
        let mut output = handle.subscribe();
        let mut seq = 0;
        send(&handle, &mut seq, continuation).await;
        while let Some(frame) = receive(&mut output, &handle, &mut seq).await {
            assert!(!matches!(frame, Frame::ExecServerMessage(_)));
        }
    }
    let handle = registry.get_or_create("resumed-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, resume_request(staged)).await;
    let mut result = None;
    while let Some(frame) = receive(&mut output, &handle, &mut seq).await {
        match frame {
            Frame::ExecServerMessage(_) => panic!("a summarized Read must not execute on resume"),
            Frame::ConversationCheckpointUpdate(state) => result = Some(state),
            _ => {}
        }
    }
    let state = result.unwrap();
    assert_eq!(state.summary_archives, current.summary_archives);
    assert_eq!(state.summary, current.summary);
    assert_eq!(state.turns.len(), 1);
    assert!(state
        .root_prompt_messages_json
        .starts_with(&current.root_prompt_messages_json));
    let requests = provider.requests();
    assert_eq!(requests.len(), 5 + usize::from(return_latest));
    let history = serde_json::to_string(&requests.last().unwrap().history).unwrap();
    assert_eq!(history.contains("ADDITIONAL_ANSWER"), return_latest);
    assert!(history.contains("COMPACTED_READ"));
    assert!(history.contains("ANSWER_AFTER_COMPACTION"));
    assert!(!history.contains("READ_RESULT_172"));
    let handle = registry.get_or_create("next-turn").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, next_user_request()).await;
    let mut next = None;
    while let Some(frame) = receive(&mut output, &handle, &mut seq).await {
        match frame {
            Frame::ConversationCheckpointUpdate(state) => next = Some(state),
            Frame::ExecServerMessage(_) => panic!("unexpected tool on next turn"),
            _ => {}
        }
    }
    let next = next.unwrap();
    assert_eq!(next.self_summary_count, 1);
    assert_eq!(next.summary_archives, current.summary_archives);
    assert_eq!(next.summary_archive, current.summary_archive);
    assert_eq!(next.summary, current.summary);
    registry.shutdown().await;
}

#[tokio::test]
async fn read_survives_disconnect_before_checkpoint_ack_and_database_reopen() {
    exercise(Tool::Read, ResumeState::Omitted).await;
}

#[tokio::test]
async fn shell_survives_disconnect_before_checkpoint_ack_and_database_reopen() {
    exercise(Tool::Shell, ResumeState::Omitted).await;
}

#[tokio::test]
async fn stale_pending_checkpoint_does_not_repeat_completed_shell() {
    exercise(Tool::Shell, ResumeState::Pending).await;
}

#[tokio::test]
async fn shell_completed_on_resume_survives_resending_the_pre_context_checkpoint() {
    exercise(Tool::Shell, ResumeState::UpdatedContext).await;
}

#[tokio::test]
async fn shell_completed_after_two_disconnects_also_matches_the_oldest_checkpoint() {
    exercise(Tool::Shell, ResumeState::EarlierContext).await;
}

#[tokio::test]
async fn a_context_from_a_different_request_cannot_bridge_the_retried_batch() {
    exercise(Tool::Read, ResumeState::OtherRequest).await;
}

#[tokio::test]
async fn stale_pending_checkpoint_does_not_repeat_completed_read() {
    exercise(Tool::Read, ResumeState::Pending).await;
}

#[tokio::test]
async fn stale_read_checkpoint_does_not_import_a_later_user_turn() {
    exercise(Tool::Read, ResumeState::LaterTurn).await;
}

#[tokio::test]
async fn stale_shell_checkpoint_does_not_import_a_later_user_turn() {
    exercise(Tool::Shell, ResumeState::LaterTurn).await;
}

#[tokio::test]
async fn same_call_id_with_different_arguments_still_executes() {
    exercise(Tool::Read, ResumeState::ChangedPath).await;
}

#[tokio::test]
async fn background_task_card_and_state_survive_disconnect_before_checkpoint_ack() {
    exercise(Tool::Task, ResumeState::Omitted).await;
    exercise(Tool::Task, ResumeState::Pending).await;
}

#[tokio::test]
async fn grep_survives_disconnect_before_checkpoint_ack_and_database_reopen() {
    exercise(Tool::Grep, ResumeState::Omitted).await;
    exercise(Tool::Grep, ResumeState::Pending).await;
}

#[derive(Clone, Copy, PartialEq)]
enum Tool {
    Read,
    Grep,
    Shell,
    Task,
}

#[derive(Clone, Copy, PartialEq)]
enum ResumeState {
    Omitted,
    Pending,
    ChangedPath,
    UpdatedContext,
    EarlierContext,
    OtherRequest,
    LaterTurn,
}

fn registry(store: Store, provider: &fake_provider::FakeProvider) -> TransportRegistry {
    TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    )
}

#[tokio::test]
async fn resume_between_staged_and_settled_final_preserves_the_answer_once() {
    exercise_staged_final(FinalResume::Repeated).await;
}

#[tokio::test]
async fn staged_final_must_match_the_committed_answer() {
    exercise_staged_final(FinalResume::ChangedAnswer).await;
}

#[tokio::test]
async fn stale_final_preserves_interrupted_resumed_text() {
    exercise_staged_final(FinalResume::Interrupted).await;
}

#[tokio::test]
async fn stale_final_cannot_resume_across_a_new_user_turn() {
    exercise_staged_final(FinalResume::LaterTurn).await;
}

#[derive(Clone, Copy, PartialEq)]
enum FinalResume {
    Repeated,
    Interrupted,
    ChangedAnswer,
    LaterTurn,
}

async fn exercise_staged_final(resume: FinalResume) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut events = text_and_read();
    events.truncate(4);
    events.push(ModelEvent::Done(FinishReason::Stop));
    provider.push(events);
    let first = registry(store.clone(), &provider);
    let handle = first.get_or_create("first-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, start_request()).await;
    let mut staged = loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        assert_eq!(flags & connect::END_STREAM_FLAG, 0, "{payload:?}");
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                acknowledge(&handle, &mut seq, kv.id).await;
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state))
                if !state.pending_tool_calls.is_empty() =>
            {
                break state
            }
            _ => {}
        }
    };
    assert!(staged.pending_tool_calls[0].contains("COMPLETED_TEXT_172"));
    if resume == FinalResume::ChangedAnswer {
        staged.pending_tool_calls[0] =
            staged.pending_tool_calls[0].replace("COMPLETED_TEXT_172", "different");
    }
    handle.disconnect().await;
    first.shutdown().await;

    let resumed = registry(store, &provider);
    let attempts = if resume == FinalResume::LaterTurn {
        3
    } else {
        2
    };
    for attempt in 0..attempts {
        let mut events = vec![
            ModelEvent::Start {
                model_call_id: format!("after-final-{attempt}"),
            },
            ModelEvent::TextStart,
            ModelEvent::TextDelta(format!("MORE_TEXT_{attempt}")),
        ];
        if resume == FinalResume::Interrupted && attempt == 0 {
            provider.push_events_then_pending(events);
        } else {
            events.extend([ModelEvent::TextEnd, ModelEvent::Done(FinishReason::Stop)]);
            provider.push(events);
        }
        let handle = resumed
            .get_or_create(&format!("resumed-{attempt}"))
            .await
            .unwrap();
        let mut output = handle.subscribe();
        let mut seq = 0;
        let mut request = resume_request(staged.clone());
        if resume == FinalResume::LaterTurn && attempt == 1 {
            request = next_user_request();
        }
        send(&handle, &mut seq, request).await;
        loop {
            let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
                .await
                .unwrap()
                .unwrap();
            let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            if flags & connect::END_STREAM_FLAG != 0 {
                if resume == FinalResume::ChangedAnswer
                    || (resume == FinalResume::LaterTurn && attempt == 2)
                {
                    let error: serde_json::Value = serde_json::from_slice(&payload).unwrap();
                    assert_eq!(error["error"]["code"], "invalid_argument");
                    assert!(error["error"]["message"]
                        .as_str()
                        .unwrap()
                        .contains("committed final answer"));
                    assert_eq!(provider.requests().len(), attempt + 1);
                    resumed.shutdown().await;
                    return;
                }
                if resume == FinalResume::Interrupted && attempt == 0 {
                    let error: serde_json::Value = serde_json::from_slice(&payload).unwrap();
                    assert_eq!(error["error"]["code"], "canceled");
                } else {
                    assert_eq!(
                        payload.as_ref(),
                        b"{}",
                        "{}",
                        String::from_utf8_lossy(&payload)
                    );
                }
                break;
            }
            match pb::AgentServerMessage::decode(payload).unwrap().message {
                Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                    acknowledge(&handle, &mut seq, kv.id).await;
                }
                Some(pb::agent_server_message::Message::InteractionUpdate(update))
                    if resume == FinalResume::Interrupted && attempt == 0 =>
                {
                    if let Some(pb::interaction_update::Message::TextDelta(text)) = update.message {
                        if text.text.contains("MORE_TEXT_0") {
                            send_cancel(&handle, &mut seq).await;
                        }
                    }
                }
                Some(pb::agent_server_message::Message::ExecServerMessage(_)) => {
                    panic!("unexpected tool")
                }
                _ => {}
            }
        }
        let requests = provider.requests();
        assert_eq!(requests.len(), attempt + 2);
        assert!(
            requests[attempt + 1]
                .history
                .starts_with(&requests[attempt].history),
            "attempt {attempt} changed the previous provider prefix"
        );
        assert_eq!(
            serde_json::to_string(&requests[attempt + 1].history)
                .unwrap()
                .matches("COMPLETED_TEXT_172")
                .count(),
            1
        );
        if resume == FinalResume::LaterTurn && attempt == 1 {
            assert!(serde_json::to_string(&requests[2].history)
                .unwrap()
                .contains("OTHER_USER_QUESTION"));
        }
        if attempt == 1 {
            assert_eq!(
                serde_json::to_string(&requests[2].history)
                    .unwrap()
                    .matches("MORE_TEXT_0")
                    .count(),
                1,
            );
        }
    }
    resumed.shutdown().await;
}

fn next_user_request() -> pb::AgentClientMessage {
    let mut request = start_request();
    let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
        unreachable!()
    };
    run.run_id = Some("next-turn".into());
    let Some(pb::conversation_action::Action::UserMessageAction(action)) = run
        .action
        .as_mut()
        .and_then(|action| action.action.as_mut())
    else {
        unreachable!()
    };
    let user = action.user_message.as_mut().unwrap();
    user.message_id = "user-2".into();
    user.text = "OTHER_USER_QUESTION".into();
    request
}

fn shell_event(id: u32, event: pb::shell_stream::Event) -> pb::AgentClientMessage {
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ExecClientMessage(
            pb::ExecClientMessage {
                id,
                message: Some(pb::exec_client_message::Message::ShellStream(
                    pb::ShellStream { event: Some(event) },
                )),
                ..Default::default()
            },
        )),
    }
}

async fn assert_restored_steps(
    store: &Store,
    state: &pb::ConversationStateStructure,
    live: &pb::ToolCall,
) {
    use cursor_server::store::BlobId;
    if matches!(live.tool, Some(pb::tool_call::Tool::ReadToolCall(_))) {
        assert_eq!(
            state.read_paths,
            ["/tmp/a"],
            "recover the successful Read path exactly once"
        );
    }
    let mut visible = Vec::new();
    for id in &state.turns {
        let bytes = store
            .get_blob(&BlobId::from_bytes(id).unwrap())
            .await
            .unwrap()
            .unwrap();
        let wrapper = pb::ConversationTurnStructure::decode(bytes.as_slice()).unwrap();
        let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) = wrapper.turn
        else {
            continue;
        };
        assert_eq!(turn.assistant_text_steps_recorded, Some(true));
        let mut text_indices = Vec::new();
        for (index, raw) in turn.steps.iter().enumerate() {
            let bytes = store
                .get_blob(&BlobId::from_bytes(raw).unwrap())
                .await
                .unwrap()
                .unwrap();
            let step = pb::ConversationStep::decode(bytes.as_slice()).unwrap();
            if matches!(
                step.message,
                Some(pb::conversation_step::Message::AssistantMessage(_))
            ) {
                text_indices.push(index as u32);
            }
            match step.message {
                Some(pb::conversation_step::Message::AssistantMessage(text))
                    if text.text.contains("COMPLETED_TEXT_172") =>
                {
                    visible.push("text")
                }
                Some(pb::conversation_step::Message::ToolCall(call))
                    if call.tool_call_id == live.tool_call_id =>
                {
                    assert_eq!(&call, live);
                    if matches!(call.tool, Some(pb::tool_call::Tool::TaskToolCall(_))) {
                        assert_eq!(turn.subagent_dispatch_steps.len(), 1);
                        let dispatch = &turn.subagent_dispatch_steps[0];
                        assert!(dispatch.backgrounded);
                        assert_eq!(dispatch.tool_call_id, "task-1");
                        assert_eq!(dispatch.step_index as usize, index);
                        let run = &state.subagent_runs_by_parent_tool_call_id["task-1"];
                        assert_eq!(run.status, pb::SubagentRunStatus::Backgrounded as i32);
                        assert_eq!(run.subagent_id.as_deref(), Some("task-child"));
                        assert!(state.subagent_states.contains_key("task-child"));
                    }
                    visible.push("tool");
                }
                _ => {}
            }
        }
        assert_eq!(turn.assistant_text_step_indices, text_indices);
    }
    assert_eq!(
        visible,
        ["text", "tool"],
        "completed text and native tool card must survive exactly once in order"
    );
}

async fn interrupt_before_result(registry: &TransportRegistry) -> pb::ConversationStateStructure {
    let handle = registry.get_or_create("initial-dispatch").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, start_request()).await;
    let mut staged = None;
    let mut sent = false;
    while !sent || staged.is_none() {
        match receive(&mut output, &handle, &mut seq).await.unwrap() {
            Frame::ConversationCheckpointUpdate(state) if !state.pending_tool_calls.is_empty() => {
                staged = Some(state);
            }
            Frame::ExecServerMessage(_) => sent = true,
            _ => {}
        }
    }
    handle.disconnect().await;
    staged.unwrap()
}

#[tokio::test]
async fn followup_after_disconnect_during_shell_keeps_the_text_and_read_once() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_and_read());
    let mut shell = text_and_read();
    shell[2] = ModelEvent::TextDelta("BEFORE_SHELL_172".into());
    shell[4] = ModelEvent::ToolCallStart {
        index: 0,
        call_id: "waiting-shell".into(),
        name: "Shell".into(),
    };
    shell[5] = ModelEvent::ToolCallArgumentsDelta {
        index: 0,
        delta: r#"{"command":"sleep 5","block_until_ms":10000}"#.into(),
    };
    provider.push(shell);
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "followup".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("answer".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let first = registry(store.clone(), &provider);
    let handle = first.get_or_create("first-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, start_request()).await;
    let mut staged = None;
    let mut started = false;
    while !started || staged.is_none() {
        match receive(&mut output, &handle, &mut seq).await.unwrap() {
            Frame::ConversationCheckpointUpdate(state)
                if state
                    .pending_tool_calls
                    .iter()
                    .any(|p| p.contains("waiting-shell")) =>
            {
                staged = Some(state);
            }
            Frame::ExecServerMessage(exec) => match exec.message {
                Some(pb::exec_server_message::Message::ShellStreamArgs(_)) => started = true,
                _ => send(&handle, &mut seq, read_result(exec.id)).await,
            },
            _ => {}
        }
    }
    handle.disconnect().await;
    let conversation = ConversationId::new("conversation");
    tokio::time::timeout(Duration::from_secs(5), async {
        while store
            .conversation(&conversation)
            .await
            .unwrap()
            .unwrap()
            .active_run_id
            .is_some()
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    first.shutdown().await;
    let saved = store.load_current_messages(&conversation).await.unwrap();
    assert!(matches!(&saved.last().unwrap().content,
        MessageContent::ToolResult(result) if result.call_id == "waiting-shell" && result.is_error));

    let mut followup = next_user_request();
    let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut followup.message else {
        unreachable!()
    };
    let staged = staged.unwrap();
    run.conversation_state = Some(staged.clone());
    let second = registry(store, &provider);
    let handle = second.get_or_create("next-turn").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, followup).await;
    while let Some(frame) = receive(&mut output, &handle, &mut seq).await {
        assert!(!matches!(frame, Frame::ExecServerMessage(_)));
        if let Frame::ConversationCheckpointUpdate(state) = frame {
            assert!(state.turns.starts_with(&staged.turns));
            assert!(state
                .pending_tool_calls
                .iter()
                .all(|p| !p.contains("waiting-shell")));
        }
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    let history = &requests[2].history;
    let text = serde_json::to_string(history).unwrap();
    for marker in ["BEFORE_SHELL_172", "READ_RESULT_172", "OTHER_USER_QUESTION"] {
        assert_eq!(text.matches(marker).count(), 1, "{marker}");
    }
    assert!(history.starts_with(&requests[1].history));
    assert!(history.iter().any(|m| matches!(&m.content,
        ProjectedContent::ToolResult(r) if r.call_id == "waiting-shell" && r.is_error)));
    second.shutdown().await;
}

#[tokio::test]
async fn first_checkpoint_on_resume_keeps_the_tool_during_a_second_disconnect() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_and_read());
    let registry = registry(store, &provider);
    let original = interrupt_before_result(&registry).await;

    let handle = registry.get_or_create("context-resume").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    send(&handle, &mut seq, resume_with_context(original.clone())).await;
    let staged = loop {
        match receive(&mut output, &handle, &mut seq).await.unwrap() {
            Frame::ConversationCheckpointUpdate(state) => break state,
            Frame::ExecServerMessage(_) => panic!("dispatch preceded the updated checkpoint"),
            _ => {}
        }
    };
    assert_eq!(staged.pending_tool_calls, original.pending_tool_calls);
    assert_ne!(
        staged.root_prompt_messages_json,
        original.root_prompt_messages_json
    );
    handle.disconnect().await;

    let retry = registry.get_or_create("next-resume").await.unwrap();
    let mut output = retry.subscribe();
    let mut seq = 0;
    send(&retry, &mut seq, resume_request(staged)).await;
    while let Some(frame) = receive(&mut output, &retry, &mut seq).await {
        if let Frame::ExecServerMessage(exec) = frame {
            assert!(matches!(
                exec.message,
                Some(pb::exec_server_message::Message::ReadArgs(_))
            ));
            assert_eq!(provider.requests().len(), 1);
            retry.disconnect().await;
            registry.shutdown().await;
            return;
        }
    }
    panic!("lost the pending Read");
}

async fn exercise(tool: Tool, resume: ResumeState) {
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut events = text_and_read();
    if tool == Tool::Grep {
        events[4] = ModelEvent::ToolCallStart {
            index: 0,
            call_id: "grep-1".into(),
            name: "Grep".into(),
        };
        events[5] = ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: r#"{"pattern":"needle"}"#.into(),
        };
    } else if tool == Tool::Shell {
        events[4] = ModelEvent::ToolCallStart {
            index: 0,
            call_id: "read-1".into(),
            name: "Shell".into(),
        };
        events[5] = ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: r#"{"command":"printf test","block_until_ms":10000}"#.into(),
        };
    } else if tool == Tool::Task {
        events[4] = ModelEvent::ToolCallStart {
            index: 0,
            call_id: "task-1".into(),
            name: "Task".into(),
        };
        events[5] = ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: r#"{"description":"Inspect","prompt":"Inspect protocol","subagent_type":"generalPurpose","run_in_background":true}"#.into(),
        };
    }
    provider.push(events);
    let first = registry(store.clone(), &provider);
    let original = if matches!(
        resume,
        ResumeState::UpdatedContext | ResumeState::EarlierContext | ResumeState::OtherRequest
    ) {
        Some(interrupt_before_result(&first).await)
    } else {
        None
    };
    let handle = first.get_or_create("first-run").await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    let request = if resume == ResumeState::EarlierContext {
        let middle = first.get_or_create("original-snapshot").await.unwrap();
        let mut stream = middle.subscribe();
        let mut number = 0;
        send(
            &middle,
            &mut number,
            resume_with_context(original.clone().unwrap()),
        )
        .await;
        let state = loop {
            match receive(&mut stream, &middle, &mut number).await.unwrap() {
                Frame::ConversationCheckpointUpdate(state) => break state,
                Frame::ExecServerMessage(_) => panic!("execution before staging"),
                _ => {}
            }
        };
        assert!(!state.pending_tool_calls.is_empty());
        middle.disconnect().await;
        resume_request(state)
    } else {
        original
            .clone()
            .map_or_else(start_request, resume_with_context)
    };
    send(&handle, &mut seq, request).await;
    let mut completed = false;
    let mut live_card = None;
    let mut executions = 0;
    let mut checkpoints = 0;
    let mut staged = None;
    let mut deferred_exec = None;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap_or_else(|error| panic!("{error}: executions={executions}, completed={completed}, checkpoints={checkpoints}, calls={}", provider.requests().len()))
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        assert_eq!(flags & connect::END_STREAM_FLAG, 0);
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                if completed {
                    assert!(matches!(
                        kv.message,
                        Some(pb::kv_server_message::Message::SetBlobArgs(_))
                    ));
                    // The completion card follows the canonical commit. Stop
                    // before acknowledging the subsequent checkpoint blob.
                    handle.disconnect().await;
                    break;
                }
                acknowledge(&handle, &mut seq, kv.id).await;
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                assert!(!completed, "disconnect before the completed checkpoint");
                checkpoints += 1;
                if !state.pending_tool_calls.is_empty() {
                    staged = Some(state);
                }
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                executions += 1;
                deferred_exec = Some(exec);
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::ToolCallCompleted(update)) =
                    update.message
                {
                    assert!(!completed);
                    live_card = update.tool_call;
                    completed = true;
                }
            }
            _ => {}
        }
        // The execution request and the staged checkpoint are published
        // independently. Let Cursor receive both before returning a result.
        if staged.is_some() {
            if let Some(exec) = deferred_exec.take() {
                if tool == Tool::Shell {
                    assert!(matches!(
                        exec.message,
                        Some(pb::exec_server_message::Message::ShellStreamArgs(_))
                    ));
                    for event in [
                        pb::shell_stream::Event::Stdout(pb::ShellStreamStdout {
                            data: "SHELL_STDOUT_172\n".into(),
                        }),
                        pb::shell_stream::Event::Stderr(pb::ShellStreamStderr {
                            data: "SHELL_STDERR_172\n".into(),
                        }),
                        pb::shell_stream::Event::Exit(pb::ShellStreamExit::default()),
                    ] {
                        send(&handle, &mut seq, shell_event(exec.id, event)).await;
                    }
                    send(
                        &handle,
                        &mut seq,
                        pb::AgentClientMessage {
                            message: Some(
                                pb::agent_client_message::Message::ExecClientControlMessage(
                                    pb::ExecClientControlMessage {
                                        message: Some(
                                            pb::exec_client_control_message::Message::StreamClose(
                                                pb::ExecClientStreamClose { id: exec.id },
                                            ),
                                        ),
                                    },
                                ),
                            ),
                        },
                    )
                    .await;
                } else if tool == Tool::Grep {
                    assert!(matches!(
                        exec.message,
                        Some(pb::exec_server_message::Message::GrepArgs(_))
                    ));
                    let success = pb::GrepSuccess {
                        pattern: "needle".into(),
                        path: "/workspace".into(),
                        active_editor_result: Some(pb::GrepUnionResult {
                            result: Some(pb::grep_union_result::Result::Files(
                                pb::GrepFilesResult {
                                    files: vec!["src/FOUND_172.rs".into()],
                                    total_files: 1,
                                    ..Default::default()
                                },
                            )),
                        }),
                        ..Default::default()
                    };
                    send(
                        &handle,
                        &mut seq,
                        pb::AgentClientMessage {
                            message: Some(pb::agent_client_message::Message::ExecClientMessage(
                                pb::ExecClientMessage {
                                    id: exec.id,
                                    message: Some(pb::exec_client_message::Message::GrepResult(
                                        pb::GrepResult {
                                            result: Some(pb::grep_result::Result::Success(success)),
                                        },
                                    )),
                                    ..Default::default()
                                },
                            )),
                        },
                    )
                    .await;
                } else if tool == Tool::Task {
                    assert!(matches!(
                        exec.message,
                        Some(pb::exec_server_message::Message::SubagentArgs(_))
                    ));
                    let result = pb::SubagentSuccess {
                        agent_id: "task-child".into(),
                        ..Default::default()
                    };
                    send(
                        &handle,
                        &mut seq,
                        pb::AgentClientMessage {
                            message: Some(pb::agent_client_message::Message::ExecClientMessage(
                                pb::ExecClientMessage {
                                    id: exec.id,
                                    message: Some(
                                        pb::exec_client_message::Message::SubagentResult(
                                            pb::SubagentResult {
                                                result: Some(pb::subagent_result::Result::Success(
                                                    result,
                                                )),
                                            },
                                        ),
                                    ),
                                    ..Default::default()
                                },
                            )),
                        },
                    )
                    .await;
                } else {
                    assert!(matches!(
                        exec.message,
                        Some(pb::exec_server_message::Message::ReadArgs(_))
                    ));
                    send(&handle, &mut seq, read_result(exec.id)).await;
                }
            }
        }
    }
    assert_eq!(executions, 1);
    assert!(checkpoints > 0);
    assert_eq!(provider.requests().len(), 1);
    let conversation = ConversationId::new("conversation");
    let committed = store.load_current_messages(&conversation).await.unwrap();
    let results = committed
        .iter()
        .filter_map(|message| match &message.content {
            MessageContent::ToolResult(result) => Some(result),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(results.len(), 1);
    assert!(!results[0].is_error);
    let expected_result = results[0].clone();
    if tool == Tool::Shell {
        assert!(expected_result.content.contains("SHELL_STDOUT_172\n"));
        assert!(expected_result.content.contains("SHELL_STDERR_172\n"));
    } else if tool == Tool::Task {
        assert_eq!(expected_result.call_id, "task-1");
    } else if tool == Tool::Grep {
        assert!(expected_result.content.contains("src/FOUND_172.rs"));
    } else {
        assert_eq!(expected_result.content, "READ_RESULT_172");
    }
    tokio::time::timeout(Duration::from_secs(10), first.shutdown())
        .await
        .unwrap();
    drop(output);
    drop(handle);
    drop(first);
    drop(store);

    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert!(reopened
        .load_current_messages(&conversation)
        .await
        .unwrap()
        .starts_with(&committed));
    let resumed = registry(reopened.clone(), &provider);
    let mut staged = original.or(staged);
    if resume == ResumeState::OtherRequest {
        // Keep the checkpoint and its contents intact but break ownership.
        let updated = sqlx::query(
            "UPDATE runs SET cursor_request_id='different' WHERE cursor_request_id='first-run'",
        )
        .execute(reopened.pool())
        .await
        .unwrap();
        assert_eq!(updated.rows_affected(), 1);
    }
    let must_dispatch = matches!(resume, ResumeState::OtherRequest | ResumeState::ChangedPath);
    if resume == ResumeState::ChangedPath {
        let pending = &mut staged.as_mut().unwrap().pending_tool_calls[0];
        assert!(pending.contains("/tmp/a"));
        *pending = pending.replace("/tmp/a", "/tmp/b");
    }
    // A reconnect can resend the last staged checkpoint even after recovery.
    let attempts = if resume == ResumeState::LaterTurn {
        3
    } else {
        2
    };
    for attempt in 0..attempts {
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: format!("resumed-{attempt}"),
            },
            ModelEvent::TextStart,
            ModelEvent::TextDelta(format!("RESUMED_ANSWER_{attempt}")),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]);
        let id = format!("resume-{attempt}");
        let handle = resumed.get_or_create(&id).await.unwrap();
        let mut output = handle.subscribe();
        let mut request = resume_request(pb::ConversationStateStructure::default());
        let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
            unreachable!()
        };
        run.conversation_state = if resume == ResumeState::Omitted {
            None
        } else {
            staged.clone()
        };
        run.run_id = Some(id);
        if resume == ResumeState::LaterTurn && attempt == 1 {
            request = next_user_request();
        }
        let mut seq = 0;
        let mut final_state = None;
        send(&handle, &mut seq, request).await;
        loop {
            let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
                .await
                .unwrap()
                .unwrap();
            let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            if flags & connect::END_STREAM_FLAG != 0 {
                assert!(!must_dispatch, "unmatched Read was skipped");
                assert_eq!(payload.as_ref(), b"{}");
                break;
            }
            match pb::AgentServerMessage::decode(payload).unwrap().message {
                Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                    acknowledge(&handle, &mut seq, kv.id).await;
                }
                Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                    final_state = Some(state);
                }
                Some(pb::agent_server_message::Message::ExecServerMessage(exec))
                    if must_dispatch =>
                {
                    let Some(pb::exec_server_message::Message::ReadArgs(args)) = exec.message
                    else {
                        panic!("expected the new Read");
                    };
                    assert_eq!(
                        args.path,
                        if resume == ResumeState::ChangedPath {
                            "/tmp/b"
                        } else {
                            "/tmp/a"
                        }
                    );
                    assert_eq!(provider.requests().len(), 1);
                    handle.disconnect().await;
                    resumed.shutdown().await;
                    return;
                }
                Some(pb::agent_server_message::Message::ExecServerMessage(_)) => {
                    panic!("a committed tool must not execute on resume");
                }
                _ => {}
            }
        }
        assert_restored_steps(
            &reopened,
            &final_state.unwrap(),
            live_card.as_ref().unwrap(),
        )
        .await;
        let requests = provider.requests();
        assert_eq!(requests.len(), attempt + 2);
        let history = &requests.last().unwrap().history;
        if matches!(
            resume,
            ResumeState::Pending | ResumeState::UpdatedContext | ResumeState::EarlierContext
        ) {
            assert_eq!(
                history.last().unwrap().message_id,
                format!("resume-prompt:resume-{attempt}"),
                "a fully recovered batch has no pending tool to advance the turn"
            );
        }
        if matches!(
            resume,
            ResumeState::UpdatedContext | ResumeState::EarlierContext
        ) {
            assert_eq!(
                serde_json::to_string(history)
                    .unwrap()
                    .matches("RECOVERY_SNAPSHOT")
                    .count(),
                1
            );
        }
        if resume == ResumeState::LaterTurn && attempt == 2 {
            assert!(history.starts_with(&requests[0].history));
            let encoded = serde_json::to_string(history).unwrap();
            assert!(!encoded.contains("OTHER_USER_QUESTION"));
            assert!(!encoded.contains("RESUMED_ANSWER_1"));
        } else {
            assert!(history.starts_with(&requests[attempt].history));
        }
        if resume == ResumeState::LaterTurn && attempt == 1 {
            assert!(serde_json::to_string(history)
                .unwrap()
                .contains("OTHER_USER_QUESTION"));
        }
        if attempt == 1 {
            assert_eq!(
                serde_json::to_string(history)
                    .unwrap()
                    .matches("RESUMED_ANSWER_0")
                    .count(),
                1,
                "resending the original batch lost the first resumed answer"
            );
        }
        let results = history
            .iter()
            .filter_map(|message| match &message.content {
                ProjectedContent::ToolResult(result) => Some(result),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(results, vec![&expected_result]);
        assert_eq!(
            serde_json::to_string(history)
                .unwrap()
                .matches("COMPLETED_TEXT_172")
                .count(),
            1
        );
        assert!(reopened
            .load_current_messages(&conversation)
            .await
            .unwrap()
            .starts_with(&committed));
    }
    resumed.shutdown().await;
}
