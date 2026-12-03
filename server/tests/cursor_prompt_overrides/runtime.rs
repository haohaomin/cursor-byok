//! Real transport/tool/KV lifecycle with a settings edit while a tool is waiting.
use super::*;
use cursor_server::{cursor::prompting::CursorPromptSettings, store::Store};
use serde_json::json;

#[tokio::test]
async fn enabled_templates_are_stable_through_tools_and_reload_on_next_run() {
    snapshot(true, false).await;
}
#[tokio::test]
async fn disabled_templates_stay_disabled_until_next_run() {
    snapshot(false, false).await;
}
#[tokio::test]
async fn automatic_compaction_uses_the_same_prompt_snapshot_as_the_running_task() {
    snapshot(true, true).await;
}

fn settings(enabled: bool, revision: &str) -> CursorPromptSettings {
    serde_json::from_value(json!({"enabled":enabled,"common_prefix":"COMMON","modes":{"agent":revision,"compaction":format!("SUMMARY_{revision} {{{{FAKE_MODEL_NAME}}}}")}})).unwrap()
}
fn done(id: &str) -> Vec<ModelEvent> {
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
async fn snapshot(enabled: bool, compact: bool) {
    let (_dir, store) = fixtures::temp_store().await;
    store
        .set_cursor_prompt_settings(settings(enabled, "FIRST"))
        .await
        .unwrap();
    let input:ModelConfigInput=serde_json::from_value(json!({"display_name":"Template Model","type":"openai","base_url":"https://example.invalid/v1","api_key":"fixture","tooltip_data":"fixture","model_id":"test","openai_endpoint":OPENAI_CHAT_ENDPOINT,"context_window_tokens":200_000})).unwrap();
    let model = store.create_model(&input).await.unwrap();
    if compact {
        store
            .set_compaction_settings(cursor_server::store::CompactionSettingsUpdate {
                auto_compaction_reserve_tokens: Some(Some(185_000)),
                ..Default::default()
            })
            .await
            .unwrap();
    }
    let provider = fake_provider::FakeProvider::default();
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "tool".into(),
        },
        ModelEvent::ToolCallStart {
            index: 0,
            call_id: "read".into(),
            name: "Read".into(),
        },
        ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: "{\"path\":\"/tmp/fixture\"}".into(),
        },
        ModelEvent::ToolCallEnd { index: 0 },
        ModelEvent::Done(FinishReason::ToolUse),
    ]);
    if compact {
        provider.push(done("summary"));
    }
    provider.push(done("finish"));
    provider.push(done("next"));
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    for id in ["first", "next"] {
        run(&registry, &store, id, &model.model_hash, compact).await;
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), if compact { 4 } else { 3 });
    let first = &requests[0];
    let after_tool = &requests[if compact { 2 } else { 1 }];
    let next = requests.last().unwrap();
    assert_eq!(
        first.prompt.instructions, after_tool.prompt.instructions,
        "settings edit must not change a running Run"
    );
    if enabled {
        assert_eq!(first.prompt.instructions, "COMMON\n\nFIRST");
    } else {
        assert!(!first.prompt.instructions.contains("COMMON"));
    }
    assert_eq!(next.prompt.instructions, "COMMON\n\nSECOND");
    assert!(
        next.history.starts_with(&after_tool.history),
        "new settings must not rewrite previous messages"
    );
    if compact {
        assert!(requests[1]
            .prompt
            .instructions
            .starts_with("SUMMARY_FIRST Template Model\n\n"));
        assert!(requests[1].prompt.tools.is_empty());
    } else {
        assert!(after_tool.history.starts_with(&first.history));
    }
    registry.shutdown().await;
}

async fn run(registry: &TransportRegistry, store: &Store, id: &str, model: &str, compact: bool) {
    let handle = registry.get_or_create(id).await.unwrap();
    let mut output = handle.subscribe();
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::RunRequest(
                    pb::AgentRunRequest {
                        conversation_id: Some("stable".into()),
                        requested_model: Some(pb::RequestedModel {
                            model_id: model.into(),
                            ..Default::default()
                        }),
                        action: Some(pb::ConversationAction {
                            action: Some(pb::conversation_action::Action::UserMessageAction(
                                pb::UserMessageAction {
                                    user_message: Some(pb::UserMessage {
                                        text: "continue".into(),
                                        message_id: id.into(),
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
            }),
        })
        .await
        .unwrap();
    let mut seqno = 1;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let end: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert!(end.get("error").is_none(), "{end}");
            break;
        }
        let message = pb::AgentServerMessage::decode(payload).unwrap().message;
        let reply = match message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                pb::agent_client_message::Message::KvClientMessage(pb::KvClientMessage {
                    id: kv.id,
                    message: Some(pb::kv_client_message::Message::SetBlobResult(
                        pb::SetBlobResult { error: None },
                    )),
                })
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                assert!(matches!(
                    exec.message,
                    Some(pb::exec_server_message::Message::ReadArgs(_))
                ));
                store
                    .set_cursor_prompt_settings(settings(true, "SECOND"))
                    .await
                    .unwrap();
                pb::agent_client_message::Message::ExecClientMessage(pb::ExecClientMessage {
                    id: exec.id,
                    message: Some(pb::exec_client_message::Message::ReadResult(
                        pb::ReadResult {
                            result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                                path: "/tmp/fixture".into(),
                                output: Some(pb::read_success::Output::Content(if compact {
                                    "x".repeat(300_000)
                                } else {
                                    "fixture".into()
                                })),
                                ..Default::default()
                            })),
                        },
                    )),
                    ..Default::default()
                })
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
}
