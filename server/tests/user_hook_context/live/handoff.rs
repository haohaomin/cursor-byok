//! Two independent transports must not retarget an old Run's delayed input.
use super::*;

#[tokio::test]
async fn delayed_context_from_replaced_transport_does_not_interrupt_the_new_run() {
    exercise(Handoff::HydratingInput).await;
}

#[tokio::test]
async fn a_new_transport_retains_an_input_already_queued_by_the_old_transport() {
    exercise(Handoff::QueuedInput).await;
}

#[tokio::test]
async fn handoff_after_delivery_before_kv_confirmation_displays_the_input_once() {
    exercise(Handoff::DeliveredInput).await;
}

#[tokio::test]
async fn replacement_cancels_initial_context_preparation() {
    exercise(Handoff::PreparingRun).await;
}

#[tokio::test]
async fn replacement_cancels_the_opening_text_read() {
    exercise(Handoff::PreparingText).await;
}

#[tokio::test]
async fn failed_preparation_releases_conversation_ownership() {
    exercise(Handoff::FailedPreparation).await;
}

#[tokio::test]
async fn queued_input_survives_a_cancelled_replacement_before_the_next_transport() {
    exercise(Handoff::CancelledReplacement).await;
}

#[tokio::test]
async fn queued_input_survives_a_failed_replacement_before_the_next_transport() {
    exercise(Handoff::FailedReplacement).await;
}

#[derive(Clone, Copy)]
enum Handoff {
    HydratingInput,
    QueuedInput,
    DeliveredInput,
    PreparingRun,
    PreparingText,
    FailedPreparation,
    CancelledReplacement,
    FailedReplacement,
}

async fn exercise(case: Handoff) {
    let interrupted_replacement = matches!(
        case,
        Handoff::CancelledReplacement | Handoff::FailedReplacement
    );
    let after_delivery = matches!(case, Handoff::DeliveredInput);
    let queue_before_replace =
        after_delivery || matches!(case, Handoff::QueuedInput) || interrupted_replacement;
    let reading_text = matches!(case, Handoff::PreparingText);
    let preparing =
        reading_text || matches!(case, Handoff::PreparingRun | Handoff::FailedPreparation);
    let fails = matches!(case, Handoff::FailedPreparation);
    let (_dir, store) = fixtures::temp_store().await;
    let provider = HandoffProvider::default();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let old = registry.get_or_create("live-context").await.unwrap();
    let new = registry
        .get_or_create("replacement-transport")
        .await
        .unwrap();
    let mut old_output = old.subscribe();
    let mut new_output = new.subscribe();
    let middle = registry
        .get_or_create("abandoned-replacement")
        .await
        .unwrap();
    let mut middle_output = middle.subscribe();
    let mut seq = [0, 0, 0];
    let rule = pb::CursorRule {
        content: "OLD_TARGET_STATIC_RULE".into(),
        ..Default::default()
    };
    let rules = pb::RequestContextRulesPart {
        non_file_rules: vec![rule.clone()],
        ..Default::default()
    }
    .encode_to_vec();
    let mut delayed = action(
        "delayed-old-input",
        Some(snapshot("STALE_INPUT_CONTEXT")),
        true,
        true,
    );
    let references = delayed.request_context_parts.as_mut().unwrap();
    references.rules_blob_id = BlobId::digest(&rules).as_bytes().to_vec();
    references.rules_byte_length = rules.len() as u32;
    let mut first = initial("OLD_RUN_CONTEXT");
    let late_text = b"OBSOLETE_USER_INPUT";
    let late_id = BlobId::digest(late_text).as_bytes().to_vec();
    if reading_text {
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            first.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        let user = action.user_message.as_mut().unwrap();
        user.text.clear();
        user.text_blob_id = Some(late_id.clone());
    } else if preparing {
        let mut user = action("initial", Some(snapshot("OLD_RUN_CONTEXT")), false, true);
        user.request_context_parts = delayed.request_context_parts.clone();
        first.action = Some(user);
    }
    hydration::send(
        &old,
        &mut seq[0],
        pb::agent_client_message::Message::RunRequest(first),
    )
    .await;
    let mut delayed = (!preparing).then_some(delayed);
    let mut context_id = None;
    let mut context_sent = false;
    let mut ended = [false, false, !interrupted_replacement];
    let mut new_started = false;
    let mut held_old_replies = Vec::new();
    let mut queued = 0;
    let mut delivered = 0;
    let mut replacement_turns = Vec::new();
    let mut rejected = 0;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !ended.iter().all(|done| *done) {
        assert!(tokio::time::Instant::now() < deadline, "handoff stalled");
        if !provider.requests().is_empty() {
            if let Some(action) = delayed.take() {
                hydration::send(
                    &old,
                    &mut seq[0],
                    pb::agent_client_message::Message::ConversationAction(action),
                )
                .await;
            }
        }
        // Keep the old client blocked at KV publication until the replacement
        // model starts, so its commit cannot race ahead of replacement preparation.
        if provider.requests().iter().any(is_replacement) && !new_started {
            new_started = true;
            if reading_text {
                assert_eq!(held_old_replies.len(), 1);
                context_sent = true;
            } else if !queue_before_replace && !fails {
                let id = context_id.expect("new Run starts after the old context request");
                send_old_reply(&old, &mut seq[0], context_reply(id, rule.clone())).await;
                context_sent = true;
            }
            for reply in held_old_replies.drain(..) {
                send_old_reply(&old, &mut seq[0], reply).await;
            }
        }
        let (index, frame) = tokio::select! {
            frame = old_output.recv(), if !ended[0] => (0, frame),
            frame = new_output.recv(), if !ended[1] => (1, frame),
            frame = middle_output.recv(), if !ended[2] => (2, frame),
            _ = tokio::time::sleep(Duration::from_millis(10)) => continue,
        };
        let frame = frame.expect("transport must send its terminal frame");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let terminal: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            if index == 1 {
                assert!(terminal.get("error").is_none(), "{terminal}");
            }
            if index == 2 {
                assert!(
                    terminal.get("error").is_some(),
                    "abandoned preparation must terminate with error: {terminal}"
                );
                if matches!(case, Handoff::CancelledReplacement) {
                    assert_eq!(terminal["error"]["code"], "canceled");
                }
                replace(&new, &mut seq[1]).await;
            }
            ended[index] = true;
            if index == 0 {
                if fails {
                    assert!(
                        terminal.get("error").is_some(),
                        "explicit context failure must end preparation"
                    );
                    replace(&new, &mut seq[1]).await;
                }
                provider.finish.cancel();
            }
            continue;
        }
        let handle = match index {
            0 => &old,
            1 => &new,
            _ => &middle,
        };
        match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state))
                if index == 1 =>
            {
                replacement_turns = state.recent_user_message_ids;
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                if index == 2 {
                    assert!(matches!(
                        exec.message,
                        Some(pb::exec_server_message::Message::RequestContextArgs(_))
                    ));
                    let reply = if matches!(case, Handoff::CancelledReplacement) {
                        pb::agent_client_message::Message::ConversationAction(
                            pb::ConversationAction {
                                action: Some(pb::conversation_action::Action::CancelAction(
                                    Default::default(),
                                )),
                                ..Default::default()
                            },
                        )
                    } else {
                        pb::agent_client_message::Message::ExecClientMessage(
                            pb::ExecClientMessage {
                                id: exec.id,
                                message: Some(
                                    pb::exec_client_message::Message::RequestContextResult(
                                        pb::RequestContextResult {
                                            result: Some(
                                                pb::request_context_result::Result::Error(
                                                    pb::RequestContextError {
                                                        error: "replacement context unavailable"
                                                            .into(),
                                                    },
                                                ),
                                            ),
                                        },
                                    ),
                                ),
                                ..Default::default()
                            },
                        )
                    };
                    hydration::send(&middle, &mut seq[2], reply).await;
                    continue;
                }
                assert_eq!(index, 0);
                assert!(matches!(
                    exec.message,
                    Some(pb::exec_server_message::Message::RequestContextArgs(_))
                ));
                assert!(context_id.replace(exec.id).is_none());
                if queue_before_replace || fails {
                    let reply = if fails {
                        pb::agent_client_message::Message::ExecClientMessage(
                            pb::ExecClientMessage {
                                id: exec.id,
                                message: Some(
                                    pb::exec_client_message::Message::RequestContextResult(
                                        pb::RequestContextResult {
                                            result: Some(
                                                pb::request_context_result::Result::Error(
                                                    pb::RequestContextError {
                                                        error: "fixture context unavailable".into(),
                                                    },
                                                ),
                                            ),
                                        },
                                    ),
                                ),
                                ..Default::default()
                            },
                        )
                    } else {
                        context_reply(exec.id, rule.clone())
                    };
                    send_old_reply(&old, &mut seq[0], reply).await;
                    context_sent = true;
                } else {
                    replace(&new, &mut seq[1]).await;
                }
            }
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                let message = match kv.message.unwrap() {
                    pb::kv_server_message::Message::SetBlobArgs(_) => {
                        pb::kv_client_message::Message::SetBlobResult(pb::SetBlobResult {
                            error: None,
                        })
                    }
                    pb::kv_server_message::Message::GetBlobArgs(args)
                        if reading_text && index == 0 =>
                    {
                        assert_eq!(args.blob_id, late_id);
                        replace(&new, &mut seq[1]).await;
                        pb::kv_client_message::Message::GetBlobResult(pb::GetBlobResult {
                            blob_data: Some(late_text.to_vec()),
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
                let reply =
                    pb::agent_client_message::Message::KvClientMessage(pb::KvClientMessage {
                        id: kv.id,
                        message: Some(message),
                    });
                if index == 0
                    && (reading_text || (queue_before_replace && queued > 0))
                    && !new_started
                {
                    held_old_replies.push(reply);
                } else if index == 0 {
                    send_old_reply(handle, &mut seq[index], reply).await;
                } else {
                    hydration::send(handle, &mut seq[index], reply).await;
                }
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::ContextInjectionState(update)) =
                    update.message
                {
                    match update.state.and_then(|state| state.state) {
                        Some(pb::context_injection_state::State::Queued(_)) => {
                            queued += 1;
                            if queue_before_replace && !after_delivery {
                                assert_eq!(queued, 1);
                                if interrupted_replacement {
                                    let mut request = initial("ABANDONED_CONTEXT");
                                    let mut user = action(
                                        "abandoned-user",
                                        Some(snapshot("ABANDONED_CONTEXT")),
                                        false,
                                        true,
                                    );
                                    let missing = pb::RequestContextRulesPart {
                                        non_file_rules: vec![pb::CursorRule {
                                            content: "MISSING_REPLACEMENT_RULE".into(),
                                            ..Default::default()
                                        }],
                                        ..Default::default()
                                    }
                                    .encode_to_vec();
                                    let references = user.request_context_parts.as_mut().unwrap();
                                    references.rules_blob_id =
                                        BlobId::digest(&missing).as_bytes().to_vec();
                                    references.rules_byte_length = missing.len() as u32;
                                    request.action = Some(user);
                                    hydration::send(
                                        &middle,
                                        &mut seq[2],
                                        pb::agent_client_message::Message::RunRequest(request),
                                    )
                                    .await;
                                } else {
                                    replace(&new, &mut seq[1]).await;
                                }
                            }
                        }
                        Some(pb::context_injection_state::State::Delivered(_)) => {
                            delivered += 1;
                            if after_delivery {
                                assert_eq!(index, 0);
                                replace(&new, &mut seq[1]).await;
                            }
                        }
                        Some(pb::context_injection_state::State::Rejected(_)) => rejected += 1,
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    registry.shutdown().await;
    assert!(context_sent);
    let requests = provider.requests();
    let history = store
        .load_current_messages(&ConversationId::new("user-hooks"))
        .await
        .unwrap();
    let stale = history
        .iter()
        .filter(|message| {
            message.runtime_event_id.as_deref() == Some("inject-context:delayed-old-input")
        })
        .count();
    eprintln!(
        "cross-transport calls={} queued={queued} delivered={delivered} rejected={rejected} stale={stale}",
        requests.len()
    );
    assert_eq!(
        stale,
        usize::from(queue_before_replace),
        "accepted input must survive; unaccepted old input must not be retargeted"
    );
    let new_requests = requests
        .iter()
        .filter(|request| is_replacement(request))
        .collect::<Vec<_>>();
    assert_eq!(
        new_requests.len(),
        1,
        "old input must not restart the new model"
    );
    if !preparing {
        assert!(new_requests[0].history.starts_with(&requests[0].history));
        assert_eq!(new_requests[0].prompt, requests[0].prompt);
    }
    let next_history = serde_json::to_string(&new_requests[0].history).unwrap();
    if reading_text {
        assert_eq!(requests.len(), 1);
        assert!(!next_history.contains("OBSOLETE_USER_INPUT"));
    }
    assert!(next_history.contains("CURRENT_NEW_CONTEXT"));
    assert_eq!(
        next_history.contains("STALE_INPUT_CONTEXT"),
        queue_before_replace
    );
    if interrupted_replacement {
        assert_eq!(
            requests.len(),
            2,
            "abandoned preparation must not dispatch a model call"
        );
        assert_eq!(
            new_requests[0]
                .history
                .iter()
                .filter(|message| text(message).contains("steer-delayed-old-input"))
                .count(),
            1,
            "the recovered model must receive the accepted user input exactly once"
        );
        assert!(!next_history.contains("ABANDONED_CONTEXT"));
        assert!(!next_history.contains("steer-abandoned-user"));
    }
    assert!(delivered <= 1, "input must never be confirmed twice");
    if after_delivery {
        assert_eq!(delivered, 1);
        assert_eq!(
            replacement_turns,
            ["initial", "delayed-old-input", "replacement-user"]
        );
    }
    assert_eq!(rejected, 0);
}

async fn replace(handle: &cursor_server::cursor::TransportHandle, seq: &mut i64) {
    let mut replacement = initial("CURRENT_NEW_CONTEXT");
    replacement.action = Some(action(
        "replacement-user",
        Some(snapshot("CURRENT_NEW_CONTEXT")),
        false,
        false,
    ));
    hydration::send(
        handle,
        seq,
        pb::agent_client_message::Message::RunRequest(replacement),
    )
    .await;
}

fn context_reply(id: u32, rule: pb::CursorRule) -> pb::agent_client_message::Message {
    pb::agent_client_message::Message::ExecClientMessage(pb::ExecClientMessage {
        id,
        message: Some(pb::exec_client_message::Message::RequestContextResult(
            pb::RequestContextResult {
                result: Some(pb::request_context_result::Result::Success(
                    pb::RequestContextSuccess {
                        request_context: Some(pb::RequestContext {
                            non_file_rules: vec![rule],
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                )),
            },
        )),
        ..Default::default()
    })
}

async fn send_old_reply(
    handle: &cursor_server::cursor::TransportHandle,
    seq: &mut i64,
    reply: pb::agent_client_message::Message,
) {
    let result = handle
        .command(TransportCommand::Append {
            seqno: *seq,
            message: Box::new(pb::AgentClientMessage {
                message: Some(reply),
            }),
        })
        .await;
    assert!(
        matches!(result, Ok(()) | Err(cursor_server::Error::RunNotFound(_))),
        "{result:?}"
    );
    *seq += 1;
}

fn answer(id: &str) -> Vec<ModelEvent> {
    vec![
        ModelEvent::Start {
            model_call_id: id.into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("done".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]
}

#[derive(Clone, Default)]
struct HandoffProvider {
    requests: Arc<std::sync::Mutex<Vec<ModelRequest>>>,
    finish: tokio_util::sync::CancellationToken,
}

impl HandoffProvider {
    fn requests(&self) -> Vec<ModelRequest> {
        self.requests.lock().unwrap().clone()
    }
}

fn is_replacement(request: &ModelRequest) -> bool {
    request
        .history
        .iter()
        .any(|message| text(message).contains("steer-replacement-user"))
}

impl cursor_server::provider::Provider for HandoffProvider {
    fn stream(
        &self,
        invocation: cursor_server::model::ModelInvocation,
        _: tokio_util::sync::CancellationToken,
    ) -> cursor_server::provider::ProviderStream {
        use futures_util::StreamExt;
        let replacement = is_replacement(&invocation.request);
        self.requests.lock().unwrap().push(invocation.request);
        if replacement {
            let finish = self.finish.clone();
            Box::pin(
                futures_util::stream::once(async move {
                    finish.cancelled().await;
                    answer("new-run").into_iter().map(Ok).collect::<Vec<_>>()
                })
                .flat_map(futures_util::stream::iter),
            )
        } else {
            Box::pin(futures_util::stream::pending())
        }
    }
}
