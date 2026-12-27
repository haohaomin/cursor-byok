//! Resolve question visibility by task, independently of the parent's card ID.
use std::collections::HashMap;

use crate::{
    cursor::{
        compile,
        protocol::proto::agent::v1 as pb,
        tools::text::{js_whitespace, nonblank},
    },
    store::WorkerTask,
    Error, Result,
};

// The native card trims optional links. Apply that rule before computing
// task identities, comparing duplicates or admitting a visible wakeup.
pub(super) fn normalize_links(request: &mut pb::AgentRunRequest) {
    let Some(pb::conversation_action::Action::BackgroundTaskCompletionAction(action)) =
        request.action.as_mut().and_then(|a| a.action.as_mut())
    else {
        return;
    };
    for event in &mut action.completions {
        // Await and the native card use the trimmed task ID. Normalize it
        // before the completion ledger and the model see the notification.
        event.task_id = event.task_id.trim_matches(js_whitespace).to_owned();
        for id in [
            &mut event.tool_call_id,
            &mut event.subagent_id,
            &mut event.thread_id,
        ] {
            *id = id
                .as_deref()
                .map(|s| s.trim_matches(js_whitespace))
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
        }
        // Preserve explicit paths byte for byte. A blank placeholder must
        // not hide the terminal file or give a retry another identity.
        if event.output_path.as_deref().and_then(nonblank).is_none() {
            event.output_path = None;
        }
    }
}

#[derive(Default)]
pub(super) struct Notifications {
    pub tasks: HashMap<String, WorkerTask>,
    questions: Vec<(usize, String, Option<i64>)>,
}

impl Notifications {
    pub fn collect(action: &pb::BackgroundTaskCompletionAction) -> Result<Self> {
        use pb::BackgroundTaskCompletionReason as Reason;
        let mut batch = Self::default();
        for (index, event) in action.completions.iter().enumerate() {
            if event.kind != pb::BackgroundTaskKind::Subagent as i32 || event.task_id.is_empty() {
                continue;
            }
            let reason = event.reason();
            if !matches!(reason, Reason::TaskFinished | Reason::WorkerNeedsAttention) {
                continue;
            }
            let key = compile::background_task_id(event, pb::BackgroundTaskKind::Subagent)?;
            let task = batch.tasks.entry(key.clone()).or_default();
            if reason == Reason::TaskFinished {
                if event.status() != pb::BackgroundTaskStatus::Unspecified {
                    task.finished = true;
                }
            } else {
                let time = event
                    .completed_at_ms
                    .map(i64::try_from)
                    .transpose()
                    .map_err(|_| {
                        Error::Protocol("worker question timestamp out of range".into())
                    })?;
                task.latest_question_ms = task.latest_question_ms.max(time);
                if !event.record_only {
                    batch.questions.push((index, key, time));
                }
            }
        }
        Ok(batch)
    }

    /// Keep the original positions for batch ordering and reminder placement.
    /// An equal timestamp does not prove two questions are duplicates.
    pub fn suppress_stale(self, action: &mut pb::BackgroundTaskCompletionAction) {
        for (index, key, time) in self.questions {
            let task = &self.tasks[&key];
            if task.finished
                || time
                    .zip(task.latest_question_ms)
                    .is_some_and(|(at, latest)| at < latest)
            {
                action.completions[index].record_only = true;
            }
        }
    }
}
