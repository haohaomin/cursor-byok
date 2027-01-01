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

fn glob_page(card: pb::ToolCall) -> pb::GlobToolSuccess {
    let Some(pb::tool_call::Tool::GlobToolCall(call)) = card.tool else {
        panic!("Glob card")
    };
    let Some(pb::glob_tool_result::Result::Success(page)) = call.result.unwrap().result else {
        panic!("Glob page")
    };
    page
}

#[tokio::test]
async fn glob_cards_keep_same_named_hits_in_distinct_workspaces_clickable() {
    for (a, z, search, sep) in [
        ("/root/a", "/root/z", "src", "/"),
        (r"C:\root\a", r"D:\root\z", "src", "\\"),
        (r"\\host\share\a", r"\\host\share\z", ".", "\\"),
        ("/root/a", "/root/z", "", "/"),
    ] {
        let first = format!("src{sep}common.rs");
        let files = |name: &str, total_files, client_truncated| {
            result(pb::grep_union_result::Result::Files(pb::GrepFilesResult {
                files: vec![first.clone(), name.into()],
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
        assert_eq!(text.matches(&first).count(), 2);
        assert!(text.find("src/a.rs").unwrap() < text.find("src/z.rs").unwrap());
        let page = glob_page(card);
        // Cursor appends every row to this one base path, including absolute rows.
        assert_eq!(page.path, "");
        assert_eq!(
            page.files,
            [
                format!("{a}{sep}{first}"),
                format!("{a}{sep}src{sep}a.rs"),
                format!("{z}{sep}{first}"),
                format!("{z}{sep}src{sep}z.rs"),
            ]
        );
        assert_eq!(page.pattern, "**/*.rs");
        assert_eq!(page.total_files, 9);
        assert!(page.client_truncated && page.ripgrep_truncated);
    }
}

#[tokio::test]
async fn glob_card_targets_the_only_matching_root_even_if_it_is_not_the_first() {
    for (search, files, base, expected) in [
        ("src", vec!["src/file.rs"], "/work/b/src", vec!["file.rs"]),
        (".", vec!["./src/file.rs"], "/work/b", vec!["src/file.rs"]),
        (
            "src",
            vec!["/work/b/src/file.rs"],
            "/work/b/src",
            vec!["file.rs"],
        ),
        (
            "src",
            vec!["src/file.rs", "/work/a/file.rs"],
            "",
            vec!["/work/b/src/file.rs", "/work/a/file.rs"],
        ),
        (
            "src/file.rs",
            vec!["src/file.rs"],
            "",
            vec!["/work/b/src/file.rs"],
        ),
    ] {
        let scope = result(pb::grep_union_result::Result::Files(pb::GrepFilesResult {
            files: files.iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        }));
        let (_, card) = finish(
            "Glob",
            json!({"glob_pattern":"**/*.rs","target_directory":search}),
            pb::GrepSuccess {
                path: search.into(),
                workspace_results: [("/work/b".to_owned(), scope)].into(),
                ..Default::default()
            },
        )
        .await;
        let page = glob_page(card);
        assert_eq!(page.path, base, "{files:?}");
        assert_eq!(page.files, expected, "{files:?}");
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
        let page = glob_page(card);
        assert_eq!(page.total_files, 205);
        assert_eq!(page.files.len(), 200);
        assert_eq!(page.files[0], "item_0.rs");
        assert_eq!(page.files[199], "item_199.rs");
        assert!(page.client_truncated && !page.ripgrep_truncated);
    }
}

#[tokio::test]
async fn glob_editor_and_workspace_hits_share_the_card_limit_but_not_a_base_directory() {
    let files = |files: Vec<String>| {
        pb::grep_union_result::Result::Files(pb::GrepFilesResult {
            files,
            ..Default::default()
        })
    };
    let mut hits = editor(files(vec!["editor.rs".into()]));
    for root in ["/other", "/third"] {
        hits.workspace_results.insert(
            root.into(),
            result(files((0..120).map(|n| format!("file{n}.rs")).collect())),
        );
    }
    let (text, card) = finish("Glob", json!({"glob_pattern":"**/*.rs"}), hits).await;
    let page = glob_page(card);
    assert!(page.path.is_empty());
    assert_eq!(page.files.len(), 200);
    assert_eq!(page.files[0], "/workspace/editor.rs");
    assert_eq!(page.files[1], "/other/file0.rs");
    assert_eq!(page.files[199], "/third/file78.rs");
    assert_eq!(page.total_files, 241);
    assert!(page.client_truncated);
    assert_eq!(text.matches("file119.rs").count(), 2);
}

#[tokio::test]
async fn glob_uri_hits_keep_distinct_posix_file_names_in_each_workspace() {
    let names = ["ab.rs", "a\tb.rs", "a\nb.rs", "a\rb.rs", "a%09b.rs"];
    let roots = [
        "file:///local%20root",
        "vscode-remote://ssh-remote+host/root",
    ];
    let scope = result(pb::grep_union_result::Result::Files(pb::GrepFilesResult {
        files: names.map(String::from).into(),
        ..Default::default()
    }));
    let (text, card) = finish(
        "Glob",
        json!({"glob_pattern":"**/*.rs"}),
        pb::GrepSuccess {
            workspace_results: roots.map(|root| (root.into(), scope.clone())).into(),
            ..Default::default()
        },
    )
    .await;
    let page = glob_page(card);
    assert_eq!(page.path, "");
    for name in names {
        assert_eq!(text.matches(name).count(), roots.len());
    }
    let expected = roots
        .iter()
        .flat_map(|root| {
            ["ab.rs", "a%09b.rs", "a%0Ab.rs", "a%0Db.rs", "a%2509b.rs"]
                .map(|name| format!("{root}/{name}"))
        })
        .collect::<Vec<_>>();
    assert_eq!(page.files, expected);
}

#[tokio::test]
async fn glob_keeps_a_drive_absolute_when_the_editor_supplies_a_uri_path() {
    let file = "/D:/other/code.rs";
    for (root, search, base, expected) in [
        (r"C:\work", "", "", r"D:\other\code.rs"),
        (r"\\host\share\work", "", "", r"D:\other\code.rs"),
        (r"D:\work", "/D:/other", r"D:\other", "code.rs"),
        ("file://host/share/work", "", "", "D:/other/code.rs"),
        ("file:///C:/work", "", "", "file:///D:/other/code.rs"),
        ("/work", "", "", file),
    ] {
        let scope = result(pb::grep_union_result::Result::Files(pb::GrepFilesResult {
            files: vec![file.into()],
            ..Default::default()
        }));
        let (text, card) = finish(
            "Glob",
            json!({"glob_pattern":"**/*.rs","target_directory":search}),
            pb::GrepSuccess {
                path: search.into(),
                workspace_results: [(root.into(), scope)].into(),
                ..Default::default()
            },
        )
        .await;
        assert!(text.contains(file));
        let page = glob_page(card);
        assert_eq!(page.path, base, "{root}");
        assert_eq!(page.files, [expected], "{root}");
    }
}

#[tokio::test]
async fn glob_preserves_uri_targets_and_never_duplicates_the_search_directory() {
    let remote = "vscode-remote://ssh-remote+host/repo%20name";
    for (root, file, expected) in [
        (".", "src/file.rs", "src/file.rs"),
        ("", "src/file.rs", "src/file.rs"),
        ("", "/work/src/file.rs", "/work/src/file.rs"),
        (
            remote,
            "./src/a#?.rs",
            "vscode-remote://ssh-remote+host/repo%20name/src/a%23%3F.rs",
        ),
        (
            "file:///work/b/",
            "src/a b.rs",
            "file:///work/b/src/a%20b.rs",
        ),
        (
            "file:///C:/work/b/",
            r"src\a b.rs",
            "file:///C:/work/b/src/a%20b.rs",
        ),
        (
            "vscode-remote://ssh-remote+host/c%3A/work",
            r"src\a#b.rs",
            "vscode-remote://ssh-remote+host/c%3A/work/src/a%23b.rs",
        ),
        (
            "vscode-remote://ssh-remote+host/C:/work",
            r"C:\work\src\a b.rs",
            "vscode-remote://ssh-remote+host/C:/work/src/a%20b.rs",
        ),
        (
            "file:///C:/work",
            "D:/elsewhere/file.rs",
            "file:///D:/elsewhere/file.rs",
        ),
        (
            "file:///C:/work/subproject",
            r"\work\src\a#b.rs",
            "file:///C:/work/src/a%23b.rs",
        ),
        (
            "vscode-remote://ssh-remote+host/c%3A/work/subproject/",
            "/work/src/a b.rs",
            "vscode-remote://ssh-remote+host/c%3A/work/src/a%20b.rs",
        ),
        (
            "file:///C:/work",
            "/D:/elsewhere/file.rs",
            "file:///D:/elsewhere/file.rs",
        ),
        ("file:///C:/work", r"\..\src\a.rs", "file:///C:/src/a.rs"),
        (
            "vscode-remote://ssh-remote+host/c%3A/work/",
            "../../src/a.rs",
            "vscode-remote://ssh-remote+host/c%3A/src/a.rs",
        ),
        ("file:///C:/work", "D:/../src/a.rs", "file:///D:/src/a.rs"),
        (
            "file://host/share/work",
            r"\src\a.rs",
            "file://host/share/src/a.rs",
        ),
        (
            "file://host/share%20%23/work/",
            "/src/a#.rs",
            "file://host/share%20%23/src/a%23.rs",
        ),
        (
            "file://host/share/work",
            r"..\..\src\a.rs",
            "file://host/share/src/a.rs",
        ),
        (
            "file://host/share/work",
            r"\\host\other\..\src\a.rs",
            "file://host/other/src/a.rs",
        ),
        ("file:///work", "../../src/a.rs", "file:///src/a.rs"),
        ("file:///work/b/", "/work/src/a.rs", "file:///work/src/a.rs"),
        (
            "file://host/share/work",
            r"src\a b.rs",
            "file://host/share/work/src/a%20b.rs",
        ),
        (
            "file://host/share/work",
            r"\\host\share\work\src\a b.rs",
            "file://host/share/work/src/a%20b.rs",
        ),
        (
            "file://host/share/work",
            r"\\other\share\work\src\a.rs",
            r"\\other\share\work\src\a.rs",
        ),
        (
            remote,
            r"src\a.rs",
            r"vscode-remote://ssh-remote+host/repo%20name/src\a.rs",
        ),
        ("file:///work/b/", r"src\a.rs", "file:///work/b/src%5Ca.rs"),
        (
            "/work/b",
            "vscode-remote://ssh-remote+host/src/a.rs",
            "vscode-remote://ssh-remote+host/src/a.rs",
        ),
    ] {
        let scope = result(pb::grep_union_result::Result::Files(pb::GrepFilesResult {
            files: vec![file.into()],
            ..Default::default()
        }));
        let (_, card) = finish(
            "Glob",
            json!({"glob_pattern":"**/*.rs","target_directory":"src"}),
            pb::GrepSuccess {
                path: "src".into(),
                workspace_results: [(root.to_owned(), scope)].into(),
                ..Default::default()
            },
        )
        .await;
        let page = glob_page(card);
        assert_eq!(page.path, "", "{root}");
        assert_eq!(page.files, [expected], "{root}");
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
