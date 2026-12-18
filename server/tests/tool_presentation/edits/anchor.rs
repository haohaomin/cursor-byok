//! A retried input must use the same pre-input branch for history and Review.
use super::*;

#[tokio::test]
async fn newer_wire_state_cannot_extend_a_retried_inputs_original_branch() {
    retry(true, false).await;
}

#[tokio::test]
async fn older_wire_state_cannot_hide_a_retried_inputs_second_edit() {
    retry(false, false).await;
}

#[tokio::test]
async fn omitted_wire_state_does_not_duplicate_the_retried_turn() {
    retry(true, true).await;
}

async fn retry(early: bool, omitted: bool) {
    let (dir, store) = fixtures::temp_store().await;
    let provider = fake_provider::FakeProvider::default();
    let initial = registry(store.clone(), &provider);
    push_edit(&provider, "one", "Write", AFTER);
    let (_, one) = run_edit(&initial, "one", None, FileReply::default()).await;
    let last = "last\n";
    push_edit(&provider, "two", "Write", last);
    let (_, two) = run_edit(
        &initial,
        "two",
        Some(one.clone()),
        FileReply {
            before: Some(AFTER),
            requested: last,
            after: last,
            ..Default::default()
        },
    )
    .await;
    let (base, other) = if early { (one, two) } else { (two, one) };
    for i in 0..3 {
        provider.push(vec![
            ModelEvent::Start {
                model_call_id: format!("answer-{i}"),
            },
            ModelEvent::TextStart,
            ModelEvent::TextDelta(format!("reply-{i}")),
            ModelEvent::TextEnd,
            ModelEvent::Done(FinishReason::Stop),
        ]);
    }
    let (_, original) = run_edit(&initial, "again", Some(base.clone()), FileReply::default()).await;
    assert_eq!(original.turns.len(), base.turns.len() + 1);
    initial.shutdown().await;
    store.pool().close().await;
    let url = format!("sqlite://{}", dir.path().join("test.db").display());
    let reopened = Store::connect(&url).await.unwrap();
    let next = registry(reopened.clone(), &provider);
    let (edits, retried) = run_edit(
        &next,
        "again",
        (!omitted).then_some(other),
        FileReply::default(),
    )
    .await;
    assert!(edits.is_empty());
    assert_eq!(retried.file_states_v2, base.file_states_v2);
    assert_eq!(retried.turns.len(), original.turns.len());
    assert!(retried.turns.starts_with(&base.turns));
    assert!(retried
        .root_prompt_messages_json
        .starts_with(&base.root_prompt_messages_json));
    assert_eq!(
        replay(&reopened, &retried).await,
        replay(&reopened, &base).await
    );
    let requests = provider.requests();
    assert_eq!(requests.len(), 6);
    assert_eq!(requests[4].history, requests[5].history);
    let (_, fresh) = run_edit(&next, "after", None, FileReply::default()).await;
    assert_eq!(fresh.file_states_v2, base.file_states_v2);
    assert_eq!(fresh.turns.len(), original.turns.len() + 1);
    assert!(fresh.turns.starts_with(&retried.turns));
    let requests = provider.requests();
    assert!(requests[6].history.starts_with(&requests[5].history));
    next.shutdown().await;
}
