//! Feed the Task encoder's path references back through child request admission.
use super::*;
use cursor_server::{
    cursor::tools::{codec, runtime::ExecContext},
    model::{ContentPart, ProjectedContent, ToolCall},
};

#[tokio::test]
async fn idless_child_preserves_original_text_when_inline_and_blob_encodings_switch() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut previous = Vec::new();
    for (i, (body, inline, turns)) in [
        ("\u{feff}FIRST", true, 1),
        ("\u{feff}FIRST", false, 1),
        ("\u{feff}\u{feff}FIRST", false, 2),
        ("\u{feff}\u{feff}FIRST", true, 2),
        ("FI\u{feff}RST", true, 3),
    ]
    .into_iter()
    .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        let mut assign = |user: &mut pb::UserMessage, value: &str, inline: bool| {
            if inline {
                user.text = value.into();
            } else {
                let id = BlobId::digest(value.as_bytes()).as_bytes().to_vec();
                user.text.clear();
                user.text_blob_id = Some(id.clone());
                req.pre_fetched_blobs.push(pb::PreFetchedBlob {
                    id,
                    value: value.into(),
                });
            }
        };
        assign(action.user_message.as_mut().unwrap(), body, inline);
        let mut note = pb::UserMessage {
            message_id: "intro".into(),
            ..Default::default()
        };
        assign(&mut note, "\u{feff}INTRO", !inline);
        action.prepend_user_messages.push(note);
        let client = registry(&store, &provider);
        let state = complete(&client, &provider, &format!("text-{i}"), &[], input).await;
        client.shutdown().await;
        let history = provider.requests().pop().unwrap().history;
        assert_eq!(state.turns.len(), turns, "input {i}");
        assert!(history.starts_with(&previous));
        assert_eq!(history == previous, i == 1 || i == 3);
        let text = serde_json::to_string(&history).unwrap();
        assert!(text.contains("\u{feff}FIRST"));
        assert_eq!(text.matches("INTRO").count(), 1);
        previous = history;
    }
}

#[tokio::test]
async fn idless_child_keeps_distinct_notes_with_equal_text_across_restarts() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut previous = Vec::new();
    for (i, note) in ["note-a", "note-a", "note-b", "note-b"]
        .into_iter()
        .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.prepend_user_messages.push(pb::UserMessage {
            message_id: note.into(),
            text: "FOLLOW_THIS_NOTE".into(),
            ..Default::default()
        });
        let registry = registry(&store, &provider);
        let state = complete(&registry, &provider, &format!("note-{i}"), &[], input).await;
        registry.shutdown().await;
        let history = provider.requests().pop().unwrap().history;
        assert_eq!(state.turns.len(), 1 + i / 2, "input {i}");
        assert!(history.starts_with(&previous));
        assert_eq!(history == previous, i % 2 == 1);
        assert_eq!(
            serde_json::to_string(&history)
                .unwrap()
                .matches("FOLLOW_THIS_NOTE")
                .count(),
            1 + i / 2
        );
        previous = history;
    }
}

#[tokio::test]
async fn later_standalone_delivery_does_not_change_an_idless_retry() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut input = run("", None);
    let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action.prepend_user_messages.push(pb::UserMessage {
        message_id: "shared-id".into(),
        text: "ORIGINAL_NOTE".into(),
        ..Default::default()
    });
    for (name, request, turns) in [
        ("original", input.clone(), 1),
        ("standalone", run("shared-id", None), 2),
        ("retry", input, 1),
    ] {
        let client = registry(&store, &provider);
        let state = complete(&client, &provider, name, &[], request).await;
        client.shutdown().await;
        assert_eq!(state.turns.len(), turns, "{name}");
    }
    let calls = provider.requests();
    assert!(calls[1].history.starts_with(&calls[0].history));
    assert_eq!(calls[0].history, calls[2].history);
}

#[tokio::test]
async fn idless_child_uses_only_new_notes_from_the_selected_checkpoint() {
    check_saved_note(fixtures::ClientCheckpoint::Supplied).await;
}

#[tokio::test]
async fn idless_child_skips_standalone_messages_on_the_local_head() {
    check_saved_note(fixtures::ClientCheckpoint::Omitted).await;
}

#[tokio::test]
async fn idless_child_skips_standalone_messages_with_an_empty_checkpoint() {
    check_saved_note(fixtures::ClientCheckpoint::Empty).await;
}

async fn check_saved_note(checkpoint: fixtures::ClientCheckpoint) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let first = registry(&store, &provider);
    let state = complete(&first, &provider, "first", &[], run("saved", None)).await;
    first.shutdown().await;
    let mut previous = provider.requests().pop().unwrap().history;
    for (i, form) in ["missing", "inline", "omitted", "image"]
        .into_iter()
        .enumerate()
    {
        let mut input = run("", checkpoint.send(state.clone()));
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        let missing = BlobId::digest(b"unavailable").as_bytes().to_vec();
        let mut old = pb::UserMessage {
            message_id: "saved".into(),
            ..Default::default()
        };
        match form {
            "missing" => old.text_blob_id = Some(missing),
            "inline" => old.text = "STALE_NOTE".into(),
            "image" => {
                old.selected_context = Some(pb::SelectedContext {
                    selected_images: vec![pb::SelectedImage {
                        mime_type: "image/png".into(),
                        data_or_blob_id: Some(pb::selected_image::DataOrBlobId::BlobId(missing)),
                        ..Default::default()
                    }],
                    ..Default::default()
                });
            }
            _ => {}
        }
        if form != "omitted" {
            action.prepend_user_messages.push(old);
        }
        action.prepend_user_messages.push(pb::UserMessage {
            message_id: "fresh".into(),
            text: "NEW_NOTE".into(),
            ..Default::default()
        });
        let next = registry(&store, &provider);
        let updated = complete(&next, &provider, form, &[], input).await;
        next.shutdown().await;
        let history = provider.requests().pop().unwrap().history;
        assert_eq!(updated.turns.len(), 2);
        assert!(updated.turns.starts_with(&state.turns));
        assert!(history.starts_with(&previous));
        assert_eq!(history == previous, i != 0);
        let text = serde_json::to_string(&history).unwrap();
        assert_eq!(text.matches("NEW_NOTE").count(), 1);
        assert!(!text.contains("STALE_NOTE"));
        previous = history;
    }
}

#[tokio::test]
async fn idless_child_uses_the_selection_and_images_on_unconfirmed_notes() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut previous = Vec::new();
    for (i, (extra, image, turns)) in [
        ("NOTE_A", b"1", 1),
        ("NOTE_A", b"1", 1),
        ("NOTE_B", b"1", 2),
        ("NOTE_B", b"2", 3),
        ("NOTE_B", b"2", 3),
    ]
    .into_iter()
    .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.prepend_user_messages.push(pb::UserMessage {
            selected_context: Some(pb::SelectedContext {
                extra_context: vec![extra.into()],
                selected_images: vec![pb::SelectedImage {
                    mime_type: "image/png".into(),
                    data_or_blob_id: Some(pb::selected_image::DataOrBlobId::Data(image.to_vec())),
                    ..Default::default()
                }],
                ..Default::default()
            }),
            ..Default::default()
        });
        let registry = registry(&store, &provider);
        let state = complete(&registry, &provider, &format!("attachment-{i}"), &[], input).await;
        registry.shutdown().await;
        let history = provider.requests().pop().unwrap().history;
        assert_eq!(state.turns.len(), turns);
        assert!(history.starts_with(&previous));
        assert_eq!(history == previous, matches!(i, 1 | 4));
        let ProjectedContent::Parts(parts) = &history.last().unwrap().content else {
            unreachable!()
        };
        assert!(
            matches!(&parts[..], [ContentPart::Text { text }, ContentPart::Image { data, .. }] if text.contains(extra) && data == image)
        );
        previous = history;
    }
}

#[tokio::test]
async fn idless_child_uses_resolved_text_for_turns_and_retries() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut previous = vec![];
    for (i, (body, preface, inline, turns)) in [
        ("检查前端", "first", false, 1),
        ("检查前端", "first", true, 1),
        ("检查后端", "first", false, 2),
        ("检查后端", "second", false, 3),
        ("检查后端", "second", true, 3),
    ]
    .into_iter()
    .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        let mut set_text = |user: &mut pb::UserMessage, value: &str| {
            if inline {
                user.text = value.into();
                // Inline text wins even when the client left an unrelated reference.
                user.text_blob_id = Some(vec![1]);
            } else {
                user.text.clear();
                let id = BlobId::digest(value.as_bytes()).as_bytes().to_vec();
                user.text_blob_id = Some(id.clone());
                req.pre_fetched_blobs.push(pb::PreFetchedBlob {
                    id,
                    value: value.as_bytes().to_vec(),
                });
            }
        };
        set_text(action.user_message.as_mut().unwrap(), body);
        let mut prepended = pb::UserMessage::default();
        set_text(&mut prepended, preface);
        action.prepend_user_messages.push(prepended);
        let registry = registry(&store, &provider);
        let uid = format!("text-{i}");
        let state = complete(&registry, &provider, &uid, &[], input).await;
        registry.shutdown().await;
        assert_eq!(state.turns.len(), turns, "{uid}");
        let history = provider.requests().last().unwrap().history.clone();
        assert!(history.starts_with(&previous), "{uid}");
        assert_eq!(history == previous, inline, "{uid}");
        let ProjectedContent::Parts(parts) = &history.last().unwrap().content else {
            panic!()
        };
        let [ContentPart::Text { text }] = parts.as_slice() else {
            panic!()
        };
        assert!(
            text.contains(body) && text.contains(preface),
            "{uid}: {text}"
        );
        previous = history;
    }
}

#[tokio::test]
async fn fresh_child_recovers_only_verified_attachments_before_their_message() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let first = registry(&store, &provider);
    let mut input = run("with-image", None);
    let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let mut supply = |data: &[u8]| {
        let id = BlobId::digest(data).as_bytes().to_vec();
        req.pre_fetched_blobs.push(pb::PreFetchedBlob {
            id: id.clone(),
            value: data.to_vec(),
        });
        id
    };
    let image = supply(b"test image");
    let note = supply(b"selected note");
    let inline = BlobId::digest(b"mirrored text").as_bytes().to_vec();
    let unused = supply(b"unrelated file");
    let cached = store
        .put_blob(b"cache only", &[])
        .await
        .unwrap()
        .as_bytes()
        .to_vec();
    let user = action.user_message.as_mut().unwrap();
    user.text_blob_id = Some(unused.clone());
    user.selected_context = Some(pb::SelectedContext {
        selected_images: vec![pb::SelectedImage {
            mime_type: "image/png".into(),
            data_or_blob_id: Some(pb::selected_image::DataOrBlobId::BlobId(image.clone())),
            ..Default::default()
        }],
        extra_context: vec!["mirrored text".into()],
        extra_context_entries: [note.clone(), note.clone(), cached.clone(), inline.clone()]
            .into_iter()
            .map(|id| pb::ExtraContextEntry {
                data_or_blob_id: Some(pb::extra_context_entry::DataOrBlobId::BlobId(id)),
            })
            .collect(),
        ..Default::default()
    });
    let user_bytes = user.encode_to_vec();
    let user_id = BlobId::digest(&user_bytes).as_bytes().to_vec();
    let (initial, new) = collect_blobs(&first, &provider, "first", &[], input).await;
    first.shutdown().await;
    assert!(new.contains(&user_id));
    assert!(!new.contains(&image) && !new.contains(&note) && !new.contains(&inline));
    let next = registry(&store, &provider);
    let (restored, sent) = collect_blobs(&next, &provider, "fresh", &[], run("again", None)).await;
    let pos = |id: &Vec<u8>| sent.iter().position(|v| v == id).unwrap();
    for id in [&image, &note, &inline] {
        assert_eq!(sent.iter().filter(|v| *v == id).count(), 1);
        assert!(pos(id) < pos(&user_id));
    }
    assert!(pos(&user_id) < pos(&initial.turns[0]));
    assert!(!sent.contains(&unused) && !sent.contains(&cached));
    let (_, known) =
        collect_blobs(&next, &provider, "known", &[], run("more", Some(restored))).await;
    assert!(!known.contains(&image) && !known.contains(&note) && !known.contains(&inline));

    // A prefetched user message is only the envelope. Its referenced
    // attachments still need to arrive before the turn is published.
    let mut resume = run("resume", None);
    let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut resume.message else {
        unreachable!()
    };
    req.pre_fetched_blobs.push(pb::PreFetchedBlob {
        id: user_id.clone(),
        value: user_bytes,
    });
    let (_, sent) = collect_blobs(&next, &provider, "prefetched", &[], resume).await;
    assert!(!sent.contains(&user_id) && !sent.contains(&unused) && !sent.contains(&cached));
    let turn = sent.iter().position(|id| id == &initial.turns[0]).unwrap();
    for id in [&image, &note, &inline] {
        assert_eq!(sent.iter().filter(|v| *v == id).count(), 1);
        assert!(sent[..turn].contains(id));
    }
    next.shutdown().await;
}

fn task_selection(paths: &[&str]) -> pb::SelectedContext {
    let arguments = serde_json::json!({"model":"child","prompt":"review","file_attachments":paths});
    let call = ToolCall {
        index: 0,
        name: "Task".into(),
        call_id: "task".into(),
        model_call_id: "model".into(),
        arguments_text: arguments.to_string(),
        arguments,
        argument_error: None,
    };
    let wire = codec::request(1, &call, &ExecContext::default()).unwrap();
    let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = wire.message else {
        unreachable!()
    };
    let Some(pb::exec_server_message::Message::SubagentArgs(args)) = exec.message else {
        unreachable!()
    };
    args.selected_context.unwrap()
}

#[test]
fn task_video_metadata_uses_the_client_filename_on_every_host() {
    for (path, name) in [
        (r"C:\项目\Demo 1.MP4", "Demo 1.MP4"),
        (r"\\host\share\录制.mov", "录制.mov"),
        (r"/work/name\part.webm", r"name\part.webm"),
    ] {
        let selected = task_selection(&[path]);
        let video = &selected.selected_videos[0];
        assert_eq!(video.path, path);
        assert_eq!(video.filename, name);
        assert!(video.materialize_to_filesystem);
    }
    let hidden = task_selection(&[r"C:\项目\.mp4"]);
    assert_eq!(hidden.selected_images[0].path, r"C:\项目\.mp4");
}

#[tokio::test]
async fn windows_rule_retries_keep_the_original_scope_and_distinguish_other_directories() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut prior = vec![];
    for (i, (path, scope, turns)) in [
        (r"C:\前端\AGENTS.md", r"C:\前端", 1),
        ("c:/前端/AGENTS.md", r"C:\前端", 1),
        ("c:/前端/AGENTS.md", "c:/前端", 1),
        ("c:/前端/AGENTS.md", "c:/后端", 2),
        ("c:/后端/AGENTS.md", "c:/后端", 3),
    ]
    .into_iter()
    .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.user_message.as_mut().unwrap().selected_context = Some(pb::SelectedContext {
            cursor_rules: vec![pb::SelectedCursorRule {
                rule: Some(pb::CursorRule {
                    full_path: path.into(),
                    scoped_to: vec![scope.into()],
                    content: r"Check C:\前端".into(),
                    ..Default::default()
                }),
            }],
            ..Default::default()
        });
        let registry = registry(&store, &provider);
        let state = complete(&registry, &provider, &format!("rules-{i}"), &[], input).await;
        registry.shutdown().await;
        let history = provider.requests().pop().unwrap().history;
        assert_eq!(state.turns.len(), turns, "case {i}");
        assert!(history.starts_with(&prior));
        assert_eq!(history == prior, matches!(i, 1 | 2));
        let history_text = serde_json::to_string(&history).unwrap();
        assert!(history_text.contains(r"C:\\前端\\AGENTS.md"));
        assert!(history_text.contains(r"<scope>C:\\前端</scope>"));
        assert_eq!(history_text.matches(r"Check C:\\前端").count(), turns);
        prior = history;
    }
}

#[tokio::test]
async fn windows_attachment_retries_preserve_the_original_paths_and_contents() {
    use pb::invocation_context::{ide_state::File, Data, IdeState};
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut prior = vec![];
    for (i, (image, file, contents, turns)) in [
        (r"C:\图\shot.png", r"\\host\share\main.rs", "first", 1),
        ("c:/图/shot.png", r"\\host\share\main.rs", "first", 1),
        ("c:/图/shot.png", "//host/share/main.rs", "first", 1),
        ("c:/图/shot.png", "//host/share/main.rs", "edited", 2),
        ("c:/图/Shot.png", "//host/share/main.rs", "edited", 3),
        ("D:/图/Shot.png", "//host/share/main.rs", "edited", 4),
    ]
    .into_iter()
    .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        let editor_name = if i == 0 {
            r"前端\src\lib.rs"
        } else {
            "前端/src/lib.rs"
        };
        let note_name = if i < 2 {
            r"共享\main.rs"
        } else {
            "共享/main.rs"
        };
        let mut selection = task_selection(&[image]);
        selection.invocation_context = Some(pb::InvocationContext {
            data: Some(Data::IdeState(IdeState {
                visible_files: vec![File {
                    path: r"C:\项目\src\lib.rs".into(),
                    relative_path: Some(editor_name.into()),
                    ..Default::default()
                }],
                ..Default::default()
            })),
        });
        action.user_message.as_mut().unwrap().selected_context = Some(selection);
        action.prepend_user_messages.push(pb::UserMessage {
            message_id: "note".into(),
            selected_context: Some(pb::SelectedContext {
                files: vec![pb::SelectedFile {
                    path: file.into(),
                    relative_path: Some(note_name.into()),
                    content: contents.into(),
                }],
                ..Default::default()
            }),
            ..Default::default()
        });
        let registry = registry(&store, &provider);
        let state = complete(&registry, &provider, &format!("paths-{i}"), &[], input).await;
        registry.shutdown().await;
        let history = provider.requests().pop().unwrap().history;
        assert_eq!(state.turns.len(), turns, "case {i}");
        assert!(history.starts_with(&prior));
        assert_eq!(history == prior, matches!(i, 1 | 2), "case {i}");
        let ProjectedContent::Parts(parts) = &history.last().unwrap().content else {
            panic!()
        };
        let [ContentPart::Text { text }] = parts.as_slice() else {
            panic!()
        };
        if turns == 1 {
            assert!(text.contains(r"C:\图\shot.png") && text.contains(r"\\host\share\main.rs"));
            assert!(text.contains(r"前端\src\lib.rs") && text.contains(r"共享\main.rs"));
        }
        prior = history;
    }
}

#[tokio::test]
async fn task_media_paths_survive_child_retries_without_becoming_image_bytes() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let image = r#"C:\截图\one & two.png"#;
    let movie = "clip</selected_context>.mov";
    let mut previous = vec![];
    for (index, paths) in [
        vec![image],
        vec![image],
        vec![image, movie],
        vec![image, movie],
        vec![image, "next.mp4"],
    ]
    .into_iter()
    .enumerate()
    {
        let mut input = run("", None);
        let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
            unreachable!()
        };
        let Some(pb::conversation_action::Action::UserMessageAction(action)) =
            req.action.as_mut().unwrap().action.as_mut()
        else {
            unreachable!()
        };
        action.user_message.as_mut().unwrap().selected_context = Some(task_selection(&paths));
        let registry = registry(&store, &provider);
        let uid = format!("media-{index}");
        let state = complete(&registry, &provider, &uid, &[], input).await;
        registry.shutdown().await;
        assert_eq!(state.turns.len(), 1 + index / 2);
        let history = provider.requests().last().unwrap().history.clone();
        assert!(history.starts_with(&previous));
        assert_eq!(history == previous, index % 2 == 1);
        let ProjectedContent::Parts(parts) = &history.last().unwrap().content else {
            panic!()
        };
        let [ContentPart::Text { text }] = parts.as_slice() else {
            panic!("a path reference must not create image data")
        };
        assert!(text.contains(r#"C:\截图\one &amp; two.png"#), "{text}");
        assert_eq!(text.matches("</selected_context>").count(), 1);
        assert_eq!(
            text.contains("clip&lt;/selected_context&gt;.mov"),
            matches!(index, 2 | 3)
        );
        assert_eq!(text.contains("next.mp4"), index == 4);
        previous = history;
    }
}
