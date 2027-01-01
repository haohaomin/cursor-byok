//! Exercise the idle timeout with a BidiAppend already inside the admission gate.
use super::*;
use crate::cursor::tools::await_task::cli::Turn;
use crate::{
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::connect,
        TransportRegistry,
    },
    model::ModelInvocation,
    provider::{FinishReason, ModelEvent, Provider, ProviderStream},
    store::Store,
};
use prost::Message;
use std::time::Duration;

struct Echo;
impl Provider for Echo {
    fn stream(&self, input: ModelInvocation, _: CancellationToken) -> ProviderStream {
        let history = serde_json::to_string(&input.request.history).unwrap();
        assert!(history.contains("first-input"));
        let text = if history.contains("late-input") {
            "second-output"
        } else {
            "first-output"
        };
        Box::pin(futures_util::stream::iter(
            [
                ModelEvent::Start {
                    model_call_id: format!("call-{text}"),
                },
                ModelEvent::TextStart,
                ModelEvent::TextDelta(text.into()),
                ModelEvent::TextEnd,
                ModelEvent::Done(FinishReason::Stop),
            ]
            .into_iter()
            .map(Ok),
        ))
    }
}

fn action(text: &str) -> pb::ConversationAction {
    pb::ConversationAction {
        action: Some(pb::conversation_action::Action::UserMessageAction(
            pb::UserMessageAction {
                user_message: Some(pb::UserMessage {
                    text: text.into(),
                    message_id: text.into(),
                    mode: pb::AgentMode::Agent as i32,
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
        ..Default::default()
    }
}

#[tokio::test]
async fn admitted_followup_during_idle_close_reopens_the_same_transport() {
    delayed_follow_up(Delay::Admission).await;
}

#[tokio::test]
async fn queued_followup_waits_for_earlier_sequence_past_idle_close() {
    delayed_follow_up(Delay::Sequence).await;
}

#[tokio::test]
async fn admitted_gap_during_idle_close_allows_the_missing_append() {
    delayed_follow_up(Delay::Both).await;
}

#[tokio::test]
async fn cli_wait_does_not_finish_while_a_child_can_still_accept_a_followup() {
    delayed_follow_up(Delay::Cli).await;
}

#[tokio::test]
async fn cli_can_bind_its_parent_when_the_other_header_arrives_with_a_blob_receipt() {
    delayed_follow_up(Delay::CliSplit).await;
}

#[tokio::test]
async fn cli_can_bind_after_turn_end_without_losing_the_answer() {
    delayed_follow_up(Delay::CliAfterTurn).await;
}

#[tokio::test]
async fn cli_can_bind_after_turn_end_on_subscription_without_another_append() {
    delayed_follow_up(Delay::CliSubscribe).await;
}

#[tokio::test]
async fn disconnect_after_turn_ended_preserves_success() {
    delayed_follow_up(Delay::Disconnect).await;
}

#[tokio::test]
async fn replacing_a_continuation_does_not_wait_for_its_blocked_preparation() {
    delayed_follow_up(Delay::Continuation).await;
}

enum Delay {
    Cli,
    CliSplit,
    CliAfterTurn,
    CliSubscribe,
    Admission,
    Sequence,
    Both,
    Disconnect,
    Continuation,
}

async fn delayed_follow_up(delay: Delay) {
    use pb::agent_client_message::Message as Client;
    use pb::agent_server_message::Message as Server;
    let registry = TransportRegistry::new(
        Store::connect("sqlite::memory:").await.unwrap(),
        Arc::new(Echo),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("closing-queue").await.unwrap();
    let late = matches!(delay, Delay::CliAfterTurn | Delay::CliSubscribe);
    let cli = late || matches!(delay, Delay::Cli | Delay::CliSplit);
    let parent = cli.then(|| registry.conversations().cli().open("parent"));
    let mut status = parent.as_ref().map(|parent| {
        use crate::cursor::transport::{RunClient, TransportParent};
        handle
            .bind_append(
                Some("closing-queue"),
                Some(TransportParent {
                    request_id: (!matches!(delay, Delay::CliSplit)).then(|| "parent".into()),
                    tool_call_id: (!late).then(|| "task".into()),
                }),
                Some(RunClient {
                    is_cli: true,
                    images: None,
                }),
            )
            .unwrap();
        parent.start("task", false);
        parent.received(&pb::ToolCall {
            tool_call_id: Some("task".into()),
            tool: Some(pb::tool_call::Tool::TaskToolCall(pb::TaskToolCall {
                result: Some(pb::TaskResult {
                    result: Some(pb::task_result::Result::Success(pb::TaskSuccess {
                        agent_id: Some("closing-queue".into()),
                        is_background: true,
                        ..Default::default()
                    })),
                }),
                ..Default::default()
            })),
            ..Default::default()
        });
        parent.observe("closing-queue").unwrap()
    });
    let mut output = handle.subscribe();
    let append = |seqno, message| {
        handle.command(TransportCommand::Append {
            seqno,
            message: Box::new(pb::AgentClientMessage {
                message: Some(message),
            }),
        })
    };
    append(
        0,
        Client::RunRequest(pb::AgentRunRequest {
            conversation_id: Some("closing-queue".into()),
            subagent_type_name: cli.then(|| "generalPurpose".into()),
            exclude_workspace_context: cli.then_some(true),
            requested_model: Some(pb::RequestedModel {
                model_id: "test".into(),
                ..Default::default()
            }),
            action: Some(action("first-input")),
            ..Default::default()
        }),
    )
    .await
    .unwrap();
    let mut seqno = 1;
    let mut text = String::new();
    let mut turns = 0;
    let mut confirmed = Vec::new();
    let mut _subscription = None;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(7), output.recv())
            .await
            .expect("expected reply to admitted input")
            .expect("closed before EndStream");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(payload.as_ref(), b"{}");
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(Server::KvServerMessage(kv)) => {
                if seqno == 1 && matches!(delay, Delay::CliSplit) {
                    handle
                        .set_parent(crate::cursor::TransportParent {
                            request_id: Some("parent".into()),
                            tool_call_id: None,
                        })
                        .unwrap();
                }
                assert!(
                    handle.accepting_appends(),
                    "client must be able to acknowledge blobs"
                );
                append(
                    seqno,
                    Client::KvClientMessage(pb::KvClientMessage {
                        id: kv.id,
                        message: Some(pb::kv_client_message::Message::SetBlobResult(
                            pb::SetBlobResult { error: None },
                        )),
                    }),
                )
                .await
                .unwrap();
                seqno += 1;
            }
            Some(Server::InteractionUpdate(update)) => match update.message {
                Some(pb::interaction_update::Message::TextDelta(chunk)) => {
                    text.push_str(&chunk.text)
                }
                Some(pb::interaction_update::Message::UserMessageAppended(event)) => {
                    confirmed.push(event.user_message.unwrap().message_id);
                }
                Some(pb::interaction_update::Message::TurnEnded(_)) => {
                    turns += 1;
                    if matches!(delay, Delay::CliSubscribe) {
                        use axum::{body::Body, http::Request};
                        use tower::ServiceExt;
                        assert_eq!(*status.as_ref().unwrap().borrow(), Turn::Pending);
                        let body = pb::BidiRequestId {
                            request_id: handle.request_id().into(),
                        }
                        .encode_to_vec();
                        let response = crate::api::cursor::router(
                            registry.clone(),
                            crate::network::NetworkClients::new(registry.store().clone()),
                        )
                        .unwrap()
                        .oneshot(
                            Request::post("/agent.v1.AgentService/RunSSE")
                                .header("content-type", "application/proto")
                                .header("x-parent-agent-tool-call-id", "task")
                                .body(Body::from(body))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                        assert_eq!(response.status(), axum::http::StatusCode::OK);
                        _subscription = Some(response);
                        continue;
                    }
                    if matches!(delay, Delay::CliAfterTurn) {
                        assert_eq!(*status.as_ref().unwrap().borrow(), Turn::Pending);
                        handle
                            .set_parent(crate::cursor::TransportParent {
                                request_id: None,
                                tool_call_id: Some("task".into()),
                            })
                            .unwrap();
                        append(seqno, Client::ClientHeartbeat(Default::default()))
                            .await
                            .unwrap();
                        seqno += 1;
                        continue;
                    }
                    if matches!(delay, Delay::Continuation) {
                        replace_blocked_continuation(registry.conversations(), &handle).await;
                        assert_eq!(
                            terminal_payload(&mut output).await["error"]["code"],
                            "canceled"
                        );
                        registry.shutdown().await;
                        return;
                    }
                    if matches!(delay, Delay::Disconnect) {
                        handle
                            .command(TransportCommand::DisconnectIfUnsubscribed)
                            .await
                            .unwrap();
                    } else if turns == 1 && matches!(delay, Delay::Sequence) {
                        append(seqno + 1, Client::ConversationAction(action("late-input")))
                            .await
                            .unwrap();
                        tokio::time::sleep(CONTINUATION_IDLE_TIMEOUT + Duration::from_millis(250))
                            .await;
                        assert!(
                            handle.accepting_appends(),
                            "successful idle close discarded a buffered follow-up"
                        );
                        append(seqno, Client::ClientHeartbeat(Default::default()))
                            .await
                            .unwrap();
                        seqno += 2;
                    } else if turns == 1 {
                        // Pause only the admitted append, never the actor or the idle timer.
                        let admission = handle.admit().unwrap();
                        tokio::time::timeout(Duration::from_secs(7), async {
                            while handle.accepting_appends() {
                                tokio::time::sleep(Duration::from_millis(10)).await;
                            }
                        })
                        .await
                        .expect("idle close did not begin");
                        assert!(handle.admit().is_err());
                        if let Some(status) = &status {
                            assert_eq!(
                                *status.borrow(),
                                Turn::Pending,
                                "TurnEnded is not EndStream"
                            );
                        }
                        let gap = matches!(delay, Delay::Both);
                        append(
                            seqno + i64::from(gap),
                            Client::ConversationAction(action("late-input")),
                        )
                        .await
                        .unwrap();
                        drop(admission);
                        if gap {
                            tokio::time::timeout(Duration::from_secs(2), async {
                                while !handle.accepting_appends() {
                                    tokio::task::yield_now().await;
                                }
                            })
                            .await
                            .expect("reopen for the missing sequence");
                            append(seqno, Client::ClientHeartbeat(Default::default()))
                                .await
                                .unwrap();
                            seqno += 1;
                        }
                        seqno += 1;
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    if let Some(status) = &mut status {
        tokio::time::timeout(Duration::from_secs(1), status.changed())
            .await
            .unwrap()
            .unwrap();
        let expected = if late {
            "first-output"
        } else {
            "second-output"
        };
        assert_eq!(*status.borrow(), Turn::Completed(expected.into()));
    }
    if late || matches!(delay, Delay::Disconnect) {
        assert!(confirmed.is_empty());
        assert_eq!(turns, 1);
        assert_eq!(text, "first-output");
    } else {
        assert_eq!(confirmed, ["late-input"]);
        assert_eq!(turns, 2);
        assert_eq!(text, "first-outputsecond-output");
    }
}

async fn replace_blocked_continuation(registry: &ConversationRegistry, handle: &TransportHandle) {
    use crate::cursor::conversation::{Activation, CompiledMessages, MessageDelivery};
    use crate::model::{ConversationId, RunId};
    let id = ConversationId::new("closing-queue");
    registry.wait_until_idle(&id).await;
    // A late input wakes the existing transport. Its new Run cannot yet read
    // the base checkpoint, and has not started any durable work.
    let _blocked = registry.dependencies().store.writes.lock().await;
    handle
        .command(TransportCommand::InputDelivered {
            owner: 1,
            result: CommandResult::RunClosing,
        })
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        while registry.claim_goal(id.as_str()).await.is_some() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("continuation never took ownership");
    let receipt = registry
        .queue_delivery(
            &id,
            CompiledMessages {
                event_id: "accepted".into(),
                target_run_id: None,
                messages: Vec::new(),
                delivery: MessageDelivery::InsertMessages,
                turn_users: Vec::new(),
            },
            None,
        )
        .await;
    let replacement = RunId::new("replacement");
    let (_port, _core, run) = crate::run::channel(replacement.clone(), 4);
    let activated = tokio::time::timeout(
        Duration::from_secs(2),
        registry.activate(
            id.clone(),
            replacement.clone(),
            run,
            CancellationToken::new(),
            CancellationToken::new(),
            Activation::Replace,
        ),
    )
    .await
    .expect("handoff waited for the cancelled preparation");
    assert!(activated);
    assert_eq!(receipt.await, CommandResult::RunEnded);
    let inherited = registry.inherit_pending(&id, &replacement).await;
    assert_eq!(inherited.len(), 1);
    assert_eq!(inherited[0].input.event_id, "accepted");
    registry.forget(&id, &replacement).await;
}

#[tokio::test]
async fn missing_first_sequence_times_out_despite_later_appends() {
    let registry = TransportRegistry::new(
        Store::connect("sqlite::memory:").await.unwrap(),
        Arc::new(Echo),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("missing-zero").await.unwrap();
    let mut output = handle.subscribe();
    tokio::time::pause();
    for seqno in 1..=3 {
        handle
            .command(TransportCommand::Append {
                seqno,
                message: Box::new(pb::AgentClientMessage {
                    message: Some(if seqno == 1 {
                        pb::agent_client_message::Message::RunRequest(pb::AgentRunRequest {
                            action: Some(action("first-input")),
                            ..Default::default()
                        })
                    } else {
                        pb::agent_client_message::Message::ClientHeartbeat(Default::default())
                    }),
                }),
            })
            .await
            .unwrap();
        tokio::task::yield_now().await;
        tokio::time::advance(Duration::from_secs(10)).await;
    }
    let frame = tokio::time::timeout(Duration::from_secs(1), output.recv())
        .await
        .expect("missing sequence zero must not wait indefinitely")
        .unwrap();
    let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
    assert_ne!(flags & connect::END_STREAM_FLAG, 0);
    let error: serde_json::Value = serde_json::from_slice(&payload).unwrap();
    assert!(
        error["error"]["message"]
            .as_str()
            .unwrap()
            .contains("sequence 0"),
        "{error}"
    );
}

#[tokio::test]
async fn disconnect_while_initializing_reports_cancellation() {
    let registry = TransportRegistry::new(
        Store::connect("sqlite::memory:").await.unwrap(),
        Arc::new(Echo),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    for (id, disconnect) in [
        ("shutdown-during-preparation", TransportCommand::Disconnect),
        (
            "disconnect-during-preparation",
            TransportCommand::DisconnectIfUnsubscribed,
        ),
    ] {
        let handle = registry.get_or_create(id).await.unwrap();
        let mut output = handle.subscribe();
        // Queue both on the current-thread scheduler before the Run task starts.
        handle
            .command(TransportCommand::Append {
                seqno: 0,
                message: Box::new(pb::AgentClientMessage {
                    message: Some(pb::agent_client_message::Message::RunRequest(
                        pb::AgentRunRequest {
                            conversation_id: Some(id.into()),
                            requested_model: Some(pb::RequestedModel {
                                model_id: "test".into(),
                                ..Default::default()
                            }),
                            action: Some(action("first-input")),
                            ..Default::default()
                        },
                    )),
                }),
            })
            .await
            .unwrap();
        handle.command(disconnect).await.unwrap();

        let frame = tokio::time::timeout(Duration::from_secs(1), output.recv())
            .await
            .expect("disconnect should terminate the stream")
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        assert_eq!(flags, connect::END_STREAM_FLAG);
        let end: serde_json::Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(end["error"]["code"], "canceled", "{id} got {end}");
        assert!(output.recv().await.is_none());
    }
    registry.shutdown().await;
}

// Preserve the already selected terminal outcome while previously admitted work drains.
async fn pending_finish_fixture() -> TransportRegistry {
    TransportRegistry::new(
        Store::connect("sqlite::memory:").await.unwrap(),
        Arc::new(Echo),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    )
}

async fn append_fixture_input(
    handle: &TransportHandle,
    message: pb::agent_client_message::Message,
) {
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(pb::AgentClientMessage {
                message: Some(message),
            }),
        })
        .await
        .unwrap();
}

fn fixture_prewarm() -> pb::agent_client_message::Message {
    pb::agent_client_message::Message::PrewarmRequest(pb::PrewarmRequest {
        requested_model: Some(pb::RequestedModel {
            model_id: "test".into(),
            ..Default::default()
        }),
        ..Default::default()
    })
}

async fn wait_for_selected_finish(handle: &TransportHandle, limit: Duration) {
    // In these fixtures the prewarm expiry or RunFinished transitions to Closing.
    // The callers can hold an admission to keep publication blocked after this gate.
    tokio::time::timeout(limit, async {
        while handle.accepting_appends() {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("the actor did not select a terminal outcome");
}

async fn terminal_payload(output: &mut mpsc::UnboundedReceiver<bytes::Bytes>) -> serde_json::Value {
    let end = tokio::time::timeout(Duration::from_secs(1), async {
        loop {
            let frame = output.recv().await.expect("closed before EndStream");
            for (flags, payload) in connect::decode_frames(&frame).unwrap() {
                if flags & connect::END_STREAM_FLAG != 0 {
                    return serde_json::from_slice(&payload).unwrap();
                }
            }
        }
    })
    .await
    .expect("disconnect did not publish a terminal frame");
    assert!(
        tokio::time::timeout(Duration::from_secs(1), output.recv())
            .await
            .unwrap()
            .is_none(),
        "transport emitted more output after its terminal frame"
    );
    end
}

#[tokio::test]
async fn shutdown_preserves_a_prewarm_already_draining_successfully() {
    let registry = pending_finish_fixture().await;
    let handle = registry.get_or_create("prewarm-shutdown").await.unwrap();
    // An output observer alone is not an HTTP subscription.
    let mut output = handle.subscribe();
    let admission = handle.admit().unwrap();

    tokio::time::pause();
    append_fixture_input(&handle, fixture_prewarm()).await;
    wait_for_selected_finish(&handle, APPEND_WAIT + Duration::from_secs(1)).await;
    assert!(matches!(
        output.try_recv(),
        Err(mpsc::error::TryRecvError::Empty)
    ));
    // Keep the admitted append in flight so shutdown arrives before normal drain.
    handle.disconnect().await;
    assert_eq!(terminal_payload(&mut output).await, serde_json::json!({}));
    drop(admission);
    tokio::time::resume();
    registry.shutdown().await;
}

#[tokio::test]
async fn disconnect_does_not_replace_an_already_selected_run_failure() {
    let registry = pending_finish_fixture().await;
    let id = "failed-run-disconnect";
    let handle = registry.get_or_create(id).await.unwrap();
    let original_route = registry.wait_route(id).await.unwrap();
    let mut output = handle.subscribe();
    let admission = handle.admit().unwrap();
    // Let real preparation reject a missing UserMessage before a provider Run
    // starts; don't race a fabricated RunFinished against the real generation.
    append_fixture_input(
        &handle,
        pb::agent_client_message::Message::RunRequest(pb::AgentRunRequest {
            conversation_id: Some(id.into()),
            requested_model: Some(pb::RequestedModel {
                model_id: "test".into(),
                ..Default::default()
            }),
            action: Some(pb::ConversationAction {
                action: Some(pb::conversation_action::Action::UserMessageAction(
                    pb::UserMessageAction::default(),
                )),
                ..Default::default()
            }),
            ..Default::default()
        }),
    )
    .await;
    wait_for_selected_finish(&handle, Duration::from_secs(2)).await;
    assert!(matches!(
        output.try_recv(),
        Err(mpsc::error::TryRecvError::Empty)
    ));
    handle
        .command(TransportCommand::DisconnectIfUnsubscribed)
        .await
        .unwrap();

    let end = terminal_payload(&mut output).await;
    assert_eq!(end["error"]["code"], "invalid_argument", "{end}");
    assert!(end["error"]["message"]
        .as_str()
        .is_some_and(|message| message.contains("Cursor user message action has no UserMessage")));
    drop(admission);

    // A legitimate retry on the same ID gets a new transport, not the stale error.
    tokio::time::timeout(Duration::from_secs(1), async {
        while registry.local(id).await.is_some() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("completed transport remained registered");
    let retry = registry.get_or_create(id).await.unwrap();
    assert_ne!(registry.wait_route(id).await.unwrap(), original_route);
    let mut retry_output = retry.subscribe();
    tokio::time::pause();
    append_fixture_input(&retry, fixture_prewarm()).await;
    wait_for_selected_finish(&retry, APPEND_WAIT + Duration::from_secs(1)).await;
    assert_eq!(
        terminal_payload(&mut retry_output).await,
        serde_json::json!({})
    );
    tokio::time::resume();
    let runs: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM runs")
        .fetch_one(registry.store().pool())
        .await
        .unwrap();
    assert_eq!(
        runs, 0,
        "a fixture prewarm or rejected preparation started a model Run"
    );
    registry.shutdown().await;
}
