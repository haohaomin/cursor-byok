//! Check idless child retries against the notes committed on the selected branch.
use super::*;

fn batch_action(input: &mut pb::AgentClientMessage) -> &mut pb::UserMessageAction {
    let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut input.message else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    action
}

fn child_batch(question: &str, notes: &[(&str, &str)]) -> pb::AgentClientMessage {
    let mut input = run("", None);
    let action = batch_action(&mut input);
    action.user_message.as_mut().unwrap().text = question.into();
    action.prepend_user_messages = notes
        .iter()
        .map(|&(id, text)| pb::UserMessage {
            message_id: id.into(),
            text: text.into(),
            ..Default::default()
        })
        .collect();
    input
}

#[tokio::test]
async fn a_previously_prepended_note_cannot_create_another_child_turn_on_reconnect() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let old = ("old", "SEED_NOTE");
    let mut previous = Vec::new();
    for (index, (input, turns)) in [
        (child_batch("seed", &[old]), 1),
        (child_batch("SECOND", &[]), 2),
        (child_batch("SECOND", &[old]), 2),
        (child_batch("SECOND", &[("old", "STALE_TEXT")]), 2),
        (child_batch("THIRD", &[old]), 3),
        (child_batch("THIRD", &[]), 3),
    ]
    .into_iter()
    .enumerate()
    {
        let client = registry(&store, &provider);
        let state = complete(
            &client,
            &provider,
            &format!("reconnect-{index}"),
            &[],
            input,
        )
        .await;
        client.shutdown().await;
        let history = provider.requests().pop().unwrap().history;
        assert_eq!(state.turns.len(), turns, "request {index}");
        assert!(history.starts_with(&previous));
        assert_eq!(history == previous, matches!(index, 2 | 3 | 5));
        let text = serde_json::to_string(&history).unwrap();
        assert_eq!(text.matches("SEED_NOTE").count(), 1);
        assert!(!text.contains("STALE_TEXT"));
        previous = history;
    }
}

#[tokio::test]
async fn reconnect_matches_only_the_batch_that_delivered_the_child_notes() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let old = ("old", "OLD_INSTRUCTION");
    let a = ("a", "FIRST_FRESH");
    let b = ("b", "SECOND_FRESH");
    let mut previous = Vec::new();
    for (index, (input, turns)) in [
        (child_batch("seed", &[old]), 1),
        (child_batch("repeat", &[a, b]), 2),
        (child_batch("repeat", &[a, old, b]), 2),
        (
            child_batch("repeat", &[old, a, b, ("c", "NEW_INSTRUCTION")]),
            3,
        ),
        (child_batch("repeat", &[("c", "NEW_INSTRUCTION")]), 3),
        (
            child_batch("repeat", &[("c", "NEW_INSTRUCTION"), ("", "ANONYMOUS")]),
            4,
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let client = registry(&store, &provider);
        let state = complete(&client, &provider, &format!("batch-{index}"), &[], input).await;
        client.shutdown().await;
        let history = provider.requests().pop().unwrap().history;
        assert_eq!(state.turns.len(), turns, "request {index}");
        assert!(history.starts_with(&previous));
        assert_eq!(history == previous, matches!(index, 2 | 4));
        let text = serde_json::to_string(&history).unwrap();
        assert_eq!(text.matches("OLD_INSTRUCTION").count(), 1);
        assert_eq!(
            text.matches("NEW_INSTRUCTION").count(),
            usize::from(index >= 3)
        );
        assert_eq!(text.matches("ANONYMOUS").count(), usize::from(index == 5));
        previous = history;
    }
}

#[tokio::test]
async fn new_child_note_skips_missing_blobs_of_a_committed_batch() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let old = [("one", "SEED_TEXT"), ("two", "SEED_IMAGE")];
    let fresh = ("new", "NEXT_INSTRUCTION");
    let mut next = child_batch("repeat", &[("one", ""), fresh, ("two", "")]);
    let action = batch_action(&mut next);
    let missing = BlobId::digest(b"unavailable").as_bytes().to_vec();
    action.prepend_user_messages[0].text_blob_id = Some(missing.clone());
    action.prepend_user_messages[2].selected_context = Some(pb::SelectedContext {
        selected_images: vec![pb::SelectedImage {
            mime_type: "image/png".into(),
            data_or_blob_id: Some(pb::selected_image::DataOrBlobId::BlobId(missing)),
            ..Default::default()
        }],
        ..Default::default()
    });
    let mut previous = Vec::new();
    for (name, input, turns) in [
        ("seed", child_batch("repeat", &old), 1),
        ("next", next.clone(), 2),
        ("redelivered", next, 2),
        ("retry", child_batch("repeat", &[fresh, ("blank", "  ")]), 2),
    ] {
        let client = registry(&store, &provider);
        let state = complete(&client, &provider, name, &[], input).await;
        client.shutdown().await;
        let history = provider.requests().pop().unwrap().history;
        assert_eq!(state.turns.len(), turns, "{name}");
        assert!(history.starts_with(&previous));
        assert_eq!(history == previous, matches!(name, "retry" | "redelivered"));
        let text = serde_json::to_string(&history).unwrap();
        assert_eq!(text.matches("SEED_TEXT").count(), 1);
        assert_eq!(text.matches("SEED_IMAGE").count(), 1);
        assert_eq!(text.matches("NEXT_INSTRUCTION").count(), turns - 1);
        previous = history;
    }
}

#[tokio::test]
async fn idless_retry_identifies_the_original_batch_before_loading_other_selections() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let a = ("a", "FIRST_PART");
    let b = ("b", "SECOND_PART");
    let mut retry = child_batch("follow", &[a, ("earlier", ""), b]);
    let action = batch_action(&mut retry);
    action.prepend_user_messages[1].selected_context = Some(pb::SelectedContext {
        extra_context_entries: vec![pb::ExtraContextEntry {
            data_or_blob_id: Some(pb::extra_context_entry::DataOrBlobId::BlobId(
                BlobId::digest(b"discarded").as_bytes().to_vec(),
            )),
        }],
        ..Default::default()
    });
    for (name, input, turns) in [
        ("seed", child_batch("start", &[("earlier", "EARLIER")]), 1),
        ("next", child_batch("follow", &[a, b]), 2),
        ("retry", retry, 2),
    ] {
        let client = registry(&store, &provider);
        let state = complete(&client, &provider, name, &[], input).await;
        client.shutdown().await;
        assert_eq!(state.turns.len(), turns, "{name}");
    }
    let calls = provider.requests();
    assert_eq!(calls[1].history, calls[2].history);
    let text = serde_json::to_string(&calls[2].history).unwrap();
    for marker in ["EARLIER", "FIRST_PART", "SECOND_PART"] {
        assert_eq!(text.matches(marker).count(), 1);
    }
}

#[tokio::test]
async fn a_cached_question_and_supplied_note_identify_the_retry_before_kv_reads() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let old = ("early", "BEFORE");
    let fresh = ("latest", "AFTER");
    let mut retry = child_batch("", &[("early", ""), ("latest", "")]);
    let Some(pb::agent_client_message::Message::RunRequest(req)) = &mut retry.message else {
        unreachable!()
    };
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let question = store.put_blob(b"next", &[]).await.unwrap();
    action.user_message.as_mut().unwrap().text_blob_id = Some(question.as_bytes().to_vec());
    action.prepend_user_messages[0].text_blob_id =
        Some(BlobId::digest(b"unavailable").as_bytes().to_vec());
    let id = BlobId::digest(fresh.1.as_bytes()).as_bytes().to_vec();
    action.prepend_user_messages[1].text_blob_id = Some(id.clone());
    req.pre_fetched_blobs.push(pb::PreFetchedBlob {
        id,
        value: fresh.1.as_bytes().to_vec(),
    });
    for (name, input, turns) in [
        ("seed", child_batch("start", &[old]), 1),
        ("next", child_batch("next", &[fresh]), 2),
        ("retry", retry, 2),
    ] {
        let client = registry(&store, &provider);
        let state = complete(&client, &provider, name, &[], input).await;
        client.shutdown().await;
        assert_eq!(state.turns.len(), turns, "{name}");
    }
    let calls = provider.requests();
    assert_eq!(calls[1].history, calls[2].history);
}

#[tokio::test]
async fn a_new_note_with_only_a_cached_selection_displaces_the_old_reference() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut next = child_batch("follow", &[("early", ""), ("selected", "")]);
    let action = batch_action(&mut next);
    action.prepend_user_messages[0].text_blob_id =
        Some(BlobId::digest(b"missing").as_bytes().to_vec());
    let id = store.put_blob(b"NEW_SELECTION", &[]).await.unwrap();
    action.prepend_user_messages[1].selected_context = Some(pb::SelectedContext {
        extra_context_entries: vec![pb::ExtraContextEntry {
            data_or_blob_id: Some(pb::extra_context_entry::DataOrBlobId::BlobId(
                id.as_bytes().to_vec(),
            )),
        }],
        ..Default::default()
    });
    for (name, input, turns) in [
        ("seed", child_batch("start", &[("early", "ORIGINAL")]), 1),
        ("next", next.clone(), 2),
        ("retry", next, 2),
    ] {
        let client = registry(&store, &provider);
        let state = complete(&client, &provider, name, &[], input).await;
        client.shutdown().await;
        assert_eq!(state.turns.len(), turns, "{name}");
    }
    let calls = provider.requests();
    assert_eq!(calls[1].history, calls[2].history);
    let text = serde_json::to_string(&calls[2].history).unwrap();
    assert_eq!(text.matches("NEW_SELECTION").count(), 1);
    assert_eq!(text.matches("ORIGINAL").count(), 1);
}

fn selection_ref(text: &str) -> pb::SelectedContext {
    pb::SelectedContext {
        extra_context_entries: vec![pb::ExtraContextEntry {
            data_or_blob_id: Some(pb::extra_context_entry::DataOrBlobId::BlobId(
                BlobId::digest(text.as_bytes()).as_bytes().to_vec(),
            )),
        }],
        ..Default::default()
    }
}

async fn complete_with_reads(
    client: &TransportRegistry,
    provider: &fake_provider::FakeProvider,
    name: &str,
    input: pb::AgentClientMessage,
    expected_gets: &[BlobReply],
) -> pb::ConversationStateStructure {
    queue_reply(provider, name);
    let handle = client.get_or_create(name).await.unwrap();
    let output = handle.subscribe();
    let response = append(client, name, &[], input).await;
    assert_eq!(response.status(), StatusCode::OK);
    collect_output(client, &handle, output, expected_gets)
        .await
        .0
}

async fn check_follow_up(mut next: pb::AgentClientMessage, expected_gets: &[BlobReply]) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let seed = child_batch("start", &[("old", "EARLIER"), ("supplier", "SUPPLIER")]);
    let first = registry(&store, &provider);
    complete(&first, &provider, "first", &[], seed).await;
    first.shutdown().await;

    batch_action(&mut next).prepend_user_messages[0].selected_context =
        Some(selection_ref("unavailable"));
    let second = registry(&store, &provider);
    let state = complete_with_reads(&second, &provider, "next", next.clone(), expected_gets).await;
    second.shutdown().await;
    assert_eq!(state.turns.len(), 2);

    let retry = registry(&store, &provider);
    let state = complete(&retry, &provider, "retry", &[], next).await;
    retry.shutdown().await;
    assert_eq!(state.turns.len(), 2);
    let calls = provider.requests();
    assert_eq!(calls.len(), 3);
    assert!(calls[1].history.starts_with(&calls[0].history));
    assert_eq!(calls[1].history, calls[2].history);
    let text = serde_json::to_string(&calls[1].history).unwrap();
    for marker in ["EARLIER", "SUPPLIER", "FRESH_NOTE", "QUESTION"] {
        assert_eq!(text.matches(marker).count(), 1, "{marker}");
    }
    assert!(!text.contains("DISCARDED"));
}

#[tokio::test]
async fn a_new_note_can_request_its_text_before_discarding_stale_references() {
    let mut next = child_batch("QUESTION", &[("old", ""), ("new", "")]);
    batch_action(&mut next).prepend_user_messages[1].text_blob_id =
        Some(BlobId::digest(b"FRESH_NOTE").as_bytes().to_vec());
    check_follow_up(next, &[BlobReply::Found(b"FRESH_NOTE")]).await;
}

#[tokio::test]
async fn a_new_note_can_request_only_its_own_selection() {
    let mut next = child_batch("QUESTION", &[("old", ""), ("new", "")]);
    batch_action(&mut next).prepend_user_messages[1].selected_context =
        Some(selection_ref("FRESH_NOTE"));
    check_follow_up(next, &[BlobReply::Found(b"FRESH_NOTE")]).await;
}

#[tokio::test]
async fn a_new_note_can_use_selection_bytes_from_a_duplicate_or_committed_copy() {
    for source in ["new", "supplier"] {
        let mut next = child_batch(
            "QUESTION",
            &[("old", ""), ("new", ""), (source, "DISCARDED")],
        );
        let notes = &mut batch_action(&mut next).prepend_user_messages;
        notes[1].selected_context = Some(selection_ref("FRESH_NOTE"));
        notes[2].selected_context = Some(pb::SelectedContext {
            extra_context: vec!["FRESH_NOTE".into(), "DISCARDED".into()],
            ..Default::default()
        });
        check_follow_up(next, &[]).await;
    }
}

#[tokio::test]
async fn a_new_note_can_use_text_from_a_committed_copy() {
    let mut next = child_batch(
        "QUESTION",
        &[("old", ""), ("new", ""), ("supplier", "FRESH_NOTE")],
    );
    batch_action(&mut next).prepend_user_messages[1].text_blob_id =
        Some(BlobId::digest(b"FRESH_NOTE").as_bytes().to_vec());
    check_follow_up(next, &[]).await;
}

async fn check_reference_retry(mut retry: pb::AgentClientMessage, expected_gets: &[BlobReply]) {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    for (name, note) in [("earlier", ("a", "ORIGINAL")), ("follow", ("b", "NEXT"))] {
        let client = registry(&store, &provider);
        complete(&client, &provider, name, &[], child_batch(name, &[note])).await;
        client.shutdown().await;
    }

    batch_action(&mut retry)
        .prepend_user_messages
        .iter_mut()
        .find(|m| m.message_id == "a")
        .unwrap()
        .selected_context = Some(selection_ref("stale"));
    let client = registry(&store, &provider);
    let state = complete_with_reads(&client, &provider, "retry", retry, expected_gets).await;
    client.shutdown().await;
    assert_eq!(state.turns.len(), 2);
    let calls = provider.requests();
    assert_eq!(calls[1].history, calls[2].history);
}

#[tokio::test]
async fn the_question_can_be_requested_to_identify_a_retry_among_old_notes() {
    let mut retry = child_batch("", &[("a", ""), ("b", "NEXT")]);
    batch_action(&mut retry)
        .user_message
        .as_mut()
        .unwrap()
        .text_blob_id = Some(BlobId::digest(b"follow").as_bytes().to_vec());
    check_reference_retry(retry, &[BlobReply::Found(b"follow")]).await;
}

#[tokio::test]
async fn a_retry_can_request_the_original_note_before_unrelated_attachments() {
    let mut retry = child_batch("follow", &[("a", ""), ("b", "")]);
    batch_action(&mut retry).prepend_user_messages[1].text_blob_id =
        Some(BlobId::digest(b"NEXT").as_bytes().to_vec());
    check_reference_retry(retry, &[BlobReply::Found(b"NEXT")]).await;
}

#[tokio::test]
async fn a_retry_can_draw_the_original_note_from_another_committed_copy() {
    let mut retry = child_batch("follow", &[("a", "NEXT"), ("b", "")]);
    batch_action(&mut retry).prepend_user_messages[1].text_blob_id =
        Some(BlobId::digest(b"NEXT").as_bytes().to_vec());
    check_reference_retry(retry, &[]).await;
}

#[tokio::test]
async fn a_missing_copy_cannot_hide_another_batch_that_matches_exactly() {
    let mut retry = child_batch("follow", &[("b", ""), ("a", "")]);
    batch_action(&mut retry).prepend_user_messages[0].text_blob_id =
        Some(BlobId::digest(b"NEXT").as_bytes().to_vec());
    check_reference_retry(
        retry,
        &[BlobReply::Missing(b"stale"), BlobReply::Found(b"NEXT")],
    )
    .await;
}
