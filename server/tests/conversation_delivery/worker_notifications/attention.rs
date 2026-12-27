//! State-only updates can retire an unanswered question without creating a model message.
use super::*;

fn question(time: Option<u64>, text: &str) -> pb::AgentClientMessage {
    notification(5, time, false, text, Default::default())
}

#[tokio::test]
async fn windows_output_path_retry_does_not_repeat_a_question_after_restart() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let path = r"C:\工作\out.jsonl";
    for (i, (output, detail, expected)) in [
        (path, "Question", 1),
        ("c:/工作/out.jsonl", "Question", 1),
        ("c:/工作/out.jsonl", "New question", 2),
        ("D:/工作/out.jsonl", "New question", 3),
    ]
    .into_iter()
    .enumerate()
    {
        let transport = registry(store.clone(), &provider);
        provider.push(stop_response(&format!("reply-{i}"), "Received."));
        let mut event = question(Some(123), detail);
        completions(&mut event)[0].output_path = Some(output.into());
        let handle = transport.get_or_create(&format!("path-{i}")).await.unwrap();
        let frames = drive_completion_end(&handle, event, false).await;
        transport.shutdown().await;
        assert_eq!(provider.requests().len(), expected, "{output}");
        assert_eq!(appended(&frames).len(), usize::from(i != 1));
    }
    let requests = provider.requests();
    let first = serde_json::to_string(&requests[0].history).unwrap();
    assert!(first.contains(r"C:\\工作\\out.jsonl"));
    for pair in requests.windows(2) {
        assert!(pair[1].history.starts_with(&pair[0].history));
    }
}

#[tokio::test]
async fn windows_output_path_alias_in_one_batch_keeps_the_first_notification() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("reply", "Received."));
    let transport = registry(store, &provider);
    let mut batch = question(Some(123), "Once.");
    let items = completions(&mut batch);
    items[0].output_path = Some(r"\\host\share\log.txt".into());
    items.push(pb::BackgroundTaskCompletion {
        output_path: Some("//host/share/log.txt".into()),
        ..items[0].clone()
    });
    let handle = transport.get_or_create("unc-retry").await.unwrap();
    let frames = drive_completion_end(&handle, batch, false).await;
    assert_eq!(appended(&frames).len(), 1);
    let requests = provider.requests();
    assert_eq!(requests.len(), 1);
    let history = serde_json::to_string(&requests[0].history).unwrap();
    assert!(history.contains(r"\\\\host\\share\\log.txt"));
    assert_eq!(history.matches("Once.").count(), 1);
    transport.shutdown().await;
}

#[tokio::test]
async fn windows_output_path_alias_cannot_hide_conflicting_task_results() {
    let (_directory, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let transport = registry(store, &provider);
    for (label, path, detail) in [
        ("other-file", "D:/out.txt", "Complete"),
        ("other-result", "c:/out.txt", "Different"),
    ] {
        let mut batch = notification(1, Some(100), false, "Complete", Default::default());
        let items = completions(&mut batch);
        items[0].output_path = Some(r"C:\out.txt".into());
        items.push(pb::BackgroundTaskCompletion {
            output_path: Some(path.into()),
            detail: Some(detail.into()),
            ..items[0].clone()
        });
        let handle = transport.get_or_create(label).await.unwrap();
        let frames = drive_completion_expecting(&handle, batch, Some("invalid_argument")).await;
        assert!(appended(&frames).is_empty());
    }
    assert!(provider.requests().is_empty());
    transport.shutdown().await;
}

#[tokio::test]
async fn finished_worker_does_not_wake_the_model_for_a_late_question_after_restart() {
    for with_tool in [true, false] {
        let (dir, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        provider.push(stop_response("unexpected", "The worker is waiting."));
        let first = registry(store.clone(), &provider);
        let mut finish = notification(1, Some(300), true, "Finished", Default::default());
        let mut late = question(Some(400), "Approve old work");
        if !with_tool {
            completions(&mut finish)[0].tool_call_id = None;
            completions(&mut late)[0].tool_call_id = None;
        }
        let handle = first.get_or_create("done").await.unwrap();
        drive_completion_end(&handle, finish, false).await;
        first.shutdown().await;
        store.pool().close().await;
        let reopened = cursor_server::store::Store::connect(&format!(
            "sqlite://{}",
            dir.path().join("test.db").display()
        ))
        .await
        .unwrap();
        let restarted = registry(reopened.clone(), &provider);
        let handle = restarted.get_or_create("late").await.unwrap();
        let frames = drive_completion_end(&handle, late, false).await;
        assert!(
            provider.requests().is_empty(),
            "late question ran the model, tool={with_tool}"
        );
        assert!(appended(&frames).is_empty());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages")
            .fetch_one(reopened.pool())
            .await
            .unwrap();
        assert_eq!(count, 0);
        restarted.shutdown().await;
    }
}

#[tokio::test]
async fn newer_recorded_question_supersedes_only_the_older_visible_question() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("latest", "One question."));
    provider.push(stop_response("unexpected", "Another."));
    let registry = registry(store, &provider);
    let latest = notification(5, Some(300), true, "New question", Default::default());
    let handle = registry.get_or_create("record-new").await.unwrap();
    drive_completion_end(&handle, latest, false).await;
    let handle = registry.get_or_create("old").await.unwrap();
    let old = drive_completion_end(&handle, question(Some(100), "Old question"), false).await;
    assert!(
        appended(&old).is_empty(),
        "stale question became a user turn"
    );
    for id in ["new", "retry"] {
        let handle = registry.get_or_create(id).await.unwrap();
        drive_completion_end(&handle, question(Some(300), "New question"), false).await;
    }
    let requests = provider.requests();
    assert_eq!(requests.len(), 1);
    let history = serde_json::to_string(&requests[0].history).unwrap();
    assert!(history.contains("New question"));
    assert!(!history.contains("Old question"));
    registry.shutdown().await;
}

#[tokio::test]
async fn finish_in_either_batch_order_retires_only_its_own_question() {
    for reverse in [true, false] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        provider.push(stop_response("single", "Recorded."));
        let registry = registry(store, &provider);
        let mut batch = question(Some(400), "Already answered");
        let mut finish = notification(1, Some(300), false, "Task finished", Default::default());
        completions(&mut batch).append(completions(&mut finish));
        if reverse {
            completions(&mut batch).reverse();
        }
        let mut next = question(Some(100), "New task waiting");
        completions(&mut next)[0].task_id = "second-turn".into();
        completions(&mut batch).append(completions(&mut next));
        let handle = registry.get_or_create("batch").await.unwrap();
        let frames = drive_completion_end(&handle, with_batch_context(batch), false).await;
        let requests = provider.requests();
        assert_eq!(requests.len(), 1);
        let history = serde_json::to_string(&requests[0].history).unwrap();
        assert!(!history.contains("Already answered"), "{history}");
        assert!(history.contains("Task finished") && history.contains("New task waiting"));
        let users = appended(&frames);
        assert_eq!(users.len(), 2);
        assert!(users[0].subagent_system_reminder.is_none());
        assert_eq!(
            users[1].subagent_system_reminder.as_deref(),
            Some("Batch reminder")
        );
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn distinct_questions_without_timestamps_and_equal_times_stay_visible() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("questions", "Received."));
    let registry = registry(store, &provider);
    let mut batch = question(Some(200), "Question A");
    for (stamp, text) in [(None, "Question B"), (Some(200), "Question C")] {
        completions(&mut batch).append(completions(&mut question(stamp, text)));
    }
    let handle = registry.get_or_create("distinct").await.unwrap();
    let frames = drive_completion_end(&handle, batch, false).await;
    assert_eq!(appended(&frames).len(), 3);
    assert_eq!(provider.requests().len(), 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn late_question_is_acknowledged_without_joining_an_active_parent() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let ready = provider.push_gated(stop_response("active", "Original response."));
    let registry = registry(store.clone(), &provider);
    let handle = registry.get_or_create("active-parent").await.unwrap();
    let parent = tokio::spawn(async move {
        drive_completion_end(
            &handle,
            completion_run("first", "active", Default::default()),
            false,
        )
        .await
    });
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while provider.requests().is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();

    let finished = notification(1, Some(300), true, "Finished", Default::default());
    let late = question(Some(400), "Obsolete question");
    for (id, message) in [("finished", finished), ("late", late)] {
        let handle = registry.get_or_create(id).await.unwrap();
        let frames = drive_completion_end(&handle, message, false).await;
        assert!(appended(&frames).is_empty());
    }
    assert!(!parent.is_finished());
    ready.notify_one();
    let frames = parent.await.unwrap();
    assert_eq!(appended(&frames).len(), 1);
    assert_eq!(provider.requests().len(), 1);
    let users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE role='user'")
        .fetch_one(store.pool())
        .await
        .unwrap();
    assert_eq!(users, 1);
    registry.shutdown().await;
}

#[tokio::test]
async fn padded_worker_link_cannot_revive_a_finished_question() {
    for field in ["task", "tool", "agent", "absent"] {
        let (_dir, store) = fixtures::temp_store().await;
        let provider = fake_provider::FakeProvider::default();
        provider.push(stop_response("unexpected", "Should not start"));
        let registry = registry(store, &provider);
        let mut finish = notification(1, Some(300), true, "Finished", Default::default());
        let mut late = question(Some(400), "Expired");
        let item = &mut completions(&mut finish)[0];
        match field {
            "task" => item.task_id = "  worker\t".into(),
            "tool" => item.tool_call_id = Some(" task-call ".into()),
            "agent" => item.subagent_id = Some(" worker ".into()),
            _ => {
                item.tool_call_id = Some("   ".into());
                completions(&mut late)[0].tool_call_id = None;
            }
        }
        let handle = registry.get_or_create("finish").await.unwrap();
        drive_completion_end(&handle, finish, false).await;
        let handle = registry.get_or_create("late").await.unwrap();
        let frames = drive_completion_end(&handle, late, false).await;
        assert!(
            appended(&frames).is_empty(),
            "unexpected question for {field}"
        );
        assert!(provider.requests().is_empty());
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn padded_worker_links_deduplicate_without_merging_threads_or_changing_text() {
    let (_dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    provider.push(stop_response("reply", "One response"));
    let registry = registry(store, &provider);
    let mut batch = question(Some(200), "  Review  ");
    let canonical = &mut completions(&mut batch)[0];
    canonical.thread_id = Some("one".into());
    let mut padded = canonical.clone();
    padded.task_id = "\tworker \u{feff}".into();
    padded.tool_call_id = Some("\u{feff} task-call ".into());
    padded.subagent_id = Some(" worker ".into());
    padded.thread_id = Some(" one ".into());
    let mut other = canonical.clone();
    other.thread_id = Some("two".into());
    completions(&mut batch).extend([padded, other]);
    let handle = registry.get_or_create("batch").await.unwrap();
    let frames = drive_completion_end(&handle, batch, false).await;
    let users = appended(&frames);
    assert_eq!(users.len(), 2);
    assert_eq!(users[0].thread_id.as_deref(), Some("one"));
    assert_eq!(users[1].thread_id.as_deref(), Some("two"));
    let requests = provider.requests();
    assert_eq!(requests.len(), 1);
    let history = serde_json::to_string(&requests[0].history).unwrap();
    assert_eq!(history.matches("  Review  ").count(), 2);
    registry.shutdown().await;
}
