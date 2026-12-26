//! Real SQLite boundaries for ordered context/user delivery and replay.
use super::*;
use crate::model::{
    ConversationId, ModelSpec, Origin, PromptSpec, Role, RunAction, RunId, RunKind,
};

fn batch(id: &str, context: &str) -> Vec<CanonicalMessage> {
    let mut user = CanonicalMessage::text(format!("runtime:{id}"), Role::User, Origin::Runtime, id);
    user.runtime_event_id = Some(id.into());
    vec![
        CanonicalMessage::text(
            format!("request-context:{id}"),
            Role::User,
            Origin::Prompt,
            context,
        ),
        user,
    ]
}

async fn setup() -> (Store, PreparedRun) {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let prepared = claim(&store).await;
    (store, prepared)
}

async fn claim(store: &Store) -> PreparedRun {
    let conversation_id = ConversationId::new("live-context");
    let base_checkpoint_id = store.ensure_conversation(&conversation_id).await.unwrap();
    let prepared = PreparedRun {
        run_id: RunId::new("active"),
        cursor_request_id: None,
        conversation_id,
        kind: RunKind::Root,
        model: ModelSpec::new("test"),
        prompt: PromptSpec {
            instructions: String::new(),
            tools: Vec::new(),
        },
        initial_messages: Vec::new(),
        action: RunAction::Start,
        base_checkpoint_id,
    };
    store.claim_run(&prepared).await.unwrap();
    prepared
}

#[tokio::test]
async fn input_deduplication_and_digest_share_one_history_read() {
    let (store, checkouts) = Store::counting_checkouts().await;
    let run = claim(&store).await;
    let (base, _) = append(&store, &run, run.base_checkpoint_id, &batch("a", "A"))
        .await
        .unwrap();
    let input = batch("b", "A");
    let before = checkouts();
    let (next, added) = append(&store, &run, base, &input).await.unwrap();
    assert_eq!(added, input[1..]);
    assert_eq!(
        checkouts() - before,
        2,
        "one read and one write transaction"
    );

    let before = checkouts();
    let replay = append(&store, &run, next, &input).await.unwrap();
    assert_eq!(replay, (next, Vec::new()));
    assert_eq!(checkouts() - before, 1, "no write for a duplicate");

    // An input prepared on a superseded branch must not advance the head.
    let error = append(&store, &run, base, &batch("c", "C"))
        .await
        .unwrap_err();
    assert!(error.to_string().contains("no longer owns conversation"));
    assert_eq!(
        store
            .ensure_conversation(&run.conversation_id)
            .await
            .unwrap(),
        next
    );
}

#[tokio::test]
async fn queued_context_batches_dedupe_at_commit_and_delayed_replay_cannot_revert() {
    let (store, prepared) = setup().await;
    let mut checkpoint = prepared.base_checkpoint_id;
    // All candidates are compiled before any delivery is committed.
    let first = batch("first", "A");
    let same = batch("same", "A");
    let changed = batch("changed", "B");
    let reverted = batch("reverted", "A");
    for (messages, expected) in [
        (&first, 2),
        (&same, 1),
        (&changed, 2),
        (&same, 0),
        (&reverted, 2),
    ] {
        let (next, added) = append(&store, &prepared, checkpoint, messages)
            .await
            .unwrap();
        assert_eq!(added.len(), expected);
        checkpoint = next;
    }
    let messages = store.load_checkpoint_messages(checkpoint).await.unwrap();
    let expected = first
        .into_iter()
        .chain([same[1].clone()])
        .chain(changed)
        .chain(reverted)
        .collect::<Vec<_>>();
    assert_eq!(messages, expected);
    let matched = store
        .match_checkpoint_prefix(
            &prepared.conversation_id,
            prepared.base_checkpoint_id,
            &messages,
        )
        .await
        .unwrap();
    assert_eq!(
        matched,
        (checkpoint, messages.len()),
        "batched checkpoints must remain recoverable"
    );
}

#[tokio::test]
async fn failing_user_write_rolls_back_its_context_in_the_same_transaction() {
    let (store, prepared) = setup().await;
    sqlx::query("CREATE TRIGGER reject_user BEFORE INSERT ON messages WHEN NEW.message_id = 'runtime:broken' BEGIN SELECT RAISE(ABORT, 'fixture user write failed'); END")
        .execute(store.pool()).await.unwrap();
    let error = append(
        &store,
        &prepared,
        prepared.base_checkpoint_id,
        &batch("broken", "B"),
    )
    .await
    .unwrap_err();
    assert!(error.to_string().contains("fixture user write failed"));
    assert!(store
        .load_current_messages(&prepared.conversation_id)
        .await
        .unwrap()
        .is_empty());
    assert!(store
        .message(&prepared.conversation_id, "request-context:broken")
        .await
        .unwrap()
        .is_none());
    assert_eq!(
        store
            .conversation(&prepared.conversation_id)
            .await
            .unwrap()
            .unwrap()
            .current_checkpoint_id,
        prepared.base_checkpoint_id
    );
}

#[test]
fn imported_history_needs_its_own_runtime_event() {
    let mut messages = batch("second", "B");
    let id = format!("{}item:0", crate::store::trailing_history_prefix("second"));
    messages.insert(
        0,
        CanonicalMessage::text(id, Role::User, Origin::User, "prior"),
    );
    assert!(has_event_identity("second", &messages));
    assert!(!has_event_identity("first", &messages));
    assert!(!has_event_identity("second", &messages[..2]));
    messages[0].message_id = format!("{}item:0", crate::store::trailing_history_prefix("first"));
    assert!(!has_event_identity("second", &messages));
}

#[tokio::test]
async fn interrupted_text_and_its_cue_commit_together_or_not_at_all() {
    use crate::run::{
        channel,
        interruption::{preserve_text, saved_text_pair},
    };

    let (store, run) = setup().await;
    let (port, mut session, _handle) = channel(run.run_id.clone(), 1);
    let base = run.base_checkpoint_id;
    sqlx::query(
        "CREATE TRIGGER reject_cue BEFORE INSERT ON messages
         WHEN NEW.message_id LIKE '%:interrupted:%:continue'
         BEGIN SELECT RAISE(ABORT, 'cue write failed'); END",
    )
    .execute(store.pool())
    .await
    .unwrap();
    let save = |head| preserve_text(&store, &run, &port, head, "1:0", "partial answer");
    let error = tokio::select! {
        result = save(base) => result.unwrap_err(),
        event = session.events.recv() => panic!("published a failed interruption: {event:?}"),
    };
    assert!(
        matches!(error, RunOutcome::Failed(RunFailure::Store(message)) if message.contains("cue write failed"))
    );
    assert_eq!(
        store
            .ensure_conversation(&run.conversation_id)
            .await
            .unwrap(),
        base
    );
    assert!(store
        .message(&run.conversation_id, "active:interrupted:1:0")
        .await
        .unwrap()
        .is_none());

    sqlx::query("DROP TRIGGER reject_cue")
        .execute(store.pool())
        .await
        .unwrap();
    let retry = save(base);
    tokio::pin!(retry);
    let event = tokio::select! {
        result = &mut retry => panic!("finished without publishing: {result:?}"),
        event = session.events.recv() => event,
    };
    let Some(RunEvent::MessagesCommitted(state)) = event else {
        panic!("missing interruption checkpoint");
    };
    assert_eq!(state.cause, CommitCause::Interrupted);
    state.barrier.complete(Ok(()));
    let published = retry.await.unwrap();
    assert_eq!(state.checkpoint_id, published);
    assert_eq!(
        store.checkpoint_parent(published).await.unwrap(),
        Some(base)
    );
    let saved = store.load_checkpoint_messages(published).await.unwrap();
    assert_eq!(saved.len(), 2);
    assert!(saved_text_pair(&run.run_id, &saved[0], &saved[1]));
    tokio::select! {
        result = save(published) => assert_eq!(result.unwrap(), published),
        event = session.events.recv() => panic!("republished an interruption: {event:?}"),
    }
}

#[test]
fn conflicting_runtime_identity_does_not_accept_a_new_context() {
    let history = batch("same", "A");
    let mut conflicting = batch("new", "B");
    conflicting[1].runtime_event_id = Some("same".into());
    assert!(crate::model::history_with_inputs(history, &conflicting).is_err());
}
