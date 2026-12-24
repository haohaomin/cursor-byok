//! CLI queues completion notifications until the parent turn ends. Observe the
//! local child turn directly without consuming or fabricating that notification.
mod steer;
use crate::store::Store;
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock, Weak},
};
pub(crate) use steer::{Reporter, Steering};
use tokio::sync::{watch, Notify};

use crate::cursor::{
    protocol::proto::agent::v1 as pb,
    transport::{TransportLifecycle, TransportParent},
};

type Receipt = (String, String);

#[derive(Clone)]
pub(crate) struct Parents {
    slots: Arc<Mutex<HashMap<Receipt, Weak<Slot>>>>,
    requests: Arc<Mutex<HashMap<String, Weak<CliTasks>>>>,
    store: Store,
    changes: Arc<Mutex<HashMap<String, Weak<Notify>>>>,
}

#[derive(Default)]
struct Slot {
    round: OnceLock<String>,
    confirmed: Option<watch::Receiver<bool>>,
    owner: Mutex<Weak<Child>>,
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
    confirm: Option<watch::Sender<bool>>,
    // The child may start and finish before the Task receipt arrives.
    turns: HashMap<String, Arc<Slot>>,
}

impl Task {
    fn slot(&mut self, agent: &str) -> Arc<Slot> {
        self.turns
            .entry(agent.into())
            .or_insert_with(|| {
                Arc::new(Slot {
                    confirmed: self.confirm.as_ref().map(watch::Sender::subscribe),
                    ..Default::default()
                })
            })
            .clone()
    }
}

impl Parents {
    pub(crate) fn new(store: Store) -> Self {
        Self {
            requests: Default::default(),
            slots: Default::default(),
            store,
            changes: Default::default(),
        }
    }

    // The agent ID is available before the first database read. It only scopes
    // wakeups. The branch and exact receipt still authorize every answer.
    fn changes_for(&self, agent: &str) -> Arc<Notify> {
        let mut changes = self.changes.lock();
        if let Some(existing) = changes.get(agent).and_then(Weak::upgrade) {
            return existing;
        }
        changes.retain(|_, signal| signal.strong_count() > 0);
        let signal = Arc::new(Notify::new());
        changes.insert(agent.to_owned(), Arc::downgrade(&signal));
        signal
    }

    // A parent request can disappear while its child is still running. Keep
    // the same ownership boundary across transports for this exact receipt.
    fn bind(&self, round: String, call: &str, slot: Arc<Slot>) -> Option<Arc<Slot>> {
        let mut slots = self.slots.lock();
        slots.retain(|_, slot| slot.strong_count() > 0);
        let key = (round, call.to_owned());
        if let Some(existing) = slots.get(&key).and_then(Weak::upgrade) {
            return Some(existing);
        }
        slot.round.set(key.0.clone()).ok()?;
        slots.insert(key, Arc::downgrade(&slot));
        Some(slot)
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
        if let Some(signal) = self.changes.lock().get(agent).and_then(Weak::upgrade) {
            signal.notify_waiters();
        }
    }

    pub(crate) async fn connect(
        &self,
        parent: &TransportParent,
        agent: &str,
        transport: TransportLifecycle,
    ) -> Option<Arc<Child>> {
        let call = parent.tool_call_id.as_deref()?;
        if let Some(slot) = self.local_slot(parent, agent) {
            return Some(slot.connect(call, agent, transport));
        }
        let request = parent.request_id.as_deref()?;
        let round = match self.store.cli_parent_round(request, call, agent).await {
            Ok(round) => round?,
            Err(error) => {
                tracing::warn!(%error, "could not identify CLI parent");
                return None;
            }
        };
        let slot = self.bind(round, call, Arc::default())?;
        Some(slot.connect(call, agent, transport))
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

    fn local_slot(&self, parent: &TransportParent, agent: &str) -> Option<Arc<Slot>> {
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
        Some(task.slot(agent))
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
    target: Mutex<Option<steer::Target>>,
    transport: TransportLifecycle,
    slot: Arc<Slot>,
    call: String,
    agent: String,
}

impl Slot {
    fn connect(
        self: &Arc<Self>,
        call: &str,
        agent: &str,
        transport: TransportLifecycle,
    ) -> Arc<Child> {
        let child = Arc::new(Child {
            target: Mutex::default(),
            transport,
            slot: self.clone(),
            call: call.into(),
            agent: agent.into(),
        });
        *self.owner.lock() = Arc::downgrade(&child);
        child
    }

    fn connected(&self) -> bool {
        // A split BidiAppend can reserve a run without a RunSSE subscriber.
        self.owner
            .lock()
            .upgrade()
            .is_some_and(|child| child.transport.has_stream())
    }
}

impl Child {
    pub(crate) async fn closed(&self, parents: &Parents) {
        // A transport loss is recoverable. Only an explicit terminal frame
        // may settle the turn, and a late close cannot detach its replacement.
        {
            let mut owner = self.slot.owner.lock();
            if std::ptr::eq(owner.as_ptr(), self) {
                *owner = Weak::new();
            }
        }
        parents.persist(&self.slot, &self.call, &self.agent).await;
    }

    pub(crate) fn settle(&self, answer: Option<Arc<str>>) {
        let owner = self.slot.owner.lock();
        if !std::ptr::eq(owner.as_ptr(), self) {
            return;
        }
        self.slot.turn.send_if_modified(|state| {
            if *state != Turn::Pending {
                return false;
            }
            *state = answer.map_or(Turn::Stopped, Turn::Completed);
            true
        });
    }
}

impl CliTasks {
    pub(crate) fn start(&self, call_id: &str, background: bool) {
        self.calls.lock().insert(
            call_id.into(),
            Task {
                confirm: background.then(watch::Sender::default),
                ..Default::default()
            },
        );
    }

    // Saving a native card precedes the canonical Task commit. Only the latter
    // makes the receipt visible to the parent branch and authorizes reports.
    pub(crate) fn committed(&self, call: &str, round: &str) {
        let mut calls = self.calls.lock();
        let Some(task) = calls.get_mut(call) else {
            return;
        };
        let Some(slot) = task.agent.as_ref().and_then(|id| task.turns.get(id)) else {
            return;
        };
        if slot.round.get().is_some_and(|id| id == round) {
            if let Some(confirm) = task.confirm.take() {
                confirm.send_replace(true);
            }
        }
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
        if let Some(slot) = slot.and_then(|slot| self.parents.bind(round, call, slot)) {
            self.parents.persist(&slot, call, agent).await;
        }
    }

    pub(crate) fn received(&self, call: &pb::ToolCall) -> Option<String> {
        let pb::tool_call::Tool::TaskToolCall(task) = call.tool.as_ref()? else {
            return None;
        };
        let call_id = call.tool_call_id.as_ref()?;
        let agent = match task.result.as_ref().and_then(|r| r.result.as_ref()) {
            Some(pb::task_result::Result::Success(success))
                if success.is_background
                    && success.background_reason()
                        != pb::SubagentBackgroundReason::QueuedFollowUp =>
            {
                success.agent_id.as_ref().filter(|id| !id.trim().is_empty())
            }
            _ => None,
        };
        let mut calls = self.calls.lock();
        // A local follow-up can reuse the provider call ID without starting
        // another Exec. Only retire unbound registrations on terminal receipts.
        if let Some(bound) = &calls.get(call_id)?.agent {
            return agent.filter(|id| *id == bound).cloned();
        }
        let Some(agent) = agent else {
            calls.remove(call_id);
            return None;
        };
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
        task.slot(agent);
        Some(agent.clone())
    }

    #[cfg(test)]
    pub(crate) fn observe(&self, agent: &str) -> Option<watch::Receiver<Turn>> {
        Some(self.slot(agent)?.turn.subscribe())
    }

    fn slot(&self, agent: &str) -> Option<Arc<Slot>> {
        let calls = self.calls.lock();
        let mut matching = calls
            .values()
            .filter(|task| task.agent.as_deref() == Some(agent));
        let task = matching.next()?;
        if matching.next().is_some() {
            return None;
        }
        task.turns.get(agent).cloned()
    }
}

pub(super) async fn observe(wait: &super::Wait) -> Result<Option<Arc<str>>, String> {
    let id = &wait.args.task_id;
    let deadline = wait.started + std::time::Duration::from_millis(wait.args.wait_ms.into());
    let unknown = || {
        format!("No unique background task {id} on this CLI branch. Wait for the client's completion notification. Do not restart the task.")
    };
    let tasks = wait.runtime.cli_tasks.as_ref().ok_or_else(unknown)?;
    let timed_out = |slot: Option<&Slot>| {
        if slot.is_some_and(Slot::connected) {
            Ok(None)
        } else {
            Err(format!("Cannot confirm the status of CLI subagent {id}. Wait for the client to reconnect or send a completion notification. Do not restart the task."))
        }
    };
    let local = tasks.slot(id);
    // Once the receipt is bound, use the same branch lookup for this request
    // and later ones. Reports and completion both wake the observer.
    let Some(slot) = local.as_ref().filter(|s| s.round.get().is_none()) else {
        if local.is_none()
            && tasks
                .calls
                .lock()
                .values()
                .any(|t| t.agent.as_deref() == Some(id))
        {
            return Err(unknown());
        }
        let mut selected = None;
        let changes = tasks.parents.changes_for(id);
        loop {
            // Subscribe before the read to cover completion during the query.
            let changed = changes.notified();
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

            if task.finished {
                return task.answer.map(|s| Some(Arc::from(s))).ok_or_else(|| {
                    format!("CLI subagent {id} stopped without completing its turn")
                });
            }
            if task.has_report {
                return Ok(None);
            }
            // timeout_at polls a ready notification before checking its timer.
            // Always allow the first read, but never extend a poll on wakeup.
            if tokio::time::Instant::now() >= deadline
                || tokio::time::timeout_at(deadline, changed).await.is_err()
            {
                let live = tasks.parents.slots.lock().get(&key).and_then(Weak::upgrade);
                return timed_out(live.as_deref());
            }
            selected = Some(key);
        }
    };
    let mut turn = slot.turn.subscribe();
    let status = tokio::time::timeout_at(deadline, turn.wait_for(|t| *t != Turn::Pending)).await;
    match status {
        Ok(Ok(state)) => {
            if let Turn::Completed(answer) = &*state {
                return Ok(Some(answer.clone()));
            }
        }
        Ok(Err(_)) => {}
        Err(_) => return timed_out(Some(slot)),
    }
    Err(format!(
        "CLI subagent {id} stopped without completing its turn"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cursor::transport::TransportParent;

    impl Parents {
        pub(in crate::cursor::tools) fn child(
            &self,
            parent: &TransportParent,
            agent: &str,
        ) -> Option<Arc<Child>> {
            let transport = TransportLifecycle::new();
            transport.attach_stream();
            Some(self.local_slot(parent, agent)?.connect(
                parent.tool_call_id.as_deref()?,
                agent,
                transport,
            ))
        }
    }

    fn parent(id: &str) -> TransportParent {
        TransportParent {
            request_id: Some(id.into()),
            tool_call_id: Some("call".into()),
        }
    }

    fn receipt() -> pb::ToolCall {
        background_receipt(Some("agent"), pb::SubagentBackgroundReason::AgentRequest)
    }

    fn background_receipt(
        agent: Option<&str>,
        reason: pb::SubagentBackgroundReason,
    ) -> pb::ToolCall {
        pb::ToolCall {
            tool_call_id: Some("call".into()),
            tool: Some(pb::tool_call::Tool::TaskToolCall(pb::TaskToolCall {
                result: Some(pb::TaskResult {
                    result: Some(pb::task_result::Result::Success(pb::TaskSuccess {
                        agent_id: agent.map(str::to_owned),
                        is_background: true,
                        background_reason: reason as i32,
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
        tasks.start("call", false);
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
        old.start("call", false);
        let stale = registry.child(&parent("one"), "agent").unwrap();
        let tasks = registry.open("one");
        drop(old);
        tasks.start("call", false);
        tasks.received(&receipt());
        let status = tasks.observe("agent").unwrap();
        stale.settle(Some("child answer".into()));
        assert_eq!(*status.borrow(), Turn::Pending);
        drop(registry.child(&parent("one"), "agent").unwrap());
        assert_eq!(*status.borrow(), Turn::Pending);
        assert!(!tasks.slot("agent").unwrap().connected());
    }

    #[tokio::test]
    async fn unidentified_handoff_does_not_accept_arbitrary_children() {
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = registry.open("one");
        for id in [None, Some("   ")] {
            tasks.start("call", false);
            let handoff = background_receipt(id, pb::SubagentBackgroundReason::UserRequest);
            assert!(tasks.received(&handoff).is_none());
            assert!(registry.child(&parent("one"), "unrelated").is_none());
        }
    }

    #[tokio::test]
    async fn queued_follow_up_retires_only_the_new_registration() {
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = registry.open("one");
        tasks.start("call", false);
        tasks.received(&receipt());
        let original = registry.child(&parent("one"), "agent").unwrap();
        tasks.start("follow", false);
        let mut queued =
            background_receipt(Some("agent"), pb::SubagentBackgroundReason::QueuedFollowUp);
        queued.tool_call_id = Some("follow".into());
        assert!(tasks.received(&queued).is_none());
        let mut follow = parent("one");
        follow.tool_call_id = Some("follow".into());
        assert!(registry.child(&follow, "agent").is_none());
        assert!(registry.child(&follow, "other").is_none());

        // An in-process interrupt can reuse an earlier provider call ID
        // without opening another client execution.
        queued.tool_call_id = Some("call".into());
        assert!(tasks.received(&queued).is_none());
        if let Some(pb::tool_call::Tool::TaskToolCall(task)) = &mut queued.tool {
            task.result = Some(pb::TaskResult {
                result: Some(pb::task_result::Result::Error(Default::default())),
            });
        }
        assert!(tasks.received(&queued).is_none());
        original.settle(Some("answer".into()));
        assert_eq!(
            *tasks.observe("agent").unwrap().borrow(),
            Turn::Completed("answer".into())
        );
    }

    #[tokio::test]
    async fn closed_cli_task_has_an_error_on_its_own_card() {
        check_terminal_receipt(
            serde_json::json!({"description":"child","prompt":"check"}),
            None,
        )
        .await;
    }

    #[tokio::test]
    async fn malformed_background_receipt_keeps_task_error_and_retires_registration() {
        check_terminal_receipt(
            serde_json::json!({"description":"child","prompt":"check","run_in_background":true}),
            pb::subagent_result::Result::Success(Default::default()),
        )
        .await;
    }

    #[tokio::test]
    async fn foreground_resume_without_agent_id_retires_the_pending_cli_call() {
        check_terminal_receipt(
            serde_json::json!({"resume":"agent", "prompt":"continue"}),
            pb::subagent_result::Result::Success(pb::SubagentSuccess {
                final_message: Some("finished".into()),
                ..Default::default()
            }),
        )
        .await;
    }

    #[tokio::test]
    async fn failed_cli_task_retires_registration_after_the_client_receipt() {
        check_terminal_receipt(
            serde_json::json!({"description":"child","prompt":"check","run_in_background":true}),
            pb::subagent_result::Result::Error(pb::SubagentError {
                agent_id: Some("agent".into()),
                error: "child failed to start".into(),
            }),
        )
        .await;
    }

    async fn check_terminal_receipt(
        args: serde_json::Value,
        response: impl Into<Option<pb::subagent_result::Result>>,
    ) {
        use crate::cursor::tools::{
            codec::{client_event, exec_ended, ClientExecEvent},
            runtime::{CursorToolRuntime, ExecContext},
        };

        let response = response.into();
        let failed = !matches!(&response, Some(pb::subagent_result::Result::Success(s)) if s.final_message.is_some());
        let parents = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = parents.open("one");
        let mut runtime = CursorToolRuntime::default();
        runtime.cli_tasks = Some(tasks.clone());
        let call = crate::model::ToolCall {
            index: 0,
            name: "Task".into(),
            call_id: "call".into(),
            model_call_id: "model".into(),
            arguments_text: args.to_string(),
            arguments: args,
            argument_error: None,
        };
        let id = runtime
            .reserve_exec(&call, &ExecContext::default())
            .await
            .unwrap();
        let early = parents.child(&parent("one"), "agent").unwrap();
        let event = if let Some(response) = response {
            let message = pb::ExecClientMessage {
                id,
                message: Some(pb::exec_client_message::Message::SubagentResult(
                    pb::SubagentResult {
                        result: Some(response),
                    },
                )),
                ..Default::default()
            };
            client_event(&message, &runtime).await.unwrap()
        } else {
            exec_ended(id, None, &runtime).await.unwrap()
        };
        let ClientExecEvent::Completed(result) = event else {
            panic!("expected final Task receipt");
        };
        assert_eq!(result.result().is_error, failed);
        if failed {
            assert!(
                matches!(&result.tool_call().tool, Some(pb::tool_call::Tool::TaskToolCall(task))
                if matches!(&task.result, Some(pb::TaskResult { result: Some(pb::task_result::Result::Error(_)) })))
            );
        }
        if !failed {
            assert_eq!(result.result().content, "finished");
        }
        assert!(tasks.received(result.tool_call()).is_none());
        early.settle(Some("late".into()));
        assert!(parents.child(&parent("one"), "agent").is_none());
        assert!(parents.child(&parent("one"), "unrelated").is_none());
        assert!(!tasks.calls.lock().contains_key("call"));
    }

    #[tokio::test]
    async fn a_dropped_transport_can_reconnect_and_only_the_new_owner_can_finish() {
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = registry.open("one");
        tasks.start("call", false);
        tasks.received(&receipt());
        let status = tasks.observe("agent").unwrap();
        let first = registry.child(&parent("one"), "agent").unwrap();
        first.closed(&registry).await;
        assert_eq!(*status.borrow(), Turn::Pending);
        let retry = registry.child(&parent("one"), "agent").unwrap();
        let active = registry.child(&parent("one"), "agent").unwrap();
        retry.settle(None);
        retry.closed(&registry).await;
        first.settle(Some("stale".into()));
        assert_eq!(*status.borrow(), Turn::Pending);
        active.settle(Some("recovered".into()));
        active.closed(&registry).await;
        assert_eq!(*status.borrow(), Turn::Completed("recovered".into()));
    }

    #[tokio::test]
    async fn late_reconnect_matches_the_receipt_after_the_parent_request_ends() {
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = registry.open("one");
        tasks.start("call", false);
        tasks.received(&receipt());
        let old = registry.child(&parent("one"), "agent").unwrap();
        tasks.recorded("call", "agent", "round".into()).await;
        drop(tasks);

        let slot = registry
            .bind("round".into(), "call", Arc::default())
            .unwrap();
        assert!(Arc::ptr_eq(&slot, &old.slot));
        for (round, call) in [("round", "other"), ("other", "call")] {
            let unrelated = registry.bind(round.into(), call, Arc::default()).unwrap();
            assert!(!unrelated.connected());
        }
        let transport = TransportLifecycle::new();
        let current = slot.connect("call", "agent", transport.clone());
        old.settle(Some("old transport".into()));
        old.closed(&registry).await;
        assert!(!slot.connected());
        assert!(transport.attach_stream());
        assert!(slot.connected());
        assert_eq!(*slot.turn.borrow(), Turn::Pending);
        current.settle(None);
        assert_eq!(*slot.turn.borrow(), Turn::Stopped);
        drop((old, current, slot));
        let _new = registry
            .bind("next".into(), "call", Arc::default())
            .unwrap();
        assert_eq!(registry.slots.lock().len(), 1);
    }

    #[tokio::test]
    async fn second_background_turn_has_its_own_waiter() {
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = registry.open("one");
        tasks.start("call", false);
        tasks.received(&receipt());
        let first = tasks.observe("agent").unwrap();
        registry
            .child(&parent("one"), "agent")
            .unwrap()
            .settle(Some("child answer".into()));
        tasks.start("resume", false);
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
            tasks.start(id, false);
            let mut call = receipt();
            call.tool_call_id = Some(id.into());
            tasks.received(&call);
        }
        assert!(tasks.observe("agent").is_none());
    }

    async fn committed_parent() -> Parents {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        store
            .ensure_conversation(&crate::model::ConversationId::new("parent"))
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,run_kind,status,created_at_ms,updated_at_ms)
             SELECT 'run',conversation_id,current_checkpoint_id,current_checkpoint_id,'root','completed',1,2 FROM conversations;
             INSERT INTO tool_rounds(round_id,run_id,base_checkpoint_id,assistant_json,status,created_at_ms,updated_at_ms)
             SELECT 'round',run_id,base_checkpoint_id,'{}','completed',1,2 FROM runs;
             INSERT INTO tool_round_calls(round_id,call_index,call_id,model_call_id,name,arguments_json,status,result_is_error,committed_checkpoint_id)
             SELECT round_id,0,'call','model','Task','{}','completed',0,base_checkpoint_id FROM tool_rounds;
             INSERT INTO cursor_tool_completions(round_id,call_id,request_id,tool_call,user_message,leading_steps,cli_agent_id)
             VALUES ('round','call','first',x'01',x'02',x'','agent');",
        ).execute(store.pool()).await.unwrap();
        Parents::new(store)
    }

    #[tokio::test]
    async fn early_cli_child_gets_a_reporter_only_for_requested_background_work() {
        use crate::{
            cursor::tools::runtime::{CursorToolRuntime, ExecContext},
            model::ToolCall,
        };
        use serde_json::json;
        let parents = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        for (arguments, eligible) in [
            (json!({}), false),
            (json!({"run_in_background":false}), false),
            (
                json!({"run_in_background":true,"environment":"cloud"}),
                false,
            ),
            (
                json!({"run_in_background":true,"environment":"local"}),
                true,
            ),
            (json!({"run_in_background":true}), true),
        ] {
            let mut runtime = CursorToolRuntime::default();
            runtime.cli_tasks = Some(parents.open("early"));
            let call = ToolCall {
                index: 0,
                call_id: "call".into(),
                model_call_id: "cycle".into(),
                name: "Task".into(),
                arguments_text: arguments.to_string(),
                arguments,
                argument_error: None,
            };
            runtime
                .reserve_exec(&call, &ExecContext::default())
                .await
                .unwrap();
            let child = parents.child(&parent("early"), "agent").unwrap();
            let (actions, _incoming) = tokio::sync::mpsc::unbounded_channel();
            assert_eq!(child.reporter(&parents, &actions).is_some(), eligible);
        }
    }

    async fn running_child() -> Parents {
        use crate::model::ConversationId;
        let parents = committed_parent().await;
        let store = &parents.store;
        store
            .ensure_conversation(&ConversationId::new("agent"))
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO runs(run_id,conversation_id,base_checkpoint_id,head_checkpoint_id,run_kind,status,created_at_ms,updated_at_ms)
             SELECT 'child',conversation_id,current_checkpoint_id,current_checkpoint_id,'root','running',1,2 FROM conversations WHERE conversation_id='agent';
             UPDATE conversations SET active_run_id='child' WHERE conversation_id='agent';"
        ).execute(store.pool()).await.unwrap();
        parents
    }

    #[tokio::test]
    async fn early_reports_require_the_matching_commit_and_a_live_worker() {
        use crate::{
            cursor::tools::{
                runtime::{CursorToolRuntime, ExecContext},
                send_to_agent,
                tool_call_result::tool_result_channel,
            },
            model::{RunId, ToolCall},
        };
        use std::time::Duration;
        let arguments = serde_json::json!({"agent_id":"parent","message":"progress"});
        let report = ToolCall {
            index: 0,
            call_id: "report".into(),
            model_call_id: "cycle".into(),
            name: "SendToAgent".into(),
            arguments_text: arguments.to_string(),
            arguments,
            argument_error: None,
        };
        for case in [
            "commit",
            "reject",
            "replace",
            "cancel",
            "disconnect",
            "wrong-agent",
        ] {
            let parents = running_child().await;
            let tasks = parents.open("early");
            tasks.start("call", true);
            let child = parents.child(&parent("early"), "agent").unwrap();
            let (actions, _incoming) = tokio::sync::mpsc::unbounded_channel();
            child.activate(&RunId::new("child"), &Default::default(), &actions);
            let mut worker = CursorToolRuntime::default();
            worker.cli_reporter = child.reporter(&parents, &actions);
            let (sender, mut results) = tool_result_channel();
            let started = send_to_agent::start(&worker, &sender, &report, &ExecContext::default())
                .await
                .unwrap();
            assert!(started.completion.is_none());
            drop(sender);
            let queued = async || {
                sqlx::query_scalar::<_, i64>("SELECT count(*) FROM cursor_cli_reports")
                    .fetch_one(parents.store.pool())
                    .await
                    .unwrap()
            };
            match case {
                "reject" => {
                    tasks.received(&background_receipt(
                        None,
                        pb::SubagentBackgroundReason::UserRequest,
                    ));
                }
                "replace" => tasks.start("call", true),
                "cancel" => {
                    worker.drain_running().await;
                }
                "disconnect" => child.transport.close(|| {}),
                _ => {}
            }
            if !matches!(case, "reject" | "disconnect") {
                let agent = if case == "wrong-agent" {
                    "other"
                } else {
                    "agent"
                };
                let ack =
                    background_receipt(Some(agent), pb::SubagentBackgroundReason::AgentRequest);
                assert_eq!(tasks.received(&ack).as_deref(), Some(agent));
                tasks.recorded("call", agent, "round".into()).await;
                tasks.committed("stale", "round");
                tasks.committed("call", "stale");
                if case == "commit" {
                    assert!(
                        tokio::time::timeout(Duration::from_millis(20), results.recv())
                            .await
                            .is_err()
                    );
                    assert_eq!(queued().await, 0);
                }
                tasks.committed("call", "round");
            }
            let result = tokio::time::timeout(Duration::from_secs(2), results.recv())
                .await
                .unwrap();
            if case == "cancel" {
                assert!(result.is_none());
            } else {
                assert_eq!(
                    result.unwrap().unwrap().result().is_error,
                    case != "commit",
                    "{case}"
                );
            }
            assert_eq!(queued().await, i64::from(case == "commit"), "{case}");
        }
    }

    #[tokio::test]
    async fn only_the_bound_worker_can_wake_await_without_settling_its_task() {
        use crate::{
            cursor::tools::{
                runtime::{CursorToolRuntime, ExecContext},
                send_to_agent,
                tool_call_result::tool_result_channel,
            },
            model::{RunId, ToolCall},
        };
        let parents = running_child().await;
        let slot = Arc::<Slot>::default();
        let transport = TransportLifecycle::new();
        transport.attach_stream();
        let child = slot.connect("call", "agent", transport.clone());
        let (actions, _incoming) = tokio::sync::mpsc::unbounded_channel();
        let run = RunId::new("child");
        child.activate(&run, &Default::default(), &actions);
        assert!(child.reporter(&parents, &actions).is_none());
        parents.bind("round".into(), "call", slot.clone()).unwrap();
        let mut worker = CursorToolRuntime::default();
        worker.cli_reporter = child.reporter(&parents, &actions);
        let (sender, mut results) = tool_result_channel();
        let mut parent = CursorToolRuntime::default();
        parent.cli_tasks = Some(parents.open("later"));
        let call = |name: &str, arguments: serde_json::Value| ToolCall {
            index: 0,
            call_id: "report".into(),
            model_call_id: "cycle".into(),
            name: name.into(),
            arguments_text: arguments.to_string(),
            arguments,
            argument_error: None,
        };
        let ctx = ExecContext {
            conversation_id: "parent".into(),
            allow_subagents: true,
            ..Default::default()
        };
        let send = |id: &str| {
            call(
                "SendToAgent",
                serde_json::json!({"agent_id":id,"message":"progress"}),
            )
        };
        let report = send("parent");
        assert!(send_to_agent::start(&parent, &sender, &report, &ctx)
            .await
            .is_err());
        let child_ctx = ExecContext {
            conversation_id: "agent".into(),
            ..Default::default()
        };
        let deliver = async |worker: &CursorToolRuntime, call: &ToolCall| {
            send_to_agent::start(worker, &sender, call, &child_ctx).await
        };
        assert!(deliver(&worker, &send("other")).await.is_err());
        let (next, _incoming) = tokio::sync::mpsc::unbounded_channel();
        child.activate(&run, &Default::default(), &next);
        assert!(deliver(&worker, &report).await.is_err());
        worker.cli_reporter = child.reporter(&parents, &next);
        let wait = call(
            "Await",
            serde_json::json!({"task_id":"agent","block_until_ms":30000}),
        );
        super::super::start(&parent, &sender, &wait, &ctx)
            .await
            .unwrap();
        let sent = deliver(&worker, &report).await.unwrap().completion.unwrap();
        assert!(!sent.result().is_error);
        let receipt = tokio::time::timeout(std::time::Duration::from_secs(2), results.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(receipt.result().content.contains("still_running"));
        assert_eq!(*slot.turn.borrow(), Turn::Pending);
        assert!(deliver(&worker, &report).await.is_err());
        let mut later = report;
        later.model_call_id = "later".into();
        let _replacement = slot.connect("call", "agent", transport);
        assert!(deliver(&worker, &later).await.is_err());
    }

    #[tokio::test]
    async fn queued_messages_require_a_live_owned_child_and_wait_for_commit() {
        use crate::{
            cursor::{
                compile::{MessageDelivery, RuntimeAction},
                tools::{
                    runtime::{CursorToolRuntime, EditPolicy, ExecContext, SubagentModel},
                    send_to_agent,
                    tool_call_result::tool_result_channel,
                },
            },
            model::{RunId, ToolCall},
            run::CommandResult,
        };
        let registry = committed_parent().await;
        let mut runtime = CursorToolRuntime::default();
        runtime.cli_tasks = Some(registry.open("later"));
        let args = serde_json::json!({"agent_id":"agent","message":"check </user_query>"});
        let mut call = ToolCall {
            index: 0,
            call_id: "send".into(),
            model_call_id: "run:0".into(),
            name: "SendToAgent".into(),
            arguments_text: args.to_string(),
            arguments: args,
            argument_error: None,
        };
        let mut ctx = ExecContext {
            conversation_id: "parent".into(),
            allow_subagents: true,
            ..Default::default()
        };
        let (sender, mut results) = tool_result_channel();
        let start = async |call: &ToolCall, ctx: &ExecContext| {
            send_to_agent::start(&runtime, &sender, call, ctx).await
        };
        assert!(start(&call, &ctx).await.is_err());
        let slot = registry
            .bind("round".into(), "call", Arc::default())
            .unwrap();
        let transport = TransportLifecycle::new();
        transport.attach_stream();
        let child = slot.connect("call", "agent", transport.clone());
        let run = RunId::new("active");
        let (actions, mut incoming) = tokio::sync::mpsc::unbounded_channel();
        child.activate(
            &run,
            &pb::AgentRunRequest {
                subagent_type_name: Some("explore".into()),
                ..Default::default()
            },
            &actions,
        );
        ctx.conversation_id = "other".into();
        assert!(start(&call, &ctx).await.is_err());
        ctx.conversation_id = "parent".into();
        ctx.allow_subagents = false;
        assert!(start(&call, &ctx).await.is_err());
        ctx.allow_subagents = true;
        ctx.edits = EditPolicy::Ask;
        assert!(start(&call, &ctx).await.is_err());
        ctx.edits = EditPolicy::Normal;
        ctx.subagent_models
            .insert("explore".into(), SubagentModel::Disabled);
        assert!(start(&call, &ctx).await.is_err());
        ctx.subagent_models.clear();
        assert!(incoming.is_empty());
        let mut previous = String::new();
        for (cycle, result) in [
            CommandResult::RunClosing,
            CommandResult::Applied,
            CommandResult::Duplicate,
        ]
        .into_iter()
        .enumerate()
        {
            call.model_call_id = format!("run:{cycle}");
            let started = start(&call, &ctx).await.unwrap();
            assert!(started.messages.is_empty() && started.completion.is_none());
            let RuntimeAction::Steer(action) = incoming.try_recv().unwrap() else {
                panic!()
            };
            assert!(action.accepts(&run));
            assert_eq!(action.delivery, MessageDelivery::InsertMessages);
            assert!(!action.event.text.contains("</user_query>"));
            assert_ne!(previous, action.event.event_id);
            previous = action.event.event_id;
            assert!(results.try_recv().is_none());
            action.reply.send(result).unwrap();
            let completion =
                tokio::time::timeout(std::time::Duration::from_secs(1), results.recv())
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
            assert_eq!(completion.result().is_error, cycle == 0);
            let Some(pb::tool_call::Tool::SendToAgentToolCall(card)) = &completion.tool_call().tool
            else {
                panic!()
            };
            assert_eq!(card.args.as_ref().unwrap().agent_id, "agent");
            assert_eq!(
                matches!(
                    card.result.as_ref().unwrap().result,
                    Some(pb::send_to_agent_result::Result::Success(_))
                ),
                cycle != 0
            );
            assert_eq!(*slot.turn.borrow(), Turn::Pending);
        }
        start(&call, &ctx).await.unwrap();
        let RuntimeAction::Steer(action) = incoming.try_recv().unwrap() else {
            panic!()
        };
        transport.detach_stream();
        assert!(!action.accepts(&run));
        drop(action);
        assert!(results.recv().await.unwrap().unwrap().result().is_error);
        child.settle(Some("done".into()));
        child.closed(&registry).await;
        assert!(start(&call, &ctx).await.is_err());
        assert!(incoming.is_empty());
    }

    #[tokio::test]
    async fn unrelated_completions_cannot_extend_a_cross_request_wait() {
        use super::super::{Arguments, CursorToolRuntime, ExecContext, ToolCall, Wait};
        use std::{future::Future, time::Duration};

        let registry = committed_parent().await;
        let mut runtime = CursorToolRuntime::default();
        runtime.cli_tasks = Some(registry.open("later"));
        let live = registry
            .bind("round".into(), "call", Arc::default())
            .unwrap();
        let transport = TransportLifecycle::new();
        transport.attach_stream();
        let _child = live.connect("call", "agent", transport);
        for ms in [0, 10] {
            let wait = Wait {
                call: ToolCall {
                    index: 0,
                    call_id: "poll".into(),
                    model_call_id: "model".into(),
                    name: "Await".into(),
                    arguments: serde_json::json!({}),
                    arguments_text: "{}".into(),
                    argument_error: None,
                },
                args: Arguments {
                    task_id: "agent".into(),
                    wait_ms: ms,
                    pattern: None,
                },
                context: ExecContext {
                    conversation_id: "parent".into(),
                    ..Default::default()
                },
                runtime: runtime.clone(),
                cancelled: Default::default(),
                steer: Default::default(),
                started_ms: 0,
                started: tokio::time::Instant::now(),
            };
            let mut pending = std::pin::pin!(observe(&wait));
            // Another branch with the same agent ID commits during every read.
            let busy = std::future::poll_fn(|cx| {
                let poll = pending.as_mut().poll(cx);
                registry.changes_for("agent").notify_waiters();
                poll
            });
            let result = tokio::time::timeout(Duration::from_secs(1), busy).await;
            assert_eq!(result.expect("missed Await deadline").unwrap(), None);
            assert!(wait.started.elapsed() >= Duration::from_millis(ms.into()));
        }
    }

    #[tokio::test]
    async fn cli_await_observes_only_and_never_dispatches_an_exec() {
        use crate::cursor::tools::{
            runtime::{CursorToolRuntime, ExecContext},
            tool_call_result::tool_result_channel,
        };
        let registry = Parents::new(Store::connect("sqlite::memory:").await.unwrap());
        let tasks = registry.open("one");
        tasks.start("call", false);
        tasks.received(&receipt());
        let mut runtime = CursorToolRuntime::default();
        runtime.cli_tasks = Some(tasks);
        let (sender, mut receiver) = tool_result_channel();
        let context = ExecContext {
            allow_subagents: true,
            ..Default::default()
        };
        let child = registry.child(&parent("one"), "agent").unwrap();
        for (id, ms) in [
            ("poll", 0),
            ("half", 0),
            ("offline", 0),
            ("wait", 5000),
            ("again", 0),
        ] {
            if id == "half" {
                assert!(child.transport.detach_stream());
            }
            if id == "offline" {
                child.closed(&registry).await;
            }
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
            if matches!(id, "offline" | "half") {
                assert!(result.result().is_error);
                assert!(result.result().content.contains("Cannot confirm"));
                continue;
            }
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
