//! A message submitted during manual compaction still needs an ordinary model answer.
#[path = "manual_input/handoff.rs"]
mod handoff;
use super::*;
use pb::{
    agent_client_message::Message as Client, agent_server_message::Message as Server,
    context_injection_state::State, conversation_action::Action,
    interaction_update::Message as Update,
};

const ID: &str = "manual-input";
const MODEL: &str = "test-model";

#[tokio::test]
async fn hidden_model_recognizes_only_the_referenced_command_in_the_same_batch() {
    use cursor_server::{model::ModelChannelSelection, store::BlobId};

    let (_dir, store) = fixtures::temp_store().await;
    let model = store
        .create_model(&windowed_model(MODEL, None))
        .await
        .unwrap()
        .model_hash;
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("ORIGINAL_REPLY", 100, 10));
    provider.push(text_response("ARCHIVED", 100, 10));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let state = run(
        &registry,
        "initial",
        user_request(ID, "first", "ORIGINAL_GOAL", &model, None),
    )
    .await
    .checkpoints
    .pop()
    .unwrap();
    store
        .select_model_channel(&ModelChannelSelection::None)
        .await
        .unwrap();
    let command = "\u{feff} /summarize\n";
    let ordinary = "ANOTHER_QUESTION";
    let referenced = |text: &str| {
        let mut message = summary_request(ID, &model, state.clone());
        let Some(Client::RunRequest(request)) = &mut message.message else {
            unreachable!()
        };
        let Some(Action::UserMessageAction(action)) = &mut request.action.as_mut().unwrap().action
        else {
            unreachable!()
        };
        let user = action.user_message.as_mut().unwrap();
        user.text.clear();
        user.text_blob_id = Some(BlobId::digest(text.as_bytes()).as_bytes().to_vec());
        for (id, text) in [("command", command), ("other", ordinary)] {
            action.prepend_user_messages.push(pb::UserMessage {
                text: text.into(),
                message_id: id.into(),
                ..Default::default()
            });
        }
        if text == ordinary {
            action.prepend_user_messages.push(pb::UserMessage {
                message_id: "unrelated".into(),
                text_blob_id: Some(BlobId::digest(b"unavailable").as_bytes().to_vec()),
                ..Default::default()
            });
        }
        message
    };

    let denied = run(&registry, "ordinary", referenced(ordinary)).await;
    assert!(
        matches!(denied.end_stream, EndStream::Failure { error } if error.message.contains("not published"))
    );
    assert_eq!(provider.requests().len(), 1);
    let summary = run(&registry, "compact", referenced(command)).await;
    assert_eq!(summary.summary, "ARCHIVED");
    let archived = summary.checkpoints.last().unwrap();
    assert_eq!(archived.summary_archives.len(), 1);
    assert!(archived.turns.starts_with(&state.turns));
    let calls = provider.requests();
    assert_eq!(calls.len(), 2);
    let history = serde_json::to_string(&calls[1].history).unwrap();
    assert!(history.contains("ORIGINAL_REPLY"));
    assert!(!history.contains(ordinary));
    registry.shutdown().await;
}

#[tokio::test]
async fn manual_summary_defers_user_input_until_normal_tools_are_available() {
    check(false, Outcome::Complete).await;
}

#[tokio::test]
async fn summarize_command_defers_user_input_until_normal_tools_are_available() {
    check(true, Outcome::Complete).await;
}

#[tokio::test]
async fn rejected_summary_allows_resending_the_follow_up_once() {
    check(false, Outcome::Fail).await;
}

#[tokio::test]
async fn stopped_summary_never_sends_the_follow_up_with_an_unrelated_question() {
    check(true, Outcome::Stop).await;
}

#[derive(Clone, Copy, PartialEq)]
enum Outcome {
    Complete,
    Fail,
    Stop,
}

async fn check(command: bool, outcome: Outcome) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("EARLIER_ANSWER", 100, 10));
    let gate = if outcome == Outcome::Fail {
        provider.push_gated_results(vec![Err(cursor_server::Error::Provider(
            "HTTP 400: invalid summary".into(),
        ))])
    } else {
        provider.push_gated(text_response("DURABLE_DIGEST", 100, 10))
    };
    provider.push(text_response("FOLLOW_UP_ANSWER", 100, 10));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let state = run(
        &registry,
        "first",
        user_request(ID, "initial", "OLD_GOAL", MODEL, None),
    )
    .await
    .checkpoints
    .pop()
    .unwrap();
    let summary = if command {
        summary_request(ID, MODEL, state.clone())
    } else {
        request(
            ID,
            MODEL,
            Some(state.clone()),
            Action::SummarizeAction(Default::default()),
        )
    };
    let (events, final_state) = drive_summary(&registry, &provider, summary, gate, outcome).await;
    if outcome != Outcome::Complete {
        assert_eq!(events, ["queued", "rejected"]);
        assert_eq!(provider.requests().len(), 2);
        let (message, text) = if outcome == Outcome::Stop {
            ("other", "UNRELATED_QUESTION")
        } else {
            ("next", "NEW_GOAL")
        };
        let retry = run(
            &registry,
            "retry",
            user_request(ID, message, text, MODEL, Some(state)),
        )
        .await;
        assert_eq!(retry.checkpoints.last().unwrap().turns.len(), 2);
        let calls = provider.requests();
        assert_eq!(calls.len(), 3);
        let history = serde_json::to_string(&calls[2].history).unwrap();
        assert!(history.contains("EARLIER_ANSWER"));
        assert_eq!(
            history.matches("NEW_GOAL").count(),
            usize::from(outcome == Outcome::Fail)
        );
        assert_eq!(history.matches(text).count(), 1);
        return;
    }
    assert_eq!(
        events,
        [
            "queued",
            "compacted",
            "delivered",
            "appended",
            "answer",
            "ended"
        ]
    );
    let calls = provider.requests();
    assert_eq!(calls.len(), 3);
    assert!(calls[1].prompt.tools.is_empty());
    assert!(!serde_json::to_string(&calls[1].history)
        .unwrap()
        .contains("NEW_GOAL"));
    assert!(!calls[2].prompt.tools.is_empty());
    assert_eq!(calls[0].prompt, calls[2].prompt);
    let history = serde_json::to_string(&calls[2].history).unwrap();
    assert_eq!(history.matches("NEW_GOAL").count(), 1);
    assert!(history.contains("DURABLE_DIGEST"));
    assert!(!history.contains("EARLIER_ANSWER"));
    let state = final_state.unwrap();
    assert_eq!(state.summary_archives.len(), 1);
    // The explicit /summarize command has its own visible user turn.
    assert_eq!(state.turns.len(), 2 + usize::from(command));
}

fn follow_up() -> pb::AgentClientMessage {
    let Some(Client::RunRequest(request)) =
        user_request(ID, "next", "NEW_GOAL", MODEL, None).message
    else {
        unreachable!()
    };
    pb::AgentClientMessage {
        message: request.action.map(Client::ConversationAction),
    }
}

async fn drive_summary(
    registry: &TransportRegistry,
    provider: &fake_provider::FakeProvider,
    summary: pb::AgentClientMessage,
    gate: Arc<tokio::sync::Notify>,
    outcome: Outcome,
) -> (Vec<&'static str>, Option<pb::ConversationStateStructure>) {
    let handle = registry.get_or_create("manual").await.unwrap();
    let mut receiver = handle.subscribe();
    let append = async |seqno, message| {
        handle
            .command(TransportCommand::Append {
                seqno,
                message: Box::new(message),
            })
            .await
            .unwrap();
    };
    append(0, summary).await;
    let mut seq = 1;
    let mut events = Vec::new();
    let mut final_state = None;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), receiver.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let end: EndStream = serde_json::from_slice(&payload).unwrap();
            assert_eq!(
                matches!(end, EndStream::Success {}),
                outcome == Outcome::Complete,
                "{end:?}"
            );
            break;
        }
        let update = match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(Server::KvServerMessage(kv)) => {
                append(seq, kv_ack(kv.id)).await;
                seq += 1;
                continue;
            }
            Some(Server::ConversationCheckpointUpdate(state)) => {
                final_state = Some(state);
                continue;
            }
            Some(Server::InteractionUpdate(update)) => update.message,
            _ => continue,
        };
        match update {
            Some(Update::SummaryStarted(_)) => {
                tokio::time::timeout(Duration::from_secs(3), async {
                    while provider.requests().len() < 2 {
                        tokio::task::yield_now().await;
                    }
                })
                .await
                .unwrap();
                let follow = follow_up();
                append(seq, follow.clone()).await;
                append(seq + 1, follow).await;
                seq += 2;
            }
            Some(Update::ContextInjectionState(receipt)) => {
                match receipt.state.and_then(|s| s.state) {
                    Some(State::Queued(_)) => {
                        events.push("queued");
                        if outcome == Outcome::Stop {
                            let cancel = pb::ConversationAction {
                                action: Some(Action::CancelAction(Default::default())),
                                ..Default::default()
                            };
                            let stop = pb::AgentClientMessage {
                                message: Some(Client::ConversationAction(cancel)),
                            };
                            append(seq, stop).await;
                            seq += 1;
                        } else {
                            gate.notify_one();
                        }
                    }
                    Some(State::Delivered(_)) => events.push("delivered"),
                    Some(State::Rejected(_)) => events.push("rejected"),
                    other => panic!("unexpected receipt {other:?}"),
                }
            }
            Some(Update::SummaryCompleted(_)) => events.push("compacted"),
            Some(Update::UserMessageAppended(message)) => {
                assert_eq!(message.user_message.unwrap().message_id, "next");
                events.push("appended");
            }
            Some(Update::TextDelta(delta)) if delta.text == "FOLLOW_UP_ANSWER" => {
                events.push("answer")
            }
            Some(Update::TurnEnded(_)) => events.push("ended"),
            _ => {}
        }
    }
    (events, final_state)
}
