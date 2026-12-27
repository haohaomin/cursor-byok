//! Inherited input must survive failures before the replacement commits it.
use super::*;
use cursor_server::cursor::conversation::{CompiledMessages, MessageDelivery};
use cursor_server::run::CommandResult;

#[tokio::test]
async fn inherited_input_survives_run_claim_failure() {
    exercise(true).await;
}

#[tokio::test]
async fn inherited_input_survives_initial_commit_failure() {
    exercise(false).await;
}

async fn exercise(fail_claim: bool) {
    let (dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    provider.push(answer("baseline"));
    drive(&registry, &store, "baseline", initial("BASELINE"), false).await;
    let baseline = provider.requests()[0].clone();
    let conversation = ConversationId::new("user-hooks");
    let original_head = store.ensure_conversation(&conversation).await.unwrap();
    let mut message = fixtures::user("inherited-user", "ACCEPTED_BEFORE_REPLACEMENT");
    message.runtime_event_id = Some("user-message:inherited-user".into());
    assert_eq!(
        registry
            .conversations()
            .deliver(
                &ConversationId::new("user-hooks"),
                CompiledMessages {
                    event_id: "user-message:inherited-user".into(),
                    target_run_id: None,
                    messages: vec![message],
                    delivery: MessageDelivery::InsertMessages,
                    turn_users: Vec::new(),
                },
            )
            .await,
        CommandResult::RunEnded,
    );
    let db = sqlx::SqlitePool::connect(&format!(
        "sqlite://{}",
        dir.path().join("test.db").display()
    ))
    .await
    .unwrap();
    let trigger = if fail_claim {
        "CREATE TRIGGER fail_start BEFORE INSERT ON runs WHEN NEW.cursor_request_id = 'failed-start' BEGIN SELECT RAISE(ABORT, 'fixture startup failure'); END"
    } else {
        "CREATE TRIGGER fail_start BEFORE INSERT ON messages WHEN NEW.runtime_event_id = 'user-message:inherited-user' BEGIN SELECT RAISE(ABORT, 'fixture startup failure'); END"
    };
    sqlx::query(trigger).execute(&db).await.unwrap();
    drive(
        &registry,
        &store,
        "failed-start",
        initial("FAILED_START"),
        true,
    )
    .await;
    assert_eq!(
        provider.requests().len(),
        1,
        "failed startup must not call the provider"
    );
    assert_eq!(
        store.ensure_conversation(&conversation).await.unwrap(),
        original_head,
        "a failed retry must leave the previous answer at the head"
    );
    sqlx::query("DROP TRIGGER fail_start")
        .execute(&db)
        .await
        .unwrap();
    provider.push(answer("recovered"));
    let mut next = initial("RECOVERED_CONTEXT");
    next.action = Some(action(
        "recovered-user",
        Some(snapshot("RECOVERED_CONTEXT")),
        false,
        false,
    ));
    drive(&registry, &store, "recovered", next, false).await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].history.starts_with(&baseline.history));
    assert_eq!(requests[1].prompt, baseline.prompt);
    assert_eq!(
        requests[1]
            .history
            .iter()
            .filter(|m| text(m).contains("ACCEPTED_BEFORE_REPLACEMENT"))
            .count(),
        1,
        "accepted inherited input must survive startup failure (claim={fail_claim})"
    );
    assert_eq!(
        store
            .load_current_messages(&ConversationId::new("user-hooks"))
            .await
            .unwrap()
            .iter()
            .filter(|m| m.runtime_event_id.as_deref() == Some("user-message:inherited-user"))
            .count(),
        1
    );
    registry.shutdown().await;
    db.close().await;
}

fn answer(id: &str) -> Vec<ModelEvent> {
    vec![
        ModelEvent::Start {
            model_call_id: id.into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("done".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]
}

#[tokio::test]
async fn opening_text_requires_a_matching_kv_reply_before_model_dispatch() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let bytes = "\u{feff}读取用户输入".as_bytes();
    let id = BlobId::digest(bytes);
    let mut input = user("referenced", "USER_HOOK");
    input.text.clear();
    input.text_blob_id = Some(id.as_bytes().to_vec());
    for (key, data, error) in [
        ("missing", None, Some("missing user message text Blob")),
        (
            "corrupt",
            Some(b"incorrect".as_slice()),
            Some("Blob hash mismatch"),
        ),
        ("correct", Some(bytes), None),
    ] {
        if error.is_none() {
            provider.push(answer(key));
        }
        drive_with_reply(
            &registry,
            &store,
            key,
            request(input.clone()),
            error,
            Some((&id, data)),
        )
        .await;
        assert_eq!(provider.requests().len(), usize::from(error.is_none()));
        assert_eq!(
            store.get_blob(&id).await.unwrap().is_some(),
            error.is_none()
        );
    }
    let message = text(provider.requests()[0].history.last().unwrap());
    assert!(message.contains("读取用户输入") && !message.contains('\u{feff}'));
    registry.shutdown().await;
}

#[tokio::test]
async fn retry_needs_text_for_a_note_saved_only_after_its_original_base() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = FakeProvider::default();
    let mut req = initial("FIRST");
    let first = exchange(store.clone(), &provider, req.clone(), "first", None).await;
    let mut other = initial("SECOND");
    other.conversation_state = Some(first);
    other.action = Some(action("later", None, false, false));
    let head = exchange(store.clone(), &provider, other, "second", None).await;
    req.conversation_state = Some(head);
    let Some(pb::conversation_action::Action::UserMessageAction(update)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let note = b"NOTE_FROM_LATER";
    let id = BlobId::digest(note);
    update.prepend_user_messages.push(pb::UserMessage {
        message_id: "later".into(),
        text_blob_id: Some(id.as_bytes().to_vec()),
        ..Default::default()
    });
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(provider.clone()),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    drive_with_reply(
        &registry,
        &store,
        "missing",
        req.clone(),
        Some("missing user message text Blob"),
        Some((&id, None)),
    )
    .await;
    assert_eq!(provider.requests().len(), 2);
    provider.push(answer("retry"));
    drive_with_reply(
        &registry,
        &store,
        "retry",
        req,
        None,
        Some((&id, Some(note))),
    )
    .await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 3);
    assert_eq!(runtime(&requests[2]).matches("NOTE_FROM_LATER").count(), 1);
    assert!(!requests[2]
        .history
        .iter()
        .any(|m| text(m).contains("steer-later")));
    registry.shutdown().await;
}

async fn drive(
    registry: &TransportRegistry,
    store: &Store,
    id: &str,
    request: pb::AgentRunRequest,
    fails: bool,
) {
    drive_with_reply(
        registry,
        store,
        id,
        request,
        fails.then_some("fixture startup failure"),
        None,
    )
    .await;
}

async fn drive_with_reply(
    registry: &TransportRegistry,
    store: &Store,
    id: &str,
    request: pb::AgentRunRequest,
    error: Option<&str>,
    mut reply: Option<(&BlobId, Option<&[u8]>)>,
) {
    let reading_text = reply.is_some();
    let handle = registry.get_or_create(id).await.unwrap();
    let mut output = handle.subscribe();
    let mut seq = 0;
    hydration::send(
        &handle,
        &mut seq,
        pb::agent_client_message::Message::RunRequest(request),
    )
    .await;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), output.recv())
            .await
            .unwrap()
            .unwrap();
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let terminal: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert!(reply.is_none(), "missing KV GET");
            assert_eq!(
                terminal.get("error").is_some(),
                error.is_some(),
                "{terminal}"
            );
            if let Some(error) = error {
                assert!(terminal.to_string().contains(error), "{terminal}");
                if reading_text {
                    assert_eq!(terminal["error"]["code"], "invalid_argument");
                }
            }
            return;
        }
        if let Some(pb::agent_server_message::Message::KvServerMessage(kv)) =
            pb::AgentServerMessage::decode(payload).unwrap().message
        {
            let message = match kv.message.unwrap() {
                pb::kv_server_message::Message::SetBlobArgs(_) => {
                    pb::kv_client_message::Message::SetBlobResult(pb::SetBlobResult { error: None })
                }
                pb::kv_server_message::Message::GetBlobArgs(args) => {
                    let id = BlobId::from_bytes(&args.blob_id).unwrap();
                    let blob_data = if let Some((expected, data)) = reply.take() {
                        assert_eq!(&id, expected);
                        data.map(<[u8]>::to_vec)
                    } else {
                        store.get_blob(&id).await.unwrap()
                    };
                    pb::kv_client_message::Message::GetBlobResult(pb::GetBlobResult {
                        blob_data,
                        error: None,
                    })
                }
            };
            hydration::send(
                &handle,
                &mut seq,
                pb::agent_client_message::Message::KvClientMessage(pb::KvClientMessage {
                    id: kv.id,
                    message: Some(message),
                }),
            )
            .await;
        }
    }
}
