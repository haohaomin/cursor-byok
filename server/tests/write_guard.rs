//! Client-owned file versions: model reads record a view, hidden edit reads do not.
use cursor_server::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::{
            codec,
            runtime::{CursorToolRuntime, ExecContext},
            DispatchedTool, ToolBatchState, ToolDispatcher,
        },
    },
    model::{ToolCall, ToolResult},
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
fn write_card_distinguishes_missing_text_from_an_explicit_empty_file() {
    for (args, expected) in [
        (json!({"path":"a"}), None),
        (json!({"path":"a","contents":null}), None),
        (json!({"path":"a","contents":""}), Some("")),
        (json!({"path":"a","content":"a\r\nb"}), Some("a\nb")),
    ] {
        let card = codec::render_tool_call(&invocation("Write", args), true).unwrap();
        let Some(pb::tool_call::Tool::EditToolCall(edit)) = card.tool else {
            panic!("expected edit card");
        };
        assert_eq!(edit.args.unwrap().stream_content.as_deref(), expected);
    }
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

async fn batch(runtime: &CursorToolRuntime, calls: &[ToolCall]) -> Vec<DispatchedTool> {
    ToolDispatcher::new(runtime.clone())
        .start_batch(
            calls,
            ToolBatchState {
                goal_state: None,
                todo_state: None,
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
        .unwrap()
}

async fn immediate_execs(calls: &[ToolCall]) -> Vec<pb::exec_server_message::Message> {
    batch(&CursorToolRuntime::default(), calls)
        .await
        .into_iter()
        .flat_map(|start| start.messages)
        .filter_map(|m| match m.message {
            Some(pb::agent_server_message::Message::ExecServerMessage(e)) => e.message,
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn mutation_queue_orders_deletes_only_against_the_same_file() {
    use pb::exec_server_message::Message;
    for delete_first in [false, true] {
        let write = invocation("Write", json!({"path":"a","contents":"first"}));
        let delete = invocation("Delete", json!({"filePath":"a"}));
        let other = invocation("Delete", json!({"file_path":"b"}));
        let mut calls = if delete_first {
            [delete, write, other]
        } else {
            [write, delete, other]
        };
        for (i, call) in calls.iter_mut().enumerate() {
            call.index = i;
            call.call_id = format!("call-{i}");
        }
        let requests = immediate_execs(&calls).await;
        assert_eq!(requests.len(), 2, "delete_first={delete_first}");
        match &requests[0] {
            Message::ReadArgs(args) if !delete_first => assert_eq!(args.path, "a"),
            Message::DeleteArgs(args) if delete_first => assert_eq!(args.path, "a"),
            _ => panic!("wrong first operation"),
        }
        assert!(matches!(&requests[1], Message::DeleteArgs(args) if args.path == "b"));
    }
}

#[tokio::test]
async fn mutation_queue_orders_windows_path_variants_without_rewriting_client_paths() {
    use pb::exec_server_message::Message;
    for (first, next, same) in [
        (r"C:\项目 目录\a.md", "c:/项目 目录/a.md", true),
        (r"d:\src\a", r"D:/src\a", true),
        (r"\\host\share\dir\a", r"\\host\share/dir/a", true),
        (r"D:\src\a", r"E:\src\a", false),
        (r"D:\src\a", r"D:\Src\a", false),
        (r"D:\src\a", r"D:\src\.\a", false),
        (r"D:\src\a", r"D:\src\\a", false),
        (r"/mnt/d/src\a", "/mnt/d/src/a", false),
        ("/mnt/d/src/a", "/mnt/D/src/a", false),
    ] {
        let write = invocation("Write", json!({"path":first,"contents":"new"}));
        let mut delete = invocation("Delete", json!({"path":next}));
        delete.index = 1;
        let requests = immediate_execs(&[write, delete]).await;
        assert_eq!(requests.len(), if same { 1 } else { 2 }, "{first} / {next}");
        assert!(matches!(&requests[0], Message::ReadArgs(args) if args.path == first));
        if !same {
            assert!(matches!(&requests[1], Message::DeleteArgs(args) if args.path == next));
        }
    }
}

#[tokio::test]
async fn mutation_queue_rejects_blank_paths_before_dispatch() {
    for name in ["Write", "Delete", "StrReplace", "EditNotebook"] {
        let blank = " \u{feff}\t";
        let call = invocation(
            name,
            json!({"path":blank,"target_notebook":blank,"contents":"x"}),
        );
        let started = batch(&CursorToolRuntime::default(), &[call]).await;
        assert_eq!(started.len(), 1);
        assert!(started[0].messages.is_empty(), "{name}");
        assert!(started[0].completion.is_some());
    }
}

async fn start(name: &str, args: Value) -> (CursorToolRuntime, pb::ExecServerMessage) {
    let runtime = CursorToolRuntime::default();
    let call = invocation(name, args);
    let started = batch(&runtime, &[call]).await;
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
    (runtime, read)
}

async fn edit(name: &str, args: Value, before: &str) -> (CursorToolRuntime, pb::ExecServerMessage) {
    let (runtime, read) = start(name, args).await;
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
async fn notebook_creation_requires_an_explicit_first_cell_and_a_missing_file() {
    use pb::read_result::Result as Read;
    let path = "/remote/笔记.ipynb";
    let args = json!({"target_notebook":path,"cell_idx":0,"is_new_cell":true,
        "cell_language":"python","old_string":"","new_string":"print('中文')\n"});
    let missing = Read::FileNotFound(pb::ReadFileNotFound { path: path.into() });
    for (change, result) in [
        (json!({"is_new_cell":false}), missing.clone()),
        (json!({"cell_idx":1}), missing.clone()),
        (json!({"old_string":"existing"}), missing.clone()),
        (json!({"cell_language":""}), missing.clone()),
        (json!({}), Read::PermissionDenied(Default::default())),
        (
            json!({}),
            Read::Success(pb::ReadSuccess {
                output: Some(pb::read_success::Output::Content(String::new())),
                ..Default::default()
            }),
        ),
        (json!({}), missing),
    ] {
        let create = change == json!({}) && matches!(result, Read::FileNotFound(_));
        let mut input = args.clone();
        input
            .as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        let (runtime, read) = start("EditNotebook", input).await;
        let response = pb::ExecClientMessage {
            id: read.id,
            message: Some(pb::exec_client_message::Message::ReadResult(
                pb::ReadResult {
                    result: Some(result),
                },
            )),
            ..Default::default()
        };
        let event = codec::client_event(&response, &runtime).await.unwrap();
        if !create {
            let codec::ClientExecEvent::Completed(failure) = event else {
                panic!("unexpected notebook write for {change}")
            };
            assert!(failure.result().is_error);
            continue;
        }
        let codec::ClientExecEvent::Message(request) = event else {
            panic!("missing write for a new notebook")
        };
        let write = exec(*request);
        let Some(pb::exec_server_message::Message::WriteArgs(payload)) = write.message else {
            panic!("expected write")
        };
        assert_eq!(payload.path, path);
        assert_eq!(payload.tool_call_id, read.exec_id);
        let book: Value = serde_json::from_str(&payload.file_text).unwrap();
        assert_eq!(book["nbformat"], 4);
        assert_eq!(book["nbformat_minor"], 5);
        assert_eq!(book["metadata"], json!({}));
        let first = &book["cells"][0];
        assert!(!first["id"].as_str().unwrap().is_empty());
        assert_eq!(first["source"], json!(["print('中文')\n"]));
        assert_eq!(first["outputs"], json!([]));
        assert_eq!(first.get("execution_count"), Some(&Value::Null));
        assert!(matches!(
            codec::client_event(&response, &runtime).await.unwrap(),
            codec::ClientExecEvent::Pending
        ));
    }
}

#[tokio::test]
async fn notebook_insertion_preserves_existing_cells_and_respects_the_file_format() {
    for minor in [4, 5] {
        let mut existing = json!({"cell_type":"markdown","metadata":{},"source":["keep"]});
        if minor == 5 {
            existing["id"] = json!("original");
        }
        let before =
            json!({"nbformat":4,"nbformat_minor":minor,"metadata":{"extra":1},"cells":[existing]});
        let (_, write) = edit("EditNotebook", json!({"target_notebook":"/remote/shared.ipynb",
            "cell_idx":1,"is_new_cell":true,"cell_language":"markdown","old_string":"","new_string":"# 标题"}),
            &before.to_string()).await;
        let Some(pb::exec_server_message::Message::WriteArgs(args)) = write.message else {
            panic!("expected write")
        };
        let after: Value = serde_json::from_str(&args.file_text).unwrap();
        assert_eq!(after["metadata"], before["metadata"]);
        assert_eq!(after["cells"][0], existing);
        let cell = &after["cells"][1];
        assert_eq!(cell["cell_type"], "markdown");
        assert!(cell.get("outputs").is_none());
        assert_eq!(cell.get("id").is_some(), minor == 5);
        assert_ne!(cell["id"], "original");
    }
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
async fn targeted_edits_reject_overlapping_matches_before_writing() {
    for (before, old) in [
        ("aaa", "aa"),
        ("ababa", "aba"),
        ("哈哈哈", "哈哈"),
        ("A\r\nA\r\nA", "A\nA"),
    ] {
        check_edit_refused(before, old, "X", false, "not unique").await;
    }
}

#[tokio::test]
async fn targeted_edits_reject_unchanged_text_before_writing() {
    check_edit_refused("abc", "b", "b", false, "must be different").await;
    check_edit_refused("A\r\nB", "A\nB", "A\r\nB", false, "must be different").await;
    check_edit_refused("aa aa", "aa", "aa", true, "must be different").await;
}

async fn check_edit_refused(before: &str, old: &str, new: &str, all: bool, reason: &str) {
    for (name, mut args, text) in [
        (
            "StrReplace",
            json!({"path":"a","replace_all":all}),
            before.to_owned(),
        ),
        (
            "EditNotebook",
            json!({"target_notebook":"a.ipynb","cell_idx":0,"is_new_cell":false}),
            json!({"cells":[{"source":[before]}]}).to_string(),
        ),
    ] {
        args["old_string"] = json!(old);
        args["new_string"] = json!(new);
        let (runtime, read) = start(name, args).await;
        let mut reply = text_reply(&text, false);
        reply.total_lines = 0;
        let event = codec::client_event(&read_reply(read.id, reply), &runtime)
            .await
            .unwrap();
        let codec::ClientExecEvent::Completed(failure) = event else {
            panic!("{name} attempted a write for {old:?} in {before:?}")
        };
        assert!(failure.result().is_error);
        assert!(
            failure.result().content.contains(reason),
            "{name}: {:?}",
            failure.result().content
        );
    }
}

#[tokio::test]
async fn targeted_edits_preserve_line_endings_outside_the_match() {
    for (before, old, new, expected) in [
        ("aaaaa", "aa", "X", "XXa"),
        ("old\r", "old", "new", "new\r"),
        ("\r\n\r\n尾", "\n", "x\n", "x\r\nx\r\n尾"),
        ("old\r\n尾", "old", "one\ntwo", "one\r\ntwo\r\n尾"),
        (
            "头\r\nold\r尾\nold\r\n",
            "old",
            "新",
            "头\r\n新\r尾\n新\r\n",
        ),
        ("a\rold\rb\r", "old\nb", "new\nc", "a\rnew\rc\r"),
        ("a\r\nold\r\nb\r\n", "old\nb", "new\nc", "a\r\nnew\r\nc\r\n"),
        (
            "a\r\nβ\rold\nβ\r\nold\r",
            "β\nold",
            "new",
            "a\r\nnew\nnew\r",
        ),
        ("a\nold\nb", "old\r\nb", "new\r\nc", "a\nnew\nc"),
    ] {
        let (_, write) = edit(
            "StrReplace",
            json!({"path":"/remote/shared.md", "old_string":old, "new_string":new, "replace_all":true}),
            before,
        ).await;
        let Some(pb::exec_server_message::Message::WriteArgs(args)) = write.message else {
            panic!("missing write")
        };
        assert_eq!(args.file_text, expected, "{before:?}");
    }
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
async fn notebook_success_reports_the_cell_without_replaying_other_cells() {
    let before = json!({"nbformat":4,"nbformat_minor":5,"metadata":{},"cells":[
        {"cell_type":"markdown","metadata":{},"id":"a","source":["UNRELATED"]},
        {"cell_type":"markdown","metadata":{},"id":"b","source":["original"]}
    ]});
    for (insert, action) in [(true, "Inserted"), (false, "Edited")] {
        for include_text in [true, false] {
            let args = json!({"target_notebook":"file.ipynb","cell_idx":1,
                "is_new_cell":insert,"cell_language":"markdown",
                "old_string":if insert { "" } else { "original" },"new_string":"修改"});
            let (runtime, write) = edit("EditNotebook", args, &before.to_string()).await;
            let Some(pb::exec_server_message::Message::WriteArgs(payload)) = write.message else {
                panic!("expected write")
            };
            let success = pb::WriteSuccess {
                path: "/remote/file.ipynb".into(),
                file_content_after_write: include_text
                    .then(|| payload.file_text.replace("修改", "客户端修改")),
                ..Default::default()
            };
            let response = pb::ExecClientMessage {
                id: write.id,
                message: Some(pb::exec_client_message::Message::WriteResult(
                    pb::WriteResult {
                        result: Some(pb::write_result::Result::Success(success)),
                    },
                )),
                ..Default::default()
            };
            let codec::ClientExecEvent::Completed(done) =
                codec::client_event(&response, &runtime).await.unwrap()
            else {
                panic!("expected completion")
            };
            assert!(!done.result().is_error);
            assert_eq!(
                done.result().content,
                format!("{action} cell 1 in /remote/file.ipynb")
            );
            let Some(pb::tool_call::Tool::EditToolCall(card)) = &done.tool_call().tool else {
                panic!("expected edit card")
            };
            let Some(pb::edit_result::Result::Success(result)) =
                card.result.as_ref().and_then(|r| r.result.as_ref())
            else {
                panic!("expected success")
            };
            let diff = result.diff_string.as_deref().unwrap();
            assert!(diff.contains("修改"));
            assert_eq!(diff.contains("客户端修改"), include_text);
        }
    }
}

#[tokio::test]
async fn write_errors_keep_the_client_reason_and_resolve_missing_paths() {
    let json = r#"{"error":"conflict","success":{"diff_string":"wrong"}}"#;
    for (path, reason, expected_path, expected) in [
        ("", " \u{feff}\n", "/remote/shared.md", "Write failed"),
        ("/resolved", "client detail", "/resolved", "client detail"),
        ("\u{feff}", json, "/remote/shared.md", json),
    ] {
        let (runtime, write) = edit(
            "StrReplace",
            json!({"path":"/remote/shared.md","old_string":"old","new_string":"new"}),
            "old",
        )
        .await;
        check_write_error(&runtime, write.id, path, reason, expected_path, expected).await;
    }
}

async fn check_write_error(
    runtime: &CursorToolRuntime,
    id: u32,
    path: &str,
    reason: &str,
    expected_path: &str,
    expected: &str,
) {
    let response = pb::ExecClientMessage {
        id,
        message: Some(pb::exec_client_message::Message::WriteResult(
            pb::WriteResult {
                result: Some(pb::write_result::Result::Error(pb::WriteError {
                    path: path.into(),
                    error: reason.into(),
                })),
            },
        )),
        ..Default::default()
    };
    let codec::ClientExecEvent::Completed(done) =
        codec::client_event(&response, runtime).await.unwrap()
    else {
        panic!("expected write failure")
    };
    assert!(done.result().is_error);
    assert_eq!(done.result().content, expected);
    let Some(pb::tool_call::Tool::EditToolCall(tool)) = &done.tool_call().tool else {
        panic!("missing edit card")
    };
    let Some(pb::edit_result::Result::Error(error)) = &tool.result.as_ref().unwrap().result else {
        panic!("missing edit error")
    };
    assert_eq!(error.path, expected_path);
    assert_eq!(error.error, expected);
    assert_eq!(error.model_visible_error.as_deref(), Some(expected));
    assert!(matches!(
        codec::client_event(&response, runtime).await.unwrap(),
        codec::ClientExecEvent::Pending
    ));
}

#[tokio::test]
async fn delete_denial_keeps_readonly_status_and_explains_a_blank_error() {
    let path = "/remote/shared.md";
    let (runtime, request) = start("Delete", json!({"path":path})).await;
    let response = pb::ExecClientMessage {
        id: request.id,
        message: Some(pb::exec_client_message::Message::DeleteResult(
            pb::DeleteResult {
                result: Some(pb::delete_result::Result::PermissionDenied(
                    pb::DeletePermissionDenied {
                        path: "  ".into(),
                        client_visible_error: "\u{feff}".into(),
                        is_readonly: true,
                    },
                )),
            },
        )),
        ..Default::default()
    };
    let codec::ClientExecEvent::Completed(done) =
        codec::client_event(&response, &runtime).await.unwrap()
    else {
        panic!("expected delete failure")
    };
    assert!(done.result().is_error);
    assert_eq!(done.result().content, "Delete permission denied");
    let Some(pb::tool_call::Tool::DeleteToolCall(tool)) = &done.tool_call().tool else {
        panic!("missing delete card")
    };
    let Some(pb::delete_result::Result::PermissionDenied(denied)) =
        &tool.result.as_ref().unwrap().result
    else {
        panic!("missing denial")
    };
    assert_eq!(denied.path, path);
    assert_eq!(denied.client_visible_error, done.result().content);
    assert!(denied.is_readonly);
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
    let path = "/remote/shared.md";
    check_write_error(&runtime, write.id, path, reason, path, reason).await;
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

fn read_reply(id: u32, reply: pb::ReadSuccess) -> pb::ExecClientMessage {
    read_message(id, pb::read_result::Result::Success(reply))
}

fn read_message(id: u32, result: pb::read_result::Result) -> pb::ExecClientMessage {
    pb::ExecClientMessage {
        id,
        message: Some(pb::exec_client_message::Message::ReadResult(
            pb::ReadResult {
                result: Some(result),
            },
        )),
        ..Default::default()
    }
}

fn text_reply(text: &str, applied: bool) -> pb::ReadSuccess {
    pb::ReadSuccess {
        path: "/remote/shared.md".into(),
        total_lines: 4,
        range_applied: applied,
        output: Some(pb::read_success::Output::Content(text.into())),
        ..Default::default()
    }
}

async fn read_error(path: &str, folder: &str, result: pb::read_result::Result) -> String {
    let runtime = CursorToolRuntime::default();
    let call = invocation("Read", json!({"path":path}));
    let context = ExecContext {
        terminals_folder: folder.into(),
        ..Default::default()
    };
    let id = runtime.reserve_exec(&call, &context).await.unwrap();
    let codec::ClientExecEvent::Completed(completion) =
        codec::client_event(&read_message(id, result), &runtime)
            .await
            .unwrap()
    else {
        panic!("Read should finish without another request")
    };
    assert!(completion.result().is_error);
    let Some(pb::tool_call::Tool::ReadToolCall(card)) = &completion.tool_call().tool else {
        panic!("missing Read card")
    };
    assert_eq!(card.args.as_ref().unwrap().path, path);
    let Some(pb::read_tool_result::Result::Error(error)) = &card.result.as_ref().unwrap().result
    else {
        panic!("missing Read error")
    };
    assert_eq!(error.error_message, completion.result().content);
    error.error_message.clone()
}

#[tokio::test]
async fn missing_numeric_terminal_read_suggests_the_full_filename_without_retrying() {
    for (folder, path, reported, suggest) in [
        ("/t/", "/t/610184", "", true),
        (
            r"C:\项目 目录\terminals",
            r"C:\项目 目录\terminals\007",
            "",
            true,
        ),
        ("/t", "/t/42", "/t/42", true),
        ("/t", "/t/42", "/else/42", false),
        ("/t", "/t/42.txt", "", false),
        ("/t", "/t/42a", "", false),
        ("/t", "/t/sub/42", "", false),
        ("/t", r"/t\42", "", false),
        ("/t", "/t-other/42", "", false),
        ("", "/42", "", false),
    ] {
        let missing = pb::read_result::Result::FileNotFound(pb::ReadFileNotFound {
            path: reported.into(),
        });
        let text = read_error(path, folder, missing).await;
        assert_eq!(
            text.lines()
                .find_map(|l| l.strip_prefix("output_file_path=")),
            suggest.then(|| format!("{path}.txt")).as_deref(),
            "{path}"
        );
    }
}

#[tokio::test]
async fn terminal_read_hint_compares_windows_separators_and_keeps_the_await_path() {
    for (folder, path, reported, expected) in [
        (
            "/p/terminals",
            "terminals/42",
            "/workspace/terminals/42",
            Some("/p/terminals/42.txt"),
        ),
        ("/p/t", "terminals/42", "", Some("/p/t/42.txt")),
        (
            "/p/t",
            "./terminals/007",
            "/work/terminals/007",
            Some("/p/t/007.txt"),
        ),
        ("/p/t", "././terminals/42", "", Some("/p/t/42.txt")),
        (
            "/p/t",
            "terminals/./007",
            "/work/terminals/007",
            Some("/p/t/007.txt"),
        ),
        (
            "/p/t",
            "terminals/42",
            "./terminals/././42",
            Some("/p/t/42.txt"),
        ),
        (
            "/p/t",
            "./terminals/./42",
            "/work/terminals/./42",
            Some("/p/t/42.txt"),
        ),
        (
            r"C:\t",
            r".\terminals\.\42",
            "D:/work/terminals/42",
            Some(r"C:\t\42.txt"),
        ),
        ("/p/t", "terminals/../42", "", None),
        ("/p/t", "terminals/.//42", "", None),
        ("/p/t", "terminals/./42", "/work/other/./42", None),
        ("/p/t", "terminals/./42", "/work/terminals/./43", None),
        ("/p/t", "terminals/./42.txt", "", None),
        (
            "/p/t",
            "terminals/42",
            "./terminals/42",
            Some("/p/t/42.txt"),
        ),
        (
            r"C:\t",
            r".\terminals\42",
            "D:/work/terminals/42",
            Some(r"C:\t\42.txt"),
        ),
        (
            r"C:\t",
            "./terminals/42",
            r".\terminals\42",
            Some(r"C:\t\42.txt"),
        ),
        (
            r"C:\p\terminals",
            "terminals/007",
            r"D:\项目\terminals\007",
            Some(r"C:\p\terminals\007.txt"),
        ),
        (
            r"C:\t",
            r"terminals\42",
            "C:/terminals/42",
            Some(r"C:\t\42.txt"),
        ),
        ("/p/t", "terminals/42", "/workspace/terminals/43", None),
        ("/p/t", "terminals/42", "/workspace/other/42", None),
        ("/p/t", "terminals/42", "other/terminals/42", None),
        ("/p/t", r"terminals\42", "", None),
        ("/p/t", "sub/terminals/42", "", None),
        ("/p/t", "../terminals/42", "", None),
        ("/p/t", ".//terminals/42", "", None),
        ("/p/t", "./terminals/42", "/work/terminals/43", None),
        ("/p/t", "./terminals/42", "./other/terminals/42", None),
        ("/p/t", r".\terminals/42", "/work/terminals/42", None),
        (r"C:\t", r".\..\terminals\42", "", None),
        ("/p/t", "terminals//42", "", None),
        ("/p/t", "terminals/４２", "", None),
        ("", "terminals/42", "", None),
        (
            r"C:\项目 目录\terminals",
            "C:/项目 目录/terminals/007",
            r"C:\项目 目录\terminals\007",
            Some(r"C:\项目 目录\terminals\007.txt"),
        ),
        (
            r"\\host\share\terminals",
            r"\\host\share\terminals/42",
            "",
            Some(r"\\host\share\terminals\42.txt"),
        ),
        ("D:/t", r"D:\t\42", "D:/t/42", Some("D:/t/42.txt")),
        ("D:/t", r"d:\t\42", "D:/t/42", Some("D:/t/42.txt")),
        (r"d:\t", "d:/t/42", "D:/t/42", Some(r"d:\t\42.txt")),
        ("D:/t", r"d:\T\42", "", None),
        ("D:/t", r"E:\t\42", "", None),
        ("D:/t", r"d:t\42", "", None),
        ("/mnt/d/t", "/mnt/D/t/42", "", None),
        ("D:/t", r"D:\t\42", "D:/t/43", None),
        ("D:/t", r"D:\t\42", "D:/other/42", None),
        ("D:/t", r"D:\t\..\t\42", "", None),
        ("D:/t", r"D:\t\\42", "", None),
        (r"/tmp/a\b", "/tmp/a/b/42", "", None),
        (
            r"/tmp/logs\",
            r"/tmp/logs\/42",
            "",
            Some(r"/tmp/logs\/42.txt"),
        ),
        (r"/tmp/logs\", "/tmp/logs/42", "", None),
    ] {
        let missing = pb::read_result::Result::FileNotFound(pb::ReadFileNotFound {
            path: reported.into(),
        });
        let text = read_error(path, folder, missing).await;
        assert_eq!(
            text.lines()
                .find_map(|line| line.strip_prefix("output_file_path=")),
            expected,
            "{path}"
        );
    }
}

#[tokio::test]
async fn read_failures_explain_blank_diagnostics_without_starting_a_write() {
    use pb::read_result::Result as Read;
    let path = "/remote/shared.md";
    for (result, expected) in [
        (Read::Error(Default::default()), "Read failed"),
        (
            Read::Rejected(pb::ReadRejected {
                reason: " \t\n".into(),
                ..Default::default()
            }),
            "Read rejected",
        ),
        (
            Read::InvalidFile(pb::ReadInvalidFile {
                reason: "\u{feff}".into(),
                ..Default::default()
            }),
            "Invalid file",
        ),
        (
            Read::Error(pb::ReadError {
                error: "  client reason  ".into(),
                ..Default::default()
            }),
            "  client reason  ",
        ),
        (
            Read::PermissionDenied(Default::default()),
            "permission denied: /remote/shared.md",
        ),
        (
            Read::FileNotFound(Default::default()),
            "file not found: /remote/shared.md",
        ),
    ] {
        assert_eq!(read_error(path, "", result.clone()).await, expected);
        if matches!(result, Read::FileNotFound(_) | Read::PermissionDenied(_)) {
            continue;
        }
        let (runtime, read) = start("Write", json!({"path":path,"contents":"new"})).await;
        let codec::ClientExecEvent::Completed(completion) =
            codec::client_event(&read_message(read.id, result), &runtime)
                .await
                .unwrap()
        else {
            panic!("unexpected write after failed read")
        };
        assert!(completion.result().is_error);
        assert_eq!(completion.result().content, expected);
    }
}

#[tokio::test]
async fn undeclared_partial_content_never_becomes_an_edit_baseline() {
    for (tool, args, body) in [
        (
            "StrReplace",
            json!({"path":"/remote/shared.md", "old_string":"old", "new_string":"new"}),
            "old",
        ),
        (
            "Write",
            json!({"path":"/remote/shared.md", "contents":"new"}),
            "",
        ),
        (
            "EditNotebook",
            json!({"target_notebook":"/remote/shared.ipynb","cell_idx":0,"old_string":"old","new_string":"new"}),
            r#"{"cells":[{"cell_type":"code","source":["old"]}]}"#,
        ),
    ] {
        let (runtime, read) = start(tool, args).await;
        let codec::ClientExecEvent::Completed(completion) =
            codec::client_event(&read_reply(read.id, text_reply(body, false)), &runtime)
                .await
                .unwrap()
        else {
            panic!("{tool} issued a write despite an incomplete baseline");
        };
        assert!(completion.result().is_error);
        assert!(completion.result().content.contains("partial"));
    }
}

#[tokio::test]
async fn undeclared_partial_read_never_claims_a_complete_file() {
    for body in ["old", "", "one\r\ntwo\r\n"] {
        assert_incomplete_read(json!({}), text_reply(body, false)).await;
    }
}

#[tokio::test]
async fn short_client_windows_never_claim_the_full_requested_range() {
    for (args, text) in [
        (json!({"offset":2,"limit":2}), "old"),
        (json!({"offset":-3}), "one\r\ntwo"),
        (json!({"offset":3,"limit":20}), ""),
        (json!({}), "old"),
    ] {
        assert_incomplete_read(args, text_reply(text, true)).await;
    }
}

#[tokio::test]
async fn client_windows_never_forward_lines_outside_the_requested_range() {
    for (args, text) in [
        (json!({"offset":2,"limit":1}), "one\nwanted\nold\nfour"),
        (json!({"offset":2,"limit":1}), "wanted\r\nold"),
        (json!({"offset":-1}), "old\nwanted"),
        (json!({"offset":3,"limit":100}), "wanted\nallowed\nold"),
        (json!({"offset":2,"limit":2}), "wanted\n\nold"),
    ] {
        assert_incomplete_read(args, text_reply(text, true)).await;
    }
}

#[tokio::test]
async fn full_read_rejects_an_unrequested_slice_even_without_a_line_count() {
    for total_lines in [0, 1] {
        assert_incomplete_read(
            json!({}),
            pb::ReadSuccess {
                total_lines,
                file_size: 300,
                ..text_reply("old", true)
            },
        )
        .await;
    }
}

async fn assert_incomplete_read(mut args: Value, reply: pb::ReadSuccess) {
    args["path"] = json!("/remote/shared.md");
    let call = invocation("Read", args);
    let runtime = CursorToolRuntime::default();
    let id = runtime
        .reserve_exec(&call, &ExecContext::default())
        .await
        .unwrap();
    let codec::ClientExecEvent::Completed(completion) =
        codec::client_event(&read_reply(id, reply), &runtime)
            .await
            .unwrap()
    else {
        panic!("missing read result");
    };
    assert!(completion.result().is_error);
    assert!(!completion.result().content.contains("old"));
    let Some(pb::tool_call::Tool::ReadToolCall(card)) = &completion.tool_call().tool else {
        panic!("missing read card")
    };
    assert!(matches!(
        card.result.as_ref().unwrap().result,
        Some(pb::read_tool_result::Result::Error(_))
    ));
}

#[tokio::test]
async fn edit_baselines_allow_complete_lines_and_omitted_counts() {
    for (body, lines) in [
        ("one\r\ntwo\r\nold\r\n", 4),
        ("one\rtwo\rold\r", 4),
        ("one\ntwo\nold\n", 3),
        ("old", 0),
    ] {
        let (runtime, read) = start(
            "StrReplace",
            json!({"path":"/remote/shared.md", "old_string":"old", "new_string":"new"}),
        )
        .await;
        let mut reply = text_reply(body, false);
        reply.total_lines = lines;
        let event = codec::client_event(&read_reply(read.id, reply), &runtime)
            .await
            .unwrap();
        assert!(matches!(event, codec::ClientExecEvent::Message(_)));
    }
}

#[tokio::test]
async fn partial_edit_baseline_never_triggers_a_whole_file_write() {
    let (runtime, read) = start(
        "StrReplace",
        json!({
            "path":"/remote/shared.md", "old_string":"old", "new_string":"new"
        }),
    )
    .await;
    let result = read_reply(read.id, text_reply("old", true));
    let codec::ClientExecEvent::Completed(completion) =
        codec::client_event(&result, &runtime).await.unwrap()
    else {
        panic!("must not issue a write using a partial file");
    };
    assert!(completion.result().is_error);
    assert!(completion.result().content.contains("partial"));
}

#[tokio::test]
async fn redacted_read_cannot_be_used_as_an_edit_baseline() {
    for (name, args, before) in [
        (
            "StrReplace",
            json!({"path":"/remote/shared.md","old_string":"old","new_string":"new"}),
            "old\n[REDACTED]",
        ),
        (
            "Write",
            json!({"path":"/remote/shared.md","contents":"new"}),
            "old",
        ),
        (
            "EditNotebook",
            json!({"target_notebook":"/remote/shared.ipynb","cell_idx":0,"old_string":"old","new_string":"new"}),
            r#"{"cells":[{"cell_type":"code","source":["old"]}]}"#,
        ),
    ] {
        let (runtime, read) = start(name, args).await;
        let mut response = read_reply(read.id, text_reply(before, false));
        let Some(pb::exec_client_message::Message::ReadResult(result)) = response.message else {
            unreachable!()
        };
        response.message = Some(pb::exec_client_message::Message::RedactedReadResult(result));
        let codec::ClientExecEvent::Completed(completion) =
            codec::client_event(&response, &runtime).await.unwrap()
        else {
            panic!("{name} must not write from a redacted baseline")
        };
        assert!(completion.result().is_error);
        assert!(completion.result().content.contains("redacted"));
        assert!(!completion.result().content.contains("[REDACTED]"));
        assert!(matches!(
            codec::client_event(&response, &runtime).await.unwrap(),
            codec::ClientExecEvent::Pending
        ));
    }
}

async fn read_card(mut args: Value, reply: pb::ReadSuccess) -> (ToolResult, pb::ReadToolSuccess) {
    args["path"] = json!("/remote/shared.md");
    let call = invocation("Read", args);
    let runtime = CursorToolRuntime::default();
    let id = runtime
        .reserve_exec(&call, &ExecContext::default())
        .await
        .unwrap();
    let message = read_reply(id, reply);
    let codec::ClientExecEvent::Completed(completion) =
        codec::client_event(&message, &runtime).await.unwrap()
    else {
        panic!("missing read result")
    };
    let Some(pb::tool_call::Tool::ReadToolCall(card)) = &completion.tool_call().tool else {
        panic!("missing read card")
    };
    let Some(pb::read_tool_result::Result::Success(success)) =
        &card.result.as_ref().unwrap().result
    else {
        panic!("read failed: {:?}", completion.result())
    };
    (completion.result().clone(), success.clone())
}

#[tokio::test]
async fn read_card_and_image_label_use_the_request_path_only_when_the_reply_omits_it() {
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(1, 1)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    for (received, expected) in [
        ("", "/remote/shared.md"),
        ("\u{feff}　\t", "/remote/shared.md"),
        (r"C:\工作区\文件.png", r"C:\工作区\文件.png"),
    ] {
        let reply = pb::ReadSuccess {
            path: received.into(),
            output: Some(pb::read_success::Output::Data(png.get_ref().clone())),
            ..Default::default()
        };
        let (result, card) = read_card(json!({}), reply).await;
        assert_eq!(card.path, expected);
        assert_eq!(result.content, format!("Read image file: {expected}"));
    }
}

#[tokio::test]
async fn client_truncated_text_requests_a_smaller_read_instead_of_returning_a_prefix() {
    for (text, ranged) in [("incomplete", false), ("", false), ("partial", true)] {
        let args = if ranged {
            json!({"offset":2,"limit":1})
        } else {
            json!({})
        };
        let (result, card) = read_card(
            args,
            pb::ReadSuccess {
                truncated: true,
                file_size: 400000,
                ..text_reply(text, ranged)
            },
        )
        .await;
        assert!(result.is_error, "unexpected success: {}", result.content);
        assert!(result.content.contains("offset") && result.content.contains("limit"));
        assert!(card.exceeded_limit && !card.is_empty);
        assert_eq!(card.file_size, 400000);
        assert_eq!(
            card.output,
            Some(pb::read_tool_success::Output::Content(String::new()))
        );
    }
}

#[tokio::test]
async fn client_truncated_binary_cannot_become_an_image_or_a_successful_byte_count() {
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(1, 1)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    for output in [Some(pb::read_success::Output::Data(png.into_inner())), None] {
        let (result, card) = read_card(
            json!({}),
            pb::ReadSuccess {
                truncated: true,
                file_size: 9000000,
                output,
                ..Default::default()
            },
        )
        .await;
        assert!(result.is_error, "unexpected success: {}", result.content);
        assert!(result.content.contains("truncated"));
        assert!(card.exceeded_limit && !card.is_empty);
        assert!(!matches!(
            card.output,
            Some(pb::read_tool_success::Output::Data(_))
        ));
    }
}

#[tokio::test]
async fn empty_file_is_reported_even_when_an_offset_was_requested() {
    for args in [json!({}), json!({"offset":5,"limit":1})] {
        let (result, card) = read_card(
            args,
            pb::ReadSuccess {
                total_lines: 1,
                output: Some(pb::read_success::Output::Content(String::new())),
                ..Default::default()
            },
        )
        .await;
        assert!(!result.is_error);
        assert_eq!(result.content, "File is empty.");
        assert!(card.is_empty && !card.exceeded_limit);
        assert_eq!(card.total_lines, 0);
        assert!(card.read_range.is_none());
    }
}

#[tokio::test]
async fn full_read_and_line_window_agree_on_the_actual_file_length() {
    for (body, reported, expected) in [
        ("一\r二🙂\r三", 1, 3),
        ("one\rtwo\nthree\r\n", 3, 4),
        ("one\r\ntwo\r\n", 3, 3),
        ("one\ntwo", 0, 2),
    ] {
        let reply = pb::ReadSuccess {
            total_lines: reported,
            file_size: body.len() as i64,
            ..text_reply(body, false)
        };
        let (result, full) = read_card(json!({}), reply.clone()).await;
        let (_, window) = read_card(json!({"offset":2,"limit":1}), reply).await;
        assert_eq!(result.content, body);
        assert!(full.read_range.is_none());
        assert_eq!(window.total_lines, expected);
        assert_eq!(full.total_lines, window.total_lines, "{body:?}");
    }
}

#[tokio::test]
async fn read_recounts_cr_lines_only_when_the_client_returned_the_complete_file() {
    for (text, total, size, offset, limit, expected, lines, start, end) in [
        ("一\r二🙂\r三", 1, 15, -2, 1, "二🙂", 3, 2, 2),
        // The CLI removes a UTF-8 BOM from content but counts it in file_size.
        ("一\r二🙂\r三", 1, 18, -2, 1, "二🙂", 3, 2, 2),
        ("一\r二🙂\r三", 1, 18, 1, 1, "一", 3, 1, 1),
        ("一\r二🙂\r三", 1, 18, -1, 1, "三", 3, 3, 3),
        // The CLI decodes UTF-16/32 and folds CRLF before returning the LF window.
        ("A\rB\nC", 2, 6, -2, 2, "B\nC", 3, 2, 3),
        ("A\rB\nC", 2, 9, 1, 2, "A\rB", 3, 1, 2),
        ("A\rB\rC", 1, 12, -2, 1, "B", 3, 2, 2),
        ("A\rB\rC", 1, 24, -1, 1, "C", 3, 3, 3),
        ("one\rtwo\rthree", 1, 13, 1, 1, "one", 3, 1, 1),
        ("one\rtwo\rthree\r", 1, 14, -1, 1, "", 4, 4, 4),
        ("one\rtwo\nthree", 2, 13, 1, 2, "one\rtwo", 3, 1, 2),
        // A sliced reply lacks the rest of the file and its line boundaries.
        ("two\rthree", 2, 13, 2, 1, "two\rthree", 2, 2, 2),
        ("two\rthree", 2, 12, 2, 1, "two\rthree", 2, 2, 2),
    ] {
        let (result, card) = read_card(
            json!({"offset":offset,"limit":limit}),
            pb::ReadSuccess {
                total_lines: total,
                file_size: size,
                ..text_reply(text, true)
            },
        )
        .await;
        assert!(!result.is_error);
        assert_eq!(result.content, expected);
        assert_eq!(card.file_size, size as u32);
        assert_eq!(
            card.output,
            Some(pb::read_tool_success::Output::Content(expected.into()))
        );
        assert_eq!(card.total_lines, lines);
        assert_eq!(
            card.read_range,
            Some(pb::ReadRange {
                start_line: start,
                end_line: end
            })
        );
    }
}

#[tokio::test]
async fn read_clips_mixed_newline_slices_only_at_a_known_file_boundary() {
    for (slice, total, offset, limit, expected) in [
        ("one\rtwo", 2, 1, 1, "one"),
        ("一\r二\n三\r四", 3, 1, 2, "一\r二"),
        ("\rnot requested", 3, 0, 1, ""),
        ("two\rthree", 2, -1, 1, "three"),
        ("one\r二\r\n三", 4, -2, 2, "二\r\n三"),
        ("last\r", 3, -1, 1, ""),
        // Interior slices cannot establish positions in the omitted prefix or suffix.
        ("two\rthree", 3, 2, 1, "two\rthree"),
        ("two\rthree", 3, -2, 1, "two\rthree"),
    ] {
        let (result, card) = read_card(
            json!({"offset":offset,"limit":limit}),
            pb::ReadSuccess {
                total_lines: total,
                file_size: 100,
                ..text_reply(slice, true)
            },
        )
        .await;
        assert!(!result.is_error);
        assert_eq!(result.content, expected, "{slice:?} offset={offset}");
        assert_eq!(
            card.output,
            Some(pb::read_tool_success::Output::Content(expected.into()))
        );
        assert_eq!(card.total_lines, total as u32);
        assert!(!card.is_empty);
    }
}

#[tokio::test]
async fn read_selects_the_same_lines_for_the_model_and_card_exactly_once() {
    let full = "one\n二\nthree\nfour";
    for (args, reply, applied, expected, start_line, end_line) in [
        (
            json!({"offset":2,"limit":2}),
            full,
            false,
            "二\nthree",
            2,
            3,
        ),
        (
            json!({"offset":2,"limit":2}),
            "二\nthree",
            true,
            "二\nthree",
            2,
            3,
        ),
        (json!({"offset":-2}), full, false, "three\nfour", 3, 4),
        (
            json!({"offset":-2}),
            "one\r二\rthree\rfour",
            false,
            "three\rfour",
            3,
            4,
        ),
        (
            json!({"offset":2,"limit":1}),
            "one\r\n二\r\nthree\r\nfour",
            false,
            "二",
            2,
            2,
        ),
        (
            json!({"offset":2,"limit":2}),
            "one\r\n二\rthree\nfour",
            false,
            "二\rthree",
            2,
            3,
        ),
        (
            json!({"offset":2,"limit":1}),
            "one\r\n\r\nthree\n",
            false,
            "",
            2,
            2,
        ),
        (json!({"offset":-1}), "one\r二\rthree\r", false, "", 4, 4),
        (json!({"limit":1}), full, false, "one", 1, 1),
        (json!({"offset":-10,"limit":1}), full, false, "one", 1, 1),
        (json!({"offset":-1,"limit":5}), full, false, "four", 4, 4),
        (json!({"offset":0,"limit":1}), full, false, "one", 1, 1),
        (json!({"offset":-1}), "one\n二\nthree\n", false, "", 4, 4),
        (json!({"offset":-1}), "", true, "", 4, 4),
        (json!({"offset":2,"limit":2}), "two\n", true, "two\n", 2, 3),
        (
            json!({"offset":2,"limit":2}),
            "\nthree",
            true,
            "\nthree",
            2,
            3,
        ),
        (
            json!({"offset":3,"limit":20}),
            full,
            false,
            "three\nfour",
            3,
            4,
        ),
    ] {
        let (result, success) = read_card(args, text_reply(reply, applied)).await;
        assert!(!result.is_error);
        assert_eq!(result.content, expected);
        assert_eq!(success.total_lines, 4);
        assert!(!success.is_empty, "a blank line is not an empty file");
        assert_eq!(
            success.read_range,
            Some(pb::ReadRange {
                start_line,
                end_line
            })
        );
        assert_eq!(
            success.output,
            Some(pb::read_tool_success::Output::Content(expected.into()))
        );
    }
}

#[tokio::test]
async fn beyond_end_offset_is_a_tool_error_instead_of_returning_the_entire_file() {
    let call = invocation("Read", json!({"path":"/remote/shared.md","offset":5}));
    let runtime = CursorToolRuntime::default();
    let id = runtime
        .reserve_exec(&call, &ExecContext::default())
        .await
        .unwrap();
    let codec::ClientExecEvent::Completed(completion) = codec::client_event(
        &read_reply(id, text_reply("one\n二\nthree\nfour", false)),
        &runtime,
    )
    .await
    .unwrap() else {
        panic!("missing read result")
    };
    assert!(completion.result().is_error);
    assert!(completion.result().content.contains("beyond file length"));
    let Some(pb::tool_call::Tool::ReadToolCall(card)) = &completion.tool_call().tool else {
        panic!("missing read card")
    };
    assert!(matches!(
        card.result.as_ref().unwrap().result,
        Some(pb::read_tool_result::Result::Error(_))
    ));
}

#[test]
fn read_does_not_wrap_or_silently_drop_invalid_ranges() {
    for mut args in [
        json!({"limit":-1}),
        json!({"limit":0}),
        json!({"limit":1.5}),
        json!({"offset":4294967297_i64}),
        json!({"limit":2147483648_i64}),
    ] {
        args["path"] = json!("/remote/shared.md");
        let call = invocation("Read", args);
        assert!(codec::request(1, &call, &ExecContext::default()).is_err());
    }
}
