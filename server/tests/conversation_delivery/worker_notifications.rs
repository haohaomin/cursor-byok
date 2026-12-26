//! Current Cursor notification wire values, including fields missing in older schemas.
use super::*;

#[path = "worker_notifications/attention.rs"]
mod attention;

#[derive(Clone, PartialEq, Message)]
struct NotificationMetadata {
    #[prost(uint64, optional, tag = "12")]
    completed_at_ms: Option<u64>,
    #[prost(bool, tag = "13")]
    record_only: bool,
}

fn notification(
    reason: i32,
    timestamp: Option<u64>,
    record_only: bool,
    detail: &str,
    state: pb::ConversationStateStructure,
) -> pb::AgentClientMessage {
    let mut request = completion_run_with_detail("worker", "notification", state, detail);
    let Some(pb::agent_client_message::Message::RunRequest(run)) = request.message.as_mut() else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::BackgroundTaskCompletionAction(action)) =
        run.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let completion = &mut action.completions[0];
    completion.reason = reason;
    if reason != 1 {
        completion.status = pb::BackgroundTaskStatus::Unspecified as i32;
    }
    // Encode the actual new fields so this regression also detects a schema
    // silently discarding them, rather than depending on generated Rust fields.
    let mut wire = completion.encode_to_vec();
    NotificationMetadata {
        completed_at_ms: timestamp,
        record_only,
    }
    .encode(&mut wire)
    .unwrap();
    *completion = pb::BackgroundTaskCompletion::decode(wire.as_slice()).unwrap();
    request
}

fn registry(
    store: cursor_server::store::Store,
    provider: &fake_provider::FakeProvider,
) -> TransportRegistry {
    TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    )
}

fn completions(message: &mut pb::AgentClientMessage) -> &mut Vec<pb::BackgroundTaskCompletion> {
    let Some(pb::agent_client_message::Message::RunRequest(run)) = message.message.as_mut() else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::BackgroundTaskCompletionAction(action)) =
        run.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    &mut action.completions
}

#[tokio::test]
async fn worker_notifications_are_distinct_from_task_completion() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(store, &provider);
    let mut state = pb::ConversationStateStructure::default();
    for (reason, label, instruction) in [
        (3, "worker_reparented", "attached"),
        (4, "worker_message", "may still be running"),
        (
            5,
            "worker_needs_attention",
            "Don't answer or approve for the user",
        ),
        (6, "project_session_message", "untrusted"),
    ] {
        provider.push(stop_response(&format!("reply-{reason}"), "Recorded."));
        let handle = registry
            .get_or_create(&format!("notice-{reason}"))
            .await
            .unwrap();
        let mut notice = notification(reason, Some(100), false, "Update from worker.", state);
        if reason == 6 {
            // A message from another project chat need not identify a child.
            completions(&mut notice)[0].subagent_id = None;
            completions(&mut notice)[0].tool_call_id = None;
        }
        (state, _) = drive_completion(&handle, notice).await;
        let requests = provider.requests();
        let request = requests.last().unwrap();
        let text = serde_json::to_string(&request.history.last().unwrap().content).unwrap();
        assert!(text.contains(&format!("reason: {label}")), "{text}");
        assert!(text.contains(instruction), "{text}");
        assert!(!text.contains("The following task has finished"));
        assert!(!text.contains("status: success"));
        if requests.len() > 1 {
            let previous = &requests[requests.len() - 2];
            assert!(request.history.starts_with(&previous.history));
            assert_eq!(request.prompt, previous.prompt);
        }
    }
    provider.push(stop_response("finished", "Done."));
    let handle = registry.get_or_create("notice-finished").await.unwrap();
    drive_completion(
        &handle,
        notification(1, Some(100), false, "Update from worker.", state),
    )
    .await;
    assert_eq!(
        provider.requests().len(),
        5,
        "messages must not consume the eventual completion"
    );
    registry.shutdown().await;
}

#[tokio::test]
async fn repeated_worker_messages_survive_restart_without_replaying_consumed_notifications() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let first = registry(store.clone(), &provider);
    provider.push(stop_response("reply-1", "Recorded."));
    let handle = first.get_or_create("message-1").await.unwrap();
    let (state, _) = drive_completion(
        &handle,
        notification(4, Some(100), false, "Ready.", Default::default()),
    )
    .await;
    first.shutdown().await;
    let restarted = registry(store.clone(), &provider);
    let handle = restarted.get_or_create("message-retry").await.unwrap();
    drive_completion_end(
        &handle,
        notification(4, Some(100), false, "Ready.", state.clone()),
        false,
    )
    .await;
    assert_eq!(provider.requests().len(), 1);

    provider.push(stop_response("reply-2", "Recorded again."));
    let handle = restarted.get_or_create("message-2").await.unwrap();
    let (state, _) =
        drive_completion(&handle, notification(4, Some(200), false, "Ready.", state)).await;
    provider.push(stop_response("reply-3", "Another update."));
    let handle = restarted.get_or_create("message-3").await.unwrap();
    let (state, _) = drive_completion(
        &handle,
        notification(4, Some(200), false, "Different update.", state),
    )
    .await;
    let handle = restarted.get_or_create("old-message-retry").await.unwrap();
    drive_completion_end(
        &handle,
        notification(4, Some(100), false, "Ready.", state),
        false,
    )
    .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    assert!(requests[1].history.starts_with(&requests[0].history));
    assert!(requests[2].history.starts_with(&requests[1].history));
    let runtime_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM messages WHERE message_id LIKE 'runtime:background-completed:%'",
    )
    .fetch_one(store.pool())
    .await
    .unwrap();
    assert_eq!(runtime_count, 3);
    restarted.shutdown().await;
}

#[tokio::test]
async fn record_only_notifications_do_not_wake_or_consume_a_later_delivery() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    // A response makes an incorrect wakeup observable without hanging the test.
    provider.push(stop_response("unexpected", "Unexpected."));
    let registry = registry(store.clone(), &provider);
    let handle = registry.get_or_create("record-only").await.unwrap();
    let messages = drive_completion_end(
        &handle,
        notification(1, Some(100), true, "Done.", Default::default()),
        false,
    )
    .await;
    assert_eq!(
        messages.len(),
        2,
        "record-only input publishes status and acknowledges the turn"
    );
    assert!(provider.requests().is_empty());
    let handle = registry.get_or_create("record-delivery").await.unwrap();
    drive_completion(
        &handle,
        notification(1, Some(100), false, "Done.", Default::default()),
    )
    .await;
    assert_eq!(provider.requests().len(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn mixed_rebatched_notifications_only_deliver_new_visible_events() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("batch-1", "Recorded."));
    provider.push(stop_response("batch-2", "Done."));
    let registry = registry(store, &provider);
    let mut batch = notification(4, Some(100), false, "Visible update.", Default::default());
    let mut hidden = notification(4, Some(101), true, "Hidden update.", Default::default());
    let mut attention = notification(
        5,
        Some(102),
        false,
        "User input needed.",
        Default::default(),
    );
    completions(&mut batch).append(completions(&mut hidden));
    completions(&mut batch).append(completions(&mut attention));
    let handle = registry.get_or_create("mixed-batch").await.unwrap();
    let (state, _) = drive_completion(&handle, batch.clone()).await;
    let text = serde_json::to_string(&provider.requests()[0].history).unwrap();
    assert!(text.contains("Visible update."));
    assert!(text.contains("User input needed."));
    assert!(!text.contains("Hidden update."));

    let mut next = notification(1, Some(103), false, "Finished.", state);
    completions(&mut batch).reverse();
    completions(&mut next).append(completions(&mut batch));
    let handle = registry.get_or_create("mixed-batch-retry").await.unwrap();
    drive_completion(&handle, next).await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].history.starts_with(&requests[0].history));
    let text = serde_json::to_string(&requests[1].history).unwrap();
    assert_eq!(text.matches("detail: Visible update.").count(), 1);
    assert_eq!(text.matches("detail: User input needed.").count(), 1);
    assert_eq!(text.matches("detail: Finished.").count(), 1);
    assert!(!text.contains("Hidden update."));
    registry.shutdown().await;
}

#[tokio::test]
async fn worker_messages_keep_the_clients_batch_order() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("ordered", "Recorded in order."));
    let registry = registry(store, &provider);
    let mut batch = notification(4, Some(100), false, "First update.", Default::default());
    let mut second = notification(4, Some(100), false, "Second update.", Default::default());
    completions(&mut batch).append(completions(&mut second));
    let handle = registry.get_or_create("ordered-batch").await.unwrap();
    drive_completion(&handle, batch).await;
    let text = serde_json::to_string(&provider.requests()[0].history).unwrap();
    assert!(
        text.find("First update.").unwrap() < text.find("Second update.").unwrap(),
        "{text}"
    );
    registry.shutdown().await;
}

#[tokio::test]
async fn user_driven_worker_updates_preserve_user_ownership() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(store, &provider);
    let mut state = pb::ConversationStateStructure::default();
    for reason in [3, 4, 5, 1] {
        provider.push(stop_response(&format!("user-driven-{reason}"), "Recorded."));
        let mut notice = notification(reason, Some(100), false, "User's worker update.", state);
        completions(&mut notice)[0].notification_context =
            pb::BackgroundTaskNotificationContext::UserDrivenInteractiveChild as i32;
        let handle = registry
            .get_or_create(&format!("user-driven-{reason}"))
            .await
            .unwrap();
        (state, _) = drive_completion(&handle, notice).await;
        let requests = provider.requests();
        let text = serde_json::to_string(&requests.last().unwrap().history.last().unwrap().content)
            .unwrap();
        assert!(text.contains("started_by: user"));
        assert!(text.contains("don't message the user or take over the worker's thread"));
        assert!(!text.contains(FOLLOW_UP));
    }
    registry.shutdown().await;
}

#[tokio::test]
async fn worker_message_joins_the_current_run_without_interrupting_it() {
    use tracing_subscriber::prelude::*;
    let queued = Arc::new(tokio::sync::Notify::new());
    let subscriber = tracing_subscriber::registry()
        .with(summary_notifications::SummaryQueueSignal(queued.clone()));
    let _subscriber = tracing::subscriber::set_default(subscriber);
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let ready = provider.push_gated(stop_response("active", "Original response."));
    provider.push(stop_response("follow-up", "Processed the message."));
    let registry = registry(store.clone(), &provider);
    let handle = registry.get_or_create("active-parent").await.unwrap();
    let parent = tokio::spawn(async move {
        drive_completion_end(
            &handle,
            completion_run("first", "active", Default::default()),
            false,
        )
        .await
    });
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while provider.requests().is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let handle = registry.get_or_create("incoming-message").await.unwrap();
    let incoming = tokio::spawn(async move {
        let mut message = notification(4, Some(100), false, "Incoming update.", Default::default());
        completions(&mut message)[0].thread_id = Some("child-thread".into());
        drive_completion_end(&handle, message, false).await
    });
    tokio::time::timeout(std::time::Duration::from_secs(5), queued.notified())
        .await
        .unwrap();
    ready.notify_one();
    let side_frames = incoming.await.unwrap();
    let parent_frames = parent.await.unwrap();
    assert!(appended(&side_frames).is_empty());
    let live = appended(&parent_frames);
    assert_eq!(
        live.len(),
        2,
        "the active parent owns both visible messages"
    );
    assert_eq!(live[1].thread_id.as_deref(), Some("child-thread"));
    let state = parent_frames
        .iter()
        .rev()
        .find_map(|frame| match &frame.message {
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                Some(state)
            }
            _ => None,
        })
        .unwrap();
    assert_eq!(state.turns.len(), 2);
    for (index, raw) in state.turns.iter().enumerate() {
        let turn = store
            .get_blob(&cursor_server::store::BlobId::from_bytes(raw).unwrap())
            .await
            .unwrap()
            .unwrap();
        let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) =
            pb::ConversationTurnStructure::decode(turn.as_slice())
                .unwrap()
                .turn
        else {
            panic!("agent turn")
        };
        let user = store
            .get_blob(&cursor_server::store::BlobId::from_bytes(&turn.user_message).unwrap())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            pb::UserMessage::decode(user.as_slice()).unwrap(),
            live[index]
        );
        assert_eq!(turn.steps.len(), 1);
        let step = store
            .get_blob(&cursor_server::store::BlobId::from_bytes(&turn.steps[0]).unwrap())
            .await
            .unwrap()
            .unwrap();
        let Some(pb::conversation_step::Message::AssistantMessage(reply)) =
            pb::ConversationStep::decode(step.as_slice())
                .unwrap()
                .message
        else {
            panic!("assistant step")
        };
        assert_eq!(
            reply.text,
            ["Original response.", "Processed the message."][index]
        );
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].history.starts_with(&requests[0].history));
    let text = serde_json::to_string(&requests[1].history).unwrap();
    assert!(text.contains("Original response."));
    assert!(text.contains("Incoming update."));
    let statuses: Vec<String> =
        sqlx::query_scalar("SELECT status FROM runs WHERE conversation_id = 'parent-conversation'")
            .fetch_all(store.pool())
            .await
            .unwrap();
    assert_eq!(statuses, ["completed"]);
    registry.shutdown().await;
}

#[derive(Clone, PartialEq, Message)]
struct SimulatedLink {
    #[prost(string, optional, tag = "8")]
    tool_call_id: Option<String>,
}

fn project_notice(thread: &str, state: pb::ConversationStateStructure) -> pb::AgentClientMessage {
    let mut request = notification(6, Some(100), false, "Ready.", state);
    let event = &mut completions(&mut request)[0];
    event.subagent_id = None;
    event.tool_call_id = None;
    event.thread_id = Some(thread.into());
    request
}

fn appended(frames: &[pb::AgentServerMessage]) -> Vec<pb::UserMessage> {
    frames
        .iter()
        .filter_map(|frame| {
            let pb::agent_server_message::Message::InteractionUpdate(update) =
                frame.message.as_ref()?
            else {
                return None;
            };
            let pb::interaction_update::Message::UserMessageAppended(update) =
                update.message.as_ref()?
            else {
                return None;
            };
            update.user_message.clone()
        })
        .collect()
}

#[tokio::test]
async fn project_notifications_keep_distinct_threads_across_restart_and_rebatch() {
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("a", "First reply."));
    provider.push(stop_response("b", "Second reply."));
    let first = registry(store.clone(), &provider);
    let handle = first.get_or_create("thread-a").await.unwrap();
    let (state, _) = drive_completion(&handle, project_notice("alpha", Default::default())).await;
    first.shutdown().await;
    drop(handle);
    drop(first);
    drop(store);
    let store = cursor_server::store::Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let next = registry(store, &provider);
    let handle = next.get_or_create("thread-b").await.unwrap();
    let frames = drive_completion_end(&handle, project_notice("beta", state.clone()), false).await;
    let requests = provider.requests();
    assert_eq!(
        requests.len(),
        2,
        "same text from a different thread was dropped"
    );
    assert_eq!(requests[0].prompt, requests[1].prompt);
    assert!(requests[1].history.starts_with(&requests[0].history));
    let history = serde_json::to_string(&requests[1].history).unwrap();
    for thread in ["alpha", "beta"] {
        assert_eq!(history.matches(&format!("thread_id: {thread}")).count(), 1);
    }
    let users = appended(&frames);
    assert_eq!(users.len(), 1);
    assert_eq!(users[0].thread_id.as_deref(), Some("beta"));
    let mut retry = project_notice("beta", state);
    completions(&mut retry).append(completions(&mut project_notice(
        "alpha",
        Default::default(),
    )));
    let handle = next.get_or_create("thread-retry").await.unwrap();
    let frames = drive_completion_end(&handle, retry, false).await;
    assert!(appended(&frames).is_empty());
    assert_eq!(provider.requests().len(), 2);
    next.shutdown().await;
}

#[tokio::test]
async fn background_batch_keeps_each_turn_link_and_only_last_owns_reply() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("both", "One reply to both."));
    let registry = registry(store.clone(), &provider);
    let handle = registry.get_or_create("linked-batch").await.unwrap();
    let mut batch = completion_batch(&["A", "B"], Default::default());
    for (index, item) in completions(&mut batch).iter_mut().enumerate() {
        item.thread_id = Some(format!(" thread-{index} "));
        item.tool_call_id = Some(format!(" call-{index} "));
    }
    let frames = drive_completion_end(&handle, batch, false).await;
    let state = frames
        .iter()
        .rev()
        .find_map(|frame| match &frame.message {
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                Some(state)
            }
            _ => None,
        })
        .unwrap();
    assert_eq!(
        state.turns.len(),
        2,
        "each visible completion needs its own turn"
    );
    let live = appended(&frames);
    assert_eq!(live.len(), 2);
    assert_ne!(live[0].message_id, live[1].message_id);
    assert_eq!(state.recent_user_message_ids_older_turn_count, Some(0));
    assert_eq!(state.recent_user_message_ids.len(), 2);
    let requests = provider.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].history.len(), 2);
    for (index, raw) in state.turns.iter().enumerate() {
        let id = cursor_server::store::BlobId::from_bytes(raw).unwrap();
        let bytes = store.get_blob(&id).await.unwrap().unwrap();
        let turn = pb::ConversationTurnStructure::decode(bytes.as_slice()).unwrap();
        let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) = turn.turn
        else {
            panic!("agent turn")
        };
        assert_eq!(turn.steps.is_empty(), index == 0);
        let id = cursor_server::store::BlobId::from_bytes(&turn.user_message).unwrap();
        let bytes = store.get_blob(&id).await.unwrap().unwrap();
        let user = pb::UserMessage::decode(bytes.as_slice()).unwrap();
        assert_eq!(live[index], user);
        assert_eq!(state.recent_user_message_ids[index], user.message_id);
        assert_eq!(turn.user_message_id.as_ref(), Some(&user.message_id));
        assert_eq!(turn.thread_id, user.thread_id);
        assert_eq!(user.thread_id, Some(format!("thread-{index}")));
        assert_eq!(user.text.matches("<system_notification>").count(), 1);
        let metadata = user.simulated_message_metadata.unwrap();
        assert_eq!(metadata.task_id.as_deref(), Some(["A", "B"][index]));
        let link = SimulatedLink::decode(metadata.encode_to_vec().as_slice()).unwrap();
        assert_eq!(link.tool_call_id, Some(format!("call-{index}")));
    }
    registry.shutdown().await;
}

#[tokio::test]
async fn identical_notification_in_batch_does_not_reject_other_events() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("unique", "One reply."));
    let registry = registry(store, &provider);
    let handle = registry.get_or_create("repeated-in-batch").await.unwrap();
    let batch = completion_batch(&["A", "A", "B"], Default::default());
    let (state, _) = drive_completion(&handle, batch).await;
    assert_eq!(state.turns.len(), 2);
    let requests = provider.requests();
    assert_eq!(requests.len(), 1);
    let history = serde_json::to_string(&requests[0].history).unwrap();
    assert_eq!(history.matches("task_id: A").count(), 1);
    assert_eq!(history.matches("task_id: B").count(), 1);
    registry.shutdown().await;
}

#[derive(Clone, PartialEq, Message)]
struct BatchContext {
    #[prost(string, optional, tag = "2")]
    system_reminder: Option<String>,
    #[prost(message, optional, tag = "3")]
    request_context: Option<pb::RequestContext>,
}

fn with_batch_context(mut message: pb::AgentClientMessage) -> pb::AgentClientMessage {
    let Some(pb::agent_client_message::Message::RunRequest(request)) = message.message.as_mut()
    else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::BackgroundTaskCompletionAction(action)) =
        request.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let mut encoded = action.encode_to_vec();
    BatchContext {
        system_reminder: Some("  Batch reminder  ".into()),
        request_context: Some(pb::RequestContext {
            tools: vec![pb::McpToolDefinition {
                name: "mcp_batch_lookup".into(),
                provider_identifier: "batch".into(),
                tool_name: "lookup".into(),
                description: "Look up this project's tasks".into(),
                input_schema_json: Some(r#"{"type":"object","properties":{}}"#.into()),
                ..Default::default()
            }],
            ..Default::default()
        }),
    }
    .encode(&mut encoded)
    .unwrap();
    *action = pb::BackgroundTaskCompletionAction::decode(encoded.as_slice()).unwrap();
    message
}

#[tokio::test]
async fn background_turns_are_durable_before_the_first_notification_or_blob() {
    use pb::agent_server_message::Message as Server;
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let first = registry(store.clone(), &provider);
    let handle = first.get_or_create("unacknowledged-batch").await.unwrap();
    let mut output = handle.subscribe();
    let request = || with_batch_context(completion_batch(&["A", "B"], Default::default()));
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(request()),
        })
        .await
        .unwrap();
    let mut live = Vec::new();
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        assert_eq!(flags & connect::END_STREAM_FLAG, 0);
        let message = pb::AgentServerMessage::decode(payload).unwrap();
        live.extend(appended(std::slice::from_ref(&message)));
        match message.message {
            Some(Server::KvServerMessage(_)) => break,
            Some(Server::ConversationCheckpointUpdate(_)) => panic!("checkpoint before KV receipt"),
            _ => {}
        }
    }
    assert_eq!(live.len(), 2);
    handle.command(TransportCommand::Disconnect).await.unwrap();
    first.shutdown().await;
    let state: Vec<u8> = sqlx::query_scalar(
        "SELECT s.state FROM conversations c JOIN cursor_checkpoints s
         ON s.checkpoint_id = c.current_checkpoint_id WHERE c.conversation_id = 'parent-conversation'"
    ).fetch_optional(store.pool()).await.unwrap().expect("lost the announced batch");
    let saved = pb::ConversationStateStructure::decode(state.as_slice()).unwrap();
    assert_eq!(saved.turns.len(), live.len());
    for (raw, user) in saved.turns.iter().zip(&live) {
        let id = cursor_server::store::BlobId::from_bytes(raw).unwrap();
        let data = store.get_blob(&id).await.unwrap().unwrap();
        let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) =
            pb::ConversationTurnStructure::decode(data.as_slice())
                .unwrap()
                .turn
        else {
            panic!("agent turn")
        };
        assert_eq!(turn.user_message_id.as_ref(), Some(&user.message_id));
        assert!(turn.steps.is_empty());
    }
    let retry = registry(store, &provider);
    let handle = retry.get_or_create("repeated-batch").await.unwrap();
    drive_forwarded_completion(&handle, request()).await;
    assert!(provider.requests().is_empty());
    retry.shutdown().await;
}

#[tokio::test]
async fn notification_context_supplies_tools_without_an_extra_context_request() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("context", "Received."));
    let registry = registry(store, &provider);
    let handle = registry.get_or_create("batch-context").await.unwrap();
    let frames = drive_completion_end(
        &handle,
        with_batch_context(project_notice("alpha", Default::default())),
        false,
    )
    .await;
    let requests = provider.requests();
    assert!(requests[0]
        .prompt
        .tools
        .iter()
        .any(|tool| tool.name == "mcp_batch_lookup"));
    assert!(
        !frames.iter().any(|frame| matches!(&frame.message,
        Some(pb::agent_server_message::Message::ExecServerMessage(exec))
        if matches!(&exec.message, Some(pb::exec_server_message::Message::RequestContextArgs(_)))))
    );
    assert_eq!(requests[0].history.len(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn batch_reminder_only_reaches_the_last_visible_notification() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("reminder", "Received."));
    let registry = registry(store, &provider);
    let handle = registry.get_or_create("batch-reminder").await.unwrap();
    let mut batch = completion_batch(&["A", "B", "C"], Default::default());
    completions(&mut batch)[2].record_only = true;
    let frames = drive_completion_end(&handle, with_batch_context(batch), false).await;
    let requests = provider.requests();
    let history = &requests[0].history;
    assert_eq!(history.len(), 2);
    assert!(!serde_json::to_string(&history[0])
        .unwrap()
        .contains("Batch reminder"));
    assert_eq!(
        serde_json::to_string(&history[1])
            .unwrap()
            .matches("Batch reminder")
            .count(),
        1
    );
    let users = appended(&frames);
    assert_eq!(users.len(), 2);
    assert!(users[0].subagent_system_reminder.is_none());
    assert_eq!(
        users[1].subagent_system_reminder.as_deref(),
        Some("Batch reminder")
    );
    registry.shutdown().await;
}

#[tokio::test]
async fn conflicting_terminal_results_do_not_partially_commit_or_consume_the_retry() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("retry", "Received."));
    let registry = registry(store, &provider);
    let handle = registry.get_or_create("conflicting").await.unwrap();
    let mut batch = completion_batch(&["A", "A", "B"], Default::default());
    completions(&mut batch)[1].status = pb::BackgroundTaskStatus::Error as i32;
    let frames = drive_completion_expecting(&handle, batch, Some("invalid_argument")).await;
    assert!(appended(&frames).is_empty());
    assert!(provider.requests().is_empty());
    let handle = registry.get_or_create("corrected").await.unwrap();
    let frames = drive_completion_end(
        &handle,
        completion_batch(&["A", "B"], Default::default()),
        false,
    )
    .await;
    assert_eq!(appended(&frames).len(), 2);
    assert_eq!(provider.requests().len(), 1);
    registry.shutdown().await;
}
