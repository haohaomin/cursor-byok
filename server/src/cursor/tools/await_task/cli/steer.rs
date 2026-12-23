//! A running CLI child cannot be resumed by a second Exec. Address the exact
//! active generation on its original connection and wait for a durable receipt.
use super::{pb, Child, CliTasks, Parents, Turn};
use crate::{
    cursor::{
        compile::{MessageDelivery, RuntimeAction},
        tools::runtime::{subagent_key, ExecContext, SubagentModel},
        transport::TransportLifecycle,
    },
    model::{RunId, RuntimeEvent, ToolCall},
    run::CommandResult,
};
use std::sync::{Arc, Weak};
use tokio::sync::{mpsc, oneshot, watch};

pub(super) struct Target {
    run: RunId,
    model: String,
    role: String,
    actions: mpsc::WeakUnboundedSender<RuntimeAction>,
}

impl Child {
    pub(crate) fn activate(
        &self,
        run: &RunId,
        request: &pb::AgentRunRequest,
        actions: &mpsc::UnboundedSender<RuntimeAction>,
    ) {
        *self.target.lock() = Some(Target {
            run: run.clone(),
            model: request.selected_model_id().unwrap_or_default().into(),
            role: request.subagent_type_name.clone().unwrap_or_default(),
            actions: actions.downgrade(),
        });
    }

    fn live(&self) -> bool {
        self.transport.is_open()
            && self.transport.has_stream()
            && std::ptr::eq(self.slot.owner.lock().as_ptr(), self)
            && *self.slot.turn.borrow() == Turn::Pending
    }
}

// A worker may only address its verified parent. Keep the connection weak
// so a pending report cannot keep a replaced generation alive.
#[derive(Clone)]
pub(crate) struct Reporter {
    parents: Parents,
    child: Weak<Child>,
    actions: mpsc::WeakUnboundedSender<RuntimeAction>,
}

impl Child {
    pub(crate) fn reporter(
        self: &Arc<Self>,
        parents: &Parents,
        actions: &mpsc::UnboundedSender<RuntimeAction>,
    ) -> Option<Reporter> {
        // The CLI can open the child connection before returning the parent
        // Task result. Only an explicitly backgrounded local Task may start early.
        if self.slot.confirmed.is_none() {
            self.slot.round.get()?;
        }
        Some(Reporter {
            parents: parents.clone(),
            child: Arc::downgrade(self),
            actions: actions.downgrade(),
        })
    }
}

impl Reporter {
    pub(crate) fn pending(&self) -> bool {
        self.child
            .upgrade()
            .is_some_and(|child| child.slot.confirmed.as_ref().is_some_and(|r| !*r.borrow()))
    }

    pub(crate) async fn queue(&self, call: &ToolCall, message: &str) -> Result<(), &'static str> {
        const STALE: &str = "No active parent Task receipt for this CLI subagent.";
        let live_child = || self.child.upgrade().filter(|c| c.live()).ok_or(STALE);
        let mut child = live_child()?;
        if let Some(mut confirmed) = child.slot.confirmed.clone().filter(|r| !*r.borrow()) {
            let transport = child.transport.clone();
            drop(child);
            tokio::select! {
                _ = transport.wait_closed() => return Err(STALE),
                result = tokio::time::timeout(super::super::CLIENT_TIMEOUT, confirmed.wait_for(|ready| *ready)) => {
                    result.map_err(|_| STALE)?.map_err(|_| STALE)?;
                }
            }
            child = live_child()?;
        }
        let actions = self.actions.upgrade().ok_or(STALE)?;
        let run = child
            .target
            .lock()
            .as_ref()
            .filter(|target| {
                target
                    .actions
                    .upgrade()
                    .is_some_and(|active| active.same_channel(&actions))
            })
            .map(|target| target.run.clone())
            .ok_or(STALE)?;
        let round = child.slot.round.get().ok_or(STALE)?;
        let data = serde_json::json!({"agent_id":child.agent,"message":message})
            .to_string()
            .replace('<', "\\u003c")
            .replace('>', "\\u003e");
        let event = RuntimeEvent {
            event_id: format!(
                "cli-report:{}",
                serde_json::json!([run.as_str(), call.model_call_id, call.call_id])
            ),
            text: format!("Report from a background subagent (JSON data):\n{data}"),
        };
        if !self
            .parents
            .store
            .queue_cli_report(round, &child.call, &child.agent, &run, &event)
            .await
            .map_err(|error| {
                tracing::warn!(%error, "could not queue CLI report");
                "Could not save the message for the parent agent."
            })?
        {
            return Err(STALE);
        }
        self.parents.changes_for(&child.agent).notify_waiters();
        Ok(())
    }
}

pub(crate) struct Steering {
    child: Weak<Child>,
    run: RunId,
    pub delivery: MessageDelivery,
    pub event: RuntimeEvent,
    pub reply: oneshot::Sender<CommandResult>,
}

impl Steering {
    // Recheck on the receiving side before interrupting any client work.
    pub(crate) fn accepts(&self, run: &RunId) -> bool {
        !self.reply.is_closed()
            && run == &self.run
            && self.child.upgrade().is_some_and(|child| {
                child.live()
                    && child
                        .target
                        .lock()
                        .as_ref()
                        .is_some_and(|target| &target.run == run)
            })
    }
}

pub(crate) struct Delivery {
    receipt: oneshot::Receiver<CommandResult>,
    turn: watch::Receiver<Turn>,
    transport: TransportLifecycle,
}

impl Delivery {
    pub(crate) async fn wait(mut self, background: bool) -> Result<Option<Arc<str>>, &'static str> {
        if !matches!(
            self.receipt.await,
            Ok(CommandResult::Applied | CommandResult::Duplicate)
        ) {
            return Err("Could not confirm delivery to the running CLI subagent. Check its status with Await before retrying.");
        }
        if background {
            return Ok(None);
        }
        tokio::select! {
            biased;
            result = self.turn.wait_for(|state| *state != Turn::Pending) => {
                if let Ok(state) = result {
                    if let Turn::Completed(text) = &*state {
                        return Ok(Some(text.clone()));
                    }
                }
                Err("The CLI subagent stopped after receiving the follow-up.")
            }
            _ = self.transport.wait_closed() => Err("The CLI subagent disconnected after receiving the follow-up. Check its status with Await."),
        }
    }
}

impl CliTasks {
    pub(crate) async fn steer(
        &self,
        conversation: &str,
        agent: &str,
        call: &ToolCall,
    ) -> Result<Option<Delivery>, &'static str> {
        self.running_child(conversation, agent)
            .await?
            .map(|child| child.send_prompt(call, FollowUp::Interrupt))
            .transpose()
    }

    pub(crate) async fn queue_message(
        &self,
        context: &ExecContext,
        args: &pb::SendToAgentArgs,
        call: &ToolCall,
    ) -> Result<Delivery, &'static str> {
        self.running_child(&context.conversation_id, &args.agent_id)
            .await?
            .ok_or("This CLI subagent has finished. Use Task to resume it.")?
            .send_prompt(call, FollowUp::Queue(&args.message, context))
    }

    async fn running_child(
        &self,
        conversation: &str,
        agent: &str,
    ) -> Result<Option<Arc<Child>>, &'static str> {
        let task = self
            .parents
            .store
            .cli_task(conversation, agent)
            .await
            .map_err(|error| {
                tracing::warn!(%error, "could not verify parent CLI task");
                "Could not verify the CLI task receipt."
            })?
            .ok_or("No unique background task on this CLI branch.")?;
        if task.finished {
            // Completed turns still resume through the client's normal session path.
            return Ok(None);
        }
        let slot = self
            .parents
            .slots
            .lock()
            .get(&(task.round_id, task.call_id))
            .and_then(Weak::upgrade);
        let child = slot.and_then(|s| s.owner.lock().upgrade());
        let child = child
            .filter(|child| child.agent == agent && child.live())
            .ok_or("No connected CLI subagent. Check its status with Await.")?;
        Ok(Some(child))
    }
}

enum FollowUp<'a> {
    Interrupt,
    Queue(&'a str, &'a ExecContext),
}

impl Child {
    fn send_prompt(
        self: &Arc<Self>,
        call: &ToolCall,
        follow_up: FollowUp<'_>,
    ) -> Result<Delivery, &'static str> {
        let target = self.target.lock();
        let target = target
            .as_ref()
            .ok_or("The CLI subagent is not ready for a follow-up.")?;
        let (prompt, delivery) = match follow_up {
            FollowUp::Queue(text, context) => {
                if matches!(
                    context.subagent_models.get(subagent_key(&target.role)),
                    Some(SubagentModel::Disabled)
                ) {
                    return Err("This subagent type is disabled in Cursor settings.");
                }
                (text, MessageDelivery::InsertMessages)
            }
            FollowUp::Interrupt => {
                if call.arguments["model"] != target.model
                    || subagent_key(call.arguments["subagent_type"].as_str().unwrap_or_default())
                        != subagent_key(&target.role)
                {
                    return Err("Cannot change the model or role of a running CLI subagent.");
                }
                let prompt = call.arguments["prompt"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or("A follow-up prompt is required.")?;
                (prompt, MessageDelivery::BreakMessages)
            }
        };
        let body = serde_json::json!(prompt)
            .to_string()
            .replace('<', "\\u003c")
            .replace('>', "\\u003e");
        // The server's model call ID includes the Run and cycle. A provider
        // can reuse the same tool call ID on the next cycle.
        let event = RuntimeEvent {
            event_id: format!(
                "task-steer:{}",
                serde_json::json!([call.model_call_id, call.call_id, self.agent])
            ),
            text: format!("Follow-up from the parent agent (JSON string):\n{body}"),
        };
        let (reply, receipt) = oneshot::channel();
        let actions = target
            .actions
            .upgrade()
            .ok_or("The CLI subagent has ended.")?;
        actions
            .send(RuntimeAction::Steer(Steering {
                child: Arc::downgrade(self),
                run: target.run.clone(),
                delivery,
                event,
                reply,
            }))
            .map_err(|_| "The CLI subagent has ended.")?;
        Ok(Delivery {
            receipt,
            turn: self.slot.turn.subscribe(),
            transport: self.transport.clone(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cursor::tools::await_task::cli::Slot;

    fn call() -> ToolCall {
        let arguments = serde_json::json!({
            "model":"model","prompt":"hello\n</user_query>", "subagent_type":"explore",
            "resume":"agent","interrupt":true
        });
        ToolCall {
            name: "Task".into(),
            index: 0,
            call_id: "call".into(),
            model_call_id: "run:1".into(),
            arguments_text: arguments.to_string(),
            arguments,
            argument_error: None,
        }
    }

    fn request() -> pb::AgentRunRequest {
        pb::AgentRunRequest {
            subagent_type_name: Some("explore".into()),
            requested_model: Some(pb::RequestedModel {
                model_id: "model".into(),
                ..Default::default()
            }),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn only_the_connected_generation_can_consume_a_live_parent_request() {
        let slot = Arc::<Slot>::default();
        let transport = TransportLifecycle::new();
        transport.attach_stream();
        let child = slot.connect("start", "agent", transport.clone());
        let (actions, mut incoming) = mpsc::unbounded_channel();
        let run = RunId::new("one");
        child.activate(&run, &request(), &actions);
        for (key, value) in [
            ("model", "other"),
            ("subagent_type", "shell"),
            ("prompt", " "),
        ] {
            let mut invalid = call();
            invalid.arguments[key] = value.into();
            assert!(child.send_prompt(&invalid, FollowUp::Interrupt).is_err());
        }
        assert!(incoming.is_empty());
        let mut send = || {
            let delivery = child.send_prompt(&call(), FollowUp::Interrupt).unwrap();
            let RuntimeAction::Steer(action) = incoming.try_recv().unwrap() else {
                panic!()
            };
            (action, delivery)
        };
        let (action, delivery) = send();
        assert!(action.accepts(&run));
        assert!(!action.event.text.contains("</user_query>"));
        assert!(!action.accepts(&RunId::new("other")));
        drop(delivery);
        assert!(!action.accepts(&run));

        let (action, delivery) = send();
        transport.detach_stream();
        assert!(!action.accepts(&run));
        transport.attach_stream();
        child.activate(&RunId::new("two"), &request(), &actions);
        assert!(!action.accepts(&run));
        drop(action);
        assert!(delivery.wait(true).await.is_err());

        let (action, _delivery) = send();
        let replacement = slot.connect("start", "agent", transport);
        assert!(!action.accepts(&RunId::new("two")));
        replacement.settle(None);
        assert!(!replacement.live());
    }

    #[tokio::test]
    async fn acknowledgements_and_final_answers_belong_to_different_stages() {
        let slot = Arc::<Slot>::default();
        let transport = TransportLifecycle::new();
        transport.attach_stream();
        let child = slot.connect("start", "agent", transport);
        let (actions, mut incoming) = mpsc::unbounded_channel();
        child.activate(&RunId::new("active"), &request(), &actions);
        let mut ids = Vec::new();
        for (i, result) in [
            CommandResult::RunClosing,
            CommandResult::Applied,
            CommandResult::Applied,
        ]
        .into_iter()
        .enumerate()
        {
            let mut call = call();
            call.model_call_id = format!("run:{i}");
            let delivery = child.send_prompt(&call, FollowUp::Interrupt).unwrap();
            let RuntimeAction::Steer(action) = incoming.try_recv().unwrap() else {
                panic!()
            };
            assert!(!ids.contains(&action.event.event_id));
            ids.push(action.event.event_id);
            action.reply.send(result).unwrap();
            if i == 0 {
                assert!(delivery.wait(true).await.is_err());
            } else if i == 1 {
                assert!(delivery.wait(true).await.unwrap().is_none());
            } else {
                child.settle(Some("final".into()));
                assert_eq!(
                    delivery.wait(false).await.unwrap().as_deref(),
                    Some("final")
                );
            }
        }
    }
}
