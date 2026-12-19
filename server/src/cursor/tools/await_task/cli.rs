//! CLI queues completion notifications until the parent turn ends. Observe the
//! local child turn directly without consuming or fabricating that notification.
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
};
use tokio::sync::watch;

use crate::cursor::{protocol::proto::agent::v1 as pb, transport::TransportParent};

#[derive(Default, Clone)]
pub(crate) struct Parents(Arc<Mutex<HashMap<String, Weak<CliTasks>>>>);

pub(crate) struct CliTasks {
    parents: Parents,
    request: String,
    calls: Mutex<HashMap<String, Task>>,
}

#[derive(Default)]
struct Task {
    agent: Option<String>,
    // The child may start and finish before the Task receipt arrives.
    turns: HashMap<String, watch::Sender<Option<bool>>>,
}

impl Parents {
    pub(crate) fn open(&self, request: &str) -> Arc<CliTasks> {
        let tasks = Arc::new(CliTasks {
            parents: self.clone(),
            request: request.into(),
            calls: Mutex::default(),
        });
        self.0.lock().insert(request.into(), Arc::downgrade(&tasks));
        tasks
    }

    pub(crate) fn child(&self, parent: &TransportParent, agent: &str) -> Option<Arc<Child>> {
        let tasks = self.0.lock().get(parent.request_id.as_ref()?)?.upgrade()?;
        let mut calls = tasks.calls.lock();
        let task = calls.get_mut(parent.tool_call_id.as_ref()?)?;
        if task.agent.as_deref().is_some_and(|id| id != agent) {
            return None;
        }
        let turn = task.turns.entry(agent.into()).or_default();
        Some(Arc::new(Child(turn.clone())))
    }
}

impl Drop for CliTasks {
    fn drop(&mut self) {
        let mut parents = self.parents.0.lock();
        if parents
            .get(&self.request)
            .is_some_and(|p| std::ptr::eq(p.as_ptr(), self))
        {
            parents.remove(&self.request);
        }
    }
}

pub(crate) struct Child(watch::Sender<Option<bool>>);

impl Child {
    pub(crate) fn settle(&self, success: bool) {
        self.0.send_if_modified(|state| {
            if state.is_some() {
                return false;
            }
            *state = Some(success);
            true
        });
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        self.settle(false);
    }
}

impl CliTasks {
    pub(crate) fn start(&self, call_id: &str) {
        self.calls.lock().insert(call_id.into(), Task::default());
    }

    pub(crate) fn received(&self, call: &pb::ToolCall) {
        let Some(pb::tool_call::Tool::TaskToolCall(task)) = &call.tool else {
            return;
        };
        let Some(pb::task_result::Result::Success(success)) =
            task.result.as_ref().and_then(|v| v.result.as_ref())
        else {
            return;
        };
        let (Some(call_id), Some(agent)) = (&call.tool_call_id, &success.agent_id) else {
            return;
        };
        let mut calls = self.calls.lock();
        if !success.is_background {
            calls.remove(call_id);
            return;
        }
        if !calls.contains_key(call_id) {
            return;
        }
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
                        .is_none_or(|turn| turn.borrow().is_none())
            });
        }
        if let Some(task) = calls.get_mut(call_id) {
            task.agent = Some(agent.clone());
            task.turns.retain(|id, _| id == agent);
            task.turns.entry(agent.clone()).or_default();
        }
    }

    pub(crate) fn observe(&self, agent: &str) -> Option<watch::Receiver<Option<bool>>> {
        let calls = self.calls.lock();
        let mut matching = calls
            .values()
            .filter(|task| task.agent.as_deref() == Some(agent));
        let task = matching.next()?;
        if matching.next().is_some() {
            return None;
        }
        Some(task.turns.get(agent)?.subscribe())
    }
}

pub(super) async fn observe(wait: &super::Wait) -> Result<pb::await_success::AwaitResult, String> {
    let id = &wait.args.task_id;
    let Some(mut turn) = wait
        .runtime
        .cli_tasks
        .as_ref()
        .and_then(|tasks| tasks.observe(id))
    else {
        return Err(format!("No unique background task {id} in this CLI run. Wait for the client's completion notification. Do not restart the task."));
    };
    let deadline = wait.started + std::time::Duration::from_millis(wait.args.wait_ms.into());
    let status = tokio::time::timeout_at(deadline, turn.wait_for(Option::is_some)).await;
    let elapsed = wait.started.elapsed().as_millis() as u64;
    match status {
        Ok(Ok(state)) if *state == Some(true) => Ok(super::output::complete(
            id, elapsed, "", 0, false, None, None,
        )),
        Ok(_) => Err(format!(
            "CLI subagent {id} stopped without completing its turn"
        )),
        Err(_) => Ok(super::output::running(id, elapsed, "", 0, false, None)),
    }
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

    #[test]
    fn early_completion_is_scoped_to_parent_call_and_acknowledged_agent() {
        let registry = Parents::default();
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
        child.settle(true);
        drop(child);
        assert!(tasks.observe("agent").is_none());
        tasks.received(&receipt());
        assert!(tasks.observe("wrong").is_none());
        assert!(registry.child(&parent("one"), "wrong").is_none());
        assert_eq!(*tasks.observe("agent").unwrap().borrow(), Some(true));
        drop(tasks);
        assert!(registry.0.lock().is_empty());
    }

    #[test]
    fn replacement_and_disconnect_dont_publish_stale_success() {
        let registry = Parents::default();
        let old = registry.open("one");
        old.start("call");
        let stale = registry.child(&parent("one"), "agent").unwrap();
        let tasks = registry.open("one");
        drop(old);
        tasks.start("call");
        tasks.received(&receipt());
        let status = tasks.observe("agent").unwrap();
        stale.settle(true);
        assert_eq!(*status.borrow(), None);
        drop(registry.child(&parent("one"), "agent").unwrap());
        assert_eq!(*status.borrow(), Some(false));
    }

    #[test]
    fn second_background_turn_has_its_own_waiter() {
        let registry = Parents::default();
        let tasks = registry.open("one");
        tasks.start("call");
        tasks.received(&receipt());
        let first = tasks.observe("agent").unwrap();
        registry
            .child(&parent("one"), "agent")
            .unwrap()
            .settle(true);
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
        assert_eq!(*first.borrow(), Some(true));
        assert_eq!(*next.borrow(), None);
        assert!(registry.child(&parent("one"), "agent").is_none());
        let mut second = parent("one");
        second.tool_call_id = Some("resume".into());
        registry.child(&second, "agent").unwrap().settle(false);
        assert_eq!(*next.borrow(), Some(false));
        assert_eq!(*first.borrow(), Some(true));
    }

    #[test]
    fn concurrent_receipts_for_one_agent_are_not_guessable() {
        let tasks = Parents::default().open("one");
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
        let registry = Parents::default();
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
                    .settle(true);
            }
            let result = tokio::time::timeout(std::time::Duration::from_secs(1), receiver.recv())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            assert!(!result.result().is_error);
            assert!(result.result().content.contains(if id == "poll" {
                "still_running"
            } else {
                "completed"
            }));
        }
    }
}
