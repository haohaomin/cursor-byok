//! Per-turn attachments travel with the user message, including across a restart.
use super::*;

fn selection(line: u32) -> pb::Range {
    pb::Range {
        start: Some(pb::Position { line, column: 2 }),
        end: Some(pb::Position { line, column: 6 }),
    }
}

#[tokio::test]
async fn verified_inline_selection_keeps_reference_order_on_start_and_followup() {
    use pb::extra_context_entry::DataOrBlobId::{BlobId as Reference, Data};
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let selected = |name: &str, separate: bool| {
        let body = format!("\u{feff}SELECTED_{name}");
        let reference = Reference(BlobId::digest(body.as_bytes()).as_bytes().to_vec());
        let mut entries = vec![reference.clone(), Data("TAIL".into()), reference];
        let extra = if separate {
            vec![body]
        } else {
            entries.push(Data(body));
            vec![]
        };
        let mut message = user(name, "");
        message.selected_context = Some(pb::SelectedContext {
            extra_context_entries: entries
                .into_iter()
                .map(|value| pb::ExtraContextEntry {
                    data_or_blob_id: Some(value),
                })
                .collect(),
            extra_context: extra,
            ..Default::default()
        });
        message
    };
    let mut followup = request(user("second", ""));
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        followup.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action.prepend_user_messages.push(selected("note", false));
    let state = exchange(
        store,
        &provider,
        request(selected("first", true)),
        "live-context",
        followup.action,
    )
    .await;
    let calls = provider.requests();
    assert_eq!(state.turns.len(), 2);
    assert_eq!(calls.len(), 2);
    assert!(calls[1].history.starts_with(&calls[0].history));
    for (call, name) in calls.iter().zip(["first", "note"]) {
        let body = runtime(call);
        assert_eq!(body.matches("SELECTED_").count(), 1);
        assert!(body.contains(&format!("SELECTED_{name}\n\nTAIL")));
        assert!(!body.contains('\u{feff}'));
    }
}

#[tokio::test]
async fn repeated_bubble_supplies_only_the_requested_selection_and_image() {
    use pb::{extra_context_entry::DataOrBlobId as Text, selected_image::DataOrBlobId as Image};
    let batch = |id: &str, as_note: bool| {
        let text = format!("\u{feff}SELECTION_{id}");
        let image = format!("picture-{id}").into_bytes();
        let reference = |bytes: &[u8]| BlobId::digest(bytes).as_bytes().to_vec();
        let mut owner = user(id, "");
        owner.text = format!("QUESTION_{id}");
        owner.selected_context = Some(pb::SelectedContext {
            extra_context_entries: vec![pb::ExtraContextEntry {
                data_or_blob_id: Some(Text::BlobId(reference(text.as_bytes()))),
            }],
            selected_images: vec![pb::SelectedImage {
                mime_type: "image/png".into(),
                data_or_blob_id: Some(Image::BlobId(reference(&image))),
                ..Default::default()
            }],
            ..Default::default()
        });
        let mut copy = user(id, "");
        copy.text = "OLD_QUESTION".into();
        copy.selected_context = Some(pb::SelectedContext {
            extra_context: vec!["UNRELATED".into(), text],
            selected_images: vec![pb::SelectedImage {
                mime_type: "image/jpeg".into(),
                data_or_blob_id: Some(Image::Data(image)),
                ..Default::default()
            }],
            ..Default::default()
        });
        let mut req = request(user("next", ""));
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        if as_note {
            action.prepend_user_messages.push(owner);
        } else {
            action.user_message = Some(owner);
        }
        action.prepend_user_messages.push(copy);
        req
    };
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let state = exchange(
        store,
        &provider,
        batch("first", false),
        "repeated",
        batch("note", true).action,
    )
    .await;
    let calls = provider.requests();
    assert_eq!(calls.len(), 2);
    assert_eq!(state.turns.len(), 2);
    assert!(calls[1].history.starts_with(&calls[0].history));
    for (call, id) in calls.iter().zip(["first", "note"]) {
        let body = runtime(call);
        assert_eq!(body.matches(&format!("QUESTION_{id}")).count(), 1);
        assert_eq!(body.matches(&format!("SELECTION_{id}")).count(), 1);
        assert!(!body.contains("UNRELATED") && !body.contains("OLD_QUESTION"));
        let ProjectedContent::Parts(parts) = &call.history.last().unwrap().content else {
            unreachable!()
        };
        assert!(
            matches!(&parts[..], [ContentPart::Text { .. }, ContentPart::Image { mime_type, data }]
            if mime_type == "image/png" && data == format!("picture-{id}").as_bytes())
        );
    }
}

#[tokio::test]
async fn a_discarded_copy_can_supply_bytes_for_a_different_bubble_without_replaying_it() {
    use pb::{extra_context_entry::DataOrBlobId as Text, selected_image::DataOrBlobId as Image};
    let batch = |id: &str, as_note: bool| {
        let reference = |bytes: &[u8]| BlobId::digest(bytes).as_bytes().to_vec();
        let mut copy = user(&format!("edited-{id}"), "DISCARDED_HOOK");
        copy.text = format!("\u{feff}SHARED_TEXT_{id}");
        let selected = format!("SHARED_SELECTION_{id}");
        let image = format!("picture-{id}").into_bytes();
        let pr = pb::SelectedPullRequest {
            number: 7,
            title: Some(format!("REVIEW_{id}")),
            ..Default::default()
        };
        let mut wanted = user(id, "CURRENT_HOOK");
        wanted.text.clear();
        wanted.text_blob_id = Some(reference(copy.text.as_bytes()));
        wanted.selected_context = Some(pb::SelectedContext {
            extra_context_entries: vec![pb::ExtraContextEntry {
                data_or_blob_id: Some(Text::BlobId(reference(selected.as_bytes()))),
            }],
            selected_images: vec![pb::SelectedImage {
                mime_type: "image/png".into(),
                data_or_blob_id: Some(Image::BlobId(reference(&image))),
                ..Default::default()
            }],
            selected_pull_requests: vec![pb::SelectedPullRequest {
                blob_id: Some(reference(&pr.encode_to_vec())),
                ..Default::default()
            }],
            ..Default::default()
        });
        copy.selected_context = Some(pb::SelectedContext {
            extra_context: vec![selected, "DISCARDED_SELECTION".into()],
            selected_images: vec![pb::SelectedImage {
                mime_type: "image/jpeg".into(),
                data_or_blob_id: Some(Image::Data(image)),
                ..Default::default()
            }],
            selected_pull_requests: vec![pr],
            ..Default::default()
        });
        let mut edited = user(&copy.message_id, "");
        edited.text = "EDITED_TEXT".into();
        let (current, note) = if as_note {
            (edited, wanted)
        } else {
            (wanted, edited)
        };
        let mut req = request(current);
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.prepend_user_messages = vec![note, copy];
        req
    };
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let state = exchange(
        store,
        &provider,
        batch("first", false),
        "different-owner",
        batch("next", true).action,
    )
    .await;
    let calls = provider.requests();
    assert_eq!((calls.len(), state.turns.len()), (2, 2));
    assert!(calls[1].history.starts_with(&calls[0].history));
    for (call, id) in calls.iter().zip(["first", "next"]) {
        let body = runtime(call);
        for marker in ["SHARED_TEXT_", "SHARED_SELECTION_", "REVIEW_"] {
            assert_eq!(body.matches(&format!("{marker}{id}")).count(), 1);
        }
        assert_eq!(body.matches("EDITED_TEXT").count(), 1);
        assert_eq!(body.matches("CURRENT_HOOK").count(), 1);
        assert!(!body.contains("DISCARDED") && !body.contains('\u{feff}'));
        let ProjectedContent::Parts(parts) = &call.history.last().unwrap().content else {
            unreachable!()
        };
        assert!(
            matches!(&parts[..], [ContentPart::Text { .. }, ContentPart::Image { mime_type, data }]
            if mime_type == "image/png" && data == format!("picture-{id}").as_bytes())
        );
    }
}

#[tokio::test]
async fn acknowledged_note_can_supply_referenced_bytes_on_reconnect_and_live() {
    use pb::extra_context_entry::DataOrBlobId::BlobId as Reference;
    for live in [false, true] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = FakeProvider::default();
        let first = request(user("saved", "FIRST_HOOK"));
        let mut copy = user("saved", "STALE_HOOK");
        copy.text = "\u{feff}NEXT_QUESTION".into();
        copy.selected_context = Some(pb::SelectedContext {
            extra_context: vec!["NEXT_SELECTION".into(), "STALE_SELECTION".into()],
            ..Default::default()
        });
        let mut next = user("next", "NEXT_HOOK");
        next.text.clear();
        next.text_blob_id = Some(BlobId::digest(copy.text.as_bytes()).as_bytes().to_vec());
        let id = BlobId::digest(b"NEXT_SELECTION");
        next.selected_context = Some(pb::SelectedContext {
            extra_context_entries: vec![pb::ExtraContextEntry {
                data_or_blob_id: Some(Reference(id.as_bytes().to_vec())),
            }],
            ..Default::default()
        });
        let mut req = request(next);
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.prepend_user_messages.push(copy);
        let state = if live {
            exchange(store, &provider, first, "active", req.action).await
        } else {
            exchange(store.clone(), &provider, first, "first", None).await;
            exchange(store, &provider, req, "reconnect", None).await
        };
        let calls = provider.requests();
        assert_eq!((calls.len(), state.turns.len()), (2, 2));
        assert!(calls[1].history.starts_with(&calls[0].history));
        let body = runtime(&calls[1]);
        for marker in ["NEXT_QUESTION", "NEXT_SELECTION", "NEXT_HOOK"] {
            assert_eq!(body.matches(marker).count(), 1);
        }
        assert!(
            !body.contains("STALE") && !body.contains("FIRST_HOOK") && !body.contains('\u{feff}')
        );
    }
}

#[tokio::test]
async fn current_and_queued_selections_share_verified_bytes_in_either_order() {
    use pb::extra_context_entry::DataOrBlobId::{BlobId as Reference, Data};
    let batch = |id: &str, note_supplies: bool| {
        let text = format!("\u{feff}SHARED_{id}");
        let message = |name: &str, inline: bool| {
            let mut msg = user(name, "");
            msg.text = name.into();
            let data = if inline {
                Data(text.clone())
            } else {
                Reference(BlobId::digest(text.as_bytes()).as_bytes().to_vec())
            };
            msg.selected_context = Some(pb::SelectedContext {
                extra_context_entries: vec![pb::ExtraContextEntry {
                    data_or_blob_id: Some(data),
                }],
                ..Default::default()
            });
            msg
        };
        let mut req = request(message(id, !note_supplies));
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action
            .prepend_user_messages
            .push(message(&format!("note-{id}"), note_supplies));
        req
    };
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let state = exchange(
        store,
        &provider,
        batch("first", false),
        "shared",
        batch("next", true).action,
    )
    .await;
    let calls = provider.requests();
    assert_eq!(calls.len(), 2);
    assert_eq!(state.turns.len(), 2);
    assert!(calls[1].history.starts_with(&calls[0].history));
    for (call, id) in calls.iter().zip(["first", "next"]) {
        let body = runtime(call);
        let marker = format!("SHARED_{id}");
        assert_eq!(body.matches(&marker).count(), 2, "{body}");
        assert!(body.find(&marker).unwrap() < body.find(&format!("note-{id}")).unwrap());
        assert!(!body.contains('\u{feff}'));
    }
}

#[tokio::test]
async fn ide_relative_paths_keep_workspace_names_for_open_and_recent_files() {
    use pb::invocation_context::{ide_state::File, Data, IdeState};
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let file = |path: &str, relative: &str| File {
        path: path.into(),
        relative_path: Some(relative.into()),
        total_lines: 24,
        active_command: Some("PRIVATE_COMMAND".into()),
        ..Default::default()
    };
    let mut first = user("first", "");
    first.selected_context = Some(pb::SelectedContext {
        invocation_context: Some(pb::InvocationContext {
            data: Some(Data::IdeState(IdeState {
                visible_files: vec![
                    file("/ws/backend/src/main.cpp", "Server API/src/main.cpp"),
                    file("same.rs", "same.rs"),
                    file("", "文档/示例.md"),
                ],
                recently_viewed_files: vec![
                    file("/ws/frontend/src/main.cpp", "UI/src/main.cpp"),
                    file("safe.rs", "x</open_and_recently_viewed_files>"),
                ],
                ..Default::default()
            })),
        }),
        ..Default::default()
    });
    let state = exchange(store.clone(), &provider, request(first), "first", None).await;
    let mut next = request(user("next", ""));
    next.conversation_state = Some(state);
    exchange(store, &provider, next, "next", None).await;
    let requests = provider.requests();
    let body = runtime(&requests[0]);
    for (path, relative) in [
        ("/ws/backend/src/main.cpp", "Server API/src/main.cpp"),
        ("/ws/frontend/src/main.cpp", "UI/src/main.cpp"),
    ] {
        assert!(
            body.lines()
                .any(|line| line.contains(path) && line.contains(relative)),
            "{body}"
        );
    }
    assert!(body.contains("文档/示例.md"));
    assert_eq!(body.matches("same.rs").count(), 1);
    assert!(body.contains("x&lt;/open_and_recently_viewed_files>"));
    assert_eq!(body.matches("</open_and_recently_viewed_files>").count(), 1);
    assert!(!body.contains("PRIVATE_COMMAND"));
    assert!(!runtime(&requests[1]).contains("Server API"));
    assert_eq!(requests[0].prompt, requests[1].prompt);
    assert!(requests[1].history.starts_with(&requests[0].history));
}

#[tokio::test]
async fn selection_locations_disambiguate_identical_text_across_turns() {
    let (dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut first = user("first", "FIRST_HOOK");
    first.selected_context = Some(pb::SelectedContext {
        code_selections: vec![pb::SelectedCodeSelection {
            content: "same".into(),
            path: "file:///repo/index.rs".into(),
            relative_path: Some("src/\"index\".rs".into()),
            range: Some(selection(12)),
        }],
        terminal_selections: vec![pb::SelectedTerminalSelection {
            content: "same".into(),
            title: Some("Terminal".into()),
            path: Some("terminals/8&9.txt".into()),
            range: Some(selection(27)),
        }],
        ..Default::default()
    });
    let state = exchange(
        store.clone(),
        &provider,
        request(first.clone()),
        "first",
        None,
    )
    .await;
    store.pool().close().await;
    let store = Store::connect(&format!(
        "sqlite://{}",
        dir.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let mut second = user("second", "SECOND_HOOK");
    second.selected_context = first.selected_context;
    let selected = second.selected_context.as_mut().unwrap();
    selected.code_selections[0].range = Some(selection(39));
    selected.terminal_selections[0].path = None;
    selected.terminal_selections[0].range = None;
    let mut req = request(second);
    req.conversation_state = Some(state);
    exchange(store, &provider, req, "second", None).await;
    let requests = provider.requests();
    let a = runtime(&requests[0]);
    let b = runtime(&requests[1]);
    assert_eq!(a.matches("\nsame\n").count(), 2);
    assert!(a.contains(r#"path="file:///repo/index.rs" relative_path="src/&quot;index&quot;.rs" range="12:2-12:6""#), "{a}");
    assert!(a.contains(r#"title="Terminal" path="terminals/8&amp;9.txt" range="27:2-27:6""#));
    assert!(b.contains(r#"range="39:2-39:6""#));
    assert!(b.contains(r#"<terminal_selection title="Terminal">"#));
    assert!(!b.contains("terminals/8"));
    assert!(!b.contains("12:2-12:6"));
    assert_eq!(requests[0].prompt, requests[1].prompt);
    assert!(requests[1].history.starts_with(&requests[0].history));
}

#[tokio::test]
async fn selected_subagents_reach_only_the_turn_where_they_were_attached() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut first = user("first", "FIRST_HOOK");
    first.selected_context = Some(pb::SelectedContext {
        selected_subagents: vec![
            pb::SelectedSubagent {
                name: "review\"<&".into(),
            },
            pb::SelectedSubagent { name: "   ".into() },
        ],
        ..Default::default()
    });
    let state = exchange(store.clone(), &provider, request(first), "first", None).await;
    let mut req = request(user("second", "SECOND_HOOK"));
    req.conversation_state = Some(state);
    exchange(store, &provider, req, "second", None).await;
    let requests = provider.requests();
    let a = runtime(&requests[0]);
    assert_eq!(a.matches("<selected_subagent ").count(), 1);
    assert!(a.contains(r#"<selected_subagent name="review&quot;&lt;&amp;"/>"#));
    assert!(!runtime(&requests[1]).contains("selected_subagent"));
    assert_eq!(requests[0].prompt, requests[1].prompt);
    assert!(requests[1].history.starts_with(&requests[0].history));
}

fn workspace_request(user: pb::UserMessage) -> pb::AgentRunRequest {
    let mut req = request(user);
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action.request_context.as_mut().unwrap().env = Some(pb::RequestContextEnv {
        workspace_paths: vec!["/frontend".into(), "/backend".into()],
        ..Default::default()
    });
    req
}

#[tokio::test]
async fn attachments_keep_the_client_paths_of_whole_files_and_terminals() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut message = user("paths", "HOOK");
    message.selected_context = Some(pb::SelectedContext {
        files: ["frontend", "back&end"]
            .map(|root| pb::SelectedFile {
                content: "return 2;".into(),
                path: "src/index.ts".into(),
                relative_path: Some(format!("{root}/src/index.ts")),
            })
            .into(),
        terminals: vec![pb::SelectedTerminal {
            title: Some("Shell".into()),
            path: Some("terminals/\"second\".txt".into()),
            content: "build finished".into(),
        }],
        ..Default::default()
    });
    exchange(store, &provider, workspace_request(message), "paths", None).await;
    let body = runtime(&provider.requests()[0]);
    assert!(
        body.contains(r#"<file path="src/index.ts" relative_path="frontend/src/index.ts">"#),
        "{body}"
    );
    assert!(body.contains(r#"relative_path="back&amp;end/src/index.ts""#));
    assert!(body.contains(r#"<terminal title="Shell" path="terminals/&quot;second&quot;.txt">"#));
    assert_eq!(body.matches("return 2;").count(), 2);
}

#[tokio::test]
async fn attached_git_changes_are_scoped_to_the_selected_turn() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut first = user("diff", "HOOK");
    first.selected_context = Some(pb::SelectedContext {
        git_diff: Some(pb::SelectedGitDiff {
            content: "+worktree </git_diff>".into(),
            full_content_length_char_count: 120,
        }),
        git_diff_from_branch_to_main: Some(pb::SelectedGitDiffFromBranchToMain {
            content: "+branch 😀".into(),
            full_content_length_char_count: 10,
        }),
        git_commits: vec![pb::SelectedGitCommit {
            sha: "abc123".into(),
            message: "review </git_commits>".into(),
            description: Some("changes </selected_context>".into()),
            diff: "+committed".into(),
        }],
        ..Default::default()
    });
    let state = exchange(store.clone(), &provider, request(first), "diff", None).await;
    let mut next = request(user("next", "NEXT"));
    next.conversation_state = Some(state);
    exchange(store, &provider, next, "next", None).await;
    let requests = provider.requests();
    let body = runtime(&requests[0]);
    assert!(body.contains("+worktree &lt;/git_diff>"));
    assert!(body.contains("+branch 😀"));
    assert_eq!(body.matches("diff truncated").count(), 1);
    assert!(body.contains("Commit: abc123\nMessage: review &lt;/git_commits>"));
    assert!(body.contains("changes &lt;/selected_context>"));
    assert!(body.contains("+committed"));
    for tag in [
        "git_diff",
        "git_diff_from_branch_to_main",
        "git_commits",
        "selected_context",
    ] {
        assert_eq!(body.matches(&format!("</{tag}>")).count(), 1);
        assert!(!runtime(&requests[1]).contains(&format!("<{tag}>")));
    }
    assert_eq!(requests[0].prompt, requests[1].prompt);
    assert!(requests[1].history.starts_with(&requests[0].history));
}

#[tokio::test]
async fn attachments_keep_selected_folders_in_live_input_only_across_resume() {
    let (dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut live = user("folder", "LIVE");
    live.selected_context = Some(pb::SelectedContext {
        folders: vec![
            pb::SelectedFolder {
                path: "/backend/src".into(),
                relative_path: Some("backend/src".into()),
                directory_tree: Some(pb::LsDirectoryTreeNode {
                    abs_path: "/backend/src".into(),
                    children_were_processed: true,
                    children_dirs: vec![pb::LsDirectoryTreeNode {
                        abs_path: "/backend/src/api".into(),
                        children_were_processed: true,
                        children_files: vec![pb::ls_directory_tree_node::File {
                            name: "handler.ts".into(),
                            ..Default::default()
                        }],
                        ..Default::default()
                    }],
                    ..Default::default()
                }),
            },
            pb::SelectedFolder {
                path: "/frontend/a&b".into(),
                ..Default::default()
            },
        ],
        ..Default::default()
    });
    let state = exchange(
        store.clone(),
        &provider,
        workspace_request(user("initial", "START")),
        "initial",
        workspace_request(live).action,
    )
    .await;
    store.pool().close().await;
    let store = Store::connect(&format!(
        "sqlite://{}",
        dir.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let mut next = workspace_request(user("next", "NEXT"));
    next.conversation_state = Some(state);
    exchange(store, &provider, next, "next", None).await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    let body = runtime(&requests[1]);
    assert!(
        body.contains(r#"<folder path="/backend/src" relative_path="backend/src">"#),
        "{body}"
    );
    assert!(body.contains("api/\n  - handler.ts"), "{body}");
    assert!(body.contains(r#"<folder path="/frontend/a&amp;b"/>"#));
    for request in [&requests[0], &requests[2]] {
        assert!(!runtime(request).contains("<folder "));
    }
    for pair in requests.windows(2) {
        assert_eq!(pair[0].prompt, pair[1].prompt);
        assert!(pair[1].history.starts_with(&pair[0].history));
    }
    assert_eq!(
        requests[2]
            .history
            .iter()
            .map(text)
            .filter(|t| t.contains("handler.ts"))
            .count(),
        1
    );
    assert_eq!(
        requests[2]
            .history
            .iter()
            .filter(|m| m.message_id.starts_with("request-context:"))
            .count(),
        1
    );
}

#[tokio::test]
async fn review_copies_supply_only_referenced_data_without_replaying_an_old_edit() {
    let batch = |id: &str, duplicate: bool| {
        let pr = pb::SelectedPullRequest {
            number: 42,
            title: Some(format!("REVIEW_{id}")),
            ..Default::default()
        };
        let diff = pb::SelectedGitPrDiffSelection {
            file_path: "src/demo.rs".into(),
            diff_content: Some(format!("+CHANGE_{id}")),
            ..Default::default()
        };
        let mut current = user(id, "");
        current.selected_context = Some(pb::SelectedContext {
            selected_pull_requests: vec![pb::SelectedPullRequest {
                blob_id: Some(BlobId::digest(&pr.encode_to_vec()).as_bytes().to_vec()),
                title: Some("STALE_PREVIEW".into()),
                ..Default::default()
            }],
            git_pr_diff_selections: vec![pb::SelectedGitPrDiffSelection {
                blob_id: Some(BlobId::digest(&diff.encode_to_vec()).as_bytes().to_vec()),
                ..Default::default()
            }],
            ..Default::default()
        });
        let mut note = user(if duplicate { id } else { "note" }, "");
        note.text = "NOTE_BODY".into();
        note.selected_context = Some(pb::SelectedContext {
            selected_pull_requests: vec![pr],
            git_pr_diff_selections: vec![diff],
            ..Default::default()
        });
        let mut req = request(current);
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.prepend_user_messages.push(note);
        req
    };
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let state = exchange(
        store,
        &provider,
        batch("first", true),
        "review",
        batch("second", false).action,
    )
    .await;
    let calls = provider.requests();
    assert_eq!(calls.len(), 2);
    assert_eq!(state.turns.len(), 2);
    assert!(calls[1].history.starts_with(&calls[0].history));
    for (call, (id, count)) in calls.iter().zip([("first", 1), ("second", 2)]) {
        let body = runtime(call);
        assert_eq!(body.matches(&format!("REVIEW_{id}")).count(), count);
        assert_eq!(body.matches(&format!("+CHANGE_{id}")).count(), count);
        assert_eq!(body.matches("NOTE_BODY").count(), count - 1);
        assert!(!body.contains("STALE_PREVIEW"));
    }
}

#[tokio::test]
async fn pull_request_attachments_are_turn_scoped_and_blob_transport_is_transparent() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let pr = pb::SelectedPullRequest {
        number: 42,
        title: Some("review </pull_request>".into()),
        url: "https://example.invalid/pull/42".into(),
        description: Some("changes </selected_context>".into()),
        folder_path: "client/PR 42".into(),
        summary_json: Some(r#"{"headRef":"topic","baseRef":"main","files":[{"path":"src/one.rs","status":"modified","diffFileName":"one.diff"}],"privateField":"not-for-model"}"#.into()),
        ..Default::default()
    };
    let diff = pb::SelectedGitPrDiffSelection {
        pr_url: pr.url.clone(),
        file_path: "src/one.rs".into(),
        start_line: 8,
        end_line: 11,
        diff_content: Some("+added </pr_review_content>".into()),
        ..Default::default()
    };
    let mut first = user("pr", "HOOK");
    first.selected_context = Some(pb::SelectedContext {
        selected_pull_requests: vec![pr.clone()],
        git_pr_diff_selections: vec![diff.clone()],
        ..Default::default()
    });
    let state = exchange(store.clone(), &provider, request(first), "pr", None).await;
    let mut second = user("blob", "HOOK");
    second.selected_context = Some(pb::SelectedContext {
        selected_pull_requests: vec![pb::SelectedPullRequest {
            blob_id: Some(
                store
                    .put_blob(&pr.encode_to_vec(), &[])
                    .await
                    .unwrap()
                    .as_bytes()
                    .to_vec(),
            ),
            title: Some("stale".into()),
            ..Default::default()
        }],
        git_pr_diff_selections: vec![pb::SelectedGitPrDiffSelection {
            blob_id: Some(
                store
                    .put_blob(&diff.encode_to_vec(), &[])
                    .await
                    .unwrap()
                    .as_bytes()
                    .to_vec(),
            ),
            ..Default::default()
        }],
        ..Default::default()
    });
    let mut next = request(second);
    next.conversation_state = Some(state);
    let state = exchange(store.clone(), &provider, next, "blob", None).await;
    let mut last = request(user("last", "END"));
    last.conversation_state = Some(state);
    exchange(store, &provider, last, "last", None).await;
    let requests = provider.requests();
    for req in &requests[..2] {
        let text = runtime(req);
        for expected in [
            "PR #42",
            "review &lt;/pull_request>",
            "topic → main",
            "diffs/one.diff",
            "changes &lt;/selected_context>",
            "client/PR 42",
            "File: src/one.rs",
            "lines 8-11",
            "+added &lt;/pr_review_content>",
        ] {
            assert!(text.contains(expected), "{expected}: {text}");
        }
        assert!(!text.contains("not-for-model") && !text.contains("stale"));
        for tag in [
            "pull_request",
            "pr_review_context",
            "pr_review_content",
            "selected_context",
        ] {
            assert_eq!(text.matches(&format!("</{tag}>")).count(), 1);
        }
    }
    assert!(!runtime(&requests[2]).contains("PR #42"));
    assert!(requests[2].history.starts_with(&requests[1].history));
    assert_eq!(requests[0].prompt, requests[2].prompt);
}

#[tokio::test]
async fn runtime_selections_include_only_the_attached_fields_for_this_turn() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut first = user("runtime", "HOOK");
    first.selected_context = Some(pb::SelectedContext {
        console_logs: vec![pb::SelectedConsoleLog {
            timestamp: 1234.5,
            level: "warn".into(),
            message: "warning </console_logs_context>".into(),
            session_id: "private-session".into(),
            object_data_json: Some("private-object".into()),
            ..Default::default()
        }],
        ui_elements: vec![
            pb::SelectedUiElement {
                element: "button".into(),
                xpath: "/page/nav".into(),
                text_content: "OK </ui_element>".into(),
                extra: "private-extra".into(),
                ..Default::default()
            },
            pb::SelectedUiElement {
                component: Some("Header".into()),
                component_props_json: Some(r#"{"title": "My title"}"#.into()),
                text_content: "private-hidden".into(),
                ..Default::default()
            },
        ],
        selected_browsers: vec![pb::SelectedBrowser {
            browser_id: "tab-1".into(),
            page_title: Some("page </browser_context>".into()),
            url: "https://example.invalid/page".into(),
        }],
        ..Default::default()
    });
    let state = exchange(store.clone(), &provider, request(first), "runtime", None).await;
    let mut next = request(user("later", "END"));
    next.conversation_state = Some(state);
    exchange(store, &provider, next, "later", None).await;
    let requests = provider.requests();
    let body = runtime(&requests[0]);
    for value in [
        "warn",
        "1234.5",
        "warning &lt;/console_logs_context>",
        "button",
        "/page/nav",
        "OK &lt;/ui_element>",
        "Header",
        r#"{"title":"My title"}"#,
        "tab-1",
        "page &lt;/browser_context>",
        "https://example.invalid/page",
    ] {
        assert!(body.contains(value), "{value}: {body}");
    }
    assert!(!body.contains("private-"));
    for tag in [
        "console_logs_context",
        "selected_ui_elements",
        "browser_context",
    ] {
        assert_eq!(body.matches(&format!("</{tag}>")).count(), 1);
        assert!(!runtime(&requests[1]).contains(&format!("<{tag}>")));
    }
    assert_eq!(requests[0].prompt, requests[1].prompt);
    assert!(requests[1].history.starts_with(&requests[0].history));
}
