//! Live environment snapshots must reach subsequent native tool executions.
use super::*;
use hydration::send;
use pb::AgentMode::{Agent, Plan};
use serde_json::json;

fn environment(root: &str) -> pb::RequestContext {
    pb::RequestContext {
        env: Some(pb::RequestContextEnv {
            workspace_paths: vec![root.into(), format!("{root}-second")],
            terminals_folder: format!("{root}/terminals"),
            process_working_directory: Some(root.into()),
            os_version: "darwin".into(),
            ..Default::default()
        }),
        ..Default::default()
    }
}

fn incomplete_environment() -> pb::RequestContext {
    pb::RequestContext {
        env_info_complete: Some(false),
        hooks_additional_context: Some("REFRESHED_HOOK".into()),
        ..Default::default()
    }
}

#[tokio::test]
async fn live_shell_results_use_updated_or_cleared_terminal_directories() {
    for (context, expected) in [
        (Some(environment("/new")), Some("/new/terminals")),
        (
            Some(pb::RequestContext {
                env: Some(pb::RequestContextEnv {
                    workspace_paths: vec!["/old".into(), "/old-second".into()],
                    ..Default::default()
                }),
                ..incomplete_environment()
            }),
            Some("/old/terminals"),
        ),
        (
            Some(pb::RequestContext {
                env: Some(pb::RequestContextEnv {
                    workspace_paths: vec!["/new".into()],
                    ..Default::default()
                }),
                ..incomplete_environment()
            }),
            None,
        ),
        (Some(incomplete_environment()), Some("/old/terminals")),
        (Some(Default::default()), None),
        (None, Some("/old/terminals")),
    ] {
        for (inject, dynamic) in [(false, false), (true, false), (false, true), (true, true)] {
            // Absent context has no parts envelope. An empty envelope is a snapshot.
            if context.is_none() && dynamic {
                continue;
            }
            let (execs, requests) = exercise(
                "/old",
                context.clone(),
                inject,
                dynamic,
                "Shell",
                json!({"command":"echo environment"}),
                [Agent, Agent],
            )
            .await;
            assert_eq!(execs, 1);
            assert_eq!(requests.len(), 3);
            if context
                .as_ref()
                .is_some_and(|c| c.env_info_complete == Some(false))
            {
                let current =
                    serde_json::to_string(contexts(&requests[1]).last().unwrap()).unwrap();
                assert!(current.contains("REFRESHED_HOOK"));
                assert_eq!(current.contains("/old-second"), expected.is_some());
            }
            let tail =
                serde_json::to_string(&requests[2].history[requests[1].history.len()..]).unwrap();
            if let Some(expected) = expected {
                assert!(
                    tail.contains(&format!("output_file_path={expected}/42.txt")),
                    "missing {expected}: {tail}"
                );
            } else {
                assert!(
                    !tail.contains("/old/terminals") && !tail.contains("output_file_path="),
                    "cleared environment reused: {tail}"
                );
            }
        }
    }
}

#[tokio::test]
async fn live_semble_accepts_new_workspace_and_rejects_removed_workspace() {
    for (context, repo, expected) in [
        (Some(environment("/new")), "/new-second", 1),
        (Some(environment("/new")), "/old", 0),
        (Some(incomplete_environment()), "/old-second", 1),
        (Some(incomplete_environment()), "/outside", 0),
        (Some(Default::default()), "/old", 0),
        (None, "/old", 1),
    ] {
        for (inject, dynamic) in [(false, false), (true, false), (false, true), (true, true)] {
            // Absent context has no parts envelope. An empty envelope is a snapshot.
            if context.is_none() && dynamic {
                continue;
            }
            let (execs, requests) = exercise(
                "/old",
                context.clone(),
                inject,
                dynamic,
                "SembleSearch",
                json!({"repo":repo,"query":"auth"}),
                [Agent, Agent],
            )
            .await;
            assert_eq!(
                execs, expected,
                "repo={repo}, inject={inject}, dynamic={dynamic}"
            );
            if expected == 0 {
                assert!(serde_json::to_string(&requests.last().unwrap().history)
                    .unwrap()
                    .contains("inside the current Cursor workspace"));
            }
        }
    }
}

#[tokio::test]
async fn live_plan_edits_resolve_relative_paths_against_current_client_directory() {
    let canvas = "/home/.cursor/projects/project/canvases";
    for (old, context, expected) in [
        ("/old", Some(environment(canvas)), 1),
        (canvas, Some(environment("/new")), 0),
        (canvas, Some(incomplete_environment()), 1),
        (canvas, Some(Default::default()), 0),
        (canvas, None, 1),
    ] {
        for (inject, dynamic) in [(false, false), (true, false), (false, true), (true, true)] {
            // Absent context has no parts envelope. An empty envelope is a snapshot.
            if context.is_none() && dynamic {
                continue;
            }
            let (execs, _) = exercise(
                old,
                context.clone(),
                inject,
                dynamic,
                "Write",
                json!({"path":"draft.canvas.tsx","contents":"export default 1;"}),
                [Plan, Plan],
            )
            .await;
            assert_eq!(
                execs, expected,
                "old={old}, inject={inject}, dynamic={dynamic}"
            );
        }
    }
}

#[tokio::test]
async fn switching_to_plan_without_a_snapshot_keeps_the_client_cwd() {
    for inject in [false, true] {
        for (path, expected) in [("draft.canvas.tsx", 1), ("source.tsx", 0)] {
            let (execs, _) = exercise(
                "/home/.cursor/projects/project/canvases",
                None,
                inject,
                false,
                "Write",
                json!({"path":path,"contents":"export default 1;"}),
                [Agent, Plan],
            )
            .await;
            assert_eq!(execs, expected, "inject={inject}, path={path}");
        }
    }
}

async fn exercise(
    old: &str,
    context: Option<pb::RequestContext>,
    inject: bool,
    dynamic: bool,
    tool: &str,
    arguments: serde_json::Value,
    modes: [pb::AgentMode; 2],
) -> (usize, Vec<ModelRequest>) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    provider.push_pending();
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "environment-tool".into(),
        },
        ModelEvent::ToolCallStart {
            index: 0,
            call_id: "environment-tool".into(),
            name: tool.into(),
        },
        ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: arguments.to_string(),
        },
        ModelEvent::ToolCallEnd { index: 0 },
        ModelEvent::Done(FinishReason::ToolUse),
    ]);
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "finished".into(),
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
    let mut req = initial("");
    let mut start = action("initial", Some(environment(old)), false, false);
    let mut followup = action("environment", context, inject, dynamic);
    for (action, mode) in [&mut start, &mut followup].into_iter().zip(modes) {
        let user = match action.action.as_mut().unwrap() {
            pb::conversation_action::Action::UserMessageAction(value) => &mut value.user_message,
            pb::conversation_action::Action::InjectContextAction(value) => {
                let Some(pb::inject_context_action::Payload::UserContext(value)) =
                    value.payload.as_mut()
                else {
                    unreachable!()
                };
                &mut value.user_message
            }
            _ => unreachable!(),
        };
        user.as_mut().unwrap().mode = mode as i32;
    }
    req.action = Some(start);
    let mut followup = Some(followup);
    let mut seqno = 0;
    send(
        &handle,
        &mut seqno,
        pb::agent_client_message::Message::RunRequest(req),
    )
    .await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let mut execs = 0;
    loop {
        assert!(
            tokio::time::Instant::now() < deadline,
            "environment update stalled"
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
        let frame = frame.unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let end: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            if execs > 0 && tool != "Shell" {
                assert_eq!(end["error"]["code"], "canceled");
            } else {
                assert!(end.get("error").is_none(), "{end}");
            }
            break;
        }
        let reply = match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                execs += 1;
                if tool != "Shell" {
                    // Admission is the assertion here; never execute a real command/edit.
                    assert!(matches!(
                        exec.message,
                        Some(
                            pb::exec_server_message::Message::ShellStreamArgs(_)
                                | pb::exec_server_message::Message::ReadArgs(_)
                        )
                    ));
                    pb::agent_client_message::Message::ConversationAction(pb::ConversationAction {
                        action: Some(pb::conversation_action::Action::CancelAction(
                            Default::default(),
                        )),
                        ..Default::default()
                    })
                } else {
                    assert!(matches!(
                        exec.message,
                        Some(pb::exec_server_message::Message::ShellStreamArgs(_))
                    ));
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
                                                command: "echo environment".into(),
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
                    pb::agent_client_message::Message::ExecClientControlMessage(
                        pb::ExecClientControlMessage {
                            message: Some(pb::exec_client_control_message::Message::StreamClose(
                                pb::ExecClientStreamClose { id: exec.id },
                            )),
                        },
                    )
                }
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
            _ => continue,
        };
        send(&handle, &mut seqno, reply).await;
    }
    registry.shutdown().await;
    let requests = provider.requests();
    assert!(requests.len() >= 2);
    for pair in requests.windows(2) {
        assert!(pair[1].history.starts_with(&pair[0].history));
        assert_eq!(pair[1].prompt, pair[0].prompt);
    }
    (execs, requests)
}
