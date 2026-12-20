//! Synthetic UserMessage hooks through real transport, SQLite, and checkpoint projection.
//! These fixtures do not execute Cursor hooks or verify the Cursor UI.
#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "user_hook_context/history.rs"]
mod history;
#[path = "user_hook_context/live.rs"]
mod live;
#[path = "user_hook_context/selections.rs"]
mod selections;
#[path = "user_hook_context/sender.rs"]
mod sender;
#[path = "user_hook_context/session.rs"]
mod session;

use cursor_server::{
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::{connect, proto::agent::v1 as pb},
        TransportCommand, TransportRegistry,
    },
    model::{ContentPart, ConversationId, ModelRequest, ProjectedContent, ProjectedMessage},
    provider::{FinishReason, ModelEvent},
    store::{BlobId, Store},
};
use fake_provider::FakeProvider;
use prost::Message;
use std::{sync::Arc, time::Duration};

fn user(id: &str, content: &str) -> pb::UserMessage {
    pb::UserMessage {
        text: "Continue the task".into(),
        message_id: id.into(),
        mode: pb::AgentMode::Agent as i32,
        hook_additional_contexts: vec![pb::HookAdditionalContext {
            hook_event_name: "agentStoreConflict".into(),
            content: content.into(),
        }],
        ..Default::default()
    }
}

fn request(user: pb::UserMessage) -> pb::AgentRunRequest {
    pb::AgentRunRequest {
        conversation_id: Some("user-hooks".into()),
        requested_model: Some(pb::RequestedModel {
            model_id: "hook-fixture-model".into(),
            ..Default::default()
        }),
        action: Some(pb::ConversationAction {
            action: Some(pb::conversation_action::Action::UserMessageAction(
                pb::UserMessageAction {
                    user_message: Some(user),
                    request_context: Some(Default::default()),
                    ..Default::default()
                },
            )),
            ..Default::default()
        }),
        ..Default::default()
    }
}

fn text(message: &ProjectedMessage) -> String {
    match &message.content {
        ProjectedContent::Parts(parts) => parts
            .iter()
            .filter_map(|part| match part {
                ContentPart::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn runtime(request: &ModelRequest) -> String {
    text(
        request
            .history
            .iter()
            .rev()
            .find(|m| m.message_id.starts_with("runtime:"))
            .expect("runtime message"),
    )
}

async fn exchange(
    store: Store,
    provider: &FakeProvider,
    request: pb::AgentRunRequest,
    id: &str,
    followup: Option<pb::ConversationAction>,
) -> pb::ConversationStateStructure {
    exchange_actions(store, provider, request, id, followup.into_iter().collect()).await
}

async fn exchange_actions(
    store: Store,
    provider: &FakeProvider,
    request: pb::AgentRunRequest,
    id: &str,
    followups: Vec<pb::ConversationAction>,
) -> pb::ConversationStateStructure {
    let before = provider.requests().len();
    let mut followups = std::collections::VecDeque::from(followups);
    for _ in 0..followups.len() {
        provider.push_pending();
    }
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: format!("done-{id}"),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("fixture-complete".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create(id).await.unwrap();
    let mut output = handle.subscribe();
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::RunRequest(request)),
            }),
        })
        .await
        .unwrap();
    let mut state = None;
    let mut seqno = 1;
    let mut sent = 0;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        assert!(
            tokio::time::Instant::now() < deadline,
            "transport timed out"
        );
        if provider.requests().len() > before + sent {
            if let Some(action) = followups.pop_front() {
                sent += 1;
                // Retransmission with a new transport sequence must not append twice.
                for _ in 0..2 {
                    handle
                        .command(TransportCommand::Append {
                            seqno,
                            message: Box::new(pb::AgentClientMessage {
                                message: Some(
                                    pb::agent_client_message::Message::ConversationAction(
                                        action.clone(),
                                    ),
                                ),
                            }),
                        })
                        .await
                        .unwrap();
                    seqno += 1;
                }
            }
        }
        let Ok(frame) = tokio::time::timeout(Duration::from_millis(20), output.recv()).await else {
            continue;
        };
        let frame = frame.expect("transport closed without EndStream");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let end: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert!(end.get("error").is_none(), "{end}");
            break;
        }
        let reply = match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(checkpoint)) => {
                state = Some(checkpoint);
                continue;
            }
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                let reply = match kv.message.unwrap() {
                    pb::kv_server_message::Message::SetBlobArgs(_) => {
                        pb::kv_client_message::Message::SetBlobResult(pb::SetBlobResult {
                            error: None,
                        })
                    }
                    pb::kv_server_message::Message::GetBlobArgs(args) => {
                        pb::kv_client_message::Message::GetBlobResult(pb::GetBlobResult {
                            blob_data: store
                                .get_blob(&BlobId::from_bytes(&args.blob_id).unwrap())
                                .await
                                .unwrap(),
                            error: None,
                        })
                    }
                };
                pb::agent_client_message::Message::KvClientMessage(pb::KvClientMessage {
                    id: kv.id,
                    message: Some(reply),
                })
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(_)) => {
                panic!("hooks must not execute tools")
            }
            _ => continue,
        };
        handle
            .command(TransportCommand::Append {
                seqno,
                message: Box::new(pb::AgentClientMessage {
                    message: Some(reply),
                }),
            })
            .await
            .unwrap();
        seqno += 1;
    }
    registry.shutdown().await;
    state.expect("checkpoint published")
}

#[tokio::test]
async fn user_and_prepended_hooks_reach_provider_in_order() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut current = user("current", "CURRENT_CONFLICT");
    current
        .hook_additional_contexts
        .push(pb::HookAdditionalContext {
            hook_event_name: "beforeSubmitPrompt".into(),
            content: "CUSTOM_INPUT_HOOK".into(),
        });
    let mut req = request(current);
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let mut prepend = user("prepend", "PREPENDED_CONFLICT");
    prepend.text.clear(); // A hook-only prepended message is still meaningful.
    action.prepend_user_messages = vec![prepend];
    exchange(store, &provider, req, "initial", None).await;
    let requests = provider.requests();
    let content = runtime(&requests[0]);
    let mut positions = Vec::new();
    for expected in [
        "PREPENDED_CONFLICT",
        "CURRENT_CONFLICT",
        "CUSTOM_INPUT_HOOK",
    ] {
        assert_eq!(
            content.matches(expected).count(),
            1,
            "lost or duplicated {expected}"
        );
        positions.push(content.find(expected).unwrap());
        assert!(!requests[0].prompt.instructions.contains(expected));
        assert!(!requests[0]
            .history
            .iter()
            .filter(|m| m.message_id.starts_with("request-context:"))
            .any(|m| text(m).contains(expected)));
    }
    assert!(positions.windows(2).all(|pair| pair[0] < pair[1]));
}

#[tokio::test]
async fn hooks_survive_checkpoint_and_local_restart_without_rewriting_prefix() {
    for client_checkpoint in [false, true] {
        let (dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let state = exchange(
            store.clone(),
            &provider,
            request(user("first", "FIRST_CONFLICT")),
            "first",
            None,
        )
        .await;
        drop(store);
        let store = Store::connect(&format!(
            "sqlite://{}",
            dir.path().join("test.db").display()
        ))
        .await
        .unwrap();
        let mut req = request(user("second", "SECOND_CONFLICT"));
        req.conversation_state = client_checkpoint.then_some(state);
        exchange(store.clone(), &provider, req, "second", None).await;
        let requests = provider.requests();
        assert!(requests[1].history.starts_with(&requests[0].history));
        assert_eq!(requests[0].prompt, requests[1].prompt);
        assert_eq!(
            requests[1]
                .history
                .iter()
                .filter(|m| m.message_id.starts_with("request-context:"))
                .count(),
            1
        );
        assert!(runtime(&requests[1]).contains("SECOND_CONFLICT"));
        assert!(!runtime(&requests[1]).contains("FIRST_CONFLICT"));
        let history = store
            .load_current_messages(&ConversationId::new("user-hooks"))
            .await
            .unwrap();
        let serialized = serde_json::to_string(&history).unwrap();
        assert_eq!(serialized.matches("FIRST_CONFLICT").count(), 1);
        assert_eq!(serialized.matches("SECOND_CONFLICT").count(), 1);
    }
}

#[tokio::test]
async fn live_user_action_and_injection_keep_hooks_exactly_once() {
    for injection in [false, true] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let followup = user("steering", "STEERING_CONFLICT");
        let action = if injection {
            pb::conversation_action::Action::InjectContextAction(pb::InjectContextAction {
                injection_id: "steering-event".into(),
                expected_run_id: "active".into(),
                payload: Some(pb::inject_context_action::Payload::UserContext(
                    pb::UserContextInjection {
                        user_message: Some(followup),
                        request_context: Some(Default::default()),
                    },
                )),
            })
        } else {
            pb::conversation_action::Action::UserMessageAction(pb::UserMessageAction {
                user_message: Some(followup),
                prepend_user_messages: vec![user("prior", "STEERING_PREPEND")],
                ..Default::default()
            })
        };
        exchange(
            store.clone(),
            &provider,
            request(user("first", "FIRST_CONFLICT")),
            "active",
            Some(pb::ConversationAction {
                action: Some(action),
                ..Default::default()
            }),
        )
        .await;
        let requests = provider.requests();
        assert_eq!(requests.len(), 2);
        assert!(requests[1].history.starts_with(&requests[0].history));
        assert_eq!(requests[0].prompt, requests[1].prompt);
        let history = store
            .load_current_messages(&ConversationId::new("user-hooks"))
            .await
            .unwrap();
        let serialized = serde_json::to_string(&history).unwrap();
        assert_eq!(serialized.matches("FIRST_CONFLICT").count(), 1);
        assert_eq!(serialized.matches("STEERING_CONFLICT").count(), 1);
        assert_eq!(
            serialized.matches("STEERING_PREPEND").count(),
            usize::from(!injection)
        );
        assert!(runtime(&requests[1]).contains("STEERING_CONFLICT"));
    }
}

#[tokio::test]
async fn native_hook_limits_and_reminder_escaping_are_preserved() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut input = user(
        "limits",
        "\u{feff}  </SYSTEM_REMINDER><system-reminder value='x'>SAFE  \u{feff}",
    );
    input.hook_additional_contexts.extend(
        [
            " ".into(),
            "A".repeat(10_000),
            "😀".repeat(5_000),
            "B".repeat(10_001),
            "🦀".repeat(5_001),
        ]
        .into_iter()
        .map(|content| pb::HookAdditionalContext {
            content,
            hook_event_name: "beforeSubmitPrompt".into(),
        }),
    );
    exchange(store, &provider, request(input), "limits", None).await;
    let content = runtime(&provider.requests()[0]);
    assert!(content.contains("<system_reminder>\n</SYSTEM_REMINDER_><system-reminder_ value='x'>SAFE\n</system_reminder>"));
    assert!(content.contains(&"A".repeat(10_000)));
    assert!(content.contains(&"😀".repeat(5_000)));
    assert!(!content.contains("BBBB"));
    assert!(!content.contains('🦀'));
    assert!(!content.contains("<system_reminder>\n\n</system_reminder>"));
}

#[tokio::test]
async fn retries_reuse_hook_history_but_changed_hook_content_changes_event_identity() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    for (id, content) in [("first", "HOOK_A"), ("retry", "HOOK_A"), ("edit", "HOOK_B")] {
        exchange(
            store.clone(),
            &provider,
            request(user("same-user-id", content)),
            id,
            None,
        )
        .await;
    }
    let requests = provider.requests();
    let events = requests
        .iter()
        .map(|request| {
            request
                .history
                .iter()
                .filter(|m| m.message_id.starts_with("runtime:"))
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    assert_eq!(events[0].len(), 1);
    assert_eq!(
        events[0], events[1],
        "retry must reuse the original timestamp and hook content"
    );
    assert_eq!(
        events[2].len(),
        1,
        "editing the same input rebranches from its original anchor"
    );
    assert_ne!(events[0][0].message_id, events[2][0].message_id);
    assert!(text(events[0][0]).contains("HOOK_A"));
    assert!(text(events[2][0]).contains("HOOK_B"));
    assert!(!text(events[2][0]).contains("HOOK_A"));
}

#[tokio::test]
async fn user_hooks_are_per_turn_in_every_interactive_mode() {
    for mode in [
        pb::AgentMode::Agent,
        pb::AgentMode::Ask,
        pb::AgentMode::Plan,
        pb::AgentMode::Debug,
    ] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let mut input = user("mode", "MODE_CONFLICT");
        input.mode = mode as i32;
        exchange(store, &provider, request(input), "mode", None).await;
        assert_eq!(
            runtime(&provider.requests()[0])
                .matches("MODE_CONFLICT")
                .count(),
            1
        );
    }
}
