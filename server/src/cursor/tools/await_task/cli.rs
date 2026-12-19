//! CLI queues completion notifications until the parent turn ends. Observe the
//! local child turn directly without consuming or fabricating that notification.
use crate::store::Store;
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock, Weak},
};
use tokio::sync::{watch, Notify};

use crate::cursor::{protocol::proto::agent::v1 as pb, transport::TransportParent};

#[derive(Clone)]
pub(crate) struct Parents {
    requests: Arc<Mutex<HashMap<String, Weak<CliTasks>>>>,
    store: Store,
    changed: Arc<Notify>,
}

#[derive(Default)]
struct Slot {
    round: OnceLock<String>,
    turn: watch::Sender<Turn>,
}

pub(crate) struct CliTasks {
    parents: Parents,
    request: String,
    calls: Mutex<HashMap<String, Task>>,
}

#[derive(Default)]
struct Task {
    agent: Option<String>,
    // The child may start and finish before the Task receipt arrives.
    turns: HashMap<String, Arc<Slot>>,
}

impl Parents {
    pub(crate) fn new(store: Store) -> Self {
        Self {
            requests: Default::default(),
            store,
            changed: Default::default(),
        }
    }

    async fn persist(&self, slot: &Slot, call: &str, agent: &str) {
        let Some(round) = slot.round.get() else {
            return;
        };
        let answer = match &*slot.turn.borrow() {
            Turn::Pending => return,
            Turn::Stopped => None,
            Turn::Completed(text) => Some(text.clone()),
        };
        if let Err(error) = self
            .store
            .finish_cli_task(round, call, agent, answer.as_deref())
            .await
        {
            tracing::warn!(%error, "could not save CLI task result");
        }
        self.changed.notify_waiters();
    }

    pub(crate) async fn connect(
        &self,
        parent: &TransportParent,
        agent: &str,
    ) -> Option<Arc<Child>> {
        if let Some(child) = self.child(parent, agent) {
            return Some(child);
        }
        let call = parent.tool_call_id.as_deref()?;
        let request = parent.request_id.as_deref()?;
        let round = match self.store.cli_parent_round(request, call, agent).await {
            Ok(round) => round?,
            Err(error) => {
                tracing::warn!(%error, "could not identify CLI parent");
                return None;
            }
        };
        let slot = Slot {
            round: OnceLock::from(round),
            ..Default::default()
        };
        Some(Arc::new(Child {
            slot: Arc::new(slot),
            call: call.into(),
            agent: agent.into(),
        }))
    }

    pub(crate) fn open(&self, request: &str) -> Arc<CliTasks> {
        let tasks = Arc::new(CliTasks {
            parents: self.clone(),
            request: request.into(),
            calls: Mutex::default(),
        });
        self.requests
            .lock()
            .insert(request.into(), Arc::downgrade(&tasks));
        tasks
    }

    fn child(&self, parent: &TransportParent, agent: &str) -> Option<Arc<Child>> {
        let tasks = self
            .requests
            .lock()
            .get(parent.request_id.as_ref()?)?
            .upgrade()?;
        let mut calls = tasks.calls.lock();
        let call = parent.tool_call_id.as_ref()?;
        let task = calls.get_mut(call)?;
        if task.agent.as_deref().is_some_and(|id| id != agent) {
            return None;
        }
        let turn = task.turns.entry(agent.into()).or_default();
        Some(Arc::new(Child {
            slot: turn.clone(),
            call: call.clone(),
            agent: agent.into(),
        }))
    }
}

impl Drop for CliTasks {
    fn drop(&mut self) {
        let mut parents = self.parents.requests.lock();
        if parents
            .get(&self.request)
            .is_some_and(|p| std::ptr::eq(p.as_ptr(), self))
        {
            parents.remove(&self.request);
        }
    }
}

// Only the final answer belongs to Await, never reasoning or earlier tool rounds.
#[derive(Default, Debug, PartialEq, Eq)]
pub(crate) enum Turn {
    #[default]
    Pending,
    Completed(Arc<str>),
    Stopped,
}

pub(crate) struct Child {
    slot: Arc<Slot>,
    call: String,
    agent: String,
}

impl Child {
    pub(crate) async fn closed(&self, parents: &Parents) {
        self.settle(None);
        parents.persist(&self.slot, &self.call, &self.agent).await;
    }

    pub(crate) fn settle(&self, answer: Option<Arc<str>>) {
        self.slot.turn.send_if_modified(|state| {
            if *state != Turn::Pending {
                return false;
            }
            *state = answer.map_or(Turn::Stopped, Turn::Completed);
            true
        });
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        self.settle(None);
    }
}

impl CliTasks {
    pub(crate) fn start(&self, call_id: &str) {
        self.calls.lock().insert(call_id.into(), Task::default());
    }

    // Bind the actual stored round, not the most recent call with the same ID.
    // Whichever happens last (receipt or EndStream) saves the terminal state.
    pub(crate) async fn recorded(&self, call: &str, agent: &str, round: String) {
        let slot = self
            .calls
            .lock()
            .get(call)
            .and_then(|task| task.turns.get(agent))
            .cloned();
        if let Some(slot) = slot {
            if slot.round.set(round).is_ok() {
                self.parents.persist(&slot, call, agent).await;
            }
        }
    }

    pub(crate) fn received(&self, call: &pb::ToolCall) -> Option<String> {
        let pb::tool_call::Tool::TaskToolCall(task) = call.tool.as_ref()? else {
            return None;
        };
        let pb::task_result::Result::Success(success) = task.result.as_ref()?.result.as_ref()?
        else {
            return None;
        };
        let call_id = call.tool_call_id.as_ref()?;
        let agent = success.agent_id.as_ref().filter(|id| !id.is_empty())?;
        let mut calls = self.calls.lock();
        if !success.is_background {
            calls.remove(call_id);
            return None;
        }
        calls.get(call_id)?;
        // A resumed background turn reuses the agent ID, but has a new
        // call ID. Retire only finished turns. Existing receivers keep
        // their own answer and overlapping live turns stay ambiguous.
        if task.args.as_ref().and_then(|args| args.resume.as_ref()) == Some(agent) {
            calls.retain(|id, prior| {
                id == call_id
                    || prior.agent.as_ref() != Some(agent)
                    || prior
                        .turns
                        .get(agent)
                        .is_none_or(|turn| *turn.turn.borrow() == Turn::Pending)
            });
        }
        let task = calls.get_mut(call_id)?;
        task.agent = Some(agent.clone());
        task.turns.retain(|id, _| id == agent);
        task.turns.entry(agent.clone()).or_default();
        Some(agent.clone())
    }

    pub(crate) fn observe(&self, agent: &str) -> Option<watch::Receiver<Turn>> {
        let calls = self.calls.lock();
        let mut matching = calls
            .values()
            .filter(|task| task.agent.as_deref() == Some(agent));
        let task = matching.next()?;
        if matching.next().is_some() {
            return None;
        }
        Some(task.turns.get(agent)?.turn.subscribe())
    }
}

pub(super) async fn observe(wait: &super::Wait) -> Result<Option<Arc<str>>, String> {
    let id = &wait.args.task_id;
    let deadline = wait.started + std::time::Duration::from_millis(wait.args.wait_ms.into());
    let unknown = || {
        format!("No unique background task {id} on this CLI branch. Wait for the client's completion notification. Do not restart the task.")
    };
    let tasks = wait.runtime.cli_tasks.as_ref().ok_or_else(unknown)?;
    let Some(mut turn) = tasks.observe(id) else {
        if tasks
            .calls
            .lock()
            .values()
            .any(|t| t.agent.as_deref() == Some(id))
        {
            return Err(unknown());
        }
        let mut selected = None;
        loop {
            // Subscribe before the read to cover completion during the query.
            let changed = tasks.parents.changed.notified();
            let task = tasks
                .parents
                .store
                .cli_task(&wait.context.conversation_id, id)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(unknown)?;
            let key = (task.round_id, task.call_id);
            if selected.as_ref().is_some_and(|prior| prior != &key) {
                return Err(unknown());
            }
            selected = Some(key);
            if task.finished {
                return task.answer.map(|s| Some(Arc::from(s))).ok_or_else(|| {
                    format!("CLI subagent {id} stopped without completing its turn")
                });
            }
            if tokio::time::timeout_at(deadline, changed).await.is_err() {
                return Ok(None);
            }
        }
    };
    let status = tokio::time::timeout_at(deadline, turn.wait_for(|t| *t != Turn::Pending)).await;
    match status {
        Ok(Ok(state)) => {
            if let Turn::Completed(answer) = &*state {
                return Ok(Some(answer.clone()));
            }
        }
        Ok(Err(_)) => {}
        Err(_) => return Ok(None),
    }
    Err(format!(
        "CLI subagent {id} stopped without completing its turn"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cursor::transport::TransportParent;

    fn parent(id: &str) -> TransportParent {
        TransportParent {
            request_id: Some(id.into()),
            tool_call_id: Some("call".into()),
        }
    }

    fn receipt() -> pb::ToolCall {
        pb::ToolCall {
            tool_call_id: Some("call".into()),
            tool: Some(pb::tool_call::Tool::TaskToolCall(pb::TaskToolCall {
                result: Some(pb::TaskResult {
                    result: Some(pb::task_result::Result::Success(pb::TaskSuccess {
                        agent_id: Some("agent".into()),
                        is_background: true,
                        ..Default::default()
                    })),
                }),
                ..Default::default()
            })),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn early_completion_is_scoped_to_parent_call_and_acknowledged_agent() {
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = registry.open("one");
        tasks.start("call");
        assert!(registry.child(&parent("other"), "agent").is_none());
        assert!(registry
            .child(
                &TransportParent {
                    tool_call_id: None,
                    ..parent("one")
                },
                "agent"
            )
            .is_none());
        let child = registry.child(&parent("one"), "agent").unwrap();
        child.settle(Some("child answer".into()));
        drop(child);
        assert!(tasks.observe("agent").is_none());
        tasks.received(&receipt());
        assert!(tasks.observe("wrong").is_none());
        assert!(registry.child(&parent("one"), "wrong").is_none());
        assert_eq!(
            *tasks.observe("agent").unwrap().borrow(),
            Turn::Completed("child answer".into())
        );
        drop(tasks);
        assert!(registry.requests.lock().is_empty());
    }

    #[tokio::test]
    async fn replacement_and_disconnect_dont_publish_stale_success() {
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let old = registry.open("one");
        old.start("call");
        let stale = registry.child(&parent("one"), "agent").unwrap();
        let tasks = registry.open("one");
        drop(old);
        tasks.start("call");
        tasks.received(&receipt());
        let status = tasks.observe("agent").unwrap();
        stale.settle(Some("child answer".into()));
        assert_eq!(*status.borrow(), Turn::Pending);
        drop(registry.child(&parent("one"), "agent").unwrap());
        assert_eq!(*status.borrow(), Turn::Stopped);
    }

    #[tokio::test]
    async fn second_background_turn_has_its_own_waiter() {
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = registry.open("one");
        tasks.start("call");
        tasks.received(&receipt());
        let first = tasks.observe("agent").unwrap();
        registry
            .child(&parent("one"), "agent")
            .unwrap()
            .settle(Some("child answer".into()));
        tasks.start("resume");
        let mut resumed = receipt();
        resumed.tool_call_id = Some("resume".into());
        let Some(pb::tool_call::Tool::TaskToolCall(task)) = &mut resumed.tool else {
            unreachable!()
        };
        task.args = Some(pb::TaskArgs {
            resume: Some("agent".into()),
            ..Default::default()
        });
        tasks.received(&resumed);
        let next = tasks.observe("agent").unwrap();
        assert_eq!(*first.borrow(), Turn::Completed("child answer".into()));
        assert_eq!(*next.borrow(), Turn::Pending);
        assert!(registry.child(&parent("one"), "agent").is_none());
        let mut second = parent("one");
        second.tool_call_id = Some("resume".into());
        registry.child(&second, "agent").unwrap().settle(None);
        assert_eq!(*next.borrow(), Turn::Stopped);
        assert_eq!(*first.borrow(), Turn::Completed("child answer".into()));
    }

    #[tokio::test]
    async fn concurrent_receipts_for_one_agent_are_not_guessable() {
        let tasks = Parents::new(Store::connect("sqlite::memory:").await.unwrap()).open("one");
        for id in ["call", "overlap"] {
            tasks.start(id);
            let mut call = receipt();
            call.tool_call_id = Some(id.into());
            tasks.received(&call);
        }
        assert!(tasks.observe("agent").is_none());
    }

    #[tokio::test]
    async fn cli_await_observes_only_and_never_dispatches_an_exec() {
        use crate::cursor::tools::{
            runtime::{CursorToolRuntime, ExecContext},
            tool_call_result::tool_result_channel,
        };
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = registry.open("one");
        tasks.start("call");
        tasks.received(&receipt());
        let mut runtime = CursorToolRuntime::default();
        runtime.cli_tasks = Some(tasks);
        let (sender, mut receiver) = tool_result_channel();
        let context = ExecContext {
            allow_subagents: true,
            ..Default::default()
        };
        for (id, ms) in [("poll", 0), ("wait", 5000), ("again", 0)] {
            let args = serde_json::json!({"task_id":"agent","block_until_ms":ms});
            let call = crate::model::ToolCall {
                name: "Await".into(),
                index: 0,
                call_id: id.into(),
                model_call_id: "model".into(),
                arguments_text: args.to_string(),
                arguments: args,
                argument_error: None,
            };
            let started = super::super::start(&runtime, &sender, &call, &context)
                .await
                .unwrap();
            assert!(started.messages.is_empty());
            if id == "wait" {
                registry
                    .child(&parent("one"), "agent")
                    .unwrap()
                    .settle(Some("child answer".into()));
            }
            let result = tokio::time::timeout(std::time::Duration::from_secs(1), receiver.recv())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            assert!(!result.result().is_error);
            let body: serde_json::Value = serde_json::from_str(&result.result().content).unwrap();
            assert_eq!(
                body.get("final_message").and_then(|s| s.as_str()),
                (id != "poll").then_some("child answer")
            );
            assert!(result.result().content.contains(if id == "poll" {
                "still_running"
            } else {
                "completed"
            }));
        }
    }
}
