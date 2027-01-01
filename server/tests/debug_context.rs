//! #123: protocol-level Debug context delivery. FakeProvider does not execute instrumentation.
#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;

use cursor_server::{
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::{connect, proto::agent::v1 as pb},
        TransportCommand, TransportRegistry,
    },
    model::{ContentPart, ModelRequest, ProjectedContent, ProjectedMessage},
    provider::{FinishReason, ModelEvent},
    store::Store,
};
use fake_provider::FakeProvider;
use prost::Message;
use std::{sync::Arc, time::Duration};

fn debug(label: &str) -> pb::DebugModeConfig {
    pb::DebugModeConfig {
        server_endpoint: format!("http://127.0.0.1:7784/ingest/fixture-{label}"),
        log_path: format!(r"D:\工作区\project space\.cursor\debug-{label}.log"),
        session_id: format!("debug-session-{label}"),
    }
}

fn request(id: &str, config: Option<pb::DebugModeConfig>) -> pb::AgentRunRequest {
    pb::AgentRunRequest {
        conversation_id: Some("debug-conversation".into()),
        requested_model: Some(pb::RequestedModel {
            model_id: "debug-fixture-model".into(),
            ..Default::default()
        }),
        action: Some(pb::ConversationAction {
            action: Some(pb::conversation_action::Action::UserMessageAction(
                pb::UserMessageAction {
                    user_message: Some(pb::UserMessage {
                        text: "Inspect this debug session".into(),
                        message_id: id.into(),
                        mode: pb::AgentMode::Debug as i32,
                        ..Default::default()
                    }),
                    request_context: Some(pb::RequestContext {
                        debug_mode_config: config,
                        ..Default::default()
                    }),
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

fn contains_config(content: &str, config: &pb::DebugModeConfig) {
    for expected in [
        &config.server_endpoint,
        &config.log_path,
        &config.session_id,
    ] {
        assert!(
            content.contains(expected),
            "missing client Debug value {expected:?}"
        );
    }
    assert!(!content.contains("{{DEBUG_"));
}

async fn exchange(
    store: Store,
    provider: FakeProvider,
    request: pb::AgentRunRequest,
    id: &str,
    read_path: Option<&str>,
) -> pb::ConversationStateStructure {
    if let Some(path) = read_path {
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: format!("tool-{id}"),
            },
            ModelEvent::ToolCallStart {
                index: 0,
                call_id: format!("read-{id}"),
                name: "Read".into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index: 0,
                delta: serde_json::json!({"path":path}).to_string(),
            },
            ModelEvent::ToolCallEnd { index: 0 },
            ModelEvent::Done(FinishReason::ToolUse),
        ]);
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
        store,
        Arc::new(provider),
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
    let mut exec_count = 0;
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
        let reply = match pb::AgentServerMessage::decode(payload).unwrap().message {
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(checkpoint)) => {
                state = Some(checkpoint);
                continue;
            }
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                assert!(matches!(
                    kv.message,
                    Some(pb::kv_server_message::Message::SetBlobArgs(_))
                ));
                pb::agent_client_message::Message::KvClientMessage(pb::KvClientMessage {
                    id: kv.id,
                    message: Some(pb::kv_client_message::Message::SetBlobResult(
                        pb::SetBlobResult { error: None },
                    )),
                })
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                exec_count += 1;
                let Some(pb::exec_server_message::Message::ReadArgs(read)) = exec.message else {
                    panic!("unexpected Exec");
                };
                assert_eq!(Some(read.path.as_str()), read_path);
                pb::agent_client_message::Message::ExecClientMessage(pb::ExecClientMessage {
                    id: exec.id,
                    message: Some(pb::exec_client_message::Message::ReadResult(
                        pb::ReadResult {
                            result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                                path: read.path,
                                output: Some(pb::read_success::Output::Content(
                                    "{\"fixture\":true}\n".into(),
                                )),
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
    assert_eq!(exec_count, usize::from(read_path.is_some()));
    registry.shutdown().await;
    state.expect("checkpoint was published")
}

#[tokio::test]
async fn debug_instrumentation_requires_a_session_accepted_by_the_ingest_server() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    for (i, session) in ["", "bad_id", "missing-path", "missing-url", "new-session"]
        .into_iter()
        .enumerate()
    {
        let id = format!("turn-{i}");
        let mut config = debug("ingest");
        config.session_id = session.into();
        match session {
            "missing-path" => config.log_path.clear(),
            "missing-url" => config.server_endpoint.clear(),
            _ => {}
        }
        exchange(
            store.clone(),
            provider.clone(),
            request(&id, Some(config)),
            &id,
            None,
        )
        .await;
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 5);
    for (i, req) in requests.iter().enumerate() {
        let runtime = text(req.history.last().unwrap());
        assert!(!runtime.contains("do NOT use `X-Debug-Session-Id`"));
        assert!(runtime.contains("Every HTTP log request requires"));
        assert!(!runtime.contains("fetch('http://127.0.0.1:7784/ingest/fixture-ingest'"));
        let config = text(
            req.history
                .iter()
                .rev()
                .find(|m| m.message_id.starts_with("request-context:"))
                .unwrap(),
        );
        assert_eq!(
            config.contains("Invalid Debug logging configuration"),
            i != 4
        );
        if i > 0 {
            same_content_prefix(&requests[i - 1], req);
        }
    }
}

#[tokio::test]
async fn inline_and_dynamic_debug_config_survive_the_tool_round() {
    for dynamic in [false, true] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let config = debug("first");
        let mut req = request("first", Some(config.clone()));
        if dynamic {
            let action = req.action.as_mut().unwrap();
            let Some(pb::conversation_action::Action::UserMessageAction(user)) =
                action.action.as_mut()
            else {
                unreachable!()
            };
            action.request_context_parts = Some(pb::RequestContextPartReferences {
                dynamic_context: user.request_context.take(),
                ..Default::default()
            });
        }
        let state = exchange(
            store,
            provider.clone(),
            req,
            "first",
            Some(&config.log_path),
        )
        .await;
        assert_eq!(state.mode, Some(pb::AgentMode::Debug as i32));
        let requests = provider.requests();
        assert_eq!(requests.len(), 2);
        let runtime = requests[0]
            .history
            .iter()
            .find(|m| m.message_id.starts_with("runtime:"))
            .unwrap();
        contains_config(&text(runtime), &config);
        assert!(text(runtime).contains("X-Debug-Session-Id"));
        assert!(requests[1].history.starts_with(&requests[0].history));
        assert_eq!(requests[0].prompt, requests[1].prompt);
    }
}

fn same_content_prefix(before: &ModelRequest, after: &ModelRequest) {
    let content = |request: &ModelRequest| {
        request
            .history
            .iter()
            .map(|m| (m.role.clone(), m.content.clone()))
            .collect::<Vec<_>>()
    };
    assert!(
        content(after).starts_with(&content(before)),
        "checkpoint/resume must preserve history content"
    );
    assert_eq!(before.prompt, after.prompt);
}

#[tokio::test]
async fn resumed_debug_config_from_local_head_is_current() {
    resume_config(false).await;
}

#[tokio::test]
async fn resumed_debug_config_from_client_checkpoint_is_current() {
    resume_config(true).await;
}

async fn resume_config(include_checkpoint: bool) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let first = debug("before-restart");
    let mut second = debug("after-restart");
    second.server_endpoint = "http://127.0.0.1:7313/ingest/new-listener".into();
    let state = exchange(
        store.clone(),
        provider.clone(),
        request("initial", Some(first.clone())),
        "initial",
        None,
    )
    .await;
    let mut req = request("unused", None);
    req.conversation_state = include_checkpoint.then_some(state);
    req.action = Some(pb::ConversationAction {
        action: Some(pb::conversation_action::Action::ResumeAction(
            pb::ResumeAction {
                request_context: Some(pb::RequestContext {
                    debug_mode_config: Some(second.clone()),
                    ..Default::default()
                }),
            },
        )),
        ..Default::default()
    });
    let state = exchange(store, provider.clone(), req, "resume", None).await;
    assert_eq!(state.mode, Some(pb::AgentMode::Debug as i32));
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    same_content_prefix(&requests[0], &requests[1]);
    let appended = requests[1].history[requests[0].history.len()..]
        .iter()
        .map(text)
        .collect::<Vec<_>>()
        .join("\n");
    contains_config(&appended, &second);
    assert!(!appended.contains(&first.server_endpoint));
}

#[tokio::test]
async fn new_debug_turn_appends_new_config_and_keeps_old_history() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let first = debug("turn-one");
    let second = debug("turn-two");
    exchange(
        store.clone(),
        provider.clone(),
        request("one", Some(first)),
        "one",
        None,
    )
    .await;
    exchange(
        store,
        provider.clone(),
        request("two", Some(second.clone())),
        "two",
        None,
    )
    .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    same_content_prefix(&requests[0], &requests[1]);
    contains_config(&text(requests[1].history.last().unwrap()), &second);
}

#[tokio::test]
async fn unchanged_debug_context_is_deduplicated_and_reversion_is_an_append() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    for (index, label) in ["a", "a", "b", "a"].into_iter().enumerate() {
        let id = format!("turn-{index}");
        exchange(
            store.clone(),
            provider.clone(),
            request(&id, Some(debug(label))),
            &id,
            None,
        )
        .await;
    }
    let requests = provider.requests();
    for (index, expected) in [1, 1, 2, 3].into_iter().enumerate() {
        let contexts = requests[index]
            .history
            .iter()
            .filter(|m| m.message_id.starts_with("request-context:"))
            .collect::<Vec<_>>();
        assert_eq!(contexts.len(), expected);
        if index > 0 {
            same_content_prefix(&requests[index - 1], &requests[index]);
        }
    }
}

#[tokio::test]
async fn absent_resume_context_preserves_snapshot_but_explicit_empty_replaces_it() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    exchange(
        store.clone(),
        provider.clone(),
        request("initial", Some(debug("initial"))),
        "initial",
        None,
    )
    .await;
    for (id, context) in [
        ("missing", None),
        ("empty", Some(pb::RequestContext::default())),
    ] {
        let mut req = request("unused", None);
        req.action = Some(pb::ConversationAction {
            action: Some(pb::conversation_action::Action::ResumeAction(
                pb::ResumeAction {
                    request_context: context,
                },
            )),
            ..Default::default()
        });
        exchange(store.clone(), provider.clone(), req, id, None).await;
    }
    let requests = provider.requests();
    let contexts = |request: &ModelRequest| {
        request
            .history
            .iter()
            .filter(|m| m.message_id.starts_with("request-context:"))
            .map(text)
            .collect::<Vec<_>>()
    };
    assert_eq!(contexts(&requests[0]), contexts(&requests[1]));
    contains_config(contexts(&requests[1]).last().unwrap(), &debug("initial"));
    let cleared = contexts(&requests[2]);
    assert_eq!(cleared.len(), 2);
    assert!(cleared
        .last()
        .unwrap()
        .contains("No debug logging configuration was supplied"));
    assert!(!cleared
        .last()
        .unwrap()
        .contains(&debug("initial").server_endpoint));
    same_content_prefix(&requests[0], &requests[1]);
    same_content_prefix(&requests[1], &requests[2]);
}

#[tokio::test]
async fn leaving_debug_without_a_snapshot_retires_only_the_logging_session() {
    check_debug_exit(false).await;
}

#[tokio::test]
async fn leaving_debug_with_a_repeated_snapshot_retires_the_logging_session() {
    check_debug_exit(true).await;
}

async fn check_debug_exit(repeat_snapshot: bool) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut state = None;
    for (id, mode) in [
        ("start", pb::AgentMode::Debug),
        ("same", pb::AgentMode::Debug),
        ("exit", pb::AgentMode::Agent),
        ("return", pb::AgentMode::Debug),
    ] {
        let mut req = request(id, Some(debug("retired")));
        req.conversation_state = state.take();
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.user_message.as_mut().unwrap().mode = mode as i32;
        if id == "start" || (repeat_snapshot && id == "exit") {
            action
                .request_context
                .as_mut()
                .unwrap()
                .hooks_additional_context = Some("persistent workspace".into());
        } else {
            action.request_context = None;
        }
        state = Some(exchange(store.clone(), provider.clone(), req, id, None).await);
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    for (i, expected) in [1, 1, 2, 3].into_iter().enumerate() {
        let contexts = requests[i]
            .history
            .iter()
            .filter(|m| m.message_id.starts_with("request-context:"))
            .collect::<Vec<_>>();
        assert_eq!(contexts.len(), expected, "step {i}");
        let latest = text(contexts.last().unwrap());
        assert!(latest.contains("persistent workspace"));
        assert_eq!(latest.contains("debug-session-retired"), i < 2);
        assert_eq!(latest.contains("<debug_mode_config>"), i != 2);
        assert_eq!(
            latest.contains("Earlier Debug-mode logging coordinates are cleared"),
            i == 3
        );
        if i > 0 {
            assert!(requests[i].history.starts_with(&requests[i - 1].history));
        }
    }
}

#[tokio::test]
async fn mode_changes_after_database_reopen_do_not_reuse_old_debug_coordinates() {
    let (dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    exchange(
        store,
        provider.clone(),
        request("initial", Some(debug("old"))),
        "initial",
        None,
    )
    .await;
    for (id, mode, config) in [
        ("agent", pb::AgentMode::Agent, None),
        ("debug-empty", pb::AgentMode::Debug, None),
        ("debug-new", pb::AgentMode::Debug, Some(debug("new"))),
    ] {
        // No client checkpoint: recover durable history while explicitly changing mode.
        let store = Store::connect(&format!(
            "sqlite://{}",
            dir.path().join("test.db").display()
        ))
        .await
        .unwrap();
        let mut req = request(id, config);
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.user_message.as_mut().unwrap().mode = mode as i32;
        let state = exchange(store, provider.clone(), req, id, None).await;
        assert_eq!(state.mode, Some(mode as i32));
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 4);
    for pair in requests.windows(2) {
        // A deliberate mode change may change the prompt/tool set, not history.
        assert!(pair[1].history.starts_with(&pair[0].history));
        let appended = pair[1].history[pair[0].history.len()..]
            .iter()
            .map(text)
            .collect::<Vec<_>>()
            .join("\n");
        for old in [
            debug("old").server_endpoint,
            debug("old").log_path,
            debug("old").session_id,
        ] {
            assert!(!appended.contains(&old));
        }
    }
    let context = |index: usize| {
        text(
            requests[index]
                .history
                .iter()
                .rev()
                .find(|m| m.message_id.starts_with("request-context:"))
                .unwrap(),
        )
    };
    assert!(!context(1).contains("<debug_mode_config>"));
    assert!(context(2).contains("Earlier Debug-mode logging coordinates are cleared"));
    contains_config(&context(3), &debug("new"));
    assert_eq!(requests[2].prompt, requests[3].prompt);
}
