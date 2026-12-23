//! Feed the Task encoder's path references back through child request admission.
use super::*;
use cursor_server::{
    cursor::tools::{codec, runtime::ExecContext},
    model::{ContentPart, ProjectedContent, ToolCall},
};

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
