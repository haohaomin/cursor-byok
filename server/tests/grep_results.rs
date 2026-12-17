//! Grep wire results must preserve scope and pagination in canonical history.
use cursor_server::{
    cursor::{
        protocol::proto::agent::v1 as pb,
        tools::{
            codec,
            runtime::{CursorToolRuntime, ExecContext},
        },
    },
    model::{
        project_messages, CanonicalMessage, MessageContent, Origin, Role, ToolCall,
        ToolResultContent,
    },
    store::Store,
};
use serde_json::json;

async fn complete(success: pb::GrepSuccess) -> String {
    finish("Grep", json!({"pattern":"needle"}), success).await.0
}

async fn finish(
    name: &str,
    arguments: serde_json::Value,
    success: pb::GrepSuccess,
) -> (String, pb::ToolCall) {
    let runtime = CursorToolRuntime::default();
    let call = ToolCall {
        index: 0,
        call_id: "grep-call".into(),
        model_call_id: "model-call".into(),
        name: name.into(),
        arguments_text: arguments.to_string(),
        arguments,
        argument_error: None,
    };
    let id = runtime
        .reserve_exec(&call, &ExecContext::default())
        .await
        .unwrap();
    let event = codec::client_event(
        &pb::ExecClientMessage {
            id,
            message: Some(pb::exec_client_message::Message::GrepResult(
                pb::GrepResult {
                    result: Some(pb::grep_result::Result::Success(success)),
                },
            )),
            ..Default::default()
        },
        &runtime,
    )
    .await
    .unwrap();
    let codec::ClientExecEvent::Completed(completion) = event else {
        panic!("expected Grep completion")
    };
    assert!(!completion.result().is_error);
    assert!(runtime.exec_call(id).await.is_none());
    (
        completion.result().content.clone(),
        completion.tool_call().clone(),
    )
}

fn result(value: pb::grep_union_result::Result) -> pb::GrepUnionResult {
    pb::GrepUnionResult {
        result: Some(value),
    }
}

fn editor(value: pb::grep_union_result::Result) -> pb::GrepSuccess {
    pb::GrepSuccess {
        pattern: "needle".into(),
        path: "/workspace".into(),
        active_editor_result: Some(result(value)),
        ..Default::default()
    }
}

#[tokio::test]
async fn glob_cards_combine_workspaces_and_show_paths_relative_to_the_search() {
    for (a, z, search, first, expected) in [
        ("/root/a", "/root/z", "src", "src/common.rs", "common.rs"),
        (
            r"C:\root\a",
            r"C:\root\z",
            "src",
            r"src\common.rs",
            "common.rs",
        ),
        ("/root/a", "/root/z", "", "src/common.rs", "src/common.rs"),
    ] {
        let files = |name: &str, total_files, client_truncated| {
            result(pb::grep_union_result::Result::Files(pb::GrepFilesResult {
                files: vec![first.into(), name.into()],
                total_files,
                client_truncated,
                ripgrep_truncated: !client_truncated,
                ..Default::default()
            }))
        };
        let success = pb::GrepSuccess {
            path: search.into(),
            workspace_results: [
                (z.to_string(), files("src/z.rs", 4, false)),
                (a.to_string(), files("src/a.rs", 5, true)),
            ]
            .into(),
            ..Default::default()
        };
        let (text, card) = finish(
            "Glob",
            json!({"glob_pattern":"**/*.rs","target_directory":search}),
            success,
        )
        .await;
        assert_eq!(text.matches(first).count(), 2);
        assert!(text.find("src/a.rs").unwrap() < text.find("src/z.rs").unwrap());
        let Some(pb::tool_call::Tool::GlobToolCall(call)) = card.tool else {
            panic!("Glob card")
        };
        let Some(pb::glob_tool_result::Result::Success(page)) = call.result.unwrap().result else {
            panic!("Glob page")
        };
        let (left, right) = if search.is_empty() {
            ("src/a.rs", "src/z.rs")
        } else {
            ("a.rs", "z.rs")
        };
        assert_eq!(page.files, [expected, left, expected, right]);
        assert_eq!(page.pattern, "**/*.rs");
        assert_eq!(page.total_files, 9);
        assert!(page.client_truncated && page.ripgrep_truncated);
    }
}

#[tokio::test]
async fn glob_card_limit_preserves_full_totals_and_model_results() {
    for (root, search) in [("/root", "/root/src"), (r"C:\root", r"C:\root\src")] {
        let files = (0..205).map(|n| format!("{search}/item_{n}.rs")).collect();
        let scope = result(pb::grep_union_result::Result::Files(pb::GrepFilesResult {
            files,
            ..Default::default()
        }));
        let success = pb::GrepSuccess {
            path: search.into(),
            workspace_results: [(root.to_owned(), scope)].into(),
            ..Default::default()
        };
        let (text, card) = finish(
            "Glob",
            json!({"glob_pattern":"**/*.rs","target_directory":search}),
            success,
        )
        .await;
        assert!(text.contains("item_204.rs"));
        let Some(pb::tool_call::Tool::GlobToolCall(call)) = card.tool else {
            panic!("Glob card")
        };
        let Some(pb::glob_tool_result::Result::Success(page)) = call.result.unwrap().result else {
            panic!("Glob page")
        };
        assert_eq!(page.total_files, 205);
        assert_eq!(page.files.len(), 200);
        assert_eq!(page.files[0], "item_0.rs");
        assert_eq!(page.files[199], "item_199.rs");
        assert!(page.client_truncated && !page.ripgrep_truncated);
    }
}

#[tokio::test]
async fn file_pages_keep_limits_and_empty_later_pages_are_not_reported_as_no_matches() {
    for files in [vec!["src/found.rs".into()], Vec::new()] {
        let text = complete(editor(pb::grep_union_result::Result::Files(
            pb::GrepFilesResult {
                files: files.clone(),
                total_files: 9,
                head_limit_applied: Some(1),
                offset_applied: Some(8),
                ..Default::default()
            },
        )))
        .await;
        assert!(text.contains("head_limit=1"), "{text}");
        assert!(text.contains("offset=8"), "{text}");
        assert!(
            text.contains(&format!("shown {} of 9 files", files.len())),
            "{text}"
        );
        assert!(
            !text.contains("No matches"),
            "an empty page is not an empty search: {text}"
        );
        if !files.is_empty() {
            assert!(text.contains("src/found.rs"));
        }
    }
}

#[tokio::test]
async fn count_and_content_results_keep_totals_limits_and_line_metadata() {
    let count = complete(editor(pb::grep_union_result::Result::Count(
        pb::GrepCountResult {
            counts: vec![pb::GrepFileCount {
                file: "a.rs".into(),
                count: 3,
            }],
            total_files: 4,
            total_matches: 12,
            ripgrep_truncated: true,
            head_limit_applied: Some(1),
            offset_applied: Some(2),
            ..Default::default()
        },
    )))
    .await;
    for expected in [
        "a.rs:3",
        "12 matches in 4 files",
        "shown 1 of 4 files",
        "head_limit=1",
        "offset=2",
        "ripgrep limit reached",
    ] {
        assert!(count.contains(expected), "missing {expected}: {count}");
    }
    let content = complete(editor(pb::grep_union_result::Result::Content(
        pb::GrepContentResult {
            matches: vec![pb::GrepFileMatch {
                file: "a.rs".into(),
                matches: vec![
                    pb::GrepContentMatch {
                        line_number: 7,
                        content: "context".into(),
                        is_context_line: true,
                        ..Default::default()
                    },
                    pb::GrepContentMatch {
                        line_number: 8,
                        content: "needle".into(),
                        content_truncated: true,
                        ..Default::default()
                    },
                ],
            }],
            total_lines: 10,
            total_matched_lines: 5,
            client_truncated: true,
            head_limit_applied: Some(2),
            offset_applied: Some(4),
            ..Default::default()
        },
    )))
    .await;
    for expected in [
        "a.rs-7-context",
        "a.rs:8:needle [line truncated]",
        "5 matched lines",
        "10 output lines",
        "shown 2 of 10 output lines",
        "head_limit=2",
        "offset=4",
        "client limit reached",
    ] {
        assert!(content.contains(expected), "missing {expected}: {content}");
    }
}

#[tokio::test]
async fn workspaces_and_editor_are_named_in_deterministic_order() {
    let files = |file: &str| {
        result(pb::grep_union_result::Result::Files(pb::GrepFilesResult {
            files: vec![file.into()],
            total_files: 1,
            ..Default::default()
        }))
    };
    let mut success = pb::GrepSuccess {
        active_editor_result: Some(files("editor.rs")),
        ..Default::default()
    };
    success
        .workspace_results
        .insert("/zeta".into(), files("same.rs"));
    success
        .workspace_results
        .insert("/alpha".into(), files("same.rs"));
    let first = complete(success.clone()).await;
    let second = complete(success).await;
    assert_eq!(first, second);
    let editor = first.find("[active editor]").expect("editor scope missing");
    let alpha = first
        .find("[workspace: /alpha]")
        .expect("first workspace missing");
    let zeta = first
        .find("[workspace: /zeta]")
        .expect("second workspace missing");
    assert!(editor < alpha && alpha < zeta, "{first}");
    assert!(first[editor..alpha].contains("editor.rs"));
    assert!(first[alpha..zeta].contains("same.rs"));
    assert!(first[zeta..].contains("same.rs"));
}

#[tokio::test]
async fn pagination_survives_the_existing_size_gate_and_checkpoint_projection() {
    let text = complete(editor(pb::grep_union_result::Result::Content(
        pb::GrepContentResult {
            matches: vec![pb::GrepFileMatch {
                file: "large.rs".into(),
                matches: vec![pb::GrepContentMatch {
                    line_number: 1,
                    content: "中".repeat(40_000),
                    ..Default::default()
                }],
            }],
            total_lines: 7,
            total_matched_lines: 7,
            head_limit_applied: Some(1),
            offset_applied: Some(3),
            ..Default::default()
        },
    )))
    .await;
    assert!(text.len() <= 32 * 1024);
    assert!(text.contains("[truncated:"));
    assert!(text.contains("head_limit=1"));
    assert!(text.contains("offset=3"));
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let message = CanonicalMessage {
        message_id: "grep-result".into(),
        role: Role::Tool,
        origin: Origin::Tool,
        content: MessageContent::ToolResult(ToolResultContent {
            call_id: "grep-call".into(),
            name: "Grep".into(),
            content: text,
            is_error: false,
            image: None,
            provider_parts: Vec::new(),
        }),
        runtime_event_id: None,
    };
    let checkpoint = store
        .import_checkpoint(&"grep-history".into(), std::slice::from_ref(&message))
        .await
        .unwrap();
    let mut restored = store.load_checkpoint_messages(checkpoint).await.unwrap();
    assert_eq!(restored, vec![message]);
    let first = project_messages(&restored).unwrap();
    restored.push(CanonicalMessage::text(
        "next",
        Role::User,
        Origin::User,
        "continue",
    ));
    let next = project_messages(&restored).unwrap();
    assert_eq!(first, next[..first.len()]);
}

#[tokio::test]
async fn empty_search_without_limits_remains_a_no_match_result() {
    let text = complete(editor(pb::grep_union_result::Result::Files(
        Default::default(),
    )))
    .await;
    assert!(text.contains("No matches found for pattern `needle` in /workspace"));
}
