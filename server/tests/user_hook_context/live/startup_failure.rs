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

async fn drive(
    registry: &TransportRegistry,
    store: &Store,
    id: &str,
    request: pb::AgentRunRequest,
    fails: bool,
) {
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
            assert_eq!(terminal.get("error").is_some(), fails, "{terminal}");
            if fails {
                assert!(
                    terminal.to_string().contains("fixture startup failure"),
                    "{terminal}"
                );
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
                    pb::kv_client_message::Message::GetBlobResult(pb::GetBlobResult {
                        blob_data: store
                            .get_blob(&BlobId::from_bytes(&args.blob_id).unwrap())
                            .await
                            .unwrap(),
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
