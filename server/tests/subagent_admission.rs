//! Exercises subagent admission through the Cursor HTTP and transport boundary.
#[path = "subagent_admission/attachments.rs"]
mod attachments;
#[path = "subagent_admission/custom_roles.rs"]
mod custom_roles;
#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;
#[path = "subagent_admission/multitask.rs"]
mod multitask;
#[path = "subagent_admission/notes.rs"]
mod notes;

use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
};
use cursor_server::{
    api::cursor,
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::{
            connect,
            proto::{agent::v1 as pb, aiserver::v1 as ai},
        },
        TransportCommand, TransportHandle, TransportRegistry,
    },
    network::NetworkClients,
    provider::{FinishReason, ModelEvent},
    store::{BlobId, Store},
};
use prost::Message;
use std::{sync::Arc, time::Duration};
use tower::ServiceExt;

fn registry(store: &Store, provider: &fake_provider::FakeProvider) -> TransportRegistry {
    let assets =
        PromptAssets::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"))
            .unwrap();
    TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(assets),
    )
}

fn run(message_id: &str, state: Option<pb::ConversationStateStructure>) -> pb::AgentClientMessage {
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::RunRequest(
            pb::AgentRunRequest {
                conversation_id: Some("subagent-admission-conversation".into()),
                subagent_type_name: Some("generalPurpose".into()),
                requested_model: Some(pb::RequestedModel {
                    model_id: "plugin:test/provider/model".into(),
                    ..Default::default()
                }),
                conversation_state: state,
                action: Some(pb::ConversationAction {
                    action: Some(pb::conversation_action::Action::UserMessageAction(
                        pb::UserMessageAction {
                            user_message: Some(pb::UserMessage {
                                text: "review this file again".into(),
                                message_id: message_id.into(),
                                mode: pb::AgentMode::Agent as i32,
                                ..Default::default()
                            }),
                            ..Default::default()
                        },
                    )),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
    }
}

async fn append(
    registry: &TransportRegistry,
    request_id: &str,
    headers: &[(&str, &str)],
    message: pb::AgentClientMessage,
) -> axum::response::Response {
    let wire = ai::BidiAppendRequest {
        request_id: Some(ai::BidiRequestId {
            request_id: request_id.into(),
        }),
        data: hex::encode(message.encode_to_vec()),
        ..Default::default()
    };
    let mut request = Request::post("/aiserver.v1.BidiService/BidiAppend")
        .header("content-type", "application/proto");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    cursor::router(
        registry.clone(),
        NetworkClients::new(registry.store().clone()),
    )
    .unwrap()
    .oneshot(request.body(Body::from(wire.encode_to_vec())).unwrap())
    .await
    .unwrap()
}

async fn complete(
    registry: &TransportRegistry,
    provider: &fake_provider::FakeProvider,
    request_id: &str,
    headers: &[(&str, &str)],
    message: pb::AgentClientMessage,
) -> pb::ConversationStateStructure {
    collect_blobs(registry, provider, request_id, headers, message)
        .await
        .0
}

async fn collect_blobs(
    registry: &TransportRegistry,
    provider: &fake_provider::FakeProvider,
    request_id: &str,
    headers: &[(&str, &str)],
    message: pb::AgentClientMessage,
) -> (pb::ConversationStateStructure, Vec<Vec<u8>>) {
    queue_reply(provider, request_id);
    let handle = registry.get_or_create(request_id).await.unwrap();
    let output = handle.subscribe();
    let response = append(registry, request_id, headers, message).await;
    let status = response.status();
    let body = to_bytes(response.into_body(), 4096).await.unwrap();
    assert_eq!(status, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    collect_output(registry, &handle, output, &[]).await
}

fn queue_reply(provider: &fake_provider::FakeProvider, request_id: &str) {
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: request_id.into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("review done".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
}

enum BlobReply {
    Found(&'static [u8]),
    Missing(&'static [u8]),
}

async fn collect_output(
    registry: &TransportRegistry,
    handle: &TransportHandle,
    mut output: tokio::sync::mpsc::UnboundedReceiver<bytes::Bytes>,
    mut expected_gets: &[BlobReply],
) -> (pb::ConversationStateStructure, Vec<Vec<u8>>) {
    let mut sent = Vec::new();
    let mut state = None;
    let mut seqno = 1;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .expect("terminal frame");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let terminal: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert!(terminal.get("error").is_none(), "{terminal}");
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(checkpoint)) => {
                state = Some(checkpoint)
            }
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                use pb::{
                    kv_client_message::Message as Reply, kv_server_message::Message as Request,
                };
                let reply = match kv.message.unwrap() {
                    Request::SetBlobArgs(set) => {
                        assert_eq!(set.blob_id, BlobId::digest(&set.blob_data).as_bytes());
                        sent.push(set.blob_id);
                        Reply::SetBlobResult(pb::SetBlobResult { error: None })
                    }
                    Request::GetBlobArgs(get) => {
                        let (next, rest) = expected_gets.split_first().expect("unexpected KV GET");
                        expected_gets = rest;
                        let (data, blob_data) = match next {
                            BlobReply::Found(data) => (data, Some(data.to_vec())),
                            BlobReply::Missing(data) => (data, None),
                        };
                        assert_eq!(get.blob_id, BlobId::digest(data).as_bytes());
                        Reply::GetBlobResult(pb::GetBlobResult {
                            blob_data,
                            error: None,
                        })
                    }
                };
                handle
                    .command(TransportCommand::Append {
                        seqno,
                        message: Box::new(pb::AgentClientMessage {
                            message: Some(pb::agent_client_message::Message::KvClientMessage(
                                pb::KvClientMessage {
                                    id: kv.id,
                                    message: Some(reply),
                                },
                            )),
                        }),
                    })
                    .await
                    .unwrap();
                seqno += 1;
            }
            _ => {}
        }
    }
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let active: Option<String> = sqlx::query_scalar("SELECT active_run_id FROM conversations WHERE conversation_id = 'subagent-admission-conversation'").fetch_one(registry.store().pool()).await.unwrap();
            if active.is_none() { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    assert!(expected_gets.is_empty(), "missing KV GET");
    (state.expect("checkpoint emitted"), sent)
}

#[tokio::test]
async fn subagent_starts_with_only_parent_request_header() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    complete(
        &registry,
        &provider,
        "request-only",
        &[("x-parent-request-id", "parent")],
        run("user", None),
    )
    .await;
    assert_eq!(provider.requests().len(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn subagent_starts_with_only_parent_tool_header() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    complete(
        &registry,
        &provider,
        "tool-only",
        &[("x-parent-agent-tool-call-id", "task")],
        run("user", None),
    )
    .await;
    assert_eq!(provider.requests().len(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn subagent_starts_with_paired_or_absent_headers() {
    for headers in [
        vec![],
        vec![
            ("x-parent-request-id", "parent"),
            ("x-parent-agent-tool-call-id", "task"),
        ],
    ] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        let registry = registry(&store, &provider);
        complete(
            &registry,
            &provider,
            "paired-or-absent",
            &headers,
            run("user", None),
        )
        .await;
        assert_eq!(provider.requests().len(), 1);
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn idless_subagent_retries_deduplicate_but_repeated_turns_keep_history() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    let first = complete(&registry, &provider, "idless-first", &[], run("", None)).await;
    complete(&registry, &provider, "idless-retry", &[], run("", None)).await;
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE message_id LIKE 'runtime:%'")
            .fetch_one(store.pool())
            .await
            .unwrap();
    assert_eq!(count, 1, "retry must not append a second user event");
    assert_eq!(
        provider.requests()[0].history,
        provider.requests()[1].history
    );
    // Start a new transport registry to exercise checkpoint hydration after restart.
    registry.shutdown().await;
    let registry = self::registry(&store, &provider);
    let second = complete(
        &registry,
        &provider,
        "idless-next-turn",
        &[],
        run("", Some(first.clone())),
    )
    .await;
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE message_id LIKE 'runtime:%'")
            .fetch_one(store.pool())
            .await
            .unwrap();
    assert_eq!(
        count, 2,
        "the same words after a completed turn are a new input"
    );
    let requests = provider.requests();
    assert_eq!(
        requests[0].history,
        requests[2].history[..requests[0].history.len()]
    );
    assert!(requests[2].history.len() > requests[0].history.len());
    assert_eq!(second.turns.len(), first.turns.len() + 1);
    let turn = pb::ConversationTurnStructure::decode(
        store
            .get_blob(&BlobId::from_bytes(second.turns.last().unwrap()).unwrap())
            .await
            .unwrap()
            .unwrap()
            .as_slice(),
    )
    .unwrap();
    let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) = turn.turn else {
        panic!("agent turn")
    };
    let user = pb::UserMessage::decode(
        store
            .get_blob(&BlobId::from_bytes(&turn.user_message).unwrap())
            .await
            .unwrap()
            .unwrap()
            .as_slice(),
    )
    .unwrap();
    assert!(!user.message_id.is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn idless_retry_ignores_an_empty_selected_context_after_restart() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    for (index, selection) in [None, Some(pb::SelectedContext::default()), None]
        .into_iter()
        .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.user_message.as_mut().unwrap().selected_context = selection;
        let registry = registry(&store, &provider);
        let uid = format!("retry-{index}");
        let state = complete(&registry, &provider, &uid, &[], input).await;
        registry.shutdown().await;
        assert_eq!(state.turns.len(), 1, "{uid}");
        let requests = provider.requests();
        assert_eq!(requests[0].history, requests[index].history);
    }
}

#[tokio::test]
async fn idless_subagent_compares_extra_context_by_content_after_restart() {
    use cursor_server::model::{ContentPart, ProjectedContent};
    use pb::extra_context_entry::DataOrBlobId::{BlobId, Data};

    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let note = "inspect </selected_context> first";
    let note_with_bom = format!("\u{feff}{note}");
    let blob = store.put_blob(note_with_bom.as_bytes(), &[]).await.unwrap();
    let mut previous = vec![];
    for (index, (entries, extra, turns)) in [
        (vec![], vec!["", "\u{feff}"], 1),
        (vec![Data(note.into())], vec!["tail"], 2),
        (
            vec![BlobId(blob.as_bytes().to_vec())],
            vec![note_with_bom.as_str(), note, "tail", ""],
            2,
        ),
        (vec![Data(note_with_bom.clone())], vec!["tail"], 2),
        (vec![], vec![note, "tail"], 2),
        (vec![Data("up\u{feff}dated".into())], vec!["tail"], 3),
    ]
    .into_iter()
    .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.user_message.as_mut().unwrap().selected_context = Some(pb::SelectedContext {
            extra_context_entries: entries
                .into_iter()
                .map(|data| pb::ExtraContextEntry {
                    data_or_blob_id: Some(data),
                })
                .collect(),
            extra_context: extra.into_iter().map(String::from).collect(),
            ..Default::default()
        });
        let registry = registry(&store, &provider);
        let uid = format!("extra-{index}");
        let state = complete(&registry, &provider, &uid, &[], input).await;
        registry.shutdown().await;
        assert_eq!(state.turns.len(), turns, "{uid}");
        let history = provider.requests().last().unwrap().history.clone();
        assert!(history.starts_with(&previous), "{uid}");
        assert_eq!(history == previous, matches!(index, 2..=4), "{uid}");
        let ProjectedContent::Parts(parts) = &history.last().unwrap().content else {
            panic!()
        };
        let [ContentPart::Text { text }] = parts.as_slice() else {
            panic!()
        };
        match turns {
            1 => assert!(!text.contains("<selected_context>")),
            2 => assert!(text.contains("<selected_context>\ninspect &lt;/selected_context> first\n\ntail\n</selected_context>")),
            _ => assert!(text.contains("<selected_context>\nup\u{feff}dated\n\ntail\n</selected_context>")),
        }
        previous = history;
    }
}

#[tokio::test]
async fn idless_child_distinguishes_fork_sender_and_trailing_history_on_restart() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut previous = Vec::new();
    for (i, (fork, sender, tail, turns)) in [
        (None, None, None, 1),
        (Some(""), None, None, 1),
        (Some("branch"), None, None, 2),
        (Some("branch"), Some("alice"), None, 3),
        (Some("branch"), Some("bob"), None, 4),
        (Some("branch"), Some("bob"), Some("one"), 5),
        (Some("branch"), Some("bob"), Some("two"), 6),
        (Some("branch"), Some("bob"), Some("two"), 6),
    ]
    .into_iter()
    .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        let user = action.user_message.as_mut().unwrap();
        user.forked_context = fork.map(str::to_owned);
        user.sender = sender.map(|id| pb::MessageSender {
            kind: pb::message_sender::Kind::ProjectTeammate as i32,
            id: id.into(),
            display_name: "same name".into(),
        });
        action.trailing_conversation_history = tail.map(|note| pb::ConversationHistory {
            messages: vec![pb::ConversationHistoryMessage {
                message: Some(pb::conversation_history_message::Message::User(
                    pb::ConversationHistoryUserMessage {
                        content: vec![pb::ConversationHistoryUserContent {
                            content: Some(pb::conversation_history_user_content::Content::Text(
                                pb::ConversationHistoryTextContent { text: note.into() },
                            )),
                        }],
                    },
                )),
            }],
            replace_user_info: None,
        });
        let registry = registry(&store, &provider);
        let uid = format!("fork-{i}");
        let state = complete(&registry, &provider, &uid, &[], input).await;
        registry.shutdown().await;
        assert_eq!(state.turns.len(), turns, "{uid}");
        let history = provider.requests().last().unwrap().history.clone();
        assert!(history.starts_with(&previous), "{uid}");
        assert_eq!(history == previous, matches!(i, 1 | 7), "{uid}");
        previous = history;
    }
}

#[tokio::test]
async fn idless_child_retries_preserve_the_original_windows_focus_across_restarts() {
    use cursor_server::model::{ContentPart, ProjectedContent};
    use pb::invocation_context::{ide_state::File, Data, IdeState};
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut prior = Vec::new();
    for (i, (path, turns, retry)) in [
        (r"C:\project\前端\main.rs", 1, false),
        ("c:/project/前端/main.rs", 1, true),
        ("C:/project/后端/main.rs", 2, false),
        (r"c:\project\后端\main.rs", 2, true),
        ("D:/project/后端/main.rs", 3, false),
    ]
    .into_iter()
    .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.user_message.as_mut().unwrap().selected_context = Some(pb::SelectedContext {
            invocation_context: Some(pb::InvocationContext {
                data: Some(Data::IdeState(IdeState {
                    visible_files: vec![File {
                        path: path.into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                })),
            }),
            ..Default::default()
        });
        let registry = registry(&store, &provider);
        let state = complete(&registry, &provider, &format!("focus-{i}"), &[], input).await;
        registry.shutdown().await;
        let history = provider.requests().pop().unwrap().history;
        assert_eq!(state.turns.len(), turns, "{path}");
        assert!(history.starts_with(&prior), "{path}");
        assert_eq!(history == prior, retry, "{path}");
        if !retry {
            let ProjectedContent::Parts(parts) = &history.last().unwrap().content else {
                unreachable!()
            };
            assert!(matches!(&parts[..], [ContentPart::Text { text }] if text.contains(path)));
        }
        prior = history;
    }
}

#[tokio::test]
async fn distinct_idless_inputs_without_snapshots_keep_the_prior_turn_after_restarts() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut prior: Option<Vec<_>> = None;
    let extra = "concentrate on the tests";
    let selected = "selected-file";
    for (index, (text, extra, selection, path, relative)) in [
        ("inspect", "", "", "", None),
        ("report", "", "", "", None),
        ("report", extra, "", "", None),
        ("report", extra, selected, "", None),
        ("report", extra, selected, "first.rs", None),
        ("report", extra, selected, "second.rs", None),
        ("report", extra, selected, "", Some("UI/main.rs")),
        ("report", extra, selected, "", Some("Server/main.rs")),
    ]
    .into_iter()
    .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        let user = action.user_message.as_mut().unwrap();
        user.text = text.into();
        if !extra.is_empty() {
            action.prepend_user_messages.push(pb::UserMessage {
                text: extra.into(),
                ..Default::default()
            });
        }
        if !selection.is_empty() {
            user.selected_context = Some(pb::SelectedContext {
                extra_context: vec![selection.into()],
                invocation_context: (!path.is_empty() || relative.is_some()).then(|| {
                    pb::InvocationContext {
                        data: Some(pb::invocation_context::Data::IdeState(
                            pb::invocation_context::IdeState {
                                visible_files: vec![pb::invocation_context::ide_state::File {
                                    path: path.into(),
                                    relative_path: relative.map(str::to_owned),
                                    ..Default::default()
                                }],
                                ..Default::default()
                            },
                        )),
                    }
                }),
                ..Default::default()
            });
        }
        for attempt in 0..2 {
            let registry = registry(&store, &provider);
            let uid = format!("input-{index}-{attempt}");
            let state = complete(&registry, &provider, &uid, &[], input.clone()).await;
            registry.shutdown().await;
            assert_eq!(state.turns.len(), index + 1, "{uid}");
            let history = provider.requests().last().unwrap().history.clone();
            if let Some(previous) = &prior {
                if attempt == 0 {
                    assert!(history.len() > previous.len() && history.starts_with(previous));
                } else {
                    assert_eq!(&history, previous, "same job must retain its base");
                }
            }
            prior = Some(history);
        }
    }
    let anchors: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM input_anchors")
        .fetch_one(store.pool())
        .await
        .unwrap();
    assert_eq!(anchors, 8);
}

#[tokio::test]
async fn empty_parent_headers_are_rejected_before_provider_execution() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    for (index, headers) in [
        vec![("x-parent-request-id", "")],
        vec![("x-parent-agent-tool-call-id", "")],
        vec![
            ("x-parent-request-id", "parent"),
            ("x-parent-agent-tool-call-id", ""),
        ],
    ]
    .iter()
    .enumerate()
    {
        let response = append(
            &registry,
            &format!("empty-{index}"),
            headers,
            run("user", None),
        )
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert!(
            registry.local(&format!("empty-{index}")).await.is_none(),
            "a rejected parent must not make a route available to RunSSE"
        );
    }
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn rejected_subagent_does_not_claim_the_conversation_for_a_retry() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    let mut bad = run("", None);
    let Some(pb::agent_client_message::Message::RunRequest(first)) = &mut bad.message else {
        unreachable!()
    };
    first.conversation_id = Some("never-admitted".into());
    let response = append(&registry, "retry", &[("x-parent-request-id", "")], bad).await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    complete(
        &registry,
        &provider,
        "retry",
        &[("x-parent-agent-tool-call-id", "task")],
        run("", None),
    )
    .await;
    assert_eq!(provider.requests().len(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn empty_conversation_cannot_publish_a_local_subagent_route() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    let mut message = run("", None);
    let Some(pb::agent_client_message::Message::RunRequest(first)) = &mut message.message else {
        unreachable!()
    };
    first.conversation_id = Some(String::new());
    let response = append(
        &registry,
        "empty-conversation",
        &[("x-parent-request-id", "parent")],
        message,
    )
    .await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert!(registry.local("empty-conversation").await.is_none());
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn invalid_parent_on_an_existing_transport_keeps_the_original_binding() {
    use cursor_server::cursor::TransportParent;
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    let existing = registry.get_or_create("existing").await.unwrap();
    let parent = TransportParent {
        request_id: Some("parent".into()),
        tool_call_id: None,
    };
    existing.set_parent(parent.clone()).unwrap();
    for value in ["", "different"] {
        let response = append(
            &registry,
            "existing",
            &[("x-parent-request-id", value)],
            run("id", None),
        )
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let retained = registry.local("existing").await.unwrap();
        assert_eq!(retained.parent(), Some(parent.clone()));
        assert_eq!(
            retained.conversation_id(),
            None,
            "failed append must not bind conversation id"
        );
    }
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn conflicting_conversation_cannot_enrich_the_parent_on_a_live_transport() {
    use cursor_server::cursor::TransportParent;
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    let handle = registry.get_or_create("bound").await.unwrap();
    let parent = TransportParent {
        request_id: Some("parent".into()),
        tool_call_id: None,
    };
    handle.set_parent(parent.clone()).unwrap();
    handle.set_conversation_id("bound-conversation").unwrap();
    let response = append(
        &registry,
        "bound",
        &[("x-parent-agent-tool-call-id", "wrong-task")],
        run("id", None),
    )
    .await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(handle.parent(), Some(parent));
    assert_eq!(
        handle.conversation_id().as_deref(),
        Some("bound-conversation")
    );
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn competing_local_runs_never_combine_two_conversations_and_parents() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    provider.push_pending();
    let handle = registry.get_or_create("competing").await.unwrap();
    let mut output = handle.subscribe();
    let attempt = |id: &'static str| {
        let registry = registry.clone();
        async move {
            let mut message = run(id, None);
            let Some(pb::agent_client_message::Message::RunRequest(first)) = &mut message.message
            else {
                unreachable!()
            };
            first.conversation_id = Some(id.into());
            let response = append(
                &registry,
                "competing",
                &[("x-parent-agent-tool-call-id", id)],
                message,
            )
            .await;
            (id, response.status())
        }
    };
    let (left, right) = tokio::try_join!(
        tokio::spawn(attempt("left")),
        tokio::spawn(attempt("right"))
    )
    .unwrap();
    let (accepted, rejected) = if left.1.is_success() {
        (left, right)
    } else {
        (right, left)
    };
    assert_eq!(accepted.1, StatusCode::OK);
    assert_eq!(rejected.1, StatusCode::BAD_REQUEST);
    assert_eq!(handle.conversation_id().as_deref(), Some(accepted.0));
    assert_eq!(
        handle.parent().unwrap().tool_call_id.as_deref(),
        Some(accepted.0)
    );
    handle.disconnect().await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while output.recv().await.is_some() {}
    })
    .await
    .unwrap();
    registry.shutdown().await;
}

#[tokio::test]
async fn parent_metadata_enrichment_is_atomic_and_never_clears_known_ids() {
    use cursor_server::cursor::TransportParent;
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    let handle = registry.get_or_create("metadata").await.unwrap();
    let request_only = TransportParent {
        request_id: Some("parent".into()),
        tool_call_id: None,
    };
    let tool_only = TransportParent {
        request_id: None,
        tool_call_id: Some("task".into()),
    };
    handle.set_parent(request_only.clone()).unwrap();
    // A conflicting request ID must not partially add the new tool ID.
    assert!(handle
        .set_parent(TransportParent {
            request_id: Some("other".into()),
            tool_call_id: Some("wrong-task".into())
        })
        .is_err());
    assert_eq!(handle.parent(), Some(request_only.clone()));
    handle.set_parent(tool_only.clone()).unwrap();
    handle.set_parent(request_only).unwrap();
    handle.set_parent(tool_only).unwrap();
    let expected = handle.parent();
    assert_eq!(
        expected,
        Some(TransportParent {
            request_id: Some("parent".into()),
            tool_call_id: Some("task".into())
        })
    );
    assert!(handle
        .set_parent(TransportParent {
            request_id: None,
            tool_call_id: Some("other-task".into())
        })
        .is_err());
    assert_eq!(handle.parent(), expected);
    registry.shutdown().await;
}

#[tokio::test]
async fn missing_message_id_on_a_root_run_is_still_rejected() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    let handle = registry.get_or_create("invalid-root").await.unwrap();
    let mut output = handle.subscribe();
    let mut message = run("", None);
    let Some(pb::agent_client_message::Message::RunRequest(request)) = message.message.as_mut()
    else {
        unreachable!()
    };
    request.subagent_type_name = None;
    assert_eq!(
        append(&registry, "invalid-root", &[], message)
            .await
            .status(),
        StatusCode::OK
    );
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let error: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert!(error["error"]["message"]
                .as_str()
                .unwrap()
                .contains("has no message_id"));
            break;
        }
    }
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn idless_subagent_with_only_tool_header_keeps_parent_progress() {
    check_parent_progress(false).await;
}

#[tokio::test]
async fn late_parent_call_id_links_progress_after_compilation() {
    check_parent_progress(true).await;
}

async fn subscribe(
    registry: &TransportRegistry,
    id: &str,
    headers: &[(&str, &str)],
) -> axum::response::Response {
    let mut request =
        Request::post("/agent.v1.AgentService/RunSSE").header("content-type", "application/proto");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let body = pb::BidiRequestId {
        request_id: id.into(),
    }
    .encode_to_vec();
    cursor::router(
        registry.clone(),
        NetworkClients::new(registry.store().clone()),
    )
    .unwrap()
    .oneshot(request.body(Body::from(body)).unwrap())
    .await
    .unwrap()
}

async fn upload_idless_child(registry: &TransportRegistry, id: &str) -> TransportHandle {
    let mut message = run("", None);
    let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut message.message else {
        unreachable!()
    };
    run.exclude_workspace_context = Some(true);
    let response = append(
        registry,
        id,
        &[
            ("x-parent-request-id", "parent"),
            ("x-cursor-client-type", "acp"),
        ],
        message,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    registry.local(id).await.unwrap()
}

#[tokio::test]
async fn idless_child_without_a_reader_expires_without_a_model_call() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    let handle = upload_idless_child(&registry, "unread").await;
    let mut output = handle.subscribe();
    tokio::task::yield_now().await;
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(31)).await;
    tokio::time::resume();
    tokio::time::timeout(Duration::from_secs(3), async {
        while output.recv().await.is_some() {}
        while registry.local("unread").await.is_some() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("unread upload did not expire");
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

#[tokio::test]
async fn idless_child_without_a_checkpoint_uses_the_first_subscription_to_distinguish_tasks() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    for (id, call, expected) in [
        ("first", "start", 1),
        ("second", "resume", 2),
        ("retry", "resume", 2),
    ] {
        queue_reply(&provider, id);
        let handle = upload_idless_child(&registry, id).await;
        let output = handle.subscribe();
        // Let the upload reach preparation before its HTTP reader arrives.
        tokio::time::sleep(Duration::from_millis(150)).await;
        let stream = subscribe(&registry, id, &[("x-parent-agent-tool-call-id", call)]).await;
        assert_eq!(stream.status(), StatusCode::OK);
        let (state, _) = collect_output(&registry, &handle, output, &[]).await;
        assert_eq!(state.turns.len(), expected, "{id}");
    }
    let calls = provider.requests();
    assert_eq!(calls.len(), 3);
    assert!(calls[1].history.starts_with(&calls[0].history));
    assert_eq!(calls[1].history, calls[2].history);
    registry.shutdown().await;
}

#[tokio::test]
async fn run_sse_must_not_claim_or_replace_conflicting_parent_ids() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(&store, &provider);
    let id = "split-child";
    let task = "x-parent-agent-tool-call-id";
    let request = "x-parent-request-id";
    let prewarm = pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::PrewarmRequest(
            pb::PrewarmRequest {
                requested_model: Some(pb::RequestedModel {
                    model_id: "plugin:test/provider/model".into(),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )),
    };
    let response = append(&registry, id, &[(task, "task")], prewarm).await;
    assert_eq!(response.status(), StatusCode::OK);
    let handle = registry.local(id).await.unwrap();
    let original = handle.parent().unwrap();
    assert_eq!(original.request_id, None);
    for headers in [
        vec![(request, "")],
        vec![(task, "other"), (request, "wrong")],
    ] {
        let rejected = subscribe(&registry, id, &headers).await;
        assert_eq!(rejected.status(), StatusCode::BAD_REQUEST);
        assert_eq!(handle.parent().as_ref(), Some(&original));
    }
    let first = subscribe(&registry, id, &[(request, "parent")]).await;
    assert_eq!(first.status(), StatusCode::OK);
    let bound = handle.parent().unwrap();
    assert_eq!(bound.request_id.as_deref(), Some("parent"));
    assert_eq!(bound.tool_call_id.as_deref(), Some("task"));
    let conflict = subscribe(&registry, id, &[(request, "another")]).await;
    assert_eq!(conflict.status(), StatusCode::BAD_REQUEST);
    let replacement = subscribe(&registry, id, &[]).await;
    assert_eq!(replacement.status(), StatusCode::OK);
    assert_eq!(handle.parent(), Some(bound));
    assert!(provider.requests().is_empty());
    registry.shutdown().await;
}

async fn check_parent_progress(late: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut first = None;
    // A provider can reuse a tool call ID in the next model response.
    for (index, step) in [
        serde_json::json!({"current_step":"reading","completed_subtitle":"file read"}),
        serde_json::json!({"current_step":"reviewing","final_summary":"review complete"}),
    ]
    .into_iter()
    .enumerate()
    {
        let events = vec![
            ModelEvent::Start {
                model_call_id: format!("progress-{index}"),
            },
            ModelEvent::ToolCallStart {
                index: 0,
                call_id: "progress-call".into(),
                name: "UpdateCurrentStep".into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index: 0,
                delta: step.to_string(),
            },
            ModelEvent::ToolCallEnd { index: 0 },
            ModelEvent::Done(FinishReason::ToolUse),
        ];
        if index == 0 && late {
            first = Some(provider.push_gated(events));
        } else {
            provider.push(events);
        }
    }
    let registry = registry(&store, &provider);
    let headers = if late {
        [("x-parent-request-id", "parent")]
    } else {
        [("x-parent-agent-tool-call-id", "parent-task")]
    };
    let request = "idless-progress";
    let bind_parent = async {
        if let Some(first) = first {
            tokio::time::timeout(Duration::from_secs(5), async {
                while provider.requests().is_empty() {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            let stream = subscribe(
                &registry,
                request,
                &[("x-parent-agent-tool-call-id", "parent-task")],
            )
            .await;
            assert_eq!(stream.status(), StatusCode::OK);
            first.notify_one();
            return Some(stream);
        }
        None
    };
    let (state, _stream) = tokio::join!(
        complete(&registry, &provider, request, &headers, run("", None)),
        bind_parent
    );
    let progress = state
        .communicate_update_states_by_parent_tool_call_id
        .get("parent-task")
        .expect("parent association survives partial headers");
    assert_eq!(progress.final_summary.as_deref(), Some("review complete"));
    assert_eq!(progress.completed_subtitle.as_deref(), Some("file read"));
    let history: Vec<_> = progress
        .history
        .iter()
        .map(|entry| (entry.step.as_str(), entry.message_index))
        .collect();
    assert_eq!(history, [("reading", 1), ("reviewing", 2)]);
    assert_eq!(provider.requests().len(), 3);
    registry.shutdown().await;
}
