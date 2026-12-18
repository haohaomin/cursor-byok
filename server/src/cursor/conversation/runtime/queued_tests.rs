//! Exercise the idle timeout with a BidiAppend already inside the admission gate.
use super::*;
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
async fn disconnect_after_turn_ended_preserves_success() {
    delayed_follow_up(Delay::Disconnect).await;
}

enum Delay {
    Admission,
    Sequence,
    Both,
    Disconnect,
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
    if matches!(delay, Delay::Disconnect) {
        assert!(confirmed.is_empty());
        assert_eq!(turns, 1);
        assert_eq!(text, "first-output");
    } else {
        assert_eq!(confirmed, ["late-input"]);
        assert_eq!(turns, 2);
        assert_eq!(text, "first-outputsecond-output");
    }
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
