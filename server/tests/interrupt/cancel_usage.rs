//! Per-run usage must preserve a measurement even when the active model never sends Done.
use super::*;

#[tokio::test]
async fn cancel_active_generation_keeps_observed_usage_without_estimates() {
    let (_directory, store) = fixtures::temp_store().await;
    for (i, reported) in [
        Some(Usage {
            input_tokens: Some(11),
            output_tokens: Some(2),
            total_tokens: Some(13),
            ..Default::default()
        }),
        Some(Usage {
            total_tokens: Some(0),
            ..Default::default()
        }),
        None,
    ]
    .into_iter()
    .enumerate()
    {
        for send_command in [true, false] {
            let id = format!("cancel-usage-{i}-{send_command}");
            let conversation_id = ConversationId::new(&id);
            let base_checkpoint_id = store.ensure_conversation(&conversation_id).await.unwrap();
            let prepared = PreparedRun {
                run_id: RunId::new(&id),
                cursor_request_id: None,
                conversation_id,
                kind: RunKind::Root,
                model: ModelSpec::new("fixture"),
                prompt: PromptSpec {
                    instructions: String::new(),
                    tools: Vec::new(),
                },
                initial_messages: vec![fixtures::user(&id, "begin")],
                action: RunAction::Start,
                base_checkpoint_id,
            };
            let provider = fake_provider::FakeProvider::default();
            let mut events = vec![ModelEvent::Start {
                model_call_id: "stream".into(),
            }];
            events.extend(reported.map(ModelEvent::Usage));
            events.extend([
                ModelEvent::TextStart,
                ModelEvent::TextDelta("before stop".into()),
            ]);
            provider.push_events_then_pending(events);
            let (port, mut session, handle) = run::channel(prepared.run_id.clone(), 32);
            let cancel = handle.cancellation();
            let task = tokio::spawn({
                let engine = RunEngine::new(store.clone(), Arc::new(provider.clone()), None);
                let cancel = cancel.clone();
                async move { engine.run(prepared, port, cancel).await }
            });
            let mut observed = Vec::new();
            loop {
                let event =
                    tokio::time::timeout(std::time::Duration::from_secs(5), session.events.recv())
                        .await
                        .unwrap()
                        .expect("run closed before cancellation");
                match event {
                    RunEvent::MessagesCommitted(commit) => commit.barrier.complete(Ok(())),
                    RunEvent::Usage(value) => observed.push(value),
                    // All earlier events are now visible; no network, sleeps, or timing race.
                    RunEvent::TextDelta(text) if text == "before stop" => {
                        if send_command {
                            handle.cancel();
                        } else {
                            cancel.cancel();
                        }
                    }
                    RunEvent::Ended(outcome) => {
                        assert_eq!(outcome, RunOutcome::Cancelled);
                        break;
                    }
                    _ => {}
                }
            }
            assert_eq!(task.await.unwrap(), RunOutcome::Cancelled);
            assert_eq!(provider.requests().len(), 1);
            assert_eq!(observed, reported.into_iter().collect::<Vec<_>>());
            let (status, json): (String, String) =
                sqlx::query_as("SELECT status, turn_usage_json FROM runs WHERE run_id = ?")
                    .bind(&id)
                    .fetch_one(store.pool())
                    .await
                    .unwrap();
            assert_eq!(status, "cancelled");
            assert_eq!(
                serde_json::from_str::<Option<Usage>>(&json).unwrap(),
                reported
            );
        }
    }
}
