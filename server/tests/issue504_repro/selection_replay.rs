//! A child retry must carry a new instruction before it can start another turn.
use super::*;

fn child(selection: pb::SelectedContext, note: bool) -> pb::ConversationAction {
    let mut prompt = action("", "REVIEW_504");
    let Some(pb::conversation_action::Action::UserMessageAction(batch)) = &mut prompt.action else {
        unreachable!()
    };
    if note {
        batch.prepend_user_messages.push(pb::UserMessage {
            message_id: "selection-note".into(),
            selected_context: Some(selection),
            ..Default::default()
        });
    } else {
        batch.user_message.as_mut().unwrap().selected_context = Some(selection);
    }
    prompt
}

async fn check_retry(first: pb::ConversationAction, retry: pb::ConversationAction, turns: usize) {
    let history = replay_history(first, retry, turns).await;
    assert_eq!(history.matches("UPDATED_504").count(), turns - 1);
}

async fn replay_history(
    first: pb::ConversationAction,
    retry: pb::ConversationAction,
    turns: usize,
) -> String {
    let provider = fake_provider::FakeProvider::default();
    provider.push(response("initial", None));
    provider.push(response("followup", None));
    let (_dir, registry, mut client) =
        setup_run(&provider, first, Some("generalPurpose".into())).await;
    client
        .replay_after_turn_end(pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::ConversationAction(retry)),
        })
        .await;
    let requests = provider.requests();
    registry.shutdown().await;
    assert_eq!(requests.len(), turns, "model calls");
    assert_eq!(client.checkpoint.unwrap().turns.len(), turns);
    let last = requests.last().unwrap();
    assert_eq!(last.prompt, requests[0].prompt);
    assert!(last.history.starts_with(&requests[0].history));
    let history = serde_json::to_string(&last.history).unwrap();
    assert_eq!(history.matches("REVIEW_504").count(), turns);
    assert!(!history.contains("private-"));
    history
}

fn ide_child(ide: pb::invocation_context::IdeState) -> pb::ConversationAction {
    child(
        pb::SelectedContext {
            invocation_context: Some(pb::InvocationContext {
                data: Some(pb::invocation_context::Data::IdeState(ide)),
            }),
            ..Default::default()
        },
        false,
    )
}

#[tokio::test]
async fn git_retry_ignores_an_exact_utf16_length_but_keeps_new_content() {
    let diff = |content: &str, length| {
        child(
            pb::SelectedContext {
                git_diff: Some(pb::SelectedGitDiff {
                    content: content.into(),
                    full_content_length_char_count: length,
                }),
                ..Default::default()
            },
            false,
        )
    };
    check_retry(diff("a😀", 0), diff("a😀", 3), 1).await;
    check_retry(diff("a😀", 0), diff("UPDATED_504", 0), 2).await;
}

#[tokio::test]
async fn branch_retry_keeps_truncation_and_the_unshown_tail() {
    let branch = |content: &str, length| {
        child(
            pb::SelectedContext {
                git_diff_from_branch_to_main: Some(pb::SelectedGitDiffFromBranchToMain {
                    content: content.into(),
                    full_content_length_char_count: length,
                }),
                ..Default::default()
            },
            false,
        )
    };
    check_retry(branch("a😀", 3), branch("a😀", 0), 1).await;
    let truncated = replay_history(branch("a😀", 3), branch("a😀", 4), 2).await;
    assert_eq!(truncated.matches("[diff truncated]").count(), 1);
    let long = "x".repeat(40_000);
    let changed_tail = replay_history(
        branch(&format!("{long}x"), 0),
        branch(&format!("{long}y"), 0),
        2,
    )
    .await;
    assert_eq!(changed_tail.matches("[diff truncated]").count(), 2);
}

#[tokio::test]
async fn commit_retry_ignores_an_empty_description_but_keeps_added_text() {
    let commit = |description: Option<&str>| {
        child(
            pb::SelectedContext {
                git_commits: vec![pb::SelectedGitCommit {
                    sha: "123".into(),
                    message: "fix".into(),
                    description: description.map(str::to_owned),
                    ..Default::default()
                }],
                ..Default::default()
            },
            false,
        )
    };
    check_retry(commit(None), commit(Some(" \n")), 1).await;
    check_retry(commit(None), commit(Some("UPDATED_504")), 2).await;
}

#[tokio::test]
async fn folder_retry_ignores_listing_order_and_terminal_activity_but_keeps_new_files() {
    use pb::{ls_directory_tree_node::File, LsDirectoryTreeNode as Node};
    let mut tree = Node {
        children_were_processed: true,
        children_dirs: ["/work/src", "/work/tests"]
            .map(|path| Node {
                abs_path: path.into(),
                children_were_processed: true,
                ..Default::default()
            })
            .into(),
        ..Default::default()
    };
    tree.children_dirs[0].children_files = ["a.rs", "b.rs"]
        .map(|name| File {
            name: name.into(),
            ..Default::default()
        })
        .into();
    let selected = |tree: &Node| {
        child(
            pb::SelectedContext {
                folders: vec![pb::SelectedFolder {
                    path: "/work".into(),
                    directory_tree: Some(tree.clone()),
                    ..Default::default()
                }],
                ..Default::default()
            },
            false,
        )
    };
    let first = selected(&tree);
    tree.children_dirs.reverse();
    tree.children_dirs[1].children_files.reverse();
    check_retry(first.clone(), selected(&tree), 1).await;
    tree.children_dirs[1].children_files[0].terminal_metadata = Some(pb::TerminalMetadata {
        cwd: Some("private-terminal".into()),
        ..Default::default()
    });
    check_retry(first.clone(), selected(&tree), 1).await;
    tree.children_dirs[1].children_files[0].name = "UPDATED_504".into();
    check_retry(first, selected(&tree), 2).await;
}

#[tokio::test]
async fn folder_retry_compares_the_workspace_name_and_distinct_snapshot_root() {
    let folder = |name: Option<&str>, root: &str| {
        child(
            pb::SelectedContext {
                folders: vec![pb::SelectedFolder {
                    path: r"C:\work\src".into(),
                    relative_path: name.map(str::to_owned),
                    directory_tree: Some(pb::LsDirectoryTreeNode {
                        abs_path: root.into(),
                        children_were_processed: true,
                        ..Default::default()
                    }),
                }],
                ..Default::default()
            },
            false,
        )
    };
    let first = folder(None, "");
    check_retry(first.clone(), folder(Some(""), ""), 1).await;
    check_retry(first.clone(), folder(None, "c:/work/src"), 1).await;
    check_retry(first.clone(), folder(Some("UPDATED_504"), ""), 2).await;
    check_retry(first, folder(None, "D:/UPDATED_504"), 2).await;
}

#[tokio::test]
async fn command_retry_ignores_an_empty_path_but_keeps_a_new_source() {
    let command = |path: Option<&str>| {
        child(
            pb::SelectedContext {
                cursor_commands: vec![pb::SelectedCursorCommand {
                    name: "review".into(),
                    content: "review code".into(),
                    full_path: path.map(str::to_owned),
                    ..Default::default()
                }],
                ..Default::default()
            },
            false,
        )
    };
    let first = command(None);
    check_retry(first.clone(), command(Some("")), 1).await;
    let history = replay_history(first, command(Some("/private-work/review.md")), 2).await;
    assert_eq!(history.matches("review code").count(), 2);
}

#[tokio::test]
async fn command_retry_ignores_display_name_but_keeps_the_command_body() {
    let command = |label: &str, content: &str| {
        child(
            pb::SelectedContext {
                cursor_commands: vec![pb::SelectedCursorCommand {
                    name: "review".into(),
                    content: content.into(),
                    display_name: Some(label.into()),
                    ..Default::default()
                }],
                ..Default::default()
            },
            false,
        )
    };
    let first = command("private-a", "review code");
    check_retry(first.clone(), command("private-b", "review code"), 1).await;
    check_retry(first, command("private-a", "UPDATED_504"), 2).await;
}

#[tokio::test]
async fn task_video_retry_uses_the_path_when_display_metadata_arrives_late() {
    let video = |path: &str, name: &str, uuid: &str| {
        child(
            pb::SelectedContext {
                selected_videos: vec![pb::SelectedVideo {
                    path: path.into(),
                    filename: name.into(),
                    uuid: uuid.into(),
                    materialize_to_filesystem: true,
                    ..Default::default()
                }],
                ..Default::default()
            },
            false,
        )
    };
    let first = video(r"C:\项目\clip.mp4", "", "");
    let named = video("c:/项目/clip.mp4", "clip.mp4", "private-a");
    check_retry(first.clone(), named.clone(), 1).await;
    check_retry(named, video("C:/项目/clip.mp4", "clip.mp4", "private-b"), 1).await;
    check_retry(first, video("C:/UPDATED_504/clip.mp4", "clip.mp4", ""), 2).await;
}

#[tokio::test]
async fn link_retry_ignores_display_uuid_but_keeps_the_attached_text() {
    let link = |uuid: &str, content: &str| {
        child(
            pb::SelectedContext {
                external_links: vec![pb::SelectedExternalLink {
                    url: "https://example.invalid/doc".into(),
                    uuid: uuid.into(),
                    pdf_content: Some(content.into()),
                    ..Default::default()
                }],
                ..Default::default()
            },
            false,
        )
    };
    let first = link("private-a", "document");
    check_retry(first.clone(), link("private-b", "document"), 1).await;
    check_retry(first, link("private-a", "UPDATED_504"), 2).await;
}

#[tokio::test]
async fn viewing_a_pr_or_running_a_command_does_not_repeat_a_finished_child() {
    use pb::invocation_context::{ide_state, IdeState};
    let file = ide_state::File {
        path: "/work/app.rs".into(),
        ..Default::default()
    };
    let initial = IdeState {
        visible_files: vec![file.clone()],
        recently_viewed_files: vec![file],
        ..Default::default()
    };
    let mut retry = initial.clone();
    retry.visible_files[0].active_command = Some("private-build".into());
    retry.recently_viewed_files[0].active_command = Some("private-test".into());
    retry
        .currently_viewed_prs
        .push(ide_state::ViewedPullRequest {
            title: Some("private-preview".into()),
            ..Default::default()
        });
    check_retry(ide_child(initial.clone()), ide_child(retry.clone()), 1).await;
    retry.recently_viewed_files[0].path = "/work/UPDATED_504".into();
    check_retry(ide_child(initial), ide_child(retry), 2).await;
}

#[tokio::test]
async fn ide_child_retries_compare_the_effective_path_and_workspace_name() {
    use pb::invocation_context::{ide_state, IdeState};
    let focused = |path: &str, relative: Option<&str>| {
        ide_child(IdeState {
            visible_files: vec![ide_state::File {
                path: path.into(),
                relative_path: relative.map(str::to_owned),
                ..Default::default()
            }],
            ..Default::default()
        })
    };
    for (path, retry, name, turns) in [
        ("app.rs", "", "app.rs", 1),
        ("/work/app.rs", "/work/app.rs", "  ", 1),
        (r"c:\work\app.rs", "C:/work/app.rs", "C:/work/app.rs", 1),
        (r"c:\work\app.rs", r"c:\work\app.rs", "C:/work/app.rs", 1),
        (
            r"\\host\share\app.rs",
            "//host/share/app.rs",
            r"\\host\share\app.rs",
            1,
        ),
        (
            r"C:\work\app.rs",
            r"C:\work\app.rs",
            "D:/UPDATED_504/app.rs",
            2,
        ),
        ("/work/app.rs", "/work/app.rs", "UPDATED_504/app.rs", 2),
    ] {
        check_retry(focused(path, None), focused(retry, Some(name)), turns).await;
    }
}

#[tokio::test]
async fn selected_agents_retry_uses_effective_directory_and_keeps_changed_scopes() {
    let rule = |scope: Option<&str>, global: bool| pb::SelectedContext {
        cursor_rules: vec![pb::SelectedCursorRule {
            rule: Some(pb::CursorRule {
                full_path: "/work/front/AGENTS.md".into(),
                content: "Check the UI".into(),
                scoped_to: scope.into_iter().map(str::to_string).collect(),
                r#type: global.then_some(pb::CursorRuleType {
                    r#type: Some(pb::cursor_rule_type::Type::Global(
                        pb::CursorRuleTypeGlobal {},
                    )),
                }),
                ..Default::default()
            }),
        }],
        ..Default::default()
    };
    for (scope, turns) in [("/work/front", 1), ("/work/UPDATED_504", 2)] {
        check_retry(
            child(rule(None, false), false),
            child(rule(Some(scope), true), false),
            turns,
        )
        .await;
    }
}

#[tokio::test]
async fn selected_skill_retries_ignore_registry_metadata_but_keep_environment_changes() {
    let skill = |plugin: &str, env: &str| pb::SelectedContext {
        selected_skills: vec![pb::AgentSkill {
            full_path: "/work/review/SKILL.md".into(),
            content: "Review the UI".into(),
            plugin_id: Some(plugin.into()),
            environments: vec![env.into()],
            ..Default::default()
        }],
        ..Default::default()
    };
    for (env, turns) in [("dev", 1), ("UPDATED_504", 2)] {
        check_retry(
            child(skill("private-a", "dev"), false),
            child(skill("private-b", env), false),
            turns,
        )
        .await;
    }
}

#[tokio::test]
async fn attaching_a_pre_turn_snapshot_does_not_repeat_a_completed_child() {
    let first = action("", "REVIEW_504");
    let mut retry = first.clone();
    let Some(pb::conversation_action::Action::UserMessageAction(batch)) = &mut retry.action else {
        unreachable!()
    };
    let snapshot = pb::ConversationStateStructure::default().encode_to_vec();
    let id = cursor_server::store::BlobId::digest(&snapshot);
    let user = batch.user_message.as_mut().unwrap();
    user.conversation_state_blob_id = id.as_bytes().to_vec();
    check_retry(first, retry, 1).await;
}

#[tokio::test]
async fn changing_a_note_snapshot_is_distinct_from_changing_its_instruction() {
    let with_note = |text: &str, snapshot: u8| {
        let mut prompt = action("", "REVIEW_504");
        let Some(pb::conversation_action::Action::UserMessageAction(batch)) = &mut prompt.action
        else {
            unreachable!()
        };
        batch.prepend_user_messages.push(pb::UserMessage {
            text: text.into(),
            conversation_state_blob_id: vec![snapshot; 32],
            ..Default::default()
        });
        prompt
    };
    for (text, turns) in [("original", 1), ("UPDATED_504", 2)] {
        check_retry(with_note("original", 1), with_note(text, 2), turns).await;
    }
}

#[tokio::test]
async fn changed_copy_of_an_acknowledged_note_does_not_reissue_the_question_alone() {
    let with_note = |id: &str, text: &str| {
        let mut prompt = action("", "REVIEW_504");
        let Some(pb::conversation_action::Action::UserMessageAction(batch)) = &mut prompt.action
        else {
            unreachable!()
        };
        batch.prepend_user_messages.push(pb::UserMessage {
            message_id: id.into(),
            text: text.into(),
            ..Default::default()
        });
        prompt
    };
    for (first, retry, turns) in [("one", "one", 1), ("one", "two", 2), ("", "", 2)] {
        check_retry(
            with_note(first, "original"),
            with_note(retry, "UPDATED_504"),
            turns,
        )
        .await;
    }
}

#[tokio::test]
async fn console_session_changes_do_not_reissue_a_completed_child_task() {
    let logs = |session: &str, message: &str| pb::SelectedContext {
        console_logs: vec![pb::SelectedConsoleLog {
            message: message.into(),
            session_id: session.into(),
            object_data_json: Some(format!(r#"{{"key":"{session}"}}"#)),
            ..Default::default()
        }],
        ..Default::default()
    };
    for (text, turns) in [("warning", 1), ("UPDATED_504", 2)] {
        check_retry(
            child(logs("private-a", "warning"), false),
            child(logs("private-b", text), false),
            turns,
        )
        .await;
    }
}

#[tokio::test]
async fn component_retry_uses_rendered_props_and_ignores_hidden_dom_fields() {
    let component = |props: &str, hidden: &str| pb::SelectedContext {
        ui_elements: vec![pb::SelectedUiElement {
            component: Some("Card".into()),
            component_props_json: Some(props.into()),
            text_content: hidden.into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    let first = child(component(r#"{"name":"original"}"#, "private-a"), false);
    for (name, turns) in [("original", 1), ("UPDATED_504", 2)] {
        let props = format!(r#"{{ "name": "{name}" }}"#);
        check_retry(
            first.clone(),
            child(component(&props, "private-b"), false),
            turns,
        )
        .await;
    }
}

#[tokio::test]
async fn empty_attachment_placeholders_are_not_new_notes() {
    let empty = pb::SelectedContext {
        selected_browsers: vec![pb::SelectedBrowser::default()],
        console_logs: vec![pb::SelectedConsoleLog::default()],
        ui_elements: vec![pb::SelectedUiElement::default()],
        selected_subagents: vec![pb::SelectedSubagent { name: "  ".into() }],
        cursor_rules: vec![pb::SelectedCursorRule::default()],
        ..Default::default()
    };
    for (url, turns) in [("", 1), ("https://example.invalid/UPDATED_504", 2)] {
        let mut selection = empty.clone();
        selection.selected_browsers[0].url = url.into();
        check_retry(action("", "REVIEW_504"), child(selection, true), turns).await;
    }
}

#[tokio::test]
async fn replay_keeps_selected_text_when_the_client_switches_to_its_blob_id() {
    use cursor_server::store::BlobId;
    let text = "\u{feff}instruction";
    let first = pb::SelectedContext {
        extra_context: vec![text.into()],
        ..Default::default()
    };
    let retry = pb::SelectedContext {
        extra_context_entries: vec![pb::ExtraContextEntry {
            data_or_blob_id: Some(pb::extra_context_entry::DataOrBlobId::BlobId(
                BlobId::digest(text.as_bytes()).as_bytes().to_vec(),
            )),
        }],
        ..Default::default()
    };
    check_retry(child(first, false), child(retry, false), 1).await;
}

#[tokio::test]
async fn absent_and_empty_selection_labels_are_the_same_but_changed_code_is_new() {
    let selection = |empty: Option<String>, content: &str| pb::SelectedContext {
        code_selections: vec![pb::SelectedCodeSelection {
            path: "src/main.rs".into(),
            relative_path: empty.clone(),
            range: empty.as_ref().map(|_| pb::Range::default()),
            content: content.into(),
        }],
        terminals: vec![pb::SelectedTerminal {
            title: empty.clone(),
            path: empty,
            content: "cargo build".into(),
        }],
        ..Default::default()
    };
    for (text, turns) in [("original", 1), ("UPDATED_504", 2)] {
        check_retry(
            child(selection(None, "original"), false),
            child(selection(Some(String::new()), text), false),
            turns,
        )
        .await;
    }
}
