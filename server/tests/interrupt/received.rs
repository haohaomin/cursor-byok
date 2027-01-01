//! Results already received at the steering boundary must survive resume.
use super::queued::{append, follow_up};
use super::*;

async fn hide_model(store: &cursor_server::store::Store) -> String {
    use cursor_server::model::{ModelChannelInput, ModelChannelSelection};
    let channel: ModelChannelInput = serde_json::from_value(serde_json::json!({
        "name":"other", "type":"openai", "base_url":"https://example.test", "api_key":"synthetic"
    }))
    .unwrap();
    let hidden = store
        .create_model(&channel.model_input("hidden"))
        .await
        .unwrap();
    store
        .select_model_channel(&ModelChannelSelection::None)
        .await
        .unwrap();
    hidden.model_hash
}

#[tokio::test]
async fn later_accepted_run_cancels_an_older_unresolved_selection() {
    let (_directory, store) = fixtures::temp_store().await;
    let hidden = hide_model(&store).await;
    // A hidden selection is valid for /summarize only. Hold it in preflight
    // deterministically, without relying on database or provider timing.
    let mut message = client_run_for_model("older", "parent", &hidden);
    let Some(pb::agent_client_message::Message::RunRequest(request)) = &mut message.message else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        &mut request.action.as_mut().unwrap().action
    else {
        unreachable!()
    };
    let user = action.user_message.as_mut().unwrap();
    user.text.clear();
    user.text_blob_id = Some(
        cursor_server::store::BlobId::digest(b"/summarize")
            .as_bytes()
            .to_vec(),
    );
    assert_waiting_request_is_superseded(store, message).await;
}

#[tokio::test]
async fn later_accepted_run_cancels_an_older_checkpoint_read() {
    let (_directory, store) = fixtures::temp_store().await;
    let id = cursor_server::store::BlobId::digest(br#"{"role":"system","content":"waiting"}"#);
    let state = pb::ConversationStateStructure {
        root_prompt_messages_json: vec![id.as_bytes().to_vec()],
        ..Default::default()
    };
    let message = client_run_for_model_with_state("older", "parent", "test-model", Some(state));
    assert_waiting_request_is_superseded(store, message).await;
}

async fn assert_waiting_request_is_superseded(
    store: cursor_server::store::Store,
    message: pb::AgentClientMessage,
) {
    let provider = fake_provider::FakeProvider::default();
    provider.push(text_response("accepted"));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let older = registry.get_or_create("older").await.unwrap();
    let mut waiting = older.subscribe();
    append(&older, 0, message).await;
    let frame = tokio::time::timeout(std::time::Duration::from_secs(5), waiting.recv())
        .await
        .unwrap()
        .unwrap();
    let (_, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
    assert!(matches!(
        pb::AgentServerMessage::decode(payload).unwrap().message,
        Some(pb::agent_server_message::Message::KvServerMessage(
            pb::KvServerMessage {
                message: Some(pb::kv_server_message::Message::GetBlobArgs(_)),
                ..
            }
        ))
    ));

    let newer = registry.get_or_create("newer").await.unwrap();
    let mut output = newer.subscribe();
    append(&newer, 0, client_run_for("newer", "parent")).await;
    drain_successfully(&newer, &mut output, &mut 1).await;
    let frame = tokio::time::timeout(std::time::Duration::from_secs(2), waiting.recv())
        .await
        .expect("superseded request still waiting for KV data")
        .unwrap();
    let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
    assert_ne!(flags & connect::END_STREAM_FLAG, 0);
    let end: serde_json::Value = serde_json::from_slice(&payload).unwrap();
    assert_eq!(end["error"]["code"], "canceled");
    assert_eq!(provider.requests().len(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn malformed_replacements_leave_the_active_read_running() {
    use cursor_server::model::ProjectedContent;

    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(tool_response("read", "Read", r#"{"path":"/tmp/a"}"#));
    provider.push(text_response("done"));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("active").await.unwrap();
    let mut output = handle.subscribe();
    append(&handle, 0, client_run_for("active", "parent")).await;
    let mut seq = 1;
    let id = wait_for_exec(&handle, &mut output, &mut seq, "Read").await;
    let hidden = hide_model(&store).await;
    let conversation = ConversationId::new("parent");
    let owner = store
        .conversation(&conversation)
        .await
        .unwrap()
        .unwrap()
        .active_run_id;
    assert!(owner.is_some());

    for case in [
        "missing-user",
        "missing-id",
        "mode",
        "mode-only",
        "mode-resume",
        "mode-summary",
        "mode-with-metadata",
        "branch-without-mode",
        "branch-zero-mode",
        "turn-without-mode",
        "turn-custom-mode",
        "turn-resume",
        "turn-summary",
        "turn-missing",
        "model",
        "blob",
        "text-kv",
        "prepend-kv",
        "prepend-missing",
        "user-selection",
        "user-image",
        "prepend-selection",
        "prepend-image",
        "prefetch",
        "history",
        "root-prefetch",
        "root-cache",
        "root-kv",
        "root-pair",
        "root-order",
        "context",
        "context-rejected",
        "context-staged-wrong-id",
        "context-staged-wrong-length",
        "context-invalid",
        "context-invalid-with-miss",
        "context-mcp",
        "context-length-with-miss",
        "mcp",
        "image",
        "resume",
        "hidden",
        "hidden-upload",
        "hidden-cache",
        "hidden-kv",
    ] {
        let mut message = client_run_for(case, "parent");
        let Some(pb::agent_client_message::Message::RunRequest(request)) = &mut message.message
        else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            &mut request.action.as_mut().unwrap().action
        else {
            unreachable!()
        };
        let user = action.user_message.as_mut().unwrap();
        user.message_id = case.into();
        match case {
            "missing-user" => action.user_message = None,
            "missing-id" => user.message_id.clear(),
            "mode" => user.mode = 999,
            "branch-without-mode" | "branch-zero-mode" => {
                user.mode = pb::AgentMode::Unspecified as i32;
                request.conversation_state = Some(pb::ConversationStateStructure {
                    active_branch_name: Some("another".into()),
                    mode: (case == "branch-zero-mode").then_some(user.mode),
                    ..Default::default()
                });
            }
            "turn-without-mode" | "turn-custom-mode" | "turn-resume" | "turn-summary"
            | "turn-missing" => {
                use pb::{conversation_action::Action, conversation_turn_structure::Turn};
                user.mode = pb::AgentMode::Unspecified as i32;
                let selected = pb::UserMessage {
                    mode: if case == "turn-without-mode" {
                        user.mode
                    } else {
                        pb::AgentMode::Custom as i32
                    },
                    message_id: format!("prior-{case}"),
                    ..Default::default()
                };
                let selected = selected.encode_to_vec();
                let id = cursor_server::store::BlobId::digest(&selected)
                    .as_bytes()
                    .to_vec();
                let turn = pb::ConversationTurnStructure {
                    turn: Some(Turn::AgentConversationTurn(
                        pb::AgentConversationTurnStructure {
                            user_message: id.clone(),
                            ..Default::default()
                        },
                    )),
                };
                let turn = store.put_blob(&turn.encode_to_vec(), &[]).await.unwrap();
                if case != "turn-missing" {
                    request.pre_fetched_blobs.push(pb::PreFetchedBlob {
                        id,
                        value: selected,
                    });
                }
                request.conversation_state = Some(pb::ConversationStateStructure {
                    turns: vec![turn.as_bytes().to_vec()],
                    ..Default::default()
                });
                if case == "turn-resume" {
                    request.action.as_mut().unwrap().action =
                        Some(Action::ResumeAction(Default::default()));
                } else if case == "turn-summary" {
                    request.action.as_mut().unwrap().action =
                        Some(Action::SummarizeAction(Default::default()));
                }
            }
            "mode-only" | "mode-resume" | "mode-summary" | "mode-with-metadata" => {
                use pb::conversation_action::Action;
                user.mode = pb::AgentMode::Unspecified as i32;
                request.conversation_state = Some(pb::ConversationStateStructure {
                    mode: Some(if case == "mode-only" {
                        999
                    } else {
                        pb::AgentMode::Custom as i32
                    }),
                    active_branch_name: (case == "mode-with-metadata").then(|| "main".into()),
                    ..Default::default()
                });
                if case == "mode-resume" {
                    request.action.as_mut().unwrap().action =
                        Some(Action::ResumeAction(Default::default()));
                } else if case == "mode-summary" {
                    request.action.as_mut().unwrap().action =
                        Some(Action::SummarizeAction(Default::default()));
                }
            }
            "hidden" | "hidden-upload" | "hidden-cache" | "hidden-kv" => {
                request.requested_model.as_mut().unwrap().model_id = hidden.clone();
                if case != "hidden" {
                    let value = if case == "hidden-kv" {
                        "client"
                    } else {
                        "cached"
                    }
                    .as_bytes();
                    let id = cursor_server::store::BlobId::digest(value)
                        .as_bytes()
                        .to_vec();
                    user.text.clear();
                    user.text_blob_id = Some(id.clone());
                    if case == "hidden-upload" {
                        request.pre_fetched_blobs.push(pb::PreFetchedBlob {
                            id,
                            value: value.to_vec(),
                        });
                    }
                }
            }
            "model" => request.requested_model.as_mut().unwrap().parameters.push(
                pb::requested_model::ModelParameterValue {
                    id: "context".into(),
                    value: "broken".into(),
                },
            ),
            "blob" => {
                user.text.clear();
                user.text_blob_id = Some(vec![1]);
            }
            "user-selection" | "user-image" | "prepend-selection" | "prepend-image" => {
                let id = cursor_server::store::BlobId::digest(b"absent attachment")
                    .as_bytes()
                    .to_vec();
                let mut selection = pb::SelectedContext::default();
                if case.ends_with("-selection") {
                    selection.extra_context_entries.push(pb::ExtraContextEntry {
                        data_or_blob_id: Some(pb::extra_context_entry::DataOrBlobId::BlobId(id)),
                    });
                } else {
                    selection.selected_images.push(pb::SelectedImage {
                        mime_type: "image/png".into(),
                        data_or_blob_id: Some(pb::selected_image::DataOrBlobId::BlobId(id)),
                        ..Default::default()
                    });
                }
                if case.starts_with("user-") {
                    user.selected_context = Some(selection);
                } else {
                    action.prepend_user_messages.push(pb::UserMessage {
                        message_id: "new-note".into(),
                        selected_context: Some(selection),
                        ..Default::default()
                    });
                }
            }
            "text-kv" | "prepend-kv" | "prepend-missing" => {
                let id = cursor_server::store::BlobId::digest(b"pending user text");
                let pending = if case == "text-kv" {
                    user
                } else {
                    action.prepend_user_messages.push(pb::UserMessage {
                        message_id: "intro".into(),
                        ..Default::default()
                    });
                    action.prepend_user_messages.last_mut().unwrap()
                };
                pending.text.clear();
                pending.text_blob_id = Some(id.as_bytes().to_vec());
            }
            "prefetch" => request.pre_fetched_blobs.push(pb::PreFetchedBlob {
                id: vec![1; 32],
                value: b"wrong digest".to_vec(),
            }),
            "history" => {
                request.conversation_state = Some(pb::ConversationStateStructure {
                    root_prompt_messages_json: vec![vec![1]],
                    ..Default::default()
                })
            }
            "root-prefetch" | "root-cache" | "root-kv" | "root-pair" | "root-order" => {
                let data = match case {
                    "root-kv" => br#"{"role":"user","content":"from client"}"#.as_slice(),
                    "root-pair" => br#"{"role":"assistant","content":[{"type":"tool-call","toolName":"Read","toolCallId":"a"}]}"#,
                    _ => br#"{"role":"user","content":"missing prompt"}"#,
                };
                let id = cursor_server::store::BlobId::digest(data)
                    .as_bytes()
                    .to_vec();
                let mut state = pb::ConversationStateStructure::default();
                if matches!(case, "root-pair" | "root-order") {
                    let prompt = store
                        .put_blob(br#"{"role":"system","content":"prompt"}"#, &[])
                        .await
                        .unwrap();
                    state
                        .root_prompt_messages_json
                        .push(prompt.as_bytes().to_vec());
                }
                if case == "root-prefetch" {
                    request.pre_fetched_blobs.push(pb::PreFetchedBlob {
                        id: id.clone(),
                        value: data.to_vec(),
                    });
                } else if case != "root-kv" {
                    store.put_blob(data, &[]).await.unwrap();
                }
                state.root_prompt_messages_json.push(id);
                if case == "root-order" {
                    state.root_prompt_messages_json.reverse();
                }
                request.conversation_state = Some(state);
            }
            "context" => {
                request.action.as_mut().unwrap().request_context_parts =
                    Some(pb::RequestContextPartReferences {
                        rules_blob_id: vec![1],
                        ..Default::default()
                    })
            }
            "context-rejected"
            | "context-staged-wrong-id"
            | "context-staged-wrong-length"
            | "context-invalid"
            | "context-mcp"
            | "context-invalid-with-miss"
            | "context-length-with-miss" => {
                let part: &[u8] = match case {
                    "context-rejected" => b"uncached",
                    "context-staged-wrong-id" => b"\x0a\x03\x0a\x01a",
                    "context-staged-wrong-length" => b"\x0a\x03\x0a\x01b",
                    "context-invalid" | "context-invalid-with-miss" => &[0xff],
                    _ => &[10, 0], // A single MCP definition with no name.
                };
                let id = cursor_server::store::BlobId::digest(part)
                    .as_bytes()
                    .to_vec();
                let mut parts = pb::RequestContextPartReferences::default();
                if case.ends_with("-with-miss") {
                    parts.rules_blob_id = vec![7; 32];
                    parts.rules_byte_length = 10;
                }
                if matches!(case, "context-mcp" | "context-length-with-miss") {
                    parts.mcps_blob_id = id.clone();
                    parts.mcps_byte_length =
                        part.len() as u32 + u32::from(case == "context-length-with-miss");
                } else {
                    parts.skills_blob_id = id.clone();
                    parts.skills_byte_length = part.len() as u32;
                }
                if case.starts_with("context-staged-") {
                    parts.dynamic_context = Some(Default::default());
                    parts.skills_byte_length += u32::from(case.ends_with("wrong-length"));
                } else if case != "context-rejected" {
                    request.pre_fetched_blobs.push(pb::PreFetchedBlob {
                        id,
                        value: part.to_vec(),
                    });
                }
                request.action.as_mut().unwrap().request_context_parts = Some(parts);
            }
            "mcp" => {
                action.request_context = Some(pb::RequestContext {
                    tools: vec![pb::McpToolDefinition::default()],
                    ..Default::default()
                })
            }
            "image" => {
                user.selected_context = Some(pb::SelectedContext {
                    selected_images: vec![pb::SelectedImage {
                        mime_type: "image/png".into(),
                        ..Default::default()
                    }],
                    ..Default::default()
                })
            }
            "resume" => {
                request.action.as_mut().unwrap().action = Some(
                    pb::conversation_action::Action::ResumeAction(pb::ResumeAction::default()),
                );
                request.conversation_state = Some(pb::ConversationStateStructure {
                    pending_tool_calls: vec!["{}".into()],
                    ..Default::default()
                });
            }
            _ => unreachable!(),
        }
        let replacement = registry.get_or_create(case).await.unwrap();
        let mut rejected = replacement.subscribe();
        append(&replacement, 0, message).await;
        let terminal = loop {
            let frame = tokio::time::timeout(std::time::Duration::from_secs(5), rejected.recv())
                .await
                .unwrap()
                .expect("EndStream for malformed request");
            let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            if flags & connect::END_STREAM_FLAG != 0 {
                break serde_json::from_slice::<serde_json::Value>(&payload).unwrap();
            }
            let server = pb::AgentServerMessage::decode(payload).unwrap().message;
            if let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = server {
                assert_eq!(case, "context-rejected");
                assert!(matches!(
                    exec.message,
                    Some(pb::exec_server_message::Message::RequestContextArgs(_))
                ));
                assert_eq!(
                    store
                        .conversation(&conversation)
                        .await
                        .unwrap()
                        .unwrap()
                        .active_run_id,
                    owner,
                    "old task stopped while waiting for context"
                );
                let rejected =
                    pb::request_context_result::Result::Rejected(pb::RequestContextRejected {
                        reason: "missing".into(),
                    });
                append(
                    &replacement,
                    1,
                    pb::AgentClientMessage {
                        message: Some(pb::agent_client_message::Message::ExecClientMessage(
                            pb::ExecClientMessage {
                                id: exec.id,
                                message: Some(
                                    pb::exec_client_message::Message::RequestContextResult(
                                        pb::RequestContextResult {
                                            result: Some(rejected),
                                        },
                                    ),
                                ),
                                ..Default::default()
                            },
                        )),
                    },
                )
                .await;
            } else if let Some(pb::agent_server_message::Message::KvServerMessage(kv)) = server {
                let reply: Option<&[u8]> = match case {
                    "hidden-kv" => Some(b"client"),
                    "root-kv" => Some(br#"{"role":"user","content":"from client"}"#),
                    "turn-missing" | "text-kv" | "prepend-missing" | "user-selection"
                    | "user-image" | "prepend-selection" | "prepend-image" => None,
                    "prepend-kv" => Some(b"mismatched"),
                    "context-staged-wrong-id" => Some(b"\x0a\x03\x0a\x01z"),
                    "context-staged-wrong-length" => Some(b"\x0a\x03\x0a\x01b"),
                    _ => panic!("unexpected KV GET for {case}"),
                };
                assert!(matches!(
                    kv.message,
                    Some(pb::kv_server_message::Message::GetBlobArgs(_))
                ));
                append(
                    &replacement,
                    1,
                    pb::AgentClientMessage {
                        message: Some(pb::agent_client_message::Message::KvClientMessage(
                            pb::KvClientMessage {
                                id: kv.id,
                                message: Some(pb::kv_client_message::Message::GetBlobResult(
                                    pb::GetBlobResult {
                                        blob_data: reply.map(<[u8]>::to_vec),
                                        ..Default::default()
                                    },
                                )),
                            },
                        )),
                    },
                )
                .await;
            }
        };
        if case.starts_with("context-staged-") {
            let expected = if case.ends_with("wrong-id") {
                "hash mismatch"
            } else {
                "length mismatch"
            };
            assert!(
                terminal["error"]["message"]
                    .as_str()
                    .unwrap()
                    .contains(expected),
                "{terminal}"
            );
        }
        if case.starts_with("hidden") {
            assert!(terminal["error"]["message"]
                .as_str()
                .unwrap()
                .contains("not published"));
        } else {
            assert_eq!(terminal["error"]["code"], "invalid_argument", "{case}");
        }
        assert_eq!(
            store
                .conversation(&conversation)
                .await
                .unwrap()
                .unwrap()
                .active_run_id,
            owner,
            "{case}"
        );
    }

    append(&handle, seq, read_success(id)).await;
    seq += 1;
    drain_successfully(&handle, &mut output, &mut seq).await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[1].history.iter().filter(|message| matches!(
        &message.content, ProjectedContent::ToolResult(result) if result.content.contains("late")
    )).count(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn pending_shell_approval_outlives_the_command_wait_and_resumes_once_on_rejection() {
    use cursor_server::model::ProjectedContent;
    use pb::agent_client_message::Message;

    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(tool_response(
        "approval",
        "Shell",
        r#"{"command":"printf sample","block_until_ms":1000}"#,
    ));
    provider.push(text_response("done"));
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("approval").await.unwrap();
    let mut output = handle.subscribe();
    append(&handle, 0, client_run_for("approval", "wait")).await;
    let mut seq = 1;
    let id = wait_for_exec(&handle, &mut output, &mut seq, "Shell").await;

    // Drain checkpoint traffic before advancing time, so the jump does not
    // expire SQLite pool acquisition while the tool round is being recorded.
    assert_transport_remains_open(&handle, &mut output, &mut seq).await;
    // No start or background event: the client is still showing the approval prompt.
    tokio::time::pause();
    tokio::time::advance(std::time::Duration::from_secs(21 * 60)).await;
    tokio::task::yield_now().await;
    tokio::time::resume();
    assert_transport_remains_open(&handle, &mut output, &mut seq).await;
    assert_eq!(provider.requests().len(), 1);

    let rejected = pb::shell_stream::Event::Rejected(pb::ShellRejected {
        command: "printf sample".into(),
        reason: "declined after waiting".into(),
        ..Default::default()
    });
    for message in [
        Message::ExecClientMessage(pb::ExecClientMessage {
            id,
            message: Some(pb::exec_client_message::Message::ShellStream(
                pb::ShellStream {
                    event: Some(rejected),
                },
            )),
            ..Default::default()
        }),
        Message::ExecClientControlMessage(pb::ExecClientControlMessage {
            message: Some(pb::exec_client_control_message::Message::StreamClose(
                pb::ExecClientStreamClose { id },
            )),
        }),
    ] {
        append(
            &handle,
            seq,
            pb::AgentClientMessage {
                message: Some(message),
            },
        )
        .await;
        seq += 1;
    }
    wait_for_turn_ended(&handle, &mut output, &mut seq).await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    let results = requests[1]
        .history
        .iter()
        .filter_map(|m| match &m.content {
            ProjectedContent::ToolResult(result) => Some(result.content.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(results, ["declined after waiting"]);
    registry.shutdown().await;
}

#[tokio::test]
async fn read_reply_before_steering_survives_the_same_inbox_batch() {
    received_before_action("read", false).await;
}

#[tokio::test]
async fn child_status_before_steering_survives_the_same_inbox_batch() {
    received_before_action("status", false).await;
}

#[tokio::test]
async fn steering_during_transcript_read_keeps_the_received_child_status() {
    received_before_action("pending", false).await;
}

#[tokio::test]
async fn transcript_reply_before_steering_keeps_size_in_the_same_inbox_batch() {
    received_before_action("transcript", false).await;
}

#[tokio::test]
async fn read_reply_before_stop_survives_the_same_inbox_batch() {
    received_before_action("read", true).await;
}

#[tokio::test]
async fn child_status_before_stop_survives_the_same_inbox_batch() {
    received_before_action("status", true).await;
}

#[tokio::test]
async fn stop_during_transcript_read_keeps_the_received_child_status() {
    received_before_action("pending", true).await;
}

#[tokio::test]
async fn transcript_reply_before_stop_keeps_size_in_the_same_inbox_batch() {
    received_before_action("transcript", true).await;
}

#[tokio::test]
async fn stop_at_tool_checkpoint_prevents_the_next_model_request() {
    received_before_action("checkpoint", true).await;
}

#[tokio::test]
async fn stop_rejects_each_unaccepted_follow_up_once_without_losing_the_prior_read() {
    received_before_action("queued-stop", true).await;
}

#[tokio::test]
async fn followups_after_stop_in_the_same_batch_are_rejected_once() {
    received_before_action("late-stop", true).await;
}

#[tokio::test]
async fn followups_on_both_sides_of_stop_are_rejected_once() {
    received_before_action("split-stop", true).await;
}

#[tokio::test]
async fn retransmit_across_stop_does_not_duplicate_a_rejection() {
    received_before_action("retry-stop", true).await;
}

#[tokio::test]
async fn shell_background_receipt_survives_stop_and_steering() {
    for stop in [true, false] {
        received_before_action("shell", stop).await;
    }
}

#[tokio::test]
async fn background_task_without_agent_id_keeps_parent_status_across_stop_and_steering() {
    for stop in [true, false] {
        received_before_action("task", stop).await;
    }
}

fn background_handoff(action: &mut pb::AgentClientMessage, task: bool) -> pb::AgentClientMessage {
    use pb::{conversation_action::Action, interrupted_pending_tool_call_resolution::Resolution};
    let id = "observe".to_string();
    let (marker, result) = if task {
        (
            Action::BackgroundSubagentAction(pb::BackgroundSubagentAction {
                tool_call_id: id.clone(),
            }),
            Resolution::TaskResult(pb::TaskResult {
                result: Some(pb::task_result::Result::Success(pb::TaskSuccess {
                    is_background: true,
                    background_reason: pb::SubagentBackgroundReason::UserRequest as i32,
                    ..Default::default()
                })),
            }),
        )
    } else {
        (
            Action::BackgroundShellAction(pb::BackgroundShellAction {
                tool_call_id: id.clone(),
            }),
            Resolution::ShellResult(pb::ShellResult {
                terminals_folder: Some("/client/terminals".into()),
                result: Some(pb::shell_result::Result::Success(pb::ShellSuccess {
                    shell_id: Some(73),
                    background_reason: Some(pb::ShellBackgroundReason::UserRequest as i32),
                    interleaved_output: Some("partial-terminal".into()),
                    ..Default::default()
                })),
                ..Default::default()
            }),
        )
    };
    let item = pb::InterruptedPendingToolCallResolution {
        tool_call_id: id,
        resolution: Some(result),
    };
    let results = Some(pb::InterruptedPendingToolCallResolutions {
        resolutions: vec![item.clone(), item],
    });
    let Some(pb::agent_client_message::Message::ConversationAction(wire)) = &mut action.message
    else {
        unreachable!()
    };
    match wire.action.as_mut().unwrap() {
        Action::CancelAction(a) => a.interrupted_pending_tool_call_resolutions = results,
        Action::UserMessageAction(a) => a.interrupted_pending_tool_call_resolutions = results,
        _ => unreachable!(),
    }
    pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ConversationAction(
            pb::ConversationAction {
                action: Some(marker),
                ..Default::default()
            },
        )),
    }
}

async fn received_before_action(case: &str, stop: bool) {
    use cursor_server::model::MessageContent;
    use pb::exec_client_message::Message as Reply;
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let queued = matches!(
        case,
        "queued-stop" | "late-stop" | "split-stop" | "retry-stop"
    );
    let is_read = queued || matches!(case, "read" | "checkpoint");
    let handoff = matches!(case, "shell" | "task");
    let (name, args) = if case == "task" {
        (
            "Task",
            r#"{"description":"Review","prompt":"Inspect the fixture","subagent_type":"generalPurpose"}"#,
        )
    } else if case == "shell" {
        (
            "Shell",
            r#"{"command":"printf sample","block_until_ms":10000}"#,
        )
    } else if is_read {
        ("Read", r#"{"path":"/client/result.txt"}"#)
    } else {
        ("Await", r#"{"task_id":"child","block_until_ms":0}"#)
    };
    provider.push(tool_response("observe", name, args));
    provider.push(text_response("applied follow-up"));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("steer-received").await.unwrap();
    let mut output = handle.subscribe();
    append(&handle, 0, client_run_for("steer-received", "received")).await;
    let mut seq = 1;
    let id = wait_for_exec(&handle, &mut output, &mut seq, name).await;
    let reply = |id, message| pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::ExecClientMessage(
            pb::ExecClientMessage {
                id,
                message: Some(message),
                ..Default::default()
            },
        )),
    };
    let read = |id| {
        reply(
            id,
            Reply::ReadResult(pb::ReadResult {
                result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                    path: if is_read {
                        "/client/result.txt".into()
                    } else {
                        "/client/child.jsonl".into()
                    },
                    output: Some(pb::read_success::Output::Content(
                        "received-before-steer".into(),
                    )),
                    file_size: 21,
                    ..Default::default()
                })),
            }),
        )
    };
    let status = reply(
        id,
        Reply::SubagentAwaitResult(pb::SubagentAwaitResult {
            result: Some(pb::subagent_await_result::Result::Complete(
                pb::SubagentAwaitComplete {
                    agent_id: "child".into(),
                    transcript_path: Some("/client/child.jsonl".into()),
                    ..Default::default()
                },
            )),
        }),
    );
    let mut action = if stop {
        runtime_cancel_action()
    } else if case == "pending" {
        runtime_injection_for("inject", "steer-received")
    } else {
        follow_up("steer-now")
    };
    let mut pending = None;
    if handoff {
        let marker = background_handoff(&mut action, case == "task");
        append(&handle, seq + 2, action).await;
        append(&handle, seq + 1, marker.clone()).await;
        append(&handle, seq, marker).await;
        seq += 3;
    } else if case == "pending" || case == "transcript" {
        append(&handle, seq, status).await;
        seq += 1;
        let transcript = wait_for_exec(&handle, &mut output, &mut seq, "Read").await;
        if case == "pending" {
            pending = Some(transcript);
            append(&handle, seq, action).await;
            seq += 1;
        } else {
            append(&handle, seq + 1, action).await;
            append(&handle, seq, read(transcript)).await;
            seq += 2;
        }
    } else if queued {
        // One missing sequence number holds the Read, both inputs and the stop.
        let inject = runtime_injection_for("stop-inject", "steer-received");
        let user = follow_up("stop-follow-up");
        let mut batch = if case == "retry-stop" {
            vec![inject.clone(), user.clone(), user, inject]
        } else {
            vec![inject.clone(), inject, user.clone(), user]
        };
        let stop_index = match case {
            "late-stop" => 0,
            "split-stop" | "retry-stop" => 2,
            _ => 4,
        };
        batch.insert(stop_index, action);
        if case != "queued-stop" {
            // An already accepted user turn must not receive a rejection.
            batch.push(follow_up("cancel-user"));
        }
        let count = batch.len() as i64;
        for (offset, msg) in batch.into_iter().enumerate().rev() {
            append(&handle, seq + 1 + offset as i64, msg).await;
        }
        append(&handle, seq, read(id)).await;
        seq += 1 + count;
    } else if case == "checkpoint" {
        append(&handle, seq, read(id)).await;
        seq += 1;
    } else {
        // OrderedInbox releases the result and the next action in the same batch.
        append(&handle, seq + 1, action).await;
        append(&handle, seq, if is_read { read(id) } else { status }).await;
        seq += 2;
    }
    let mut turns = Vec::new();
    let mut run_state = None;
    let mut cards = Vec::new();
    let mut aborted = Vec::new();
    let mut rejected = Vec::new();
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            if stop {
                let body: serde_json::Value = serde_json::from_slice(&payload).unwrap();
                assert_eq!(body["error"]["code"], "canceled", "{body}");
                break;
            }
            assert_eq!(
                payload.as_ref(),
                b"{}",
                "{}",
                String::from_utf8_lossy(&payload)
            );
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                run_state = state
                    .subagent_runs_by_parent_tool_call_id
                    .get("observe")
                    .cloned();
                turns = state.turns
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if queued {
                    match &update.message {
                        Some(pb::interaction_update::Message::ContextInjectionState(event)) => {
                            assert!(
                                matches!(
                                    event.state.as_ref().and_then(|s| s.state.as_ref()),
                                    Some(pb::context_injection_state::State::Rejected(_))
                                ),
                                "{event:?}"
                            );
                            rejected.push(event.injection_id.clone());
                        }
                        Some(pb::interaction_update::Message::UserMessageAppended(_)) => {
                            panic!("unaccepted message acknowledged")
                        }
                        _ => {}
                    }
                }
                if let Some(pb::interaction_update::Message::ToolCallCompleted(done)) =
                    update.message
                {
                    cards.push(done.tool_call.unwrap().tool.unwrap());
                    if case == "checkpoint" {
                        append(&handle, seq, runtime_cancel_action()).await;
                        seq += 1;
                    }
                }
            }
            Some(pb::agent_server_message::Message::ExecServerControlMessage(control)) => {
                if let Some(pb::exec_server_control_message::Message::Abort(abort)) =
                    control.message
                {
                    aborted.push(abort.id);
                    append(&handle, seq, read(abort.id)).await;
                    seq += 1;
                }
            }
            _ => {}
        }
        acknowledge_kv(&handle, &mut seq, &frame).await;
    }
    let messages = store
        .load_current_messages(&ConversationId::new("received"))
        .await
        .unwrap();
    if queued {
        if matches!(case, "split-stop" | "retry-stop") {
            rejected.sort();
        }
        assert_eq!(rejected, ["stop-inject", "user-message:stop-follow-up"]);
        let history = serde_json::to_string(&messages).unwrap();
        assert!(!history.contains("injected follow-up"));
        assert!(!history.contains("stop-follow-up"));
    }
    let results = messages
        .iter()
        .filter_map(|m| match &m.content {
            MessageContent::ToolResult(r) => Some(r),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(results.len(), 1);
    let result = results[0];
    assert!(!result.is_error, "{case} lost result: {}", result.content);
    assert_eq!(cards.len(), 1);
    if handoff {
        assert!(aborted.is_empty());
        if case == "task" {
            assert!(matches!(&cards[0], pb::tool_call::Tool::TaskToolCall(_)));
            let run = run_state.expect("missing parent tool status");
            assert_eq!(run.status, pb::SubagentRunStatus::Backgrounded as i32);
            assert_eq!(run.subagent_id, None);
            assert!(!result.content.contains("Subagent ID:"));
        } else {
            assert!(matches!(&cards[0], pb::tool_call::Tool::ShellToolCall(_)));
            assert_eq!(result.content.matches("partial-terminal").count(), 1);
            assert!(result
                .content
                .contains("output_file_path=/client/terminals/73.txt"));
        }
    } else if is_read {
        assert!(matches!(&cards[0], pb::tool_call::Tool::ReadToolCall(_)));
        assert!(result.content.contains("received-before-steer"));
    } else {
        let pb::tool_call::Tool::AwaitToolCall(card) = &cards[0] else {
            panic!("wrong card")
        };
        let Some(pb::await_result::Result::Success(success)) =
            &card.result.as_ref().unwrap().result
        else {
            panic!("not successful")
        };
        let Some(pb::await_success::AwaitResult::Complete(value)) = &success.await_result else {
            panic!("lost complete state")
        };
        let data: serde_json::Value = serde_json::from_str(&result.content).unwrap();
        assert_eq!(data["status"], "completed");
        assert_eq!(data["output_file_path"], "/client/child.jsonl");
        assert_eq!(
            value.output_length,
            if case == "transcript" { 21 } else { 0 }
        );
        assert_eq!(data["output_length"], value.output_length);
        if let Some(id) = pending {
            assert_eq!(aborted, [id]);
        }
    }
    let requests = provider.requests();
    assert_eq!(
        requests.len(),
        if stop { 1 } else { 2 },
        "{case} started an extra model request"
    );
    // The test user's message ID equals the text. Count only model content.
    let content = |request: &cursor_server::model::ModelRequest| {
        serde_json::to_string(
            &request
                .history
                .iter()
                .map(|m| &m.content)
                .collect::<Vec<_>>(),
        )
        .unwrap()
    };
    let marker = if case == "task" {
        "Task moved to the background"
    } else if case == "shell" {
        "partial-terminal"
    } else if is_read {
        "received-before-steer"
    } else {
        "/client/child.jsonl"
    };
    let user = if case == "pending" {
        "injected follow-up"
    } else {
        "steer-now"
    };
    if !stop {
        let next = content(&requests[1]);
        assert!(next.find(marker).unwrap() < next.find(user).unwrap());
        assert!(requests[1].history.starts_with(&requests[0].history));
        assert_turns(&store, &turns, user, false).await;
    }
    registry.shutdown().await;
    store.pool().close().await;
    drop((output, handle, registry, store));
    let url = format!("sqlite://{}", directory.path().join("test.db").display());
    let reopened = cursor_server::store::Store::connect(&url).await.unwrap();
    assert_eq!(
        reopened
            .load_current_messages(&ConversationId::new("received"))
            .await
            .unwrap(),
        messages
    );
    let saved: Vec<Vec<u8>> =
        sqlx::query_scalar("SELECT tool_call FROM cursor_tool_completions WHERE call_id='observe'")
            .fetch_all(reopened.pool())
            .await
            .unwrap();
    assert_eq!(saved.len(), 1);
    assert_eq!(
        pb::ToolCall::decode(saved[0].as_slice())
            .unwrap()
            .tool
            .as_ref(),
        Some(&cards[0])
    );
    let resumed = TransportRegistry::new(
        reopened.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    provider.push(text_response("after restart"));
    let handle = resumed.get_or_create("resumed").await.unwrap();
    let mut output = handle.subscribe();
    let mut request = client_run_for("resumed", "received");
    let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
        unreachable!()
    };
    run.conversation_state = None;
    run.action.as_mut().unwrap().action = Some(pb::conversation_action::Action::ResumeAction(
        Default::default(),
    ));
    append(&handle, 0, request).await;
    let mut restored = Vec::new();
    let mut seq = 1;
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(6), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(
                payload.as_ref(),
                b"{}",
                "{}",
                String::from_utf8_lossy(&payload)
            );
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::ExecServerMessage(_)) => {
                panic!("completed tool executed on resume")
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                if case == "task" {
                    let run = &state.subagent_runs_by_parent_tool_call_id["observe"];
                    assert_eq!(run.status, pb::SubagentRunStatus::Backgrounded as i32);
                    assert_eq!(run.subagent_id, None);
                    assert!(state.subagent_states.is_empty());
                }
                restored = state.turns
            }
            _ => {}
        }
        acknowledge_kv(&handle, &mut seq, &frame).await;
    }
    let resumed_requests = provider.requests();
    assert_eq!(resumed_requests.len(), requests.len() + 1);
    let last = resumed_requests.last().unwrap();
    assert!(last.history.starts_with(&requests.last().unwrap().history));
    let history = content(last);
    if stop {
        assert_eq!(restored.len(), 1);
        assert_eq!(history.matches(marker).count(), 1);
        assert!(!history.contains(user));
        return;
    }
    assert_turns(&reopened, &restored, user, true).await;
    assert_eq!(restored.first(), turns.first());
    for value in [marker, user, "applied follow-up"] {
        assert_eq!(
            history.matches(value).count(),
            1,
            "missing or repeated {value}"
        );
    }
}

async fn assert_turns(
    store: &cursor_server::store::Store,
    turns: &[Vec<u8>],
    user: &str,
    resumed: bool,
) {
    use cursor_server::store::BlobId;
    assert_eq!(turns.len(), 2, "steering must open a distinct turn");
    for (index, id) in turns.iter().enumerate() {
        let data = store
            .get_blob(&BlobId::from_bytes(id).unwrap())
            .await
            .unwrap()
            .unwrap();
        let wrapper = pb::ConversationTurnStructure::decode(data.as_slice()).unwrap();
        let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) = wrapper.turn
        else {
            panic!("missing agent turn")
        };
        let data = store
            .get_blob(&BlobId::from_bytes(&turn.user_message).unwrap())
            .await
            .unwrap()
            .unwrap();
        let message = pb::UserMessage::decode(data.as_slice()).unwrap();
        assert_eq!(message.text, if index == 0 { "read" } else { user });
        assert_eq!(
            message.turn_steer,
            (index == 1 && user == "injected follow-up").then_some(true)
        );
        let mut observed = Vec::new();
        for raw in turn.steps {
            let data = store
                .get_blob(&BlobId::from_bytes(&raw).unwrap())
                .await
                .unwrap()
                .unwrap();
            match pb::ConversationStep::decode(data.as_slice())
                .unwrap()
                .message
            {
                Some(pb::conversation_step::Message::ToolCall(call)) => {
                    observed.push(call.tool_call_id.unwrap())
                }
                Some(pb::conversation_step::Message::AssistantMessage(reply)) => {
                    observed.push(reply.text)
                }
                _ => {}
            }
        }
        if index == 0 {
            assert_eq!(observed, ["observe"]);
        } else if resumed {
            assert_eq!(observed, ["applied follow-up", "after restart"]);
        } else {
            assert_eq!(observed, ["applied follow-up"]);
        }
    }
}

#[tokio::test]
async fn cancelled_mcp_call_keeps_its_dispatched_route_after_a_parallel_catalog_refresh() {
    use pb::{
        agent_server_message::Message as Server, exec_server_message::Message as Exec,
        tool_call::Tool,
    };

    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut events = tool_response(
        "lookup",
        "CallMcpTool",
        r#"{"server":"repo","toolName":"find","arguments":{"query":"hello"}}"#,
    );
    events.pop();
    events.extend([
        ModelEvent::ToolCallStart {
            index: 1,
            call_id: "refresh".into(),
            name: "GetMcpTools".into(),
        },
        ModelEvent::ToolCallArgumentsDelta {
            index: 1,
            delta: r#"{"server":"repo"}"#.into(),
        },
        ModelEvent::ToolCallEnd { index: 1 },
        ModelEvent::Done(FinishReason::ToolUse),
    ]);
    provider.push(events);
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("cancel-request").await.unwrap();
    let mut output = handle.subscribe();
    let mut message = client_run();
    let Some(pb::agent_client_message::Message::RunRequest(request)) = &mut message.message else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        &mut request.action.as_mut().unwrap().action
    else {
        unreachable!()
    };
    action.request_context = Some(pb::RequestContext {
        mcp_meta_tool_options: Some(pb::McpMetaToolOptions {
            enabled: true,
            mcp_descriptors: vec![pb::McpDescriptor {
                server_name: "provider-before-refresh".into(),
                server_identifier: "repo".into(),
                tools: vec![pb::McpToolDescriptor {
                    tool_name: "find".into(),
                    ..Default::default()
                }],
                ..Default::default()
            }],
        }),
        ..Default::default()
    });
    append(&handle, 0, message).await;
    let mut seq = 1;
    let mut dispatched = None;
    let mut cards = Vec::new();
    loop {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&payload).unwrap()["error"]["code"],
                "canceled"
            );
            break;
        }
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(Server::ExecServerMessage(exec)) => match exec.message.unwrap() {
                Exec::McpArgs(args) => {
                    assert_eq!(args.provider_identifier, "provider-before-refresh");
                    assert!(dispatched.replace(args).is_none());
                }
                Exec::McpStateExecArgs(_) => {
                    // The empty catalog removes the route while the call is still pending.
                    let reply = pb::ExecClientMessage {
                        id: exec.id,
                        message: Some(pb::exec_client_message::Message::McpStateExecResult(
                            pb::McpStateExecResult {
                                result: Some(pb::mcp_state_exec_result::Result::Success(
                                    Default::default(),
                                )),
                            },
                        )),
                        ..Default::default()
                    };
                    append(
                        &handle,
                        seq,
                        pb::AgentClientMessage {
                            message: Some(pb::agent_client_message::Message::ExecClientMessage(
                                reply,
                            )),
                        },
                    )
                    .await;
                    seq += 1;
                }
                other => panic!("{other:?}"),
            },
            Some(Server::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::ToolCallCompleted(done)) =
                    update.message
                {
                    cards.push(done.call_id.clone());
                    match done.tool_call.unwrap().tool.unwrap() {
                        Tool::GetMcpToolsToolCall(list) => {
                            assert!(matches!(
                                list.result.unwrap().result,
                                Some(pb::get_mcp_tools_agent_result::Result::Success(_))
                            ));
                            append(&handle, seq, runtime_cancel_action()).await;
                            seq += 1;
                        }
                        Tool::McpToolCall(card) => {
                            assert_eq!(card.args.unwrap(), dispatched.take().unwrap());
                            assert!(
                                matches!(card.result.unwrap().result, Some(pb::mcp_tool_result::Result::Error(e)) if e.error.contains("cancelled"))
                            );
                        }
                        other => panic!("{other:?}"),
                    }
                }
            }
            _ => {}
        }
        acknowledge_kv(&handle, &mut seq, &frame).await;
    }
    assert_eq!(cards, ["refresh", "lookup"]);
    assert!(dispatched.is_none());
}
