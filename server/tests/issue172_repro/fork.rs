use super::*;
use cursor_server::{cursor::TransportParent, store::Store};

#[derive(Clone, Copy, Debug, PartialEq)]
enum Link {
    Matched,
    Staged,
    Late,
    LateRead,
    LateMismatch,
    Restart,
    RestartChangedBatch,
    RestartAmbiguous,
    RestartReadPending,
    RestartReadContext,
    RestartReadCommitted,
    WrongBatch,
    WrongHistory,
    WrongCall,
    WrongPrompt,
    WrongRole,
    MissingParent,
}

#[tokio::test]
async fn started_fork_survives_disconnect_without_a_second_launch() {
    exercise(Link::Matched).await;
}

#[tokio::test]
async fn child_starting_after_disconnect_is_not_relaunched_by_resume() {
    exercise(Link::Late).await;
    exercise(Link::LateRead).await;
    exercise(Link::LateMismatch).await;
}

#[tokio::test]
async fn fork_from_staged_narration_belongs_to_the_same_call() {
    exercise(Link::Staged).await;
}

#[tokio::test]
async fn resumed_fork_after_process_exit_does_not_launch_the_existing_child_twice() {
    exercise(Link::Restart).await;
}

#[tokio::test]
async fn process_exit_replays_only_the_uncommitted_read_beside_a_started_fork() {
    exercise(Link::RestartReadPending).await;
    exercise(Link::RestartReadCommitted).await;
}

#[tokio::test]
async fn retry_with_the_original_batch_keeps_the_read_after_a_resume_context_update() {
    exercise(Link::RestartReadContext).await;
}

#[tokio::test]
async fn resumed_fork_requires_the_same_batch_and_one_child_after_process_exit() {
    exercise(Link::RestartChangedBatch).await;
    exercise(Link::RestartAmbiguous).await;
}

#[tokio::test]
async fn unrelated_child_cannot_suppress_retry_of_an_unconfirmed_fork() {
    for link in [
        Link::WrongHistory,
        Link::WrongBatch,
        Link::WrongCall,
        Link::WrongPrompt,
        Link::WrongRole,
        Link::MissingParent,
    ] {
        exercise(link).await;
    }
}

fn answer(name: &str) -> Vec<ModelEvent> {
    vec![
        ModelEvent::Start {
            model_call_id: name.into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta(name.into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]
}

async fn exercise(link: Link) {
    let (dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let mut events = text_and_read();
    events[4] = ModelEvent::ToolCallStart {
        index: 0,
        call_id: "branch".into(),
        name: "Task".into(),
    };
    events[5] = ModelEvent::ToolCallArgumentsDelta {
        index: 0,
        delta: serde_json::json!({
            "description": "Review", "prompt": "Review code", "subagent_type": "explore", "resume": " Self "
        }).to_string(),
    };
    let late = matches!(link, Link::Late | Link::LateRead | Link::LateMismatch);
    let read_pending = matches!(
        link,
        Link::RestartReadPending | Link::RestartReadContext | Link::LateRead
    );
    let with_read = read_pending || link == Link::RestartReadCommitted;
    if with_read {
        events.splice(
            7..7,
            [
                ModelEvent::ToolCallStart {
                    index: 1,
                    call_id: "sibling".into(),
                    name: "Read".into(),
                },
                ModelEvent::ToolCallArgumentsDelta {
                    index: 1,
                    delta: r#"{"path":"/tmp/a"}"#.into(),
                },
                ModelEvent::ToolCallEnd { index: 1 },
            ],
        );
    }
    provider.push(events);
    provider.push(answer("child-answer"));
    let registry = |store| {
        TransportRegistry::new(
            store,
            Arc::new(provider.clone()),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        )
    };
    let first = registry(store.clone());
    let parent = first.get_or_create("parent").await.unwrap();
    let mut output = parent.subscribe();
    let mut seq = 0;
    send(&parent, &mut seq, start_request()).await;
    let mut base = None;
    let mut staged = None;
    let mut dispatched = false;
    let mut read = None;
    while !dispatched || staged.is_none() || (with_read && read.is_none()) {
        match receive(&mut output, &parent, &mut seq).await.unwrap() {
            Frame::ConversationCheckpointUpdate(state) if state.pending_tool_calls.is_empty() => {
                base = Some(state)
            }
            Frame::ConversationCheckpointUpdate(state) => staged = Some(state),
            Frame::ExecServerMessage(exec)
                if matches!(
                    exec.message,
                    Some(pb::exec_server_message::Message::ReadArgs(_))
                ) =>
            {
                assert!(with_read && read.replace(exec.id).is_none());
            }
            Frame::ExecServerMessage(exec) => {
                assert!(matches!(
                    exec.message,
                    Some(pb::exec_server_message::Message::SubagentArgs(_))
                ));
                dispatched = true;
            }
            _ => {}
        }
    }
    if late {
        parent.disconnect().await;
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let stopped: bool = sqlx::query_scalar(
                    "SELECT r.status='cancelled' AND c.active_run_id IS NULL
                     FROM runs r JOIN conversations c USING(conversation_id) WHERE r.cursor_request_id='parent'",
                ).fetch_one(store.pool()).await.unwrap();
                if stopped { break; }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap();
    }
    let child = first.get_or_create("child-request").await.unwrap();
    child
        .set_parent(TransportParent {
            request_id: (link != Link::MissingParent).then(|| "parent".into()),
            tool_call_id: Some(
                if link == Link::WrongCall {
                    "other"
                } else {
                    "branch"
                }
                .into(),
            ),
        })
        .unwrap();
    let mut child_out = child.subscribe();
    let mut child_seq = 0;
    let mut child_input = start_request();
    let Some(pb::agent_client_message::Message::RunRequest(req)) = child_input.message.as_mut()
    else {
        unreachable!()
    };
    req.conversation_id = Some("child".into());
    req.subagent_type_name = Some(
        if link == Link::WrongRole {
            "shell"
        } else {
            "explore"
        }
        .into(),
    );
    req.suppress_subagent_progress_update_tool = Some(true);
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        req.action.as_mut().unwrap().action.as_mut()
    else {
        unreachable!()
    };
    let user = action.user_message.as_mut().unwrap();
    user.message_id = "fork-input".into();
    user.text = if matches!(link, Link::WrongPrompt | Link::LateMismatch) {
        "different"
    } else {
        "Review code"
    }
    .into();
    let restart = with_read && !late
        || matches!(
            link,
            Link::Restart | Link::RestartChangedBatch | Link::RestartAmbiguous
        );
    let matched = restart
        || matches!(
            link,
            Link::Matched | Link::Staged | Link::Late | Link::LateRead
        );
    let mut copied = if link == Link::Staged {
        let staged = staged.as_ref().unwrap().clone();
        assert_ne!(staged.turns, base.as_ref().unwrap().turns);
        staged
    } else {
        base.unwrap()
    };
    if link == Link::WrongBatch {
        copied.pending_tool_calls = staged.as_ref().unwrap().pending_tool_calls.clone();
        assert!(copied.pending_tool_calls[0].contains("branch"));
        copied.pending_tool_calls[0] = copied.pending_tool_calls[0].replace("branch", "other");
    }
    if link == Link::WrongHistory {
        copied.turns.clear();
    }
    req.conversation_state = Some(copied);
    send(&child, &mut child_seq, child_input).await;
    while receive(&mut child_out, &child, &mut child_seq)
        .await
        .is_some()
    {}
    assert_eq!(provider.requests().len(), 2);
    if link == Link::RestartReadCommitted {
        send(&parent, &mut seq, read_result(read.unwrap())).await;
        // A partial round commits to SQLite before a full checkpoint is published.
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let complete: bool = sqlx::query_scalar(
                    "SELECT status='completed' FROM tool_round_calls WHERE call_id='sibling'",
                )
                .fetch_one(store.pool())
                .await
                .unwrap();
                if complete {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    }
    let db_path = dir
        .path()
        .join(if restart { "pending.db" } else { "test.db" });
    if restart {
        // Snapshot the parent before disconnect can settle its outstanding call.
        sqlx::query("VACUUM INTO ?")
            .bind(db_path.to_str().unwrap())
            .execute(store.pool())
            .await
            .unwrap();
    }
    parent.disconnect().await;
    first.shutdown().await;
    let child_link: (String, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT run_kind, parent_run_id, parent_tool_call_id FROM runs WHERE conversation_id = 'child'"
    ).fetch_one(store.pool()).await.unwrap();
    let (run, status, call, checkpoint): (String,String,String,Option<i64>) = sqlx::query_as(
        "SELECT r.run_id, r.status, a.status, a.committed_checkpoint_id FROM runs r JOIN tool_rounds t USING (run_id)
         JOIN tool_round_calls a USING (round_id) WHERE r.conversation_id = 'conversation' AND a.call_id='branch'"
    ).fetch_one(store.pool()).await.unwrap();
    assert_eq!(status, "cancelled");
    if matched {
        assert_eq!(
            child_link,
            ("subagent".into(), Some(run), Some("branch".into()))
        );
        assert_eq!(
            call,
            if late { "unfinished" } else { "completed" },
            "{status} at checkpoint {checkpoint:?}"
        );
    } else {
        assert_eq!(child_link, ("root".into(), None, None));
        assert_eq!(call, "unfinished");
    }
    store.pool().close().await;

    let db = Store::connect(&format!("sqlite://{}", db_path.display()))
        .await
        .unwrap();
    let next = registry(db.clone());
    let mut state = staged.unwrap();
    if restart {
        let pending: (String, String) = sqlx::query_as(
            "SELECT r.status, c.status FROM runs r JOIN tool_rounds t USING(run_id)
             JOIN tool_round_calls c USING(round_id) WHERE c.call_id = 'branch'",
        )
        .fetch_one(db.pool())
        .await
        .unwrap();
        assert_eq!(pending, ("running".into(), "pending".into()));
        if link == Link::RestartChangedBatch {
            let original = &state.pending_tool_calls[0];
            assert!(original.contains("Review code"));
            state.pending_tool_calls[0] = original.replace("Review code", "Different review");
        }
        if link == Link::RestartAmbiguous {
            sqlx::query(
                "INSERT INTO conversations(conversation_id, updated_at_ms) VALUES('another',1)",
            )
            .execute(db.pool())
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO runs (run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,
                  parent_run_id,parent_tool_call_id,run_kind,status,created_at_ms,updated_at_ms)
                 SELECT 'another-run','another',base_checkpoint_id,head_checkpoint_id,
                  parent_run_id,parent_tool_call_id,run_kind,status,created_at_ms,updated_at_ms
                 FROM runs WHERE conversation_id='child'",
            )
            .execute(db.pool())
            .await
            .unwrap();
        }
    }
    let matched = with_read
        || matches!(
            link,
            Link::Matched | Link::Staged | Link::Restart | Link::Late
        );
    let with_context = matches!(link, Link::LateRead | Link::RestartReadContext);
    let mut repeated_reads = 0;
    for i in 0..2 {
        provider.push(answer(&format!("resume-answer-{i}")));
        let handle = next.get_or_create(&format!("replay-{i}")).await.unwrap();
        let mut output = handle.subscribe();
        let mut seq = 0;
        let request = if with_context && i == 0 {
            resume_with_context(state.clone())
        } else {
            resume_request(state.clone())
        };
        send(&handle, &mut seq, request).await;
        while let Some(frame) = receive(&mut output, &handle, &mut seq).await {
            if let Frame::ExecServerMessage(exec) = frame {
                if matches!(
                    exec.message,
                    Some(pb::exec_server_message::Message::ReadArgs(_))
                ) {
                    assert!(read_pending);
                    assert_eq!(i, 0);
                    repeated_reads += 1;
                    assert_eq!(repeated_reads, 1);
                    send(&handle, &mut seq, read_result(exec.id)).await;
                    continue;
                }
                assert!(!matched, "already started this child");
                assert!(matches!(
                    exec.message,
                    Some(pb::exec_server_message::Message::SubagentArgs(_))
                ));
                handle.disconnect().await;
                next.shutdown().await;
                return;
            }
        }
        assert!(matched, "unconfirmed launch suppressed for {link:?}");
        let history = serde_json::to_string(&provider.requests().last().unwrap().history).unwrap();
        assert_eq!(history.matches("Subagent ID: child").count(), 1);
        assert_eq!(
            history.matches("READ_RESULT_172").count(),
            usize::from(with_read)
        );
        assert_eq!(repeated_reads, usize::from(read_pending));
        assert_eq!(
            history.matches("RECOVERY_SNAPSHOT").count(),
            usize::from(with_context)
        );
        assert!(
            !history.contains("child-answer"),
            "never infer the missing client result"
        );
    }
    let (status, failed): (String, bool) = sqlx::query_as(
        "SELECT status,result_is_error FROM tool_round_calls WHERE call_id='branch' AND status='completed'",
    )
    .fetch_one(db.pool())
    .await
    .unwrap();
    assert_eq!(status, "completed");
    assert!(failed);
    next.shutdown().await;
}
