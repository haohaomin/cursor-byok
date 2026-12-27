//! #139: Plan mode edits the known document instead of creating a second plan.
#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;

use cursor_server::{
    cursor::{
        prompting::{Mode, PromptAssets, PromptCompiler},
        protocol::{connect, proto::agent::v1 as pb},
        TransportCommand, TransportRegistry,
    },
    model::{ModelSpec, ProjectedContent},
    provider::{FinishReason, ModelEvent},
    store::{BlobId, Store},
};
use fake_provider::FakeProvider;
use prost::Message;
use serde_json::json;
use std::{sync::Arc, time::Duration};

const PLAN_URI: &str = "file:///workspace/.cursor/plans/existing%20plan.md";

// Independent wire contract, so the missing field is testable on the baseline.
#[derive(Clone, PartialEq, Message)]
struct WriteContract {
    #[prost(bool, tag = "7")]
    plan_mode: bool,
}

#[test]
fn plan_offers_existing_document_edits_and_create_plan_only_creates() {
    let compiler = PromptCompiler::new(PromptAssets::embedded().unwrap());
    let prompt = compiler
        .prompt_spec(Mode::Plan, &ModelSpec::new("test-model"), &[], false)
        .unwrap();
    for name in ["Write", "StrReplace"] {
        assert!(
            prompt.tools.iter().any(|t| t.name == name),
            "Plan does not offer {name}"
        );
    }
    let create = prompt
        .tools
        .iter()
        .find(|t| t.name == "CreatePlan")
        .unwrap();
    assert!(!create
        .description
        .contains("call this tool with the complete revised plan"));
}

type Exchange = (
    Vec<pb::ExecServerMessage>,
    Vec<cursor_server::model::ModelRequest>,
    Vec<pb::ToolCall>,
    pb::ConversationStateStructure,
);

fn request(mode: pb::AgentMode, id: &str) -> pb::AgentRunRequest {
    pb::AgentRunRequest {
        conversation_id: Some("plan-edit-conversation".into()),
        requested_model: Some(pb::RequestedModel {
            model_id: "test-model".into(),
            ..Default::default()
        }),
        action: Some(pb::ConversationAction {
            action: Some(pb::conversation_action::Action::UserMessageAction(
                pb::UserMessageAction {
                    user_message: Some(pb::UserMessage {
                        text: "Revise the existing plan".into(),
                        message_id: id.into(),
                        mode: mode as i32,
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

async fn edit(
    mode: pb::AgentMode,
    path: &str,
) -> (
    Vec<pb::ExecServerMessage>,
    Vec<cursor_server::model::ModelRequest>,
) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let (execs, requests, _, _) = exchange(
        store,
        provider,
        request(mode, "user-edit"),
        "plan-edit-run",
        "StrReplace",
        json!({"path":path,"old_string":"before","new_string":"after"}),
    )
    .await;
    (execs, requests)
}

async fn exchange(
    store: Store,
    provider: FakeProvider,
    request: pb::AgentRunRequest,
    id: &str,
    tool: &str,
    arguments: serde_json::Value,
) -> Exchange {
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: format!("edit-model-{id}"),
        },
        ModelEvent::ToolCallStart {
            index: 0,
            call_id: format!("edit-existing-plan-{id}"),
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
            model_call_id: format!("done-{id}"),
        },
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
    let mut seqno = 1;
    let mut execs = Vec::new();
    let mut cards = Vec::new();
    let mut state = None;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, data) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let end: serde_json::Value = serde_json::from_slice(&data).unwrap();
            assert!(end.get("error").is_none(), "{end}");
            break;
        }
        let server = pb::AgentServerMessage::decode(data).unwrap();
        let reply = match server.message {
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                let reply = match kv.message.as_ref().unwrap() {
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
                Some(pb::agent_client_message::Message::KvClientMessage(
                    pb::KvClientMessage {
                        id: kv.id,
                        message: Some(reply),
                    },
                ))
            }
            Some(pb::agent_server_message::Message::ExecServerMessage(exec)) => {
                let result = match exec.message.as_ref().unwrap() {
                    pb::exec_server_message::Message::ReadArgs(args) => {
                        pb::exec_client_message::Message::ReadResult(pb::ReadResult {
                            result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                                path: args.path.clone(),
                                output: Some(pb::read_success::Output::Content(
                                    "# Existing plan\nbefore\n".into(),
                                )),
                                total_lines: 2,
                                ..Default::default()
                            })),
                        })
                    }
                    pb::exec_server_message::Message::WriteArgs(args) => {
                        pb::exec_client_message::Message::WriteResult(pb::WriteResult {
                            result: Some(pb::write_result::Result::Success(pb::WriteSuccess {
                                path: args.path.clone(),
                                ..Default::default()
                            })),
                        })
                    }
                    other => panic!("unexpected execution: {other:?}"),
                };
                let id = exec.id;
                execs.push(exec);
                Some(pb::agent_client_message::Message::ExecClientMessage(
                    pb::ExecClientMessage {
                        id,
                        message: Some(result),
                        ..Default::default()
                    },
                ))
            }
            Some(pb::agent_server_message::Message::InteractionQuery(query)) => {
                assert_eq!(
                    tool, "CreatePlan",
                    "editing an existing plan must not create another plan"
                );
                let Some(pb::interaction_query::Query::CreatePlanRequestQuery(create)) =
                    query.query
                else {
                    panic!("CreatePlan query")
                };
                assert_eq!(
                    create.args.unwrap().name,
                    arguments
                        .get("name")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or_default()
                );
                Some(pb::agent_client_message::Message::InteractionResponse(
                    pb::InteractionResponse {
                        id: query.id,
                        result: Some(pb::interaction_response::Result::CreatePlanRequestResponse(
                            pb::CreatePlanRequestResponse {
                                result: Some(pb::CreatePlanResult {
                                    plan_uri: PLAN_URI.into(),
                                    result: Some(pb::create_plan_result::Result::Success(
                                        pb::CreatePlanSuccess {},
                                    )),
                                }),
                            },
                        )),
                    },
                ))
            }
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(checkpoint)) => {
                state = Some(checkpoint);
                None
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::ToolCallCompleted(completed)) =
                    update.message
                {
                    cards.push(completed.tool_call.unwrap());
                }
                None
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
    registry.shutdown().await;
    (execs, provider.requests(), cards, state.unwrap())
}

#[tokio::test]
async fn existing_plan_write_keeps_its_path_and_sets_plan_mode_on_the_wire() {
    let path = "/workspace/.cursor/plans/existing.plan.md";
    let (execs, requests) = edit(pb::AgentMode::Plan, path).await;
    assert_eq!(execs.len(), 2);
    let Some(pb::exec_server_message::Message::WriteArgs(write)) = execs[1].message.as_ref() else {
        panic!("write")
    };
    assert_eq!(write.path, path);
    assert_eq!(write.file_text, "# Existing plan\nafter\n");
    assert!(
        WriteContract::decode(write.encode_to_vec().as_slice())
            .unwrap()
            .plan_mode,
        "WriteArgs lost Plan mode field 7"
    );
    assert!(requests[1]
        .history
        .iter()
        .any(|m| matches!(&m.content, ProjectedContent::ToolResult(r) if !r.is_error)));
}

#[tokio::test]
async fn plan_rejects_non_document_edits_before_any_client_execution() {
    let (execs, requests) = edit(pb::AgentMode::Plan, "/workspace/src/main.rs").await;
    assert!(
        execs.is_empty(),
        "Plan dispatched an edit outside its allowed document types"
    );
    assert!(requests[1]
        .history
        .iter()
        .any(|m| matches!(&m.content, ProjectedContent::ToolResult(r) if r.is_error)));
}

#[tokio::test]
async fn agent_mode_still_edits_source_without_plan_mode() {
    let (execs, _) = edit(pb::AgentMode::Agent, "/workspace/src/main.rs").await;
    let Some(pb::exec_server_message::Message::WriteArgs(write)) =
        execs.last().unwrap().message.as_ref()
    else {
        panic!("write")
    };
    assert!(
        !WriteContract::decode(write.encode_to_vec().as_slice())
            .unwrap()
            .plan_mode
    );
}

#[tokio::test]
async fn write_and_notebook_rejections_use_edit_cards_without_execution() {
    for (name, arguments) in [
        (
            "Write",
            json!({"path":"/workspace/src/main.rs", "contents":"changed"}),
        ),
        (
            "EditNotebook",
            json!({"target_notebook":"/workspace/analysis.ipynb", "cell_idx":0,"cell_language":"python","new_cell_source":"changed","is_new_cell":false}),
        ),
    ] {
        let (_directory, store) = fixtures::temp_store().await;
        let (execs, _, cards, _) = exchange(
            store,
            FakeProvider::default(),
            request(pb::AgentMode::Plan, "user"),
            "rejected",
            name,
            arguments,
        )
        .await;
        assert!(execs.is_empty());
        assert_eq!(cards.len(), 1);
        let Some(pb::tool_call::Tool::EditToolCall(card)) = &cards[0].tool else {
            panic!("expected Edit card")
        };
        assert!(matches!(
            card.result.as_ref().unwrap().result,
            Some(pb::edit_result::Result::Error(_))
        ));
    }
}

#[tokio::test]
async fn ask_rejects_document_edits_before_any_hidden_read() {
    for (name, arguments) in [
        (
            "Write",
            json!({"path":"/workspace/plan.md","contents":"text"}),
        ),
        (
            "StrReplace",
            json!({"path":"/workspace/plan.md","old_string":"before","new_string":"after"}),
        ),
        (
            "EditNotebook",
            json!({"target_notebook":"/workspace/test.ipynb","cell_idx":0,"cell_language":"python","new_cell_source":"x","is_new_cell":false}),
        ),
    ] {
        let (_directory, store) = fixtures::temp_store().await;
        let (execs, requests, cards, state) = exchange(
            store,
            FakeProvider::default(),
            request(pb::AgentMode::Ask, "user"),
            "ask-edit",
            name,
            arguments,
        )
        .await;
        assert!(execs.is_empty(), "{name} reached the client");
        assert!(state.file_states_v2.is_empty());
        assert!(requests[1].history.iter().any(|m| matches!(&m.content, ProjectedContent::ToolResult(r) if r.is_error && r.content.contains("Ask mode"))));
        let Some(pb::tool_call::Tool::EditToolCall(card)) = &cards[0].tool else {
            panic!("expected an edit card")
        };
        assert!(matches!(
            card.result.as_ref().unwrap().result,
            Some(pb::edit_result::Result::Error(_))
        ));
    }
}

#[tokio::test]
async fn ask_and_plan_reject_delete_with_a_native_card() {
    for mode in [pb::AgentMode::Ask, pb::AgentMode::Plan] {
        let (_directory, store) = fixtures::temp_store().await;
        let (execs, requests, cards, state) = exchange(
            store,
            FakeProvider::default(),
            request(mode, "user"),
            "blocked-delete",
            "Delete",
            json!({"path":"/workspace/plan.md"}),
        )
        .await;
        assert!(execs.is_empty());
        assert!(state.file_states_v2.is_empty());
        let Some(pb::tool_call::Tool::DeleteToolCall(card)) = &cards[0].tool else {
            panic!("expected a Delete card")
        };
        let Some(pb::delete_result::Result::PermissionDenied(denial)) =
            &card.result.as_ref().unwrap().result
        else {
            panic!("expected a mode restriction")
        };
        assert_eq!(denial.path, "/workspace/plan.md");
        assert!(requests[1].history.iter().any(|m| matches!(&m.content, ProjectedContent::ToolResult(r) if r.is_error && r.content == denial.client_visible_error)));
    }
}

#[tokio::test]
async fn plan_write_preserves_a_remote_windows_file_uri() {
    let (_directory, store) = fixtures::temp_store().await;
    let path = "file:///C:/Users/test/.cursor/plans/existing%20plan.md";
    let (execs, _, _, _) = exchange(
        store,
        FakeProvider::default(),
        request(pb::AgentMode::Plan, "user"),
        "write",
        "Write",
        json!({"path":path,"contents":"# Revised plan\n"}),
    )
    .await;
    let Some(pb::exec_server_message::Message::WriteArgs(write)) =
        execs.last().unwrap().message.as_ref()
    else {
        panic!("write")
    };
    assert_eq!(write.path, path);
    assert_eq!(write.file_text, "# Revised plan\n");
    assert!(write.plan_mode);
}

#[tokio::test]
async fn resume_preserves_plan_policy_with_or_without_the_client_checkpoint() {
    use fixtures::ClientCheckpoint::*;
    let plan = pb::AgentMode::Plan as i32;
    let ask = pb::AgentMode::Ask as i32;
    for source in [Supplied, Omitted, Empty, Mode(0), Mode(plan), Mode(ask)] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let (_, _, _, state) = exchange(
            store.clone(),
            provider.clone(),
            request(pb::AgentMode::Plan, "initial-user"),
            "initial",
            "StrReplace",
            json!({"path":"/workspace/plan.md","old_string":"before","new_string":"after"}),
        )
        .await;
        assert_eq!(state.mode, Some(pb::AgentMode::Plan as i32));
        let mut resumed = request(pb::AgentMode::Unspecified, "unused");
        resumed.conversation_state = source.send(state);
        resumed.action = Some(pb::ConversationAction {
            action: Some(pb::conversation_action::Action::ResumeAction(
                pb::ResumeAction::default(),
            )),
            ..Default::default()
        });
        let (execs, requests, _, state) = exchange(
            store,
            provider,
            resumed,
            "resumed",
            "StrReplace",
            json!({"path":"/workspace/main.rs","old_string":"before","new_string":"after"}),
        )
        .await;
        assert!(
            execs.is_empty(),
            "Plan restriction disappeared: checkpoint={source:?}"
        );
        assert_eq!(state.turns.len(), 1, "{source:?}");
        if source == Mode(ask) {
            assert_eq!(state.mode, Some(ask));
            assert_ne!(requests[1].prompt, requests[2].prompt);
        } else {
            assert_eq!(state.mode, Some(plan));
            assert_eq!(requests[1].prompt, requests[2].prompt);
        }
        if source == Supplied {
            let content = |request: &cursor_server::model::ModelRequest| {
                request
                    .history
                    .iter()
                    .map(|m| (m.role.clone(), m.content.clone()))
                    .collect::<Vec<_>>()
            };
            assert!(content(&requests[2]).starts_with(&content(&requests[1])));
        } else {
            assert!(requests[2].history.starts_with(&requests[1].history));
        }
        assert!(requests[3].history.starts_with(&requests[2].history));
    }
}

#[tokio::test]
async fn explicit_ask_overrides_an_unsupported_checkpoint_mode_before_dispatch() {
    let (_directory, store) = fixtures::temp_store().await;
    let mut input = request(pb::AgentMode::Ask, "ask");
    input.conversation_state = Some(pb::ConversationStateStructure {
        mode: Some(pb::AgentMode::Custom as i32),
        ..Default::default()
    });
    let (execs, _, _, state) = exchange(
        store,
        FakeProvider::default(),
        input,
        "explicit-ask",
        "StrReplace",
        json!({"path":"/workspace/main.rs","old_string":"before","new_string":"after"}),
    )
    .await;
    assert!(execs.is_empty());
    assert_eq!(state.mode, Some(pb::AgentMode::Ask as i32));
}

#[tokio::test]
async fn metadata_only_retry_uses_its_own_mode_and_explicit_branch() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let run = |req, id| {
        exchange(
            store.clone(),
            provider.clone(),
            req,
            id,
            "StrReplace",
            json!({"path":"/workspace/main.rs","old_string":"before","new_string":"after"}),
        )
    };
    let mut ask = request(pb::AgentMode::Ask, "ask");
    ask.conversation_state = Some(pb::ConversationStateStructure {
        active_branch_name: Some("selected".into()),
        mode: Some(0),
        ..Default::default()
    });
    let (execs, _, _, state) = run(ask.clone(), "first").await;
    assert!(execs.is_empty());
    assert_eq!(state.active_branch_name.as_deref(), Some("selected"));
    let mut retry = request(pb::AgentMode::Unspecified, "ask");
    retry.conversation_state = ask.conversation_state;
    let (execs, requests, _, state) = run(retry, "retry").await;
    assert!(execs.is_empty());
    assert_eq!(state.mode, Some(pb::AgentMode::Ask as i32));
    assert_eq!(requests[0].history, requests[2].history);
}

#[tokio::test]
async fn resume_recovers_a_missing_mode_from_the_selected_turn() {
    recover_mode(pb::AgentMode::Plan, None, true, false).await;
}

#[tokio::test]
async fn followup_recovers_an_unspecified_mode_from_the_selected_turn() {
    recover_mode(
        pb::AgentMode::Ask,
        Some(pb::AgentMode::Unspecified as i32),
        false,
        false,
    )
    .await;
}

#[tokio::test]
async fn child_recovers_a_missing_mode_from_the_selected_turn() {
    recover_mode(pb::AgentMode::Ask, None, false, true).await;
}

async fn recover_mode(original: pb::AgentMode, wire_mode: Option<i32>, resume: bool, child: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let run = |mut req: pb::AgentRunRequest, id| {
        if child {
            req.subagent_type_name = Some("docs-writer".into());
        }
        exchange(
            store.clone(),
            provider.clone(),
            req,
            id,
            "StrReplace",
            json!({"path":"/workspace/main.rs","old_string":"before","new_string":"after"}),
        )
    };
    let (execs, _, _, mut selected) = run(request(original, "first"), "first").await;
    assert!(execs.is_empty());
    // The local head now permits edits. The selected older branch does not.
    let mut switch = request(pb::AgentMode::Agent, "switch");
    switch.conversation_state = Some(selected.clone());
    let (execs, _, _, _) = run(switch, "switch").await;
    assert_eq!(execs.len(), 2);
    selected.mode = wire_mode;
    let mut next = request(pb::AgentMode::Unspecified, "next");
    next.conversation_state = Some(selected);
    if resume {
        next.action.as_mut().unwrap().action = Some(pb::conversation_action::Action::ResumeAction(
            Default::default(),
        ));
    }
    let (execs, requests, _, after) = run(next, "next").await;
    assert!(execs.is_empty(), "restricted branch dispatched a file edit");
    assert_eq!(after.mode, Some(original as i32));
    assert_eq!(after.turns.len(), if resume { 1 } else { 2 });
    assert_eq!(requests[0].prompt, requests[4].prompt);
    assert!(requests[4].history.starts_with(&requests[1].history));
    assert!(requests[5].history.starts_with(&requests[4].history));
}

#[tokio::test]
async fn retry_of_the_first_input_keeps_its_mode_without_a_preceding_turn() {
    for original in [pb::AgentMode::Ask, pb::AgentMode::Plan] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let run = |req, id| {
            exchange(
                store.clone(),
                provider.clone(),
                req,
                id,
                "Write",
                json!({"path":"/workspace/main.rs","contents":"implementation"}),
            )
        };
        let (execs, _, _, _) = run(request(original, "same"), "first").await;
        assert!(execs.is_empty());
        let (execs, _, _, agent) = run(request(pb::AgentMode::Agent, "other"), "switch").await;
        assert!(!execs.is_empty());
        let mut retry = request(pb::AgentMode::Unspecified, "same");
        if original == pb::AgentMode::Plan {
            retry.conversation_state = Some(agent);
        }
        let (execs, requests, _, state) = run(retry, "retry").await;
        assert!(execs.is_empty());
        assert_eq!(state.mode, Some(original as i32));
        assert_eq!(state.turns.len(), 1);
        assert_eq!(requests[0].prompt, requests[4].prompt);
        assert_eq!(requests[0].history, requests[4].history);
    }
}

#[tokio::test]
async fn retried_input_inherits_plan_from_its_own_branch() {
    retry_branch(false, pb::AgentMode::Unspecified, false).await;
}

#[tokio::test]
async fn retried_input_keeps_the_recovered_mode_of_an_imported_branch() {
    retry_branch(false, pb::AgentMode::Unspecified, true).await;
}

#[tokio::test]
async fn retried_input_ignores_a_later_local_switch_to_agent() {
    retry_branch(true, pb::AgentMode::Unspecified, false).await;
}

#[tokio::test]
async fn explicit_agent_on_a_retried_input_overrides_inherited_plan() {
    retry_branch(false, pb::AgentMode::Agent, false).await;
}

async fn retry_branch(omit_state: bool, retry_mode: pb::AgentMode, import: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let run = |req, id| {
        exchange(
            store.clone(),
            provider.clone(),
            req,
            id,
            "StrReplace",
            json!({"path":"/workspace/main.rs","old_string":"before","new_string":"after"}),
        )
    };
    let mut seed = request(pb::AgentMode::Plan, "seed");
    if import {
        seed.conversation_id = Some("other-conversation".into());
    }
    let (_, _, _, mut plan) = run(seed, "seed").await;
    if import {
        plan.mode = None;
    }
    let mut original = request(pb::AgentMode::Unspecified, "same-input");
    original.conversation_state = Some(plan);
    let (execs, _, _, before) = run(original, "before").await;
    assert!(execs.is_empty());
    assert_eq!(before.mode, Some(pb::AgentMode::Plan as i32));
    let (execs, _, _, agent) = run(request(pb::AgentMode::Agent, "different"), "switch").await;
    assert_eq!(execs.len(), 2);
    assert_eq!(agent.mode, Some(pb::AgentMode::Agent as i32));
    let mut retry = request(retry_mode, "same-input");
    retry.conversation_state = (!omit_state).then_some(agent);
    let (execs, requests, _, after) = run(retry, "retry").await;
    let explicit = retry_mode == pb::AgentMode::Agent;
    assert_eq!(execs.len(), if explicit { 2 } else { 0 });
    assert_eq!(
        after.mode,
        if explicit {
            Some(retry_mode as i32)
        } else {
            before.mode
        }
    );
    assert_eq!(after.turns.len(), before.turns.len());
    if !explicit {
        assert_eq!(requests[2].prompt, requests[6].prompt);
        assert_eq!(requests[2].history, requests[6].history);
    }
}

#[tokio::test]
async fn created_plan_is_revised_at_its_returned_uri_on_the_next_turn() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let (execs, requests, _, state) = exchange(
        store.clone(),
        provider.clone(),
        request(pb::AgentMode::Plan, "create-user"),
        "create",
        "CreatePlan",
        json!({"plan":"# Existing plan\nbefore\n", "overview":"Plan", "todos":[]}),
    )
    .await;
    assert!(execs.is_empty());
    assert!(requests[1].history.iter().any(|m| matches!(&m.content, ProjectedContent::ToolResult(r) if r.content.contains(PLAN_URI) && r.content.contains("each call creates a new file"))));
    let mut next = request(pb::AgentMode::Plan, "revise-user");
    next.conversation_state = Some(state);
    let (execs, requests, _, _) = exchange(
        store,
        provider,
        next,
        "revise",
        "StrReplace",
        json!({"path":PLAN_URI,"old_string":"before","new_string":"after"}),
    )
    .await;
    assert_eq!(execs.len(), 2);
    let Some(pb::exec_server_message::Message::WriteArgs(write)) = execs[1].message.as_ref() else {
        panic!("write")
    };
    assert_eq!(write.path, PLAN_URI);
    assert!(write.plan_mode);
    assert_eq!(write.file_text, "# Existing plan\nafter\n");
    assert_eq!(requests[1].prompt, requests[2].prompt);
    let content = |request: &cursor_server::model::ModelRequest| {
        request
            .history
            .iter()
            .map(|m| (m.role.clone(), m.content.clone()))
            .collect::<Vec<_>>()
    };
    assert!(content(&requests[2]).starts_with(&content(&requests[1])));
    assert!(requests[3].history.starts_with(&requests[2].history));
}

#[tokio::test]
async fn explicit_agent_mode_or_plan_approval_allows_implementation_edits() {
    for (approve, missing) in [(false, false), (true, false), (false, true), (true, true)] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let (_, _, _, mut state) = exchange(
            store.clone(),
            provider.clone(),
            request(pb::AgentMode::Plan, "plan-user"),
            "plan",
            "Write",
            json!({"path":"/workspace/plan.md","contents":"# Plan"}),
        )
        .await;
        let mut next = request(pb::AgentMode::Agent, "agent-user");
        if missing {
            // The old turn is intact, but neither it nor the state declares a mode.
            let user = pb::UserMessage {
                message_id: "plan-user".into(),
                text: "Revise the existing plan".into(),
                ..Default::default()
            };
            let id = store.put_blob(&user.encode_to_vec(), &[]).await.unwrap();
            let turn = pb::ConversationTurnStructure {
                turn: Some(
                    pb::conversation_turn_structure::Turn::AgentConversationTurn(
                        pb::AgentConversationTurnStructure {
                            user_message: id.as_bytes().to_vec(),
                            ..Default::default()
                        },
                    ),
                ),
            };
            let id = store.put_blob(&turn.encode_to_vec(), &[]).await.unwrap();
            state.mode = None;
            state.turns = vec![id.as_bytes().to_vec()];
            next.conversation_state = Some(state);
        }
        if approve {
            next.action = Some(pb::ConversationAction {
                action: Some(pb::conversation_action::Action::ExecutePlanAction(
                    pb::ExecutePlanAction {
                        plan_file_content: Some("# Approved plan".into()),
                        plan_file_uri: Some(PLAN_URI.into()),
                        execution_mode: pb::AgentMode::Agent as i32,
                        ..Default::default()
                    },
                )),
                ..Default::default()
            });
        }
        let (execs, _, _, state) = exchange(
            store,
            provider,
            next,
            "implement",
            "Write",
            json!({"path":"/workspace/main.rs","contents":"implementation"}),
        )
        .await;
        let Some(pb::exec_server_message::Message::WriteArgs(write)) =
            execs.last().unwrap().message.as_ref()
        else {
            panic!("write")
        };
        assert!(!write.plan_mode);
        assert_eq!(state.mode, Some(pb::AgentMode::Agent as i32));
    }
}

#[tokio::test]
async fn approved_plan_content_and_execution_mode_survive_database_reopen() {
    // Cursor 3.34.8 acceptPlan supplies the full file (including YAML), a URI,
    // execution mode and kickoff identity. Its services are not exercised here.
    const APPROVED_PLAN: &str = "---\nname: Approved build\ntodos:\n  - id: implement\n    status: pending\n---\n# Approved build\nUse the current plan body.\n";
    for mode in [pb::AgentMode::Agent, pb::AgentMode::Multitask] {
        for include_state in [true, false] {
            let (directory, store) = fixtures::temp_store().await;
            let provider = FakeProvider::default();
            let (_, before, _, _) = exchange(
                store.clone(),
                provider.clone(),
                request(pb::AgentMode::Plan, "plan-user"),
                "planning",
                "Write",
                json!({"path":"/workspace/plan.md","contents":"# Draft"}),
            )
            .await;
            let mut approved = request(pb::AgentMode::Unspecified, "unused");
            approved.action = Some(pb::ConversationAction {
                action: Some(pb::conversation_action::Action::ExecutePlanAction(
                    pb::ExecutePlanAction {
                        plan_file_content: Some(APPROVED_PLAN.into()),
                        plan_file_uri: Some(PLAN_URI.into()),
                        execution_mode: mode as i32,
                        kickoff_message_id: Some("build-kickoff".into()),
                        request_context: Some(pb::RequestContext {
                            non_file_rules: vec![pb::CursorRule {
                                content: "BUILD_CONTEXT_MARKER".into(),
                                ..Default::default()
                            }],
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                )),
                ..Default::default()
            });
            let (execs, approved_requests, _, state) = exchange(
                store.clone(),
                provider.clone(),
                approved,
                "approved",
                "Write",
                json!({"path":"/workspace/main.rs","contents":"implementation"}),
            )
            .await;
            assert_eq!(state.mode, Some(mode as i32));
            assert!(execs.iter().any(|exec| matches!(
                &exec.message,
                Some(pb::exec_server_message::Message::WriteArgs(write)) if !write.plan_mode
            )));
            assert!(approved_requests[2].history.starts_with(&before[1].history));
            assert!(approved_requests[2].history.iter().any(|message| {
                matches!(&message.content, ProjectedContent::Parts(parts) if parts.iter().any(|part| {
                    matches!(part, cursor_server::model::ContentPart::Text { text } if text.contains(APPROVED_PLAN))
                }))
            }));
            let history = serde_json::to_string(&approved_requests[2].history).unwrap();
            for marker in [
                "<approved_plan>",
                PLAN_URI,
                "status: pending",
                "Use the current plan body.",
                "BUILD_CONTEXT_MARKER",
            ] {
                assert_eq!(history.matches(marker).count(), 1, "{marker}: {history}");
            }

            drop(store);
            let reopened = Store::connect(&format!(
                "sqlite://{}",
                directory.path().join("test.db").display()
            ))
            .await
            .unwrap();
            let mut resumed = request(pb::AgentMode::Unspecified, "unused");
            resumed.conversation_state = include_state.then_some(state);
            resumed.action = Some(pb::ConversationAction {
                action: Some(pb::conversation_action::Action::ResumeAction(
                    pb::ResumeAction::default(),
                )),
                ..Default::default()
            });
            let (execs, requests, _, state) = exchange(
                reopened,
                provider,
                resumed,
                "resumed-build",
                "Write",
                json!({"path":"/workspace/next.rs","contents":"continued implementation"}),
            )
            .await;
            assert_eq!(state.mode, Some(mode as i32));
            assert!(execs.iter().any(|exec| matches!(
                &exec.message,
                Some(pb::exec_server_message::Message::WriteArgs(write)) if !write.plan_mode
            )));
            assert_eq!(requests[3].prompt, requests[4].prompt);
            // Client checkpoint hydration may change message IDs; compare the
            // complete provider-visible roles/content, not just marker presence.
            let content = |request: &cursor_server::model::ModelRequest| {
                request
                    .history
                    .iter()
                    .map(|m| (m.role.clone(), m.content.clone()))
                    .collect::<Vec<_>>()
            };
            assert!(content(&requests[4]).starts_with(&content(&requests[3])));
            assert!(requests[5].history.starts_with(&requests[4].history));
            let history = serde_json::to_string(&requests[4].history).unwrap();
            assert_eq!(history.matches("<approved_plan>").count(), 1);
            assert_eq!(history.matches("BUILD_CONTEXT_MARKER").count(), 1);
        }
    }
}

#[tokio::test]
async fn relative_canvas_edit_uses_the_request_client_directory() {
    let (_directory, store) = fixtures::temp_store().await;
    let mut req = request(pb::AgentMode::Plan, "remote-user");
    let Some(pb::conversation_action::Action::UserMessageAction(user)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        panic!("user")
    };
    user.request_context = Some(pb::RequestContext {
        env: Some(pb::RequestContextEnv {
            os_version: "Windows 11".into(),
            process_working_directory: Some(r"D:\remote\.cursor\projects\p\canvases".into()),
            ..Default::default()
        }),
        ..Default::default()
    });
    let (execs, _, _, _) = exchange(
        store,
        FakeProvider::default(),
        req,
        "remote",
        "Write",
        json!({"path":"board.canvas.tsx","contents":"canvas"}),
    )
    .await;
    let Some(pb::exec_server_message::Message::WriteArgs(write)) =
        execs.last().unwrap().message.as_ref()
    else {
        panic!("write")
    };
    assert_eq!(write.path, "board.canvas.tsx");
    assert!(write.plan_mode);
}

#[tokio::test]
async fn plan_rejects_case_variant_source_uris_with_a_client_cwd() {
    for (tool, path) in [
        ("Write", "FILE:///workspace/main.rs?x=.md"),
        ("StrReplace", "FiLe:///workspace/main.rs#fake.md"),
        ("Write", "file:/workspace/main.rs?x=.md"),
    ] {
        let (_directory, store) = fixtures::temp_store().await;
        let mut req = request(pb::AgentMode::Plan, "uri-user");
        let Some(pb::conversation_action::Action::UserMessageAction(user)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            panic!("user")
        };
        user.request_context = Some(pb::RequestContext {
            env: Some(pb::RequestContextEnv {
                os_version: "linux".into(),
                process_working_directory: Some("/workspace".into()),
                ..Default::default()
            }),
            ..Default::default()
        });
        let (execs, requests, cards, _) = exchange(
            store,
            FakeProvider::default(),
            req,
            "uri-edit",
            tool,
            json!({"path":path,"contents":"changed","old_string":"before","new_string":"after"}),
        )
        .await;
        assert!(execs.is_empty(), "Plan dispatched {path}");
        assert_eq!(cards.len(), 1);
        let Some(pb::tool_call::Tool::EditToolCall(card)) = &cards[0].tool else {
            panic!("Edit card")
        };
        assert!(matches!(
            card.result.as_ref().unwrap().result,
            Some(pb::edit_result::Result::Error(_))
        ));
        assert!(requests[1]
            .history
            .iter()
            .any(|m| matches!(&m.content, ProjectedContent::ToolResult(r) if r.is_error)));
    }
}
