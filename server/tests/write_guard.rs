//! Client-owned file versions: model reads record a view, hidden edit reads do not.
use cursor_server::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::{
            codec,
            runtime::{CursorToolRuntime, ExecContext},
            ToolBatchState, ToolDispatcher,
        },
    },
    model::ToolCall,
};
use prost::Message;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};

// Independent Cursor 3.31.15 wire contract, including on the pre-fix baseline.
#[derive(Clone, PartialEq, Message)]
struct FileViewContract {
    #[prost(bool, optional, tag = "58")]
    record_agent_view: Option<bool>,
    #[prost(bool, optional, tag = "59")]
    refuse_unread_changes: Option<bool>,
}

fn flags(exec: &pb::ExecServerMessage) -> FileViewContract {
    FileViewContract::decode(exec.encode_to_vec().as_slice()).unwrap()
}

fn invocation(name: &str, arguments: Value) -> ToolCall {
    ToolCall {
        index: 0,
        call_id: format!("{name}-call"),
        model_call_id: "model".into(),
        name: name.into(),
        arguments_text: arguments.to_string(),
        arguments,
        argument_error: None,
    }
}

fn exec(message: pb::AgentServerMessage) -> pb::ExecServerMessage {
    let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = message.message else {
        panic!("expected Exec request")
    };
    exec
}

#[test]
fn model_reads_delegate_view_tracking_including_partial_reads() {
    for args in [
        json!({"path":"file:///remote/shared.md"}),
        json!({"file_path":"C:\\remote\\shared.md", "offset":2, "limit":1}),
    ] {
        let call = invocation("Read", args);
        let wire = exec(codec::request(1, &call, &ExecContext::default()).unwrap());
        assert_eq!(flags(&wire).record_agent_view, Some(true));
        assert_eq!(flags(&wire).refuse_unread_changes, None);
    }
}

async fn edit(name: &str, args: Value, before: &str) -> (CursorToolRuntime, pb::ExecServerMessage) {
    let runtime = CursorToolRuntime::default();
    let call = invocation(name, args);
    let started = ToolDispatcher::new(runtime.clone())
        .start_batch(
            &[call],
            ToolBatchState {
                goal_state: None,
                completed: &HashSet::new(),
                started: &HashSet::new(),
                response_text: "",
                response_thinking: "",
            },
            &[],
            &BTreeMap::new(),
            &ExecContext::default(),
        )
        .await
        .unwrap();
    let read = started
        .into_iter()
        .flat_map(|start| start.messages)
        .find_map(|m| match m.message {
            Some(pb::agent_server_message::Message::ExecServerMessage(e)) => Some(e),
            _ => None,
        })
        .expect("hidden read");
    assert_eq!(
        flags(&read).record_agent_view,
        None,
        "a hidden read must not acknowledge external changes for the model"
    );
    assert_eq!(flags(&read).refuse_unread_changes, None);
    let Some(pb::exec_server_message::Message::ReadArgs(read_args)) = &read.message else {
        panic!("read args")
    };
    let result = pb::ExecClientMessage {
        id: read.id,
        message: Some(pb::exec_client_message::Message::ReadResult(
            pb::ReadResult {
                result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                    output: Some(pb::read_success::Output::Content(before.into())),
                    file_size: before.len() as i64,
                    ..Default::default()
                })),
            },
        )),
        ..Default::default()
    };
    let codec::ClientExecEvent::Message(message) =
        codec::client_event(&result, &runtime).await.unwrap()
    else {
        panic!("write request")
    };
    let write = exec(*message);
    let Some(pb::exec_server_message::Message::WriteArgs(write_args)) = &write.message else {
        panic!("write args")
    };
    assert_eq!(
        read_args.tool_call_id, write_args.tool_call_id,
        "native per-edit race detection needs the same tool call ID"
    );
    assert_eq!(read_args.path, write_args.path);
    assert_eq!(flags(&write).record_agent_view, None);
    (runtime, write)
}

#[tokio::test]
async fn whole_file_write_refuses_changes_unseen_by_the_model() {
    let (_, write) = edit(
        "Write",
        json!({"path":"/remote/shared.md", "contents":"replacement"}),
        "external change",
    )
    .await;
    assert_eq!(flags(&write).refuse_unread_changes, Some(true));
}

#[tokio::test]
async fn targeted_edits_keep_native_per_edit_race_detection_without_whole_file_guard() {
    for (name, args, before) in [
        (
            "StrReplace",
            json!({"path":"/remote/shared.md", "old_string":"old", "new_string":"new"}),
            "unrelated change\nold",
        ),
        (
            "EditNotebook",
            json!({"target_notebook":"/remote/shared.ipynb", "cell_idx":0, "old_string":"old", "new_string":"new"}),
            r#"{"cells":[{"cell_type":"code","source":["old"]}]}"#,
        ),
    ] {
        let (_, write) = edit(name, args, before).await;
        assert_eq!(flags(&write).refuse_unread_changes, None);
    }
}

#[tokio::test]
async fn client_write_refusal_preserves_reason_in_model_result_and_native_card() {
    let (runtime, write) = edit(
        "Write",
        json!({"path":"/remote/shared.md", "contents":"replacement"}),
        "external change",
    )
    .await;
    let reason = "File changed since the model last read it. Read it again before overwriting.";
    let response = pb::ExecClientMessage {
        id: write.id,
        message: Some(pb::exec_client_message::Message::WriteResult(
            pb::WriteResult {
                result: Some(pb::write_result::Result::Error(pb::WriteError {
                    path: "/remote/shared.md".into(),
                    error: reason.into(),
                })),
            },
        )),
        ..Default::default()
    };
    let codec::ClientExecEvent::Completed(completion) =
        codec::client_event(&response, &runtime).await.unwrap()
    else {
        panic!("completed refusal")
    };
    assert!(completion.result().is_error);
    assert!(completion.result().content.contains(reason));
    let Some(pb::tool_call::Tool::EditToolCall(card)) = &completion.tool_call().tool else {
        panic!("native edit card")
    };
    let Some(pb::edit_result::Result::Error(error)) =
        card.result.as_ref().and_then(|r| r.result.as_ref())
    else {
        panic!("native edit error")
    };
    assert_eq!(error.error, reason);
    assert!(matches!(
        codec::client_event(&response, &runtime).await.unwrap(),
        codec::ClientExecEvent::Pending
    ));
}

#[test]
fn unrelated_tools_do_not_modify_file_view_tracking() {
    for (name, args) in [
        ("Shell", json!({"command":"printf probe"})),
        ("Delete", json!({"path":"/remote/shared.md"})),
        ("Grep", json!({"pattern":"probe"})),
    ] {
        let wire =
            exec(codec::request(1, &invocation(name, args), &ExecContext::default()).unwrap());
        assert_eq!(flags(&wire), FileViewContract::default());
    }
}
