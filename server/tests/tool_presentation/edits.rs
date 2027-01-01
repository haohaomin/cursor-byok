//! #296: edit summaries must survive checkpoint replacement and store reopening.
use super::*;
use cursor_server::store::Store;
use serde_json::json;
#[path = "edits/anchor.rs"]
mod anchor;
#[path = "edits/client.rs"]
mod client;
use client::{run_edit, FileReply};

const PATH: &str = "/isolated/history.txt";
const BEFORE: &str = "keep\nold\n";
const AFTER: &str = "keep\nnew\nadded\n";

#[tokio::test]
async fn write_diff_survives_checkpoint_reopen_and_resume() {
    exercise_edit("Write", json!({"path": PATH, "contents": AFTER})).await;
}

#[tokio::test]
async fn str_replace_diff_survives_checkpoint_reopen_and_resume() {
    exercise_edit(
        "StrReplace",
        json!({
            "path": PATH, "old_string": "old\n", "new_string": "new\nadded\n"
        }),
    )
    .await;
}

fn registry(store: Store, provider: &fake_provider::FakeProvider) -> TransportRegistry {
    let assets =
        PromptAssets::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"))
            .unwrap();
    TransportRegistry::new(
        store,
        Arc::new(provider.clone()),
        PromptCompiler::new(assets),
    )
}

async fn exercise_edit(name: &str, args: serde_json::Value) {
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "edit-model".into(),
        },
        ModelEvent::ToolCallStart {
            index: 0,
            call_id: "history-edit".into(),
            name: name.into(),
        },
        ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: args.to_string(),
        },
        ModelEvent::ToolCallEnd { index: 0 },
        ModelEvent::Done(FinishReason::ToolUse),
    ]);
    for id in ["edited", "resumed"] {
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: id.into(),
            },
            ModelEvent::TextStart,
            ModelEvent::TextDelta(id.into()),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]);
    }
    let first_registry = registry(store.clone(), &provider);
    let (live, state) = run_edit(&first_registry, "edit-first", None, FileReply::default()).await;
    assert!(
        state.file_states_v2.contains_key(PATH),
        "successful edit missing from Review file states"
    );
    assert_eq!(live.len(), 1);
    let card = &live[0];
    let Some(pb::edit_result::Result::Success(success)) = card
        .result
        .as_ref()
        .and_then(|result| result.result.as_ref())
    else {
        panic!("edit success")
    };
    assert_eq!(success.path, PATH);
    assert_eq!(success.lines_added, Some(2));
    assert_eq!(success.lines_removed, Some(1));
    let diff = success.diff_string.as_ref().expect("diff summary");
    assert!(diff.contains("-old\n"), "{diff}");
    assert!(diff.contains("+new\n+added\n"), "{diff}");
    assert_files(&store, &state, Some(BEFORE), Some(AFTER)).await;
    assert_eq!(replay(&store, &state).await, live);
    // Decode actual wire state, reopen SQLite, and create a fresh transport registry.
    // No old runtime or in-memory checkpoint builder participates in the next turn.
    let wire = state.encode_to_vec();
    drop(first_registry);
    drop(store);
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let state = pb::ConversationStateStructure::decode(wire.as_slice()).unwrap();
    assert_eq!(replay(&reopened, &state).await, live);
    let next_registry = registry(reopened.clone(), &provider);
    let (new_edits, resumed) = run_edit(
        &next_registry,
        "edit-resumed",
        if name == "Write" { None } else { Some(state) },
        FileReply::default(),
    )
    .await;
    assert_files(&reopened, &resumed, Some(BEFORE), Some(AFTER)).await;
    assert!(new_edits.is_empty());
    assert_eq!(replay(&reopened, &resumed).await, live);
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    let receipt = match name {
        "Write" => format!("Wrote contents to {PATH}"),
        "StrReplace" => format!("Updated {PATH}"),
        _ => unreachable!(),
    };
    for request in &requests[1..] {
        let results = request
            .history
            .iter()
            .filter_map(|message| match &message.content {
                cursor_server::model::ProjectedContent::ToolResult(r) => Some(r.content.as_str()),
                _ => None,
            });
        assert!(results.eq([receipt.as_str()]), "unexpected {name} receipt");
    }
}

async fn replay(store: &Store, state: &pb::ConversationStateStructure) -> Vec<pb::EditToolCall> {
    let mut edits = Vec::new();
    for id in &state.turns {
        let blob = store
            .get_blob(&BlobId::from_bytes(id).unwrap())
            .await
            .unwrap()
            .unwrap();
        let turn = pb::ConversationTurnStructure::decode(blob.as_slice()).unwrap();
        if let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) = turn.turn
        {
            for id in turn.steps {
                let blob = store
                    .get_blob(&BlobId::from_bytes(&id).unwrap())
                    .await
                    .unwrap()
                    .unwrap();
                let step = pb::ConversationStep::decode(blob.as_slice()).unwrap();
                if let Some(pb::conversation_step::Message::ToolCall(call)) = step.message {
                    if let Some(pb::tool_call::Tool::EditToolCall(edit)) = call.tool {
                        edits.push(edit);
                    }
                }
            }
        }
    }
    edits
}

async fn assert_files(
    store: &Store,
    state: &pb::ConversationStateStructure,
    before: Option<&str>,
    after: Option<&str>,
) {
    let file = state.file_states_v2.get(PATH).expect("Review file entry");
    let roots = state
        .turns
        .iter()
        .map(|id| BlobId::from_bytes(id).unwrap())
        .collect::<Vec<_>>();
    let closure = store.blob_closure(&roots).await.unwrap();
    for id in [&file.initial_content, &file.content].into_iter().flatten() {
        assert!(
            closure.contains(&BlobId::from_bytes(id).unwrap()),
            "file snapshot must remain reachable from checkpoint turns"
        );
    }

    for (id, expected) in [(&file.initial_content, before), (&file.content, after)] {
        match (id, expected) {
            (Some(id), Some(text)) => assert_eq!(
                store
                    .get_blob(&BlobId::from_bytes(id).unwrap())
                    .await
                    .unwrap()
                    .unwrap(),
                text.as_bytes()
            ),
            (None, None) => {}
            _ => panic!("file presence differs: {id:?} vs {expected:?}"),
        }
    }
}

fn push_edit(provider: &fake_provider::FakeProvider, id: &str, name: &str, after: &str) {
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: format!("model-{id}"),
        },
        ModelEvent::ToolCallStart {
            index: 0,
            call_id: format!("call-{id}"),
            name: name.into(),
        },
        ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: json!({"path": PATH, "contents": after}).to_string(),
        },
        ModelEvent::ToolCallEnd { index: 0 },
        ModelEvent::Done(FinishReason::ToolUse),
    ]);
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: format!("done-{id}"),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("done".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
}

#[tokio::test]
async fn tracked_edit_does_not_request_unrelated_older_turns_from_cursor() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(store.clone(), &provider);
    push_edit(&provider, "first", "Write", AFTER);
    let (_, mut state) = run_edit(&registry, "first", None, FileReply::default()).await;
    assert_files(&store, &state, Some(BEFORE), Some(AFTER)).await;

    // Only Cursor has this older turn. The client accepts KV SETs but fails on
    // any KV GET. Review already has the original for the file being edited.
    let older = BlobId::digest(b"client-only turn").as_bytes().to_vec();
    state.turns.insert(0, older.clone());
    push_edit(&provider, "second", "Write", "last\n");
    let (cards, next) = run_edit(
        &registry,
        "second",
        Some(state),
        FileReply {
            before: Some(AFTER),
            requested: "last\n",
            after: "last\n",
            ..Default::default()
        },
    )
    .await;
    assert_eq!(cards.len(), 1);
    assert_eq!(next.turns[0], older);
    assert_files(&store, &next, Some(BEFORE), Some("last\n")).await;
}

#[tokio::test]
async fn history_diff_keeps_the_actual_change_when_line_endings_differ() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(store.clone(), &provider);
    let prefix = "unchanged line with text\n".repeat(1600);
    let before = format!("{prefix}old value\n").replace('\n', "\r\n");
    let after = format!("{prefix}new value\n");
    push_edit(&provider, "endings", "Write", &after);
    let (live, state) = run_edit(
        &registry,
        "endings",
        None,
        FileReply {
            before: Some(&before),
            requested: &after,
            after: &after,
            ..Default::default()
        },
    )
    .await;
    assert_files(&store, &state, Some(&before), Some(&after)).await;
    assert_eq!(replay(&store, &state).await, live);
    assert_eq!(live.len(), 1);
    let Some(pb::edit_result::Result::Success(card)) =
        live[0].result.as_ref().unwrap().result.as_ref()
    else {
        panic!("edit failed")
    };
    let diff = card.diff_string.as_ref().unwrap();
    assert!(
        diff.contains("-old value\n+new value\n") && !diff.contains("[truncated:"),
        "actual change missing: added={:?}, removed={:?}, bytes={}, truncated={}",
        card.lines_added,
        card.lines_removed,
        diff.len(),
        diff.contains("[truncated:")
    );
    assert_eq!((card.lines_added, card.lines_removed), (Some(1), Some(1)));
}

#[tokio::test]
async fn history_diff_shows_both_changes_around_an_oversized_context_line() {
    let context = "未改动".repeat(5000);
    let before = format!("old\n{context}\nold\n");
    let after = format!("new\n{context}\nnew\n");
    let diff = two_change_diff(&before, &after).await;
    assert!(diff.contains("@@ -1 +1 @@\n-old\n+new\n"));
    assert!(diff.contains("@@ -3 +3 @@\n-old\n+new\n"));
}

#[tokio::test]
async fn history_diff_keeps_the_change_immediately_after_a_long_line() {
    let common = "共同🙂".repeat(4100);
    let before = format!("{common}旧值{common}\nold\n");
    let after = format!("{common}新值{common}\nnew\n");
    let diff = two_change_diff(&before, &after).await;
    assert!(diff.len() <= 32 * 1024);
    assert!(diff.starts_with("@@ -1,2 +1,2 @@\n-"));
    assert!(diff.contains("旧值") && diff.contains("新值"));
    assert!(diff.contains("\n-old\n+") && diff.ends_with("\n+new\n"));
}

#[tokio::test]
async fn history_diff_keeps_a_short_change_after_an_oversized_replacement() {
    let long = "相同".repeat(6000);
    let before = format!("{long}旧值{long}\nkeep\nold\n");
    let after = format!("{long}新值{long}\nkeep\nnew\n");
    let diff = two_change_diff(&before, &after).await;
    assert!(diff.len() <= 32 * 1024);
    assert!(diff.contains("旧值") && diff.contains("新值"));
    assert!(diff.ends_with("\n@@ -3 +3 @@\n-old\n+new\n"));
}

async fn two_change_diff(before: &str, after: &str) -> String {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(store.clone(), &provider);
    push_edit(&provider, "context", "Write", after);
    let (live, state) = run_edit(
        &registry,
        "context",
        None,
        FileReply {
            before: Some(before),
            requested: after,
            after,
            ..Default::default()
        },
    )
    .await;
    assert_files(&store, &state, Some(before), Some(after)).await;
    assert_eq!(replay(&store, &state).await, live);
    let Some(pb::edit_result::Result::Success(card)) =
        live[0].result.as_ref().unwrap().result.as_ref()
    else {
        panic!("expected edit success")
    };
    assert_eq!((card.lines_added, card.lines_removed), (Some(2), Some(2)));
    assert!(live[0].args.as_ref().unwrap().stream_content.is_none());
    card.diff_string.clone().unwrap()
}

#[tokio::test]
async fn client_line_ending_conversion_keeps_original_snapshots_without_phantom_edits() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(store.clone(), &provider);
    let before = "- first\n+ 第二行\nthird\n";
    let after = "- first\r\n+ 第二行\rthird\r\n";
    push_edit(&provider, "format", "Write", before);
    let (live, state) = run_edit(
        &registry,
        "format",
        None,
        FileReply {
            before: Some(before),
            requested: before,
            after,
            ..Default::default()
        },
    )
    .await;
    assert_files(&store, &state, Some(before), Some(after)).await;
    assert_eq!(replay(&store, &state).await, live);
    let Some(pb::edit_result::Result::Success(card)) =
        live[0].result.as_ref().unwrap().result.as_ref()
    else {
        panic!("edit failed")
    };
    assert_eq!((card.lines_added, card.lines_removed), (Some(0), Some(0)));
    assert_eq!(card.diff_string.as_deref(), Some(""));
    // Cursor would parse the +/- prefixed source as a diff when the real diff is empty.
    assert!(live[0].args.as_ref().unwrap().stream_content.is_none());
}

#[tokio::test]
async fn missing_write_receipt_path_keeps_the_edit_and_its_original_file_together() {
    check_receipt_path("Write", "", PATH).await;
}

#[tokio::test]
async fn blank_delete_receipt_path_tracks_the_requested_file() {
    check_receipt_path("Delete", " \u{feff}\t", PATH).await;
}

#[tokio::test]
async fn supplied_receipt_path_keeps_the_client_resolved_location() {
    for tool in ["Write", "Delete"] {
        check_receipt_path(tool, "/resolved/file.txt", "/resolved/file.txt").await;
    }
}

async fn check_receipt_path(tool: &str, path: &str, expected: &str) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let registry = registry(store.clone(), &provider);
    push_edit(&provider, "receipt", tool, AFTER);
    let (live, state) = run_edit(
        &registry,
        "receipt",
        None,
        FileReply {
            path,
            ..Default::default()
        },
    )
    .await;
    assert_eq!(state.file_states_v2.len(), 1);
    let file = state
        .file_states_v2
        .get(expected)
        .expect("Review used the wrong path");
    assert_eq!(
        file.initial_content.as_deref(),
        Some(BlobId::digest(BEFORE.as_bytes()).as_bytes().as_slice())
    );
    if tool == "Write" {
        assert_eq!(
            file.content.as_deref(),
            Some(BlobId::digest(AFTER.as_bytes()).as_bytes().as_slice())
        );
        assert_eq!(live, replay(&store, &state).await);
        let Some(pb::edit_result::Result::Success(success)) =
            &live[0].result.as_ref().unwrap().result
        else {
            panic!("edit success")
        };
        assert_eq!(success.path, expected);
        let summary = format!("Wrote contents to {expected}");
        assert!(provider.requests()[1].history.iter().any(|m| {
            matches!(&m.content, cursor_server::model::ProjectedContent::ToolResult(r)
                if r.content == summary)
        }));
    } else {
        assert!(file.content.is_none());
        let summary = format!("delete success path={expected}");
        assert!(provider.requests()[1].history.iter().any(|m| {
            matches!(&m.content, cursor_server::model::ProjectedContent::ToolResult(r)
                if r.content.contains(&summary))
        }));
    }
}

#[tokio::test]
async fn review_keeps_one_windows_original_when_the_client_changes_path_spelling() {
    for (first, next) in [
        (r"C:\项目 目录\file.txt", "c:/项目 目录/file.txt"),
        (
            r"\\host\share\notes\file.txt",
            r"\\host\share/notes/file.txt",
        ),
    ] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        push_edit(&provider, "seed", "Write", AFTER);
        let start = registry(store.clone(), &provider);
        let (_, state) = run_edit(
            &start,
            "seed",
            None,
            FileReply {
                path: first,
                ..Default::default()
            },
        )
        .await;
        start.shutdown().await;
        let resumed = registry(store, &provider);
        push_edit(&provider, "remove", "Delete", "");
        let (_, deleted) = run_edit(
            &resumed,
            "remove",
            Some(state),
            FileReply {
                path: next,
                before: Some(AFTER),
                ..Default::default()
            },
        )
        .await;
        assert_eq!(deleted.file_states_v2.len(), 1);
        let file = deleted.file_states_v2.get(first).unwrap();
        assert_eq!(
            file.initial_content.as_deref(),
            Some(BlobId::digest(BEFORE.as_bytes()).as_bytes().as_slice())
        );
        assert!(file.content.is_none());
        resumed.shutdown().await;
    }
}

#[tokio::test]
async fn review_does_not_invent_a_baseline_after_an_unknown_windows_delete() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let first = registry(store.clone(), &provider);
    push_edit(&provider, "delete-unknown", "Delete", "");
    let (_, deleted) = run_edit(
        &first,
        "delete-unknown",
        None,
        FileReply {
            path: r"D:\notes\file.md",
            before: Some(""),
            delete_size: Some(512),
            ..Default::default()
        },
    )
    .await;
    assert!(deleted.file_states_v2.is_empty());
    first.shutdown().await;
    let resumed = registry(store, &provider);
    push_edit(&provider, "recreate", "Write", AFTER);
    let (_, recreated) = run_edit(
        &resumed,
        "recreate",
        None,
        FileReply {
            path: "d:/notes/file.md",
            before: None,
            ..Default::default()
        },
    )
    .await;
    assert!(recreated.file_states_v2.is_empty());
    resumed.shutdown().await;
}

#[tokio::test]
async fn review_tracks_create_edit_delete_recreate_without_inventing_an_initial_file() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut state = None;
    for (id, name, before, after) in [
        ("create", "Write", None, Some("first\n")),
        ("modify", "Write", Some("first\n"), Some("second\n")),
        ("delete", "Delete", Some("second\n"), None),
        ("recreate", "Write", None, Some("third\n")),
    ] {
        let text = after.unwrap_or_default();
        push_edit(&provider, id, name, text);
        let registry = registry(store.clone(), &provider);
        // The second turn deliberately omits the client checkpoint: recovery
        // must use the durable server checkpoint, including the absent baseline.
        let incoming = if id == "modify" { None } else { state };
        let (_, next) = run_edit(
            &registry,
            id,
            incoming,
            FileReply {
                before,
                requested: text,
                after: text,
                ..Default::default()
            },
        )
        .await;
        assert_files(&store, &next, None, after).await;
        state = Some(next);
    }
}

#[tokio::test]
async fn review_keeps_complete_original_and_actual_written_content_across_later_edits() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let before = format!("{}tail\r\n", "original\r\n".repeat(8000));
    let after = format!("{}formatted\n", "changed\n".repeat(8000));
    push_edit(&provider, "large", "Write", "unformatted");
    let first_registry = registry(store.clone(), &provider);
    let (live, first) = run_edit(
        &first_registry,
        "large",
        None,
        FileReply {
            before: Some(&before),
            requested: "unformatted",
            after: &after,
            ..Default::default()
        },
    )
    .await;
    assert_files(&store, &first, Some(&before), Some(&after)).await;
    let recovery_bytes: i64 = sqlx::query_scalar(
        "SELECT length(CAST(file_change AS BLOB)) FROM cursor_tool_completions WHERE call_id = 'call-large'",
    )
    .fetch_one(store.pool())
    .await
    .unwrap();
    assert!(
        recovery_bytes < 512,
        "recovery duplicated file snapshots in {recovery_bytes} bytes"
    );
    let Some(pb::edit_result::Result::Success(card)) =
        live[0].result.as_ref().unwrap().result.as_ref()
    else {
        panic!("success")
    };
    assert!(card.before_full_file_content.is_none());
    assert!(card.after_full_file_content.is_empty());
    assert_eq!(
        (card.lines_added, card.lines_removed),
        (Some(8001), Some(8001))
    );
    let diff = card.diff_string.as_deref().unwrap();
    assert!(diff.len() <= 32 * 1024);
    assert!(diff.contains("-original\n") && diff.contains("+changed\n"));
    assert!(diff.contains("[truncated"));
    assert!(provider.requests()[1].history.iter().any(|m| {
        matches!(&m.content, cursor_server::model::ProjectedContent::ToolResult(r)
            if r.content == format!("Wrote contents to {PATH}"))
    }));
    push_edit(&provider, "later", "Write", "last\n");
    let registry = registry(store.clone(), &provider);
    let (_, second) = run_edit(
        &registry,
        "later",
        Some(first.clone()),
        FileReply {
            before: Some(&after),
            requested: "last\n",
            after: "last\n",
            ..Default::default()
        },
    )
    .await;
    assert_files(&store, &second, Some(&before), Some("last\n")).await;
    assert_files(&store, &first, Some(&before), Some(&after)).await;
}

#[tokio::test]
async fn failed_writes_and_deletes_never_register_file_changes() {
    for name in ["Write", "Delete"] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        push_edit(&provider, "failed-first", name, AFTER);
        let first_registry = registry(store.clone(), &provider);
        let (_, first) = run_edit(
            &first_registry,
            "failed-first",
            None,
            FileReply {
                fail: true,
                ..Default::default()
            },
        )
        .await;
        assert!(first.file_states_v2.is_empty());
        push_edit(&provider, "seed", "Write", AFTER);
        let registry = registry(store.clone(), &provider);
        let (_, seed) = run_edit(
            &registry,
            "seed",
            Some(first),
            FileReply {
                before: Some(""),
                ..Default::default()
            },
        )
        .await;
        assert_files(&store, &seed, Some(""), Some(AFTER)).await;
        push_edit(&provider, "failed-next", name, "refused");
        let (_, next) = run_edit(
            &registry,
            "failed-next",
            Some(seed.clone()),
            FileReply {
                requested: "refused",
                fail: true,
                ..Default::default()
            },
        )
        .await;
        assert_eq!(next.file_states_v2, seed.file_states_v2);
    }
}

#[tokio::test]
async fn review_snapshots_survive_manual_summary_and_statistics_cleanup() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    push_edit(&provider, "before-summary", "Write", AFTER);
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "summary-model".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("edited the history file".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let registry = registry(store.clone(), &provider);
    let (_, initial) = run_edit(&registry, "before-summary", None, FileReply::default()).await;
    let summarized = client::summarize(&registry, Some(initial.clone())).await;
    assert_eq!(
        summarized.self_summary_count,
        initial.self_summary_count + 1
    );
    assert_eq!(summarized.file_states_v2, initial.file_states_v2);
    store.clear_statistics_storage().await.unwrap();
    assert_files(&store, &summarized, Some(BEFORE), Some(AFTER)).await;
    assert_files(&store, &initial, Some(BEFORE), Some(AFTER)).await;
}

#[tokio::test]
async fn manual_summary_archives_the_committed_edit_after_a_missing_display_write() {
    summarize_recovered_edit(false).await;
}

#[tokio::test]
async fn missing_summary_projection_still_recovers_the_previous_edit() {
    summarize_recovered_edit(true).await;
}

async fn summarize_recovered_edit(lose_summary: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    push_edit(&provider, "edit", "Write", AFTER);
    for text in ["summary of the edit", "continued"] {
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: text.into(),
            },
            ModelEvent::TextStart,
            ModelEvent::TextDelta(text.into()),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]);
    }
    let first = registry(store.clone(), &provider);
    let (cards, committed) = run_edit(&first, "edit", None, FileReply::default()).await;
    first.shutdown().await;
    // Keep the canonical branch, but only the pre-edit Cursor state.
    sqlx::query("DELETE FROM cursor_checkpoints WHERE checkpoint_id >= (SELECT committed_checkpoint_id FROM tool_round_calls WHERE call_id = 'call-edit')")
        .execute(store.pool()).await.unwrap();
    let second = registry(store.clone(), &provider);
    let mut state = client::summarize(&second, None).await;
    second.shutdown().await;
    if lose_summary {
        sqlx::query("DELETE FROM cursor_checkpoints WHERE checkpoint_id IN (SELECT checkpoint_id FROM conversation_checkpoints WHERE compacted_from_checkpoint_id IS NOT NULL)")
            .execute(store.pool()).await.unwrap();
        let reopened = registry(store.clone(), &provider);
        let (repeated, restored) = run_edit(&reopened, "later", None, FileReply::default()).await;
        assert!(repeated.is_empty());
        state = restored;
        reopened.shutdown().await;
    }
    assert_eq!(replay(&store, &state).await, cards);
    assert_files(&store, &state, Some(BEFORE), Some(AFTER)).await;
    assert_eq!(state.summary_archives.len(), 1);
    let id = BlobId::from_bytes(&state.summary_archives[0]).unwrap();
    let bytes = store.get_blob(&id).await.unwrap().unwrap();
    let archive = pb::ConversationSummaryArchive::decode(bytes.as_slice()).unwrap();
    assert_eq!(
        archive.summarized_messages,
        committed.root_prompt_messages_json[1..]
    );
    assert_eq!(provider.requests().len(), 3 + usize::from(lose_summary));
}

#[tokio::test]
async fn deleted_file_without_original_text_does_not_invent_an_empty_baseline() {
    for tracked in [false, true] {
        let (_directory, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        let registry = registry(store.clone(), &provider);
        let state = if tracked {
            push_edit(&provider, "seed", "Write", AFTER);
            Some(
                run_edit(&registry, "seed", None, FileReply::default())
                    .await
                    .1,
            )
        } else {
            None
        };
        push_edit(&provider, "delete-unavailable", "Delete", "");
        let (_, deleted) = run_edit(
            &registry,
            "delete-unavailable",
            state,
            FileReply {
                before: Some(""),
                delete_size: Some(100_000),
                ..Default::default()
            },
        )
        .await;
        if tracked {
            assert_files(&store, &deleted, Some(BEFORE), None).await;
        } else {
            assert!(
                deleted.file_states_v2.is_empty(),
                "unknown original text is not an empty file"
            );
        }
    }
}

#[tokio::test]
async fn cancelling_restored_review_delivery_keeps_the_settled_edit_for_retry() {
    cancel_and_retry(false).await;
}

#[tokio::test]
async fn cancelling_restored_turn_before_ack_retries_the_card_without_rewriting() {
    cancel_and_retry(true).await;
}

async fn cancel_and_retry(cancel_turn: bool) {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    push_edit(&provider, "settled", "Write", AFTER);
    let first = registry(store.clone(), &provider);
    let (cards, saved) = run_edit(&first, "settled", None, FileReply::default()).await;
    first.shutdown().await;

    let next = registry(store.clone(), &provider);
    let original = BlobId::digest(BEFORE.as_bytes());
    let target: &[u8] = if cancel_turn {
        &saved.turns[0]
    } else {
        original.as_bytes()
    };
    client::cancel_recovery(&next, target).await;
    assert_eq!(provider.requests().len(), 2);
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "retry-after-cancel".into(),
        },
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let (edits, recovered) = run_edit(&next, "retry", None, FileReply::default()).await;
    assert!(edits.is_empty());
    assert_eq!(recovered.file_states_v2, saved.file_states_v2);
    assert_eq!(replay(&store, &recovered).await, cards);
    assert_eq!(provider.requests().len(), 3);
    next.shutdown().await;
}

#[tokio::test]
async fn completed_edit_survives_disconnect_before_checkpoint_blob_acknowledgement() {
    exercise_disconnect(false, false).await;
}

#[tokio::test]
async fn completed_edit_survives_disconnect_while_another_tool_is_pending() {
    exercise_disconnect(true, false).await;
}

#[tokio::test]
async fn pending_resume_recovers_write_and_review_before_blob_ack() {
    exercise_disconnect(false, true).await;
}

#[tokio::test]
async fn pending_resume_only_executes_the_unfinished_read_after_write() {
    exercise_disconnect(true, true).await;
}

async fn exercise_disconnect(partial_batch: bool, pending_resume: bool) {
    let (directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    if partial_batch {
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: "partial-batch".into(),
            },
            ModelEvent::ToolCallStart {
                index: 0,
                call_id: "call-disconnect".into(),
                name: "Write".into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index: 0,
                delta: json!({"path": PATH, "contents": AFTER}).to_string(),
            },
            ModelEvent::ToolCallEnd { index: 0 },
            ModelEvent::ToolCallStart {
                index: 1,
                call_id: "pending-read".into(),
                name: "Read".into(),
            },
            ModelEvent::ToolCallArgumentsDelta {
                index: 1,
                delta: json!({"path": "/isolated/pending.txt"}).to_string(),
            },
            ModelEvent::ToolCallEnd { index: 1 },
            ModelEvent::Done(FinishReason::ToolUse),
        ]);
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: "resumed".into(),
            },
            ModelEvent::Done(FinishReason::Stop),
        ]);
    } else {
        push_edit(&provider, "disconnect", "Write", AFTER);
    }
    let first_registry = registry(store.clone(), &provider);
    let (completed, stale) = client::disconnect_after_edit(&first_registry, partial_batch).await;
    assert_eq!(completed.len(), 1);
    assert_eq!(stale.pending_tool_calls.len(), 1);
    assert!(!stale.file_states_v2.contains_key(PATH));
    assert_eq!(
        provider.requests().len(),
        1,
        "second model call must wait for checkpoint ACK"
    );
    first_registry.shutdown().await;
    drop(first_registry);
    drop(store);
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let next_registry = registry(reopened.clone(), &provider);
    client::cancel_recovery(&next_registry, BlobId::digest(BEFORE.as_bytes()).as_bytes()).await;
    assert_eq!(
        provider.requests().len(),
        1,
        "cancelled recovery cannot call the model"
    );
    let (repeated, recovered) = run_edit(
        &next_registry,
        "after-disconnect",
        pending_resume.then(|| stale.clone()),
        FileReply::default(),
    )
    .await;
    assert!(
        repeated.is_empty(),
        "completed file writes must not execute twice"
    );
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    if pending_resume && partial_batch {
        assert_eq!(
            requests[1]
                .history
                .iter()
                .filter(|m| matches!(&m.content,
            cursor_server::model::ProjectedContent::ToolResult(r)
                if r.call_id == "pending-read" && !r.is_error))
                .count(),
            1
        );
    }
    assert!(
        requests[1]
            .history
            .iter()
            .any(|message| matches!(&message.content,
                cursor_server::model::ProjectedContent::ToolResult(result)
                    if result.call_id == "call-disconnect" && !result.is_error
            )),
        "completed result must be retained for the model"
    );
    assert_eq!(
        recovered.turns.len(),
        stale.turns.len() + usize::from(!pending_resume),
        "recover inside the existing turn, even with protobuf map fields"
    );
    assert_files(&reopened, &recovered, Some(BEFORE), Some(AFTER)).await;
    assert_eq!(replay(&reopened, &recovered).await, completed);
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "resumed-again".into(),
        },
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let (_, again) = run_edit(&next_registry, "resume-again", None, FileReply::default()).await;
    assert_eq!(
        replay(&reopened, &again).await,
        completed,
        "recovery must not duplicate cards"
    );
    assert_files(&reopened, &again, Some(BEFORE), Some(AFTER)).await;
    next_registry.shutdown().await;
}

#[tokio::test]
async fn unknown_deleted_baseline_stays_unknown_after_recreate_and_reopen() {
    for (client_checkpoint, summarized) in
        [(false, false), (true, false), (false, true), (true, true)]
    {
        let (directory, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        push_edit(&provider, "unknown-delete", "Delete", "");
        let first_registry = registry(store.clone(), &provider);
        let (_, mut deleted) = run_edit(
            &first_registry,
            "unknown-delete",
            None,
            FileReply {
                before: Some(""),
                delete_size: Some(100_000),
                ..Default::default()
            },
        )
        .await;
        assert!(deleted.file_states_v2.is_empty());
        if summarized {
            provider.push(vec![
                ModelEvent::Start {
                    model_call_id: "unknown-summary".into(),
                },
                ModelEvent::TextStart,
                ModelEvent::TextDelta("Deleted a file whose original was unavailable".into()),
                ModelEvent::TextEnd,
                ModelEvent::Done(FinishReason::Stop),
            ]);
            deleted = client::summarize(&first_registry, Some(deleted)).await;
            store.clear_statistics_storage().await.unwrap();
        }
        first_registry.shutdown().await;
        drop(first_registry);
        drop(store);
        let reopened = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("test.db").display()
        ))
        .await
        .unwrap();
        let next_registry = registry(reopened.clone(), &provider);
        push_edit(&provider, "recreated-after-unknown", "Write", AFTER);
        let (_, recreated) = run_edit(
            &next_registry,
            "recreated-after-unknown",
            client_checkpoint.then_some(deleted),
            FileReply {
                before: None,
                ..Default::default()
            },
        )
        .await;
        assert!(
            !recreated.file_states_v2.contains_key(PATH),
            "unknown original content must not become an absent-file baseline after recreate"
        );
        assert_eq!(
            replay(&reopened, &recreated).await.len(),
            1,
            "keep the actual edit card"
        );
        push_edit(&provider, "modified-after-unknown", "Write", "later");
        let (_, modified) = run_edit(
            &next_registry,
            "modified-after-unknown",
            Some(recreated),
            FileReply {
                before: Some(AFTER),
                requested: "later",
                after: "later",
                ..Default::default()
            },
        )
        .await;
        assert!(
            !modified.file_states_v2.contains_key(PATH),
            "later text cannot supply the original baseline"
        );
        next_registry.shutdown().await;
    }
}
