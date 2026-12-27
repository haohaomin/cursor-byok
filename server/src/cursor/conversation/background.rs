//! Admits each background completion once before importing state or waking a Run.
use std::{collections::HashSet, sync::Arc};

use parking_lot::Mutex;

use crate::{
    cursor::{compile, protocol::proto::agent::v1 as pb},
    model::ConversationId,
    store::Store,
    Result,
};

type Key = (ConversationId, String);

#[derive(Clone, Default)]
pub(super) struct BackgroundCompletions(Arc<Mutex<HashSet<Key>>>);

pub(super) enum Admission {
    Ordinary,
    Ignored,
    New(CompletionGuard),
    Duplicate,
}

pub(super) struct CompletionGuard {
    pending: BackgroundCompletions,
    keys: Vec<Key>,
}

impl Drop for CompletionGuard {
    fn drop(&mut self) {
        let mut pending = self.pending.0.lock();
        for key in &self.keys {
            pending.remove(key);
        }
    }
}

impl BackgroundCompletions {
    pub async fn admit(
        &self,
        store: &Store,
        request_id: &str,
        request: &mut pb::AgentRunRequest,
    ) -> Result<Admission> {
        let Some(action) = request
            .action
            .as_ref()
            .and_then(|action| action.action.as_ref())
        else {
            return Ok(Admission::Ordinary);
        };
        if !matches!(
            action,
            pb::conversation_action::Action::BackgroundTaskCompletionAction(_)
        ) {
            return Ok(Admission::Ordinary);
        }
        let events = compile::background_completion_events(request)?;
        if events.is_empty() {
            return Ok(Admission::Ignored);
        }
        let conversation = ConversationId::new(
            request
                .conversation_id
                .clone()
                .unwrap_or_else(|| request_id.into()),
        );
        let mut guard = CompletionGuard {
            pending: self.clone(),
            keys: Vec::new(),
        };
        let claimed = {
            let mut pending = self.0.lock();
            events
                .into_iter()
                .filter_map(|(index, event)| {
                    let key = (conversation.clone(), event);
                    if pending.insert(key.clone()) {
                        guard.keys.push(key.clone());
                        Some((index, key))
                    } else {
                        None
                    }
                })
                .collect::<Vec<_>>()
        };
        if claimed.is_empty() {
            return Ok(Admission::Duplicate);
        }
        let ids: Vec<_> = claimed.iter().map(|(_, key)| key.1.as_str()).collect();
        let recorded = store.recorded_runtime_events(&conversation, &ids).await?;
        let admitted: HashSet<_> = claimed
            .into_iter()
            .filter_map(|(index, key)| (!recorded.contains(&key.1)).then_some(index))
            .collect();
        if admitted.is_empty() {
            return Ok(Admission::Duplicate);
        }
        let Some(pb::conversation_action::Action::BackgroundTaskCompletionAction(action)) = request
            .action
            .as_mut()
            .and_then(|action| action.action.as_mut())
        else {
            unreachable!()
        };
        let mut index = 0;
        action.completions.retain(|_| {
            let keep = admitted.contains(&index);
            index += 1;
            keep
        });
        Ok(Admission::New(guard))
    }
}

#[tokio::test]
async fn completion_admission_looks_up_the_batch_once_and_keeps_pending_ownership() {
    use crate::model::RuntimeEvent;

    let (store, checkouts) = Store::counting_checkouts().await;
    let pending = BackgroundCompletions::default();
    let completions = (0..40)
        .map(|i| pb::BackgroundTaskCompletion {
            task_id: format!("task-{i}"),
            kind: pb::BackgroundTaskKind::Shell as i32,
            title: "Shell completed".into(),
            reason: pb::BackgroundTaskCompletionReason::TaskFinished as i32,
            status: pb::BackgroundTaskStatus::Success as i32,
            ..Default::default()
        })
        .collect();
    let request = pb::AgentRunRequest {
        conversation_id: Some("parent".into()),
        action: Some(pb::ConversationAction {
            action: Some(
                pb::conversation_action::Action::BackgroundTaskCompletionAction(
                    pb::BackgroundTaskCompletionAction {
                        completions,
                        ..Default::default()
                    },
                ),
            ),
            ..Default::default()
        }),
        ..Default::default()
    };
    let events = compile::background_completion_events(&request).unwrap();
    let messages = events
        .iter()
        .map(|(_, id)| {
            RuntimeEvent {
                event_id: id.clone(),
                text: "saved".into(),
            }
            .into_message()
        })
        .collect::<Vec<_>>();
    let parent = ConversationId::new("parent");
    store
        .import_checkpoint(&parent, &messages[..2])
        .await
        .unwrap();
    store
        .import_checkpoint(&ConversationId::new("other"), &messages)
        .await
        .unwrap();
    let ids: Vec<_> = events.iter().map(|(_, id)| id.as_str()).collect();
    let before = checkouts();
    let saved = store.runtime_messages(&parent, &ids).await.unwrap();
    assert_eq!(checkouts() - before, 1);
    assert_eq!(saved.len(), 2);
    assert_eq!(saved[ids[0]], messages[0]);
    assert_eq!(saved[ids[1]], messages[1]);
    let mut first = request.clone();
    let before = checkouts();
    let Admission::New(guard) = pending.admit(&store, "a", &mut first).await.unwrap() else {
        panic!("missing new notifications");
    };
    assert_eq!(checkouts() - before, 1);
    let ids = |request| {
        compile::background_completion_events(request)
            .unwrap()
            .into_iter()
            .map(|(_, id)| id)
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&first), ids(&request)[2..]);
    assert!(matches!(
        pending
            .admit(&store, "b", &mut request.clone())
            .await
            .unwrap(),
        Admission::Duplicate
    ));
    drop(guard);
    store.import_checkpoint(&parent, &messages).await.unwrap();
    let before = checkouts();
    assert!(matches!(
        pending
            .admit(&store, "c", &mut request.clone())
            .await
            .unwrap(),
        Admission::Duplicate
    ));
    assert_eq!(checkouts() - before, 1);
}
