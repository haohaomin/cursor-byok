//! Missing context is resolved through the transport actor, including cancellation.
use super::*;

#[derive(Clone, Copy)]
enum Reply {
    Context,
    Staged,
    FinishWhileLoading,
    FollowWhileLoading,
    UserWhileLoading,
    FinishWithShell,
    ReplaceAfterQueue,
    ReplaceWhileLoading,
    Cancel,
    InvalidLength,
}

#[tokio::test]
async fn replacement_acknowledges_the_previous_runs_accepted_batch() {
    exercise(Reply::ReplaceAfterQueue).await;
}

#[tokio::test]
async fn continuation_retains_the_latest_native_execution_context() {
    exercise(Reply::FinishWithShell).await;
}

#[tokio::test]
async fn replacement_during_context_hydration_ignores_the_old_response() {
    exercise(Reply::ReplaceWhileLoading).await;
}

#[tokio::test]
async fn a_run_finishing_during_context_hydration_continues_with_the_accepted_input() {
    exercise(Reply::FinishWhileLoading).await;
}

#[tokio::test]
async fn ordinary_followup_cannot_replace_an_injection_loading_its_context() {
    exercise(Reply::FollowWhileLoading).await;
}

#[tokio::test]
async fn ordinary_followup_cannot_replace_a_user_loading_its_context() {
    exercise(Reply::UserWhileLoading).await;
}

#[tokio::test]
async fn missing_live_parts_request_current_static_context_without_losing_dynamic_fields() {
    exercise(Reply::Context).await;
}

#[tokio::test]
async fn live_rule_uses_the_clients_staged_snapshot_before_requesting_a_newer_context() {
    exercise(Reply::Staged).await;
}

#[tokio::test]
async fn matching_inline_parts_need_no_context_refresh_on_a_cold_start() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let provider = FakeProvider::default();
    let mut run = initial("INLINE_SNAPSHOT");
    let rules = pb::RequestContextRulesPart {
        non_file_rules: snapshot("").non_file_rules,
        ..Default::default()
    }
    .encode_to_vec();
    let id = BlobId::digest(&rules);
    run.action.as_mut().unwrap().request_context_parts = Some(pb::RequestContextPartReferences {
        rules_blob_id: id.as_bytes().to_vec(),
        rules_byte_length: rules.len() as u32,
        skills_blob_id: BlobId::digest(&[]).as_bytes().to_vec(),
        ..Default::default()
    });
    exchange(store.clone(), &provider, run, "inline", None).await;
    let requests = provider.requests();
    let body = text(contexts(&requests[0]).last().unwrap());
    assert!(body.contains("INLINE_SNAPSHOT") && body.contains("Keep the live workspace rule"));
    assert_eq!(store.get_blob(&id).await.unwrap(), Some(rules));
}

#[tokio::test]
async fn cancelling_while_live_context_loads_does_not_wait_for_the_context_timeout() {
    exercise(Reply::Cancel).await;
}

#[tokio::test]
async fn malformed_live_part_rejects_the_update_without_saving_partial_context() {
    exercise(Reply::InvalidLength).await;
}

#[tokio::test]
async fn live_actor_reports_explicit_empty_context_close_instead_of_timing_out() {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let provider = FakeProvider::default();
    let registry = TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("live-context-close").await.unwrap();
    let mut output = handle.subscribe();
    let mut request = initial("CLOSE_BEFORE_RESULT");
    let part = pb::RequestContextRulesPart {
        cloud_rule: Some("local close fixture".into()),
        ..Default::default()
    }
    .encode_to_vec();
    request.action.as_mut().unwrap().request_context_parts =
        Some(pb::RequestContextPartReferences {
            rules_blob_id: BlobId::digest(&part).as_bytes().to_vec(),
            rules_byte_length: part.len() as u32,
            ..Default::default()
        });
    let mut seq = 0;
    send(
        &handle,
        &mut seq,
        pb::agent_client_message::Message::RunRequest(request),
    )
    .await;

    // Gate on the real outbound RequestContextArgs before manipulating the clock.
    // SQLite setup and read happen at normal wall time, and the provider is never called.
    let id = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let frame = output
                .recv()
                .await
                .expect("transport closed before context read");
            let (flags, bytes) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            assert_eq!(flags & connect::END_STREAM_FLAG, 0);
            if let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) =
                pb::AgentServerMessage::decode(bytes).unwrap().message
            {
                assert!(matches!(
                    exec.message,
                    Some(pb::exec_server_message::Message::RequestContextArgs(_))
                ));
                break exec.id;
            }
        }
    })
    .await
    .expect("initial context read did not start");
    assert!(provider.requests().is_empty());
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(45)).await;
    send_context_close(&handle, &mut seq, id).await;
    // With no provider/SQL work after the preparation error, paused time lets
    // the unpatched actor reach its real 60-second timer without a wall-clock wait.
    let terminal = tokio::time::timeout(Duration::from_secs(65), async {
        loop {
            let frame = output
                .recv()
                .await
                .expect("transport closed before EndStream");
            let (flags, bytes) = connect::decode_frames(&frame).unwrap().pop().unwrap();
            if flags & connect::END_STREAM_FLAG != 0 {
                break serde_json::from_slice::<serde_json::Value>(&bytes).unwrap();
            }
        }
    })
    .await;
    tokio::time::resume();
    registry.shutdown().await;
    let terminal = terminal.expect("the actor must report a context result");
    assert_eq!(terminal["error"]["code"], "invalid_argument", "{terminal}");
    assert!(
        terminal["error"]["message"]
            .as_str()
            .is_some_and(|message| message.contains("stream closed before returning a result")),
        "{terminal}"
    );
    assert!(provider.requests().is_empty());
}

async fn exercise(reply: Reply) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let two_inputs = matches!(reply, Reply::FollowWhileLoading | Reply::UserWhileLoading);
    let finish =
        if two_inputs || matches!(reply, Reply::FinishWhileLoading | Reply::FinishWithShell) {
            Some(provider.push_gated(vec![
                ModelEvent::Start {
                    model_call_id: "first-finished".into(),
                },
                ModelEvent::TextStart,
                ModelEvent::TextDelta("finished while context loads".into()),
                ModelEvent::TextEnd,
                ModelEvent::Done(FinishReason::Stop),
            ]))
        } else {
            provider.push_pending();
            None
        };
    if matches!(reply, Reply::FinishWithShell) {
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: "native-context".into(),
            },
            ModelEvent::ToolCallStart {
                index: 0,
                call_id: "shell-after-handoff".into(),
                name: "Shell".into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index: 0,
                delta: r#"{"command":"echo context-probe"}"#.into(),
            },
            ModelEvent::ToolCallEnd { index: 0 },
            ModelEvent::Done(FinishReason::ToolUse),
        ]);
    }
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "continued".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("done".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("live-context").await.unwrap();
    let mut output = handle.subscribe();
    let rules = pb::RequestContextRulesPart {
        non_file_rules: vec![pb::CursorRule {
            content: "HYDRATED_STATIC_RULE".into(),
            ..Default::default()
        }],
        ..Default::default()
    }
    .encode_to_vec();
    let id = BlobId::digest(&rules);
    if matches!(reply, Reply::InvalidLength) {
        store.put_blob(&rules, &[]).await.unwrap();
    }
    let mut followup = action(
        "hydrate",
        Some(snapshot("SESSION_B")),
        !matches!(reply, Reply::UserWhileLoading),
        true,
    );
    let parts = followup.request_context_parts.as_mut().unwrap();
    parts.rules_blob_id = id.as_bytes().to_vec();
    parts.rules_byte_length = rules.len() as u32 + u32::from(matches!(reply, Reply::InvalidLength));
    if matches!(reply, Reply::Staged) {
        parts
            .dynamic_context
            .as_mut()
            .unwrap()
            .non_file_rules
            .clear();
        let empty = BlobId::digest(&[]).as_bytes().to_vec();
        parts.skills_blob_id = empty.clone();
        parts.subagents_blob_id = empty.clone();
        parts.mcps_blob_id = empty;
    }
    if matches!(reply, Reply::Context) {
        let skills = pb::RequestContextSkillsPart {
            agent_skills: vec![pb::AgentSkill {
                full_path: "/frontend/example/SKILL.md".into(),
                description: "REFRESHED_SKILL".into(),
                ..Default::default()
            }],
            ..Default::default()
        }
        .encode_to_vec();
        parts.skills_blob_id = BlobId::digest(&skills).as_bytes().to_vec();
        parts.skills_byte_length = skills.len() as u32;
        store.put_blob(&rules, &[]).await.unwrap();
    }
    if matches!(reply, Reply::FinishWithShell) {
        let context = parts.dynamic_context.as_mut().unwrap();
        context.admin_command_denylist = vec!["DENY_AFTER_HANDOFF".into()];
        context.env = Some(pb::RequestContextEnv {
            terminals_folder: "/new/terminals".into(),
            workspace_paths: vec!["/new".into()],
            ..Default::default()
        });
    }
    let replacement_parts = followup.request_context_parts.clone();
    let retry = followup.clone();
    let mut followup = Some(followup);
    let mut seqno = 0;
    send(
        &handle,
        &mut seqno,
        pb::agent_client_message::Message::RunRequest(initial("SESSION_A")),
    )
    .await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let mut context_requests = 0;
    let mut receipts = Vec::new();
    let mut turn_ends = Vec::new();
    let mut rejected = 0;
    let mut abandoned_context = None;
    let mut shell_requests = 0;
    let mut cancelled_at = None;
    let terminal = loop {
        assert!(
            tokio::time::Instant::now() < deadline,
            "live hydration stalled"
        );
        if !provider.requests().is_empty() {
            if let Some(action) = followup.take() {
                send(
                    &handle,
                    &mut seqno,
                    pb::agent_client_message::Message::ConversationAction(action),
                )
                .await;
            }
        }
        let Ok(frame) = tokio::time::timeout(Duration::from_millis(20), output.recv()).await else {
            continue;
        };
        let frame = frame.expect("transport closed without terminal result");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            break serde_json::from_slice::<serde_json::Value>(&payload).unwrap();
        }
        let server = pb::AgentServerMessage::decode(payload).unwrap();
        match server.message {
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                if let Some(pb::exec_server_message::Message::ShellStreamArgs(args)) = &exec.message
                {
                    assert!(matches!(reply, Reply::FinishWithShell));
                    assert_eq!(
                        args.admin_command_denylist,
                        ["DENY_AFTER_HANDOFF"],
                        "continuation must retain the latest client execution policy"
                    );
                    shell_requests += 1;
                    send(
                        &handle,
                        &mut seqno,
                        pb::agent_client_message::Message::ExecClientMessage(
                            pb::ExecClientMessage {
                                id: exec.id,
                                message: Some(pb::exec_client_message::Message::ShellStream(
                                    pb::ShellStream {
                                        event: Some(pb::shell_stream::Event::Backgrounded(
                                            pb::ShellStreamBackgrounded {
                                                shell_id: 42,
                                                command: args.command.clone(),
                                                working_directory: "/new".into(),
                                                ..Default::default()
                                            },
                                        )),
                                    },
                                )),
                                ..Default::default()
                            },
                        ),
                    )
                    .await;
                    send(
                        &handle,
                        &mut seqno,
                        pb::agent_client_message::Message::ExecClientControlMessage(
                            pb::ExecClientControlMessage {
                                message: Some(
                                    pb::exec_client_control_message::Message::StreamClose(
                                        pb::ExecClientStreamClose { id: exec.id },
                                    ),
                                ),
                            },
                        ),
                    )
                    .await;
                    continue;
                }
                assert!(matches!(
                    exec.message,
                    Some(pb::exec_server_message::Message::RequestContextArgs(_))
                ));
                context_requests += 1;
                if matches!(reply, Reply::ReplaceWhileLoading) && context_requests == 1 {
                    abandoned_context = Some(exec.id);
                    let mut replacement = initial("SESSION_C");
                    let mut action =
                        action("replacement", Some(snapshot("SESSION_C")), false, true);
                    action.request_context_parts = replacement_parts.clone();
                    action
                        .request_context_parts
                        .as_mut()
                        .unwrap()
                        .dynamic_context = Some(snapshot("SESSION_C"));
                    replacement.action = Some(action);
                    send(
                        &handle,
                        &mut seqno,
                        pb::agent_client_message::Message::RunRequest(replacement),
                    )
                    .await;
                    continue;
                }
                match reply {
                    Reply::Staged => panic!("client already staged the rule for this message"),
                    Reply::Context
                    | Reply::FinishWhileLoading
                    | Reply::FollowWhileLoading
                    | Reply::UserWhileLoading
                    | Reply::FinishWithShell
                    | Reply::ReplaceAfterQueue
                    | Reply::ReplaceWhileLoading => {
                        if let Some(abandoned) = abandoned_context.take() {
                            assert_ne!(
                                exec.id, abandoned,
                                "a new load must not accept an old response"
                            );
                            let mut stale = snapshot("STALE_CONTEXT");
                            stale.non_file_rules[0].content = "STALE_STATIC_RULE".into();
                            send_context(&handle, &mut seqno, abandoned, stale).await;
                        }
                        if let Some(finish) = &finish {
                            finish.notify_one();
                            loop {
                                assert!(
                                    tokio::time::Instant::now() < deadline,
                                    "first Run did not finish its answer"
                                );
                                let messages = store
                                    .load_current_messages(&ConversationId::new("user-hooks"))
                                    .await
                                    .unwrap();
                                if serde_json::to_string(&messages)
                                    .unwrap()
                                    .contains("finished while context loads")
                                {
                                    break;
                                }
                                tokio::task::yield_now().await;
                            }
                        }
                        if two_inputs {
                            // A fresh action and its retransmission both arrive
                            // before the first action receives its context.
                            let last = action("last", Some(snapshot("SESSION_C")), false, false);
                            for message in [last.clone(), last] {
                                send(
                                    &handle,
                                    &mut seqno,
                                    pb::agent_client_message::Message::ConversationAction(message),
                                )
                                .await;
                            }
                        } else if matches!(reply, Reply::FinishWhileLoading) {
                            // A retransmission arriving after finalization must
                            // share the outcome of its already-loading input.
                            send(
                                &handle,
                                &mut seqno,
                                pb::agent_client_message::Message::ConversationAction(
                                    retry.clone(),
                                ),
                            )
                            .await;
                        }
                        let mut fetched = snapshot("FETCHED_DYNAMIC_MUST_NOT_REPLACE_INPUT");
                        fetched.non_file_rules = vec![pb::CursorRule {
                            content: "HYDRATED_STATIC_RULE".into(),
                            ..Default::default()
                        }];
                        if matches!(reply, Reply::Context) {
                            // Only skills are missing. The client has since changed directories.
                            fetched.non_file_rules[0].content = "UNRELATED_BACKEND_RULE".into();
                            fetched.agent_skills.push(pb::AgentSkill {
                                full_path: "/frontend/example/SKILL.md".into(),
                                description: "REFRESHED_SKILL".into(),
                                ..Default::default()
                            });
                            // Enqueue the logically later close before its result.
                            // The real transport inbox must resolve the data first.
                            let mut after_close = seqno + 1;
                            send_context_close(&handle, &mut after_close, exec.id).await;
                            send_context(&handle, &mut seqno, exec.id, fetched).await;
                            seqno = after_close;
                        } else {
                            send_context(&handle, &mut seqno, exec.id, fetched).await;
                        }
                    }
                    Reply::Cancel => {
                        cancelled_at = Some(tokio::time::Instant::now());
                        send(
                            &handle,
                            &mut seqno,
                            pb::agent_client_message::Message::ConversationAction(
                                pb::ConversationAction {
                                    action: Some(pb::conversation_action::Action::CancelAction(
                                        Default::default(),
                                    )),
                                    ..Default::default()
                                },
                            ),
                        )
                        .await;
                    }
                    Reply::InvalidLength => {
                        panic!("cached malformed part must not ask the client for a replacement")
                    }
                }
            }
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                let message = match kv.message.unwrap() {
                    pb::kv_server_message::Message::GetBlobArgs(args)
                        if matches!(reply, Reply::Staged) =>
                    {
                        assert_eq!(args.blob_id, id.as_bytes());
                        pb::kv_client_message::Message::GetBlobResult(pb::GetBlobResult {
                            blob_data: Some(rules.clone()),
                            error: None,
                        })
                    }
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
                send(
                    &handle,
                    &mut seqno,
                    pb::agent_client_message::Message::KvClientMessage(pb::KvClientMessage {
                        id: kv.id,
                        message: Some(message),
                    }),
                )
                .await;
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if matches!(
                    update.message,
                    Some(pb::interaction_update::Message::TurnEnded(_))
                ) {
                    turn_ends.push(receipts.len());
                }
                if let Some(pb::interaction_update::Message::ContextInjectionState(update)) =
                    update.message
                {
                    let state = update.state.and_then(|s| s.state);
                    if matches!(
                        &state,
                        Some(pb::context_injection_state::State::Rejected(_))
                    ) {
                        rejected += 1;
                    }
                    if matches!(reply, Reply::ReplaceAfterQueue)
                        && matches!(&state, Some(pb::context_injection_state::State::Queued(_)))
                    {
                        let mut replacement = initial("SESSION_C");
                        replacement.action = Some(action(
                            "replacement",
                            Some(snapshot("SESSION_C")),
                            false,
                            false,
                        ));
                        send(
                            &handle,
                            &mut seqno,
                            pb::agent_client_message::Message::RunRequest(replacement),
                        )
                        .await;
                    }
                    if matches!(
                        state,
                        Some(pb::context_injection_state::State::Delivered(_))
                    ) {
                        receipts.push(update.injection_id);
                        let history = store
                            .load_current_messages(&ConversationId::new("user-hooks"))
                            .await
                            .unwrap();
                        let mut saved = history.iter();
                        for id in &receipts {
                            let event = if id == "hydrate" {
                                "inject-context:hydrate"
                            } else {
                                id
                            };
                            let context = format!("request-context:{event}");
                            assert!(saved.any(|m| m.message_id == context), "{context}");
                            assert!(
                                saved.any(|m| m.runtime_event_id.as_deref() == Some(event)),
                                "{event}"
                            );
                        }
                    }
                }
            }
            _ => {}
        }
    };
    registry.shutdown().await;
    let requests = provider.requests();
    let delivered = receipts.len();
    assert_eq!(
        rejected, 0,
        "a retry of accepted input must not be rejected during finalization"
    );
    match reply {
        Reply::FollowWhileLoading | Reply::UserWhileLoading => {
            assert!(terminal.get("error").is_none(), "{terminal}");
            assert_eq!(context_requests, 1);
            assert_eq!(requests.len(), 2);
            let history = serde_json::to_string(&requests[1].history).unwrap();
            let mut remaining = history.as_str();
            for marker in [
                "finished while context loads",
                "SESSION_B",
                "steer-hydrate",
                "SESSION_C",
                "steer-last",
            ] {
                assert_eq!(history.matches(marker).count(), 1, "{marker}");
                remaining = remaining.split_once(marker).expect("input order").1;
            }
            assert!(requests[1].history.starts_with(&requests[0].history));
            let first = if matches!(reply, Reply::UserWhileLoading) {
                "user-message:hydrate"
            } else {
                "hydrate"
            };
            assert_eq!(receipts, [first, "user-message:last"]);
            assert_eq!(turn_ends, [2]);
        }
        Reply::Context | Reply::Staged | Reply::FinishWhileLoading => {
            assert!(terminal.get("error").is_none(), "{terminal}");
            assert_eq!(
                context_requests,
                usize::from(!matches!(reply, Reply::Staged))
            );
            assert_eq!(delivered, 1);
            assert_eq!(turn_ends, [1]);
            assert_eq!(requests.len(), 2);
            let body = text(contexts(&requests[1]).last().unwrap());
            assert!(body.contains("SESSION_B") && body.contains("HYDRATED_STATIC_RULE"));
            if matches!(reply, Reply::Staged) {
                assert_eq!(store.get_blob(&id).await.unwrap(), Some(rules));
                assert!(requests[1].history.starts_with(&requests[0].history));
            }
            assert!(!body.contains("FETCHED_DYNAMIC_MUST_NOT_REPLACE_INPUT"));
            if matches!(reply, Reply::Context) {
                assert!(
                    body.contains("REFRESHED_SKILL") && !body.contains("UNRELATED_BACKEND_RULE")
                );
            }
        }
        Reply::FinishWithShell => {
            assert!(terminal.get("error").is_none(), "{terminal}");
            assert_eq!(context_requests, 1);
            assert_eq!(shell_requests, 1);
            assert_eq!(delivered, 1);
            assert_eq!(requests.len(), 3);
            assert!(requests[2].history.starts_with(&requests[1].history));
            let tail =
                serde_json::to_string(&requests[2].history[requests[1].history.len()..]).unwrap();
            assert!(tail.contains("terminals_folder=/new/terminals"), "{tail}");
        }
        Reply::ReplaceAfterQueue => {
            assert!(terminal.get("error").is_none(), "{terminal}");
            assert_eq!(
                delivered, 1,
                "replacement must acknowledge the pending input it committed"
            );
            assert_eq!(requests.len(), 2);
            let history = serde_json::to_string(&requests[1].history).unwrap();
            assert!(history.contains("SESSION_B") && history.contains("steer-hydrate"));
            assert!(text(contexts(&requests[1]).last().unwrap()).contains("SESSION_C"));
        }
        Reply::ReplaceWhileLoading => {
            assert!(terminal.get("error").is_none(), "{terminal}");
            assert_eq!(context_requests, 2);
            assert_eq!(delivered, 0);
            assert_eq!(requests.len(), 2);
            let body = text(contexts(&requests[1]).last().unwrap());
            assert!(body.contains("SESSION_C") && body.contains("HYDRATED_STATIC_RULE"));
            assert!(!body.contains("STALE_STATIC_RULE") && !body.contains("SESSION_B"));
        }
        Reply::Cancel | Reply::InvalidLength => {
            assert_eq!(requests.len(), 1);
            assert_eq!(delivered, 0);
            if let Some(cancelled_at) = cancelled_at {
                assert!(cancelled_at.elapsed() < Duration::from_secs(3));
                assert_eq!(terminal["error"]["code"], "canceled");
            } else {
                assert!(
                    terminal["error"]["message"]
                        .as_str()
                        .unwrap()
                        .contains("length mismatch"),
                    "{terminal}"
                );
            }
            let history = store
                .load_current_messages(&ConversationId::new("user-hooks"))
                .await
                .unwrap();
            assert!(!serde_json::to_string(&history)
                .unwrap()
                .contains("SESSION_B"));
        }
    }
}

pub(super) async fn send(
    handle: &cursor_server::cursor::transport::TransportHandle,
    seqno: &mut i64,
    message: pb::agent_client_message::Message,
) {
    handle
        .command(TransportCommand::Append {
            seqno: *seqno,
            message: Box::new(pb::AgentClientMessage {
                message: Some(message),
            }),
        })
        .await
        .unwrap();
    *seqno += 1;
}

async fn send_context_close(
    handle: &cursor_server::cursor::TransportHandle,
    seqno: &mut i64,
    id: u32,
) {
    send(
        handle,
        seqno,
        pb::agent_client_message::Message::ExecClientControlMessage(pb::ExecClientControlMessage {
            message: Some(pb::exec_client_control_message::Message::StreamClose(
                pb::ExecClientStreamClose { id },
            )),
        }),
    )
    .await;
}

async fn send_context(
    handle: &cursor_server::cursor::TransportHandle,
    seqno: &mut i64,
    id: u32,
    context: pb::RequestContext,
) {
    send(
        handle,
        seqno,
        pb::agent_client_message::Message::ExecClientMessage(pb::ExecClientMessage {
            id,
            message: Some(pb::exec_client_message::Message::RequestContextResult(
                pb::RequestContextResult {
                    result: Some(pb::request_context_result::Result::Success(
                        pb::RequestContextSuccess {
                            request_context: Some(context),
                            ..Default::default()
                        },
                    )),
                },
            )),
            ..Default::default()
        }),
    )
    .await;
}
