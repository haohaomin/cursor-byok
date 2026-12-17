//! Simulates file execution and KV acknowledgements over the real transport.
use super::*;

pub(super) struct FileReply<'a> {
    pub before: Option<&'a str>,
    pub requested: &'a str,
    pub after: &'a str,
    pub fail: bool,
    pub delete_size: Option<i64>,
}
impl Default for FileReply<'_> {
    fn default() -> Self {
        Self {
            before: Some(BEFORE),
            requested: AFTER,
            after: AFTER,
            fail: false,
            delete_size: None,
        }
    }
}

pub(super) async fn run_edit(
    registry: &TransportRegistry,
    id: &str,
    state: Option<pb::ConversationStateStructure>,
    file: FileReply<'_>,
) -> (Vec<pb::EditToolCall>, pb::ConversationStateStructure) {
    run(registry, id, state, file, "test file history").await
}

pub(super) async fn summarize(
    registry: &TransportRegistry,
    state: pb::ConversationStateStructure,
) -> pb::ConversationStateStructure {
    run(
        registry,
        "summary",
        Some(state),
        FileReply::default(),
        "/summarize",
    )
    .await
    .1
}

async fn run(
    registry: &TransportRegistry,
    id: &str,
    state: Option<pb::ConversationStateStructure>,
    file: FileReply<'_>,
    text: &str,
) -> (Vec<pb::EditToolCall>, pb::ConversationStateStructure) {
    let mut request = client_run();
    let Some(pb::agent_client_message::Message::RunRequest(run)) = &mut request.message else {
        unreachable!()
    };
    run.run_id = Some(id.into());
    run.conversation_state = state;
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        run.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action.user_message.as_mut().unwrap().message_id = id.into();
    action.user_message.as_mut().unwrap().text = text.into();
    let handle = registry.get_or_create(id).await.unwrap();
    let mut output = handle.subscribe();
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(request),
        })
        .await
        .unwrap();
    let mut seqno = 1;
    let mut edits = Vec::new();
    let mut checkpoint = None;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            assert_eq!(payload.as_ref(), b"{}");
            return (edits, checkpoint.unwrap());
        }
        let server = pb::AgentServerMessage::decode(payload).unwrap();
        let reply = match server.message {
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                checkpoint = Some(state);
                None
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::ToolCallCompleted(call)) =
                    update.message
                {
                    if let Some(pb::tool_call::Tool::EditToolCall(edit)) =
                        call.tool_call.unwrap().tool
                    {
                        edits.push(edit);
                    }
                }
                None
            }
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                assert!(matches!(
                    kv.message,
                    Some(pb::kv_server_message::Message::SetBlobArgs(_))
                ));
                Some(pb::agent_client_message::Message::KvClientMessage(
                    pb::KvClientMessage {
                        id: kv.id,
                        message: Some(pb::kv_client_message::Message::SetBlobResult(
                            pb::SetBlobResult { error: None },
                        )),
                    },
                ))
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                let result = match exec.message.unwrap() {
                    pb::exec_server_message::Message::ReadArgs(args) => {
                        assert_eq!(args.path, PATH);
                        let result = match file.before {
                            Some(before) => pb::read_result::Result::Success(pb::ReadSuccess {
                                output: Some(pb::read_success::Output::Content(before.into())),
                                file_size: before.len() as i64,
                                ..Default::default()
                            }),
                            None => pb::read_result::Result::FileNotFound(pb::ReadFileNotFound {
                                path: PATH.into(),
                            }),
                        };
                        pb::exec_client_message::Message::ReadResult(pb::ReadResult {
                            result: Some(result),
                        })
                    }
                    pb::exec_server_message::Message::WriteArgs(args) => {
                        assert_eq!(args.path, PATH);
                        assert!(args.return_file_content_after_write);
                        assert_eq!(args.file_text, file.requested);
                        let result = if file.fail {
                            pb::write_result::Result::Error(pb::WriteError {
                                path: PATH.into(),
                                error: "synthetic refusal".into(),
                            })
                        } else {
                            pb::write_result::Result::Success(pb::WriteSuccess {
                                path: PATH.into(),
                                lines_created: file.after.lines().count() as i32,
                                file_size: file.after.len() as i32,
                                file_content_after_write: Some(file.after.into()),
                            })
                        };
                        pb::exec_client_message::Message::WriteResult(pb::WriteResult {
                            result: Some(result),
                        })
                    }
                    pb::exec_server_message::Message::DeleteArgs(args) => {
                        assert_eq!(args.path, PATH);
                        let result = if file.fail {
                            pb::delete_result::Result::Error(pb::DeleteError {
                                path: PATH.into(),
                                error: "synthetic refusal".into(),
                            })
                        } else {
                            let before = file.before.expect("existing file to delete");
                            pb::delete_result::Result::Success(pb::DeleteSuccess {
                                path: PATH.into(),
                                deleted_file: PATH.into(),
                                file_size: file.delete_size.unwrap_or(before.len() as i64),
                                prev_content: before.into(),
                            })
                        };
                        pb::exec_client_message::Message::DeleteResult(pb::DeleteResult {
                            result: Some(result),
                        })
                    }
                    other => panic!("unexpected exec: {other:?}"),
                };
                Some(pb::agent_client_message::Message::ExecClientMessage(
                    pb::ExecClientMessage {
                        id: exec.id,
                        message: Some(result),
                        ..Default::default()
                    },
                ))
            }
            _ => None,
        };
        if let Some(message) = reply {
            handle
                .command(TransportCommand::Append {
                    seqno,
                    message: Box::new(pb::AgentClientMessage {
                        message: Some(message),
                    }),
                })
                .await
                .unwrap();
            seqno += 1;
        }
    }
}
