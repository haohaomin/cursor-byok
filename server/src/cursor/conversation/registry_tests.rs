//! Exercise the final-payload/notification ordering without a provider timing race.
use super::*;
use crate::cursor::{
    checkpoint::subagents,
    prompting::PromptAssets,
    protocol::{connect, proto::agent::v1 as pb},
    transport::TransportRegistry,
};
use crate::{model::ModelInvocation, provider::ProviderStream};
use prost::Message;

struct NoProvider;
impl Provider for NoProvider {
    fn stream(&self, _: ModelInvocation, _: tokio_util::sync::CancellationToken) -> ProviderStream {
        panic!("status publication must not call the model")
    }
}

#[tokio::test]
async fn live_delivery_is_queued_before_receipts_are_awaited() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let registry = ConversationRegistry::new(
        store,
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
        WebCache::default(),
        None,
        None,
    );
    let conversation = ConversationId::new("ordered");
    let run_id = RunId::new("active");
    let (mut port, _core, handle) = crate::run::channel(run_id.clone(), 4);
    assert!(
        registry
            .activate(
                conversation.clone(),
                run_id.clone(),
                handle,
                CancellationToken::new(),
                CancellationToken::new(),
                super::Activation::Replace
            )
            .await
    );
    let compiled = |id: &str| CompiledMessages {
        event_id: id.into(),
        target_run_id: None,
        messages: Vec::new(),
        delivery: MessageDelivery::BreakMessages,
        turn_users: Vec::new(),
    };
    let first = registry
        .queue_delivery(&conversation, compiled("first"), None)
        .await;
    let second = registry
        .queue_delivery(&conversation, compiled("second"), None)
        .await;
    let crate::run::RunCommand::BreakMessages(first_batch) = port.commands.try_recv().unwrap()
    else {
        panic!("expected first batch")
    };
    let crate::run::RunCommand::BreakMessages(second_batch) = port.commands.try_recv().unwrap()
    else {
        panic!("expected second batch")
    };
    assert_eq!(first_batch.event_id, "first");
    assert_eq!(second_batch.event_id, "second");
    second_batch.complete(CommandResult::Applied);
    first_batch.complete(CommandResult::Applied);
    assert_eq!(second.await, CommandResult::Applied);
    assert_eq!(first.await, CommandResult::Applied);
    // Closing-run deliveries also enter the pending queue before observation.
    port.phase.begin_finalizing();
    let third = registry
        .queue_delivery(&conversation, compiled("third"), None)
        .await;
    let fourth = registry
        .queue_delivery(&conversation, compiled("fourth"), None)
        .await;
    registry.forget(&conversation, &run_id).await;
    let pending = registry.take_pending(&conversation).await;
    assert_eq!(
        pending
            .iter()
            .map(|batch| batch.event_id.as_str())
            .collect::<Vec<_>>(),
        ["third", "fourth"]
    );
    assert_eq!(fourth.await, CommandResult::RunClosing);
    assert_eq!(third.await, CommandResult::RunClosing);
}

#[tokio::test]
async fn accepted_batches_survive_replacement_before_receipts_are_polled() {
    let registry = ConversationRegistry::new(
        Store::connect("sqlite::memory:").await.unwrap(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
        WebCache::default(),
        None,
        None,
    );
    let conversation = ConversationId::new("handoff");
    let run_id = RunId::new("old");
    let (mut port, _core, handle) = crate::run::channel(run_id.clone(), 4);
    registry.begin_preparation(&conversation, handle.clone());
    let mut receipts = Vec::new();
    // The first input arrives while the client is preparing context. Promoting
    // that reservation must keep the same delivery queue for the second input.
    for (id, activation) in [
        ("first", Activation::Prepare { compacting: false }),
        ("second", Activation::Replace),
    ] {
        assert!(
            registry
                .activate(
                    conversation.clone(),
                    run_id.clone(),
                    handle.clone(),
                    CancellationToken::new(),
                    CancellationToken::new(),
                    activation,
                )
                .await
        );
        receipts.push(
            registry
                .queue_delivery(
                    &conversation,
                    CompiledMessages {
                        event_id: id.into(),
                        target_run_id: None,
                        messages: Vec::new(),
                        delivery: MessageDelivery::InsertMessages,
                        turn_users: Vec::new(),
                    },
                    None,
                )
                .await,
        );
        let crate::run::RunCommand::InsertMessages(batch) = port.commands.try_recv().unwrap()
        else {
            panic!("expected input batch")
        };
        batch.complete(CommandResult::RunEnded);
    }
    assert!(
        registry.take_pending(&conversation).await.is_empty(),
        "active Run inputs stay with their owner until handoff"
    );
    let stale = registry
        .queue_delivery(
            &conversation,
            CompiledMessages {
                event_id: "stale".into(),
                target_run_id: Some(RunId::new("replaced")),
                messages: Vec::new(),
                delivery: MessageDelivery::BreakMessages,
                turn_users: Vec::new(),
            },
            None,
        )
        .await;
    assert_eq!(stale.await, CommandResult::StaleTarget);
    assert!(port.commands.try_recv().is_err());
    // The new generation can drain after the old core stops, before a caller
    // polls either receipt. Both accepted inputs must already be transferable.
    registry.forget(&conversation, &run_id).await;
    let pending = registry.take_pending(&conversation).await;
    assert_eq!(
        pending
            .iter()
            .map(|batch| batch.event_id.as_str())
            .collect::<Vec<_>>(),
        ["first", "second"]
    );
    for receipt in receipts.into_iter().rev() {
        assert_eq!(receipt.await, CommandResult::RunEnded);
    }
    assert!(
        registry.take_pending(&conversation).await.is_empty(),
        "late receipts cannot requeue consumed inputs"
    );
}

#[tokio::test]
async fn successful_unpolled_receipt_is_not_transferred_again() {
    let registry = ConversationRegistry::new(
        Store::connect("sqlite::memory:").await.unwrap(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
        WebCache::default(),
        None,
        None,
    );
    let conversation = ConversationId::new("success");
    let run_id = RunId::new("finished");
    let (mut port, _core, handle) = crate::run::channel(run_id.clone(), 4);
    assert!(
        registry
            .activate(
                conversation.clone(),
                run_id.clone(),
                handle,
                CancellationToken::new(),
                CancellationToken::new(),
                super::Activation::Replace
            )
            .await
    );
    let receipt = registry
        .queue_delivery(
            &conversation,
            CompiledMessages {
                event_id: "already-delivered".into(),
                target_run_id: None,
                messages: Vec::new(),
                delivery: MessageDelivery::InsertMessages,
                turn_users: Vec::new(),
            },
            None,
        )
        .await;
    let crate::run::RunCommand::InsertMessages(batch) = port.commands.try_recv().unwrap() else {
        panic!("expected input")
    };
    batch.complete(CommandResult::Applied);
    registry.forget(&conversation, &run_id).await;
    assert!(
        registry.take_pending(&conversation).await.is_empty(),
        "successful input must not force pending recovery or another turn"
    );
    assert_eq!(receipt.await, CommandResult::Applied);
}

#[tokio::test]
async fn abandoned_preparation_preserves_transferred_input_for_the_next_owner() {
    let registry = ConversationRegistry::new(
        Store::connect("sqlite::memory:").await.unwrap(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
        WebCache::default(),
        None,
        None,
    );
    let conversation = ConversationId::new("abandoned-preparation");
    assert_eq!(
        registry
            .deliver(
                &conversation,
                CompiledMessages {
                    event_id: "accepted-before-handoff".into(),
                    target_run_id: None,
                    messages: Vec::new(),
                    delivery: MessageDelivery::InsertMessages,
                    turn_users: Vec::new(),
                },
            )
            .await,
        CommandResult::RunEnded
    );
    let run_id = RunId::new("preparing");
    let (port, _core, handle) = crate::run::channel(run_id.clone(), 4);
    let cancelled = handle.cancellation();
    assert!(
        registry
            .activate(
                conversation.clone(),
                run_id.clone(),
                handle,
                CancellationToken::new(),
                CancellationToken::new(),
                super::Activation::Replace,
            )
            .await
    );
    assert!(registry.has_pending(&conversation).await);
    // Preparation can still fail or be superseded while resolving the final
    // checkpoint. No engine has taken responsibility for these messages yet.
    cancelled.cancel();
    drop(port);
    registry.forget(&conversation, &run_id).await;
    let next = registry.take_pending(&conversation).await;
    assert_eq!(
        next.iter()
            .map(|batch| batch.event_id.as_str())
            .collect::<Vec<_>>(),
        ["accepted-before-handoff"],
        "abandoning preparation cannot consume a predecessor's accepted input"
    );
    assert!(registry.take_pending(&conversation).await.is_empty());
}

#[tokio::test]
async fn inherited_batches_are_released_only_by_the_owning_runs_initial_commit() {
    for committed in [false, true] {
        let registry = ConversationRegistry::new(
            Store::connect("sqlite::memory:").await.unwrap(),
            Arc::new(NoProvider),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
            WebCache::default(),
            None,
            None,
        );
        let conversation = ConversationId::new("startup");
        let batch = |event_id: &str| CompiledMessages {
            event_id: event_id.into(),
            target_run_id: None,
            messages: Vec::new(),
            delivery: MessageDelivery::InsertMessages,
            turn_users: Vec::new(),
        };
        registry.deliver(&conversation, batch("inherited")).await;
        let run_id = RunId::new("replacement");
        let (port, _core, handle) = crate::run::channel(run_id.clone(), 4);
        registry
            .activate(
                conversation.clone(),
                run_id.clone(),
                handle,
                CancellationToken::new(),
                CancellationToken::new(),
                super::Activation::Replace,
            )
            .await;
        // A newer batch accepted during preparation must follow inherited input
        // if startup fails. Closing the core gives it an unsuccessful receipt.
        drop(port);
        assert_eq!(
            registry.deliver(&conversation, batch("newer")).await,
            CommandResult::RunEnded
        );
        let inherited = registry.inherit_pending(&conversation, &run_id).await;
        assert_eq!(inherited.len(), 1);
        assert_eq!(inherited[0].input.event_id, "inherited");
        assert!(!registry.has_pending(&conversation).await);
        registry
            .confirm_initial_messages(&conversation, &RunId::new("old"), &["inherited".into()])
            .await;
        if committed {
            registry
                .confirm_initial_messages(&conversation, &run_id, &["inherited".into()])
                .await;
        }
        registry.forget(&conversation, &run_id).await;
        let remaining = registry.take_pending(&conversation).await;
        assert_eq!(
            remaining
                .iter()
                .map(|b| b.event_id.as_str())
                .collect::<Vec<_>>(),
            if committed {
                vec!["newer"]
            } else {
                vec!["inherited", "newer"]
            }
        );
    }
}

#[tokio::test]
async fn only_an_accepted_foreground_request_retires_earlier_candidates() {
    let registry = ConversationRegistry::new(
        Store::connect("sqlite::memory:").await.unwrap(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
        WebCache::default(),
        None,
        None,
    );
    let conversation = ConversationId::new("selection");
    let other = ConversationId::new("separate");
    let candidate = |id: &ConversationId, name: &str| {
        let (_, _, handle) = crate::run::channel(RunId::new(name), 4);
        registry.begin_preparation(id, handle.clone());
        handle
    };
    let activate = |handle: &RunHandle, activation| {
        let finished = CancellationToken::new();
        finished.cancel();
        registry.activate(
            conversation.clone(),
            handle.run_id().clone(),
            handle.clone(),
            finished,
            CancellationToken::new(),
            activation,
        )
    };
    let oldest = candidate(&conversation, "oldest");
    let invalid = candidate(&conversation, "invalid");
    let accepted = candidate(&conversation, "accepted");
    let latest = candidate(&conversation, "latest");
    let unrelated = candidate(&other, "unrelated");
    // A late, still unvalidated reservation must not become the owner that
    // an older request cancels when the older request passes its checks.
    assert!(!activate(&invalid, Activation::Prepare { compacting: false }).await);
    registry.forget(&conversation, invalid.run_id()).await;
    let (_, _, background) = crate::run::channel(RunId::new("background"), 4);
    assert!(activate(&background, Activation::IfIdle).await);
    registry.forget(&conversation, background.run_id()).await;
    assert!(!oldest.cancellation().is_cancelled());
    assert!(activate(&oldest, Activation::Prepare { compacting: false }).await);
    assert!(!activate(&accepted, Activation::Prepare { compacting: false }).await);
    assert!(!activate(&accepted, Activation::AwaitText).await);
    assert!(!oldest.cancellation().is_cancelled());
    assert!(activate(&accepted, Activation::Compact).await);
    assert!(oldest.cancellation().is_cancelled());
    assert!(!latest.cancellation().is_cancelled());
    assert!(!unrelated.cancellation().is_cancelled());
    // An old preflight may already have returned when the newer request wins.
    assert!(!activate(&oldest, Activation::Replace).await);
    latest.cancel();
    assert!(!activate(&latest, Activation::Replace).await);
    assert!(!accepted.cancellation().is_cancelled());
    registry.forget(&conversation, latest.run_id()).await;
    registry.forget(&conversation, accepted.run_id()).await;
    assert!(!registry.inner.preparing.lock().contains_key(&conversation));
    // On an idle conversation an earlier, slow preflight must not take
    // ownership after the next request has already asked for its text.
    let slow = candidate(&conversation, "slow");
    let waiting = candidate(&conversation, "waiting");
    assert!(activate(&waiting, Activation::AwaitText).await);
    assert!(slow.cancellation().is_cancelled());
    assert!(!activate(&slow, Activation::Replace).await);
    assert!(registry.inner.current.lock().await[&conversation].compacting);
    assert!(activate(&waiting, Activation::Replace).await);
    assert!(!registry.inner.current.lock().await[&conversation].compacting);
    registry.forget(&conversation, waiting.run_id()).await;
    registry.shutdown().await;
    assert!(unrelated.cancellation().is_cancelled());
    assert!(registry.inner.preparing.lock().is_empty());
}

#[tokio::test]
async fn three_generations_wait_for_the_entire_predecessor_chain() {
    let registry = ConversationRegistry::new(
        Store::connect("sqlite::memory:").await.unwrap(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
        WebCache::default(),
        None,
        None,
    );
    let conversation = ConversationId::new("chain");
    let a = RunId::new("a");
    let (_port_a, _core_a, handle_a) = crate::run::channel(a.clone(), 4);
    let a_finished = CancellationToken::new();
    let a_cancelled = handle_a.cancellation();
    assert!(
        registry
            .activate(
                conversation.clone(),
                a,
                handle_a,
                a_finished.clone(),
                CancellationToken::new(),
                super::Activation::Replace
            )
            .await
    );
    let b = RunId::new("b");
    let (_port_b, _core_b, handle_b) = crate::run::channel(b.clone(), 4);
    let b_cancelled = handle_b.cancellation();
    let b_finished = CancellationToken::new();
    let second = {
        let registry = registry.clone();
        let conversation = conversation.clone();
        tokio::spawn(async move {
            let active = registry
                .activate(
                    conversation,
                    b,
                    handle_b,
                    b_finished.clone(),
                    CancellationToken::new(),
                    super::Activation::Replace,
                )
                .await;
            b_finished.cancel();
            active
        })
    };
    a_cancelled.cancelled().await;
    let c = RunId::new("c");
    let (_port_c, _core_c, handle_c) = crate::run::channel(c.clone(), 4);
    let third = {
        let registry = registry.clone();
        tokio::spawn(async move {
            registry
                .activate(
                    conversation,
                    c,
                    handle_c,
                    CancellationToken::new(),
                    CancellationToken::new(),
                    super::Activation::Replace,
                )
                .await
        })
    };
    b_cancelled.cancelled().await;
    assert!(!second.is_finished());
    assert!(
        !third.is_finished(),
        "third generation cannot overtake the first writer"
    );
    a_finished.cancel();
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(1), second)
            .await
            .unwrap()
            .unwrap()
    );
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(1), third)
            .await
            .unwrap()
            .unwrap()
    );
}

#[tokio::test]
async fn notification_after_final_payload_is_flushed_before_releasing_the_run() {
    late_notification(None, pb::SubagentRunStatus::Backgrounded).await;
}

#[tokio::test]
async fn notification_is_flushed_when_parent_is_cancelled() {
    late_notification(
        Some(super::super::TransportFinish::Cancelled),
        pb::SubagentRunStatus::Backgrounded,
    )
    .await;
}

#[tokio::test]
async fn same_time_correction_is_flushed_when_parent_is_cancelled() {
    late_notification(
        Some(super::super::TransportFinish::Cancelled),
        pb::SubagentRunStatus::Error,
    )
    .await;
}

#[tokio::test]
async fn notification_is_flushed_when_parent_fails() {
    late_notification(
        Some(super::super::TransportFinish::Failed(
            crate::Error::Protocol("fixture".into()),
        )),
        pb::SubagentRunStatus::Backgrounded,
    )
    .await;
}

async fn late_notification(
    interrupted: Option<super::super::TransportFinish>,
    initial: pb::SubagentRunStatus,
) {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let compiler = PromptCompiler::new(PromptAssets::embedded().unwrap());
    let registry = ConversationRegistry::new(
        store.clone(),
        Arc::new(NoProvider),
        compiler.clone(),
        WebCache::default(),
        None,
        None,
    );
    let transports = TransportRegistry::new(store.clone(), Arc::new(NoProvider), compiler);
    let handle = transports.get_or_create("parent").await.unwrap();
    let mut output = handle.subscribe();
    let conversation = ConversationId::new("conversation");
    let checkpoint = store.ensure_conversation(&conversation).await.unwrap();
    let run_id = RunId::new("run");
    let (_port, _core, run_handle) = crate::run::channel(run_id.clone(), 4);
    assert!(
        registry
            .activate(
                conversation.clone(),
                run_id.clone(),
                run_handle,
                CancellationToken::new(),
                CancellationToken::new(),
                super::Activation::Replace
            )
            .await
    );
    // The final checkpoint is already built; no further worker writes remain.
    let mut state = pb::ConversationStateStructure::default();
    state.subagent_runs_by_parent_tool_call_id.insert(
        "task".into(),
        pb::SubagentRunState {
            parent_tool_call_id: "task".into(),
            status: initial as i32,
            completed_timestamp_ms: (initial == pb::SubagentRunStatus::Error).then_some(300),
            ..Default::default()
        },
    );
    subagents::save(&store, checkpoint, &mut state)
        .await
        .unwrap();
    // Cancellation must retain the presentation already sent to the client,
    // including partial tools that have not become a settled DB checkpoint.
    state.pending_tool_calls = vec!["streamed partial tool".into()];
    handle
        .emit(&pb::AgentServerMessage {
            message: Some(
                pb::agent_server_message::Message::ConversationCheckpointUpdate(state.clone()),
            ),
            ..Default::default()
        })
        .unwrap();
    output.try_recv().unwrap();
    let mut finish = match interrupted {
        Some(finish) => super::super::RunFinish::Transport(finish),
        None => super::super::RunFinish::TurnCompleted(Box::new(state), String::new()),
    };
    let mut notification = pb::AgentRunRequest {
        conversation_id: Some(conversation.to_string()),
        action: Some(pb::ConversationAction {
            action: Some(
                pb::conversation_action::Action::BackgroundTaskCompletionAction(
                    pb::BackgroundTaskCompletionAction {
                        completions: vec![pb::BackgroundTaskCompletion {
                            kind: pb::BackgroundTaskKind::Subagent as i32,
                            reason: pb::BackgroundTaskCompletionReason::TaskFinished as i32,
                            status: pb::BackgroundTaskStatus::Success as i32,
                            task_id: "worker".into(),
                            tool_call_id: Some("task".into()),
                            completed_at_ms: Some(300),
                            record_only: true,
                            ..Default::default()
                        }],
                        ..Default::default()
                    },
                ),
            ),
            ..Default::default()
        }),
        ..Default::default()
    };
    subagents::record(&store, "side", &mut notification)
        .await
        .unwrap();
    registry
        .publish_idle_checkpoint(
            &handle,
            conversation.as_str(),
            &BlobSynchronizer::new("side".into(), store.clone(), handle.clone()),
            None,
            None,
        )
        .await
        .unwrap();
    assert!(output.try_recv().is_err(), "active run owns publication");
    registry
        .release(
            &conversation,
            &run_id,
            &handle,
            &Default::default(),
            &mut finish,
        )
        .await
        .unwrap();
    let frame = output
        .try_recv()
        .expect("release must flush the late status");
    let (_, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
    let message = pb::AgentServerMessage::decode(payload).unwrap();
    let Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) =
        message.message
    else {
        panic!("expected checkpoint")
    };
    assert_eq!(
        state.subagent_runs_by_parent_tool_call_id["task"].status,
        pb::SubagentRunStatus::Success as i32
    );
    assert_eq!(state.pending_tool_calls, vec!["streamed partial tool"]);
    if let super::super::RunFinish::TurnCompleted(final_state, _) = finish {
        assert_eq!(*final_state, state);
    }
    assert!(!registry
        .inner
        .current
        .lock()
        .await
        .contains_key(&conversation));
    transports.shutdown().await;
}

#[tokio::test]
async fn archive_recovery_pipelines_distinct_children_before_publishing_the_archive() {
    archive_recovery(false).await;
}

#[tokio::test]
async fn archive_recovery_stops_on_rejection_without_waiting_for_other_receipts() {
    archive_recovery(true).await;
}

async fn archive_recovery(reject: bool) {
    use crate::cursor::checkpoint::publish_missing;
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("archive").await.unwrap();
    let mut output = handle.subscribe();
    let sync = BlobSynchronizer::new("archive".into(), store.clone(), handle);
    let save = async |data: &[u8]| store.put_blob(data, &[]).await.unwrap().as_bytes().to_vec();
    let user = save(b"earlier input").await;
    let turn = pb::ConversationTurnStructure {
        turn: Some(
            pb::conversation_turn_structure::Turn::AgentConversationTurn(
                pb::AgentConversationTurnStructure {
                    user_message: user.clone(),
                    ..Default::default()
                },
            ),
        ),
    };
    let turn_id = save(&turn.encode_to_vec()).await;
    let child = save(b"message").await;
    let summary = save(b"summary").await;
    let archive = pb::ConversationSummaryArchive {
        summarized_messages: vec![child.clone(), child.clone()],
        summary_message: summary.clone(),
        ..Default::default()
    };
    let parent = save(&archive.encode_to_vec()).await;
    let state = pb::ConversationStateStructure {
        turns: vec![turn_id.clone()],
        summary_archives: vec![parent.clone()],
        ..Default::default()
    };
    let mut publish = std::pin::pin!(publish_missing(&store, &sync, None, &state));
    let ack = |id, error| {
        sync.handle_client(pb::KvClientMessage {
            id,
            message: Some(pb::kv_client_message::Message::SetBlobResult(
                pb::SetBlobResult { error },
            )),
        })
    };
    let mut receive = async || {
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::select! {
                done = &mut publish => panic!("premature publication: {done:?}"),
                frame = output.recv() => decode_set(frame.unwrap()),
            }
        })
        .await
        .expect("independent blobs must not wait for previous receipts")
    };
    let (input, data) = receive().await;
    assert_eq!(data, user);
    ack(input, None).await.unwrap();
    // The turn depends on its user, but not on the archive's children.
    let (turn, data) = receive().await;
    assert_eq!(data, turn_id);
    let (first, a) = receive().await;
    let (second, b) = receive().await;
    assert_eq!((a, b), (child, summary));
    if reject {
        ack(
            second,
            Some(pb::Error {
                message: "rejected child".into(),
            }),
        )
        .await
        .unwrap();
        let error = tokio::time::timeout(std::time::Duration::from_secs(2), publish)
            .await
            .unwrap()
            .unwrap_err();
        assert!(error.to_string().contains("rejected child"));
        assert!(output.try_recv().is_err());
        registry.shutdown().await;
        return;
    }
    ack(second, None).await.unwrap();
    ack(turn, None).await.unwrap();
    assert!(futures_util::poll!(&mut publish).is_pending());
    assert!(output.try_recv().is_err());
    ack(first, None).await.unwrap();
    tokio::select! {
        done = &mut publish => panic!("missing parent: {done:?}"),
        frame = output.recv() => {
            let (id, data) = decode_set(frame.unwrap());
            assert_eq!(data, parent);
            ack(id, None).await.unwrap();
        }
    }
    publish.await.unwrap();
    registry.shutdown().await;
}

fn decode_set(frame: bytes::Bytes) -> (u32, Vec<u8>) {
    let (_, bytes) = connect::decode_frames(&frame).unwrap().pop().unwrap();
    let Some(pb::agent_server_message::Message::KvServerMessage(kv)) =
        pb::AgentServerMessage::decode(bytes).unwrap().message
    else {
        panic!("expected KV")
    };
    let Some(pb::kv_server_message::Message::SetBlobArgs(args)) = kv.message else {
        panic!("expected set")
    };
    (kv.id, args.blob_id)
}

#[tokio::test]
async fn review_recovery_batches_files_but_waits_for_each_version_before_cards() {
    use crate::cursor::checkpoint::publish_missing;
    use std::collections::HashSet;

    let store = Store::connect("sqlite::memory:").await.unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("review").await.unwrap();
    let mut output = handle.subscribe();
    let sync = BlobSynchronizer::new("review".into(), store.clone(), handle);
    let save = async |data: &[u8]| store.put_blob(data, &[]).await.unwrap().as_bytes().to_vec();
    let mut state = pb::ConversationStateStructure::default();
    let mut originals = HashSet::new();
    let mut current = HashSet::new();
    for i in 0..19 {
        let before = save(format!("before {i}").as_bytes()).await;
        let after = save(format!("after {i}").as_bytes()).await;
        originals.insert(before.clone());
        current.insert(after.clone());
        state.file_states_v2.insert(
            format!("file-{i}"),
            pb::FileStateStructure {
                initial_content: Some(before),
                content: Some(after),
            },
        );
    }
    let todo = save(b"todo").await;
    state.todos.push(todo.clone());
    let mut publish = std::pin::pin!(publish_missing(&store, &sync, None, &state));
    for mut expected in [originals, current, HashSet::from([todo])] {
        while !expected.is_empty() {
            let first = tokio::select! {
                done = &mut publish => panic!("premature publication: {done:?}"),
                frame = output.recv() => frame.unwrap(),
            };
            let mut batch = vec![decode_set(first)];
            while let Ok(frame) = output.try_recv() {
                batch.push(decode_set(frame));
            }
            assert_eq!(batch.len(), expected.len().min(8));
            for (id, blob) in batch.into_iter().rev() {
                assert!(expected.remove(&blob), "duplicate or premature version");
                sync.handle_client(pb::KvClientMessage {
                    id,
                    message: Some(pb::kv_client_message::Message::SetBlobResult(
                        pb::SetBlobResult { error: None },
                    )),
                })
                .await
                .unwrap();
            }
        }
    }
    publish.await.unwrap();
    registry.shutdown().await;
}

#[tokio::test]
async fn long_recovery_batches_independent_turns_and_archives_after_their_children() {
    let batches = replay_history(History::Text).await;
    assert!(batches <= 16, "96 blobs took {batches} receipt batches");
}

#[tokio::test]
async fn recovery_batches_attachments_before_their_messages_and_read_cards() {
    let batches = replay_history(History::Images).await;
    assert!(batches <= 22, "126 blobs took {batches} receipt batches");
}

#[tokio::test]
async fn a_prefetched_archive_still_needs_its_late_or_rejected_child() {
    use crate::{cursor::checkpoint::publish_missing, store::BlobId};

    let store = Store::connect("sqlite::memory:").await.unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("partial-archive").await.unwrap();
    let mut output = handle.subscribe();
    let sync = BlobSynchronizer::new("partial-archive".into(), store.clone(), handle);
    let child = BlobId::digest(b"late summary");
    let bytes = pb::ConversationSummaryArchive {
        summary_message: child.as_bytes().to_vec(),
        ..Default::default()
    }
    .encode_to_vec();
    let archive = BlobId::digest(&bytes);
    sync.cache_received(&archive, &bytes).await.unwrap();
    let state = pb::ConversationStateStructure {
        summary_archive: Some(archive.as_bytes().to_vec()),
        ..Default::default()
    };
    publish_missing(&store, &sync, None, &state).await.unwrap();
    assert!(output.try_recv().is_err());
    store.put_blob(b"late summary", &[]).await.unwrap();
    for reject in [true, false] {
        let mut publish = std::pin::pin!(publish_missing(&store, &sync, None, &state));
        let (id, data) = tokio::select! {
            done = &mut publish => panic!("missing summary: {done:?}"),
            frame = output.recv() => decode_set(frame.unwrap()),
        };
        assert_eq!(data, child.as_bytes());
        sync.handle_client(pb::KvClientMessage {
            id,
            message: Some(pb::kv_client_message::Message::SetBlobResult(
                pb::SetBlobResult {
                    error: reject.then(|| pb::Error {
                        message: "rejected child".into(),
                    }),
                },
            )),
        })
        .await
        .unwrap();
        assert_eq!(publish.await.is_err(), reject);
    }
    store.pool().close().await;
    publish_missing(&store, &sync, None, &state).await.unwrap();
    registry.shutdown().await;
}

#[tokio::test]
async fn large_recovery_blobs_still_travel_alone() {
    replay_history(History::Large).await;
}

enum History {
    Text,
    Large,
    Images,
}

fn image_read_step(image: Vec<u8>) -> pb::conversation_step::Message {
    let success = pb::ReadToolSuccess {
        output: Some(pb::read_tool_success::Output::DataBlobId(image)),
        ..Default::default()
    };
    let call = pb::ReadToolCall {
        result: Some(pb::ReadToolResult {
            result: Some(pb::read_tool_result::Result::Success(success)),
        }),
        ..Default::default()
    };
    pb::conversation_step::Message::ToolCall(pb::ToolCall {
        tool: Some(pb::tool_call::Tool::ReadToolCall(call)),
        ..Default::default()
    })
}

async fn replay_history(history: History) -> usize {
    use crate::cursor::checkpoint::publish_missing;
    use crate::store::BlobEdge;
    use pb::conversation_step::Message as Step;
    use std::collections::HashSet;

    let (store, checkouts) = Store::counting_checkouts().await;
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("long-recovery").await.unwrap();
    let mut output = handle.subscribe();
    let sync = BlobSynchronizer::new("long-recovery".into(), store.clone(), handle);
    let save = async |data: &[u8]| store.put_blob(data, &[]).await.unwrap().as_bytes().to_vec();
    let mut state = pb::ConversationStateStructure::default();
    let mut children = HashMap::new();
    for i in 0..20 {
        let (attachments, image) = if matches!(history, History::Images) {
            let selected = store
                .put_blob(format!("image {i}").as_bytes(), &[])
                .await
                .unwrap();
            // Half the Read cards reference the very same bytes as the user.
            let read = if i % 2 == 0 {
                selected.as_bytes().to_vec()
            } else {
                save(format!("read {i}").as_bytes()).await
            };
            let attachment = BlobEdge {
                child: selected,
                field_name: "user_message.attachment".into(),
            };
            (vec![attachment], Some(read))
        } else {
            (Vec::new(), None)
        };
        let message = match image.clone() {
            Some(read) => image_read_step(read),
            None => Step::AssistantMessage(pb::AssistantMessage {
                text: format!("reply {i}"),
            }),
        };
        let user = store
            .put_blob(format!("input {i}").as_bytes(), &attachments)
            .await
            .unwrap()
            .as_bytes()
            .to_vec();
        let step = save(
            &pb::ConversationStep {
                message: Some(message),
            }
            .encode_to_vec(),
        )
        .await;
        if let Some(read) = image {
            children.insert(user.clone(), vec![attachments[0].child.as_bytes().to_vec()]);
            children.insert(step.clone(), vec![read]);
        }
        let turn = pb::AgentConversationTurnStructure {
            user_message: user.clone(),
            steps: vec![step.clone()],
            ..Default::default()
        };
        let parent = save(
            &pb::ConversationTurnStructure {
                turn: Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)),
            }
            .encode_to_vec(),
        )
        .await;
        children.insert(parent.clone(), vec![user, step]);
        state.turns.push(parent);
    }
    for i in 0..12 {
        let message = if matches!(history, History::Large) && i == 1 {
            save(&vec![7; 4 * 1024 * 1024 + 1]).await
        } else {
            save(format!("message {i}").as_bytes()).await
        };
        let summary = save(format!("summary {i}").as_bytes()).await;
        let parent = save(
            &pb::ConversationSummaryArchive {
                summarized_messages: vec![message.clone(), message.clone()],
                summary_message: summary.clone(),
                ..Default::default()
            }
            .encode_to_vec(),
        )
        .await;
        state.root_prompt_messages_json.push(summary.clone());
        children.insert(parent.clone(), vec![message, summary]);
        state.summary_archives.push(parent);
    }
    if matches!(history, History::Images) {
        // Reject one image while the other receipts are outstanding. None of
        // the dependent cards or turns may escape before the successful retry.
        let mut first = std::pin::pin!(publish_missing(&store, &sync, None, &state));
        let (id, blob) = tokio::select! {
            done = &mut first => panic!("missing images: {done:?}"),
            frame = output.recv() => decode_set(frame.unwrap()),
        };
        assert!(!children.contains_key(&blob));
        let mut others = 0;
        while let Ok(frame) = output.try_recv() {
            assert!(!children.contains_key(&decode_set(frame).1));
            others += 1;
        }
        assert!(others > 0);
        sync.handle_client(pb::KvClientMessage {
            id,
            message: Some(pb::kv_client_message::Message::SetBlobResult(
                pb::SetBlobResult {
                    error: Some(pb::Error {
                        message: "rejected image".into(),
                    }),
                },
            )),
        })
        .await
        .unwrap();
        let error = tokio::time::timeout(std::time::Duration::from_secs(2), first)
            .await
            .unwrap()
            .unwrap_err();
        assert!(error.to_string().contains("rejected image"));
        assert!(output.try_recv().is_err());
    }
    let mut publish = std::pin::pin!(publish_missing(&store, &sync, None, &state));
    let mut confirmed = HashSet::new();
    let mut batches = 0;
    loop {
        let first = tokio::select! {
            biased;
            result = &mut publish => { result.unwrap(); break; }
            frame = tokio::time::timeout(std::time::Duration::from_secs(5), output.recv()) => frame.unwrap().unwrap(),
        };
        let mut batch = vec![first];
        while let Ok(frame) = output.try_recv() {
            batch.push(frame);
        }
        batches += 1;
        assert!(batch.len() <= 8);
        let mut receipts = Vec::new();
        let mut bytes = 0;
        for frame in batch {
            bytes += frame.len();
            let (id, blob) = decode_set(frame);
            if let Some(dependencies) = children.get(&blob) {
                assert!(
                    dependencies.iter().all(|child| confirmed.contains(child)),
                    "parent sent before child receipt"
                );
            }
            receipts.push((id, blob));
        }
        if bytes > 4 * 1024 * 1024 {
            assert_eq!(receipts.len(), 1, "oversized message shared a batch");
        }
        for (id, blob) in receipts.into_iter().rev() {
            assert!(confirmed.insert(blob), "duplicate delivery");
            sync.handle_client(pb::KvClientMessage {
                id,
                message: Some(pb::kv_client_message::Message::SetBlobResult(
                    pb::SetBlobResult { error: None },
                )),
            })
            .await
            .unwrap();
        }
    }
    assert_eq!(
        confirmed.len(),
        if matches!(history, History::Images) {
            126
        } else {
            96
        }
    );
    assert!(children.keys().all(|id| confirmed.contains(id)));
    // The same transport can replay the fully acknowledged presentation
    // without fetching its turns, steps or summary archives again.
    let before = checkouts();
    publish_missing(&store, &sync, None, &state).await.unwrap();
    assert_eq!(checkouts() - before, 0);
    assert!(output.try_recv().is_err());
    registry.shutdown().await;
    batches
}
