//! Tracks running Tool executions and coordinates cancellation and cleanup.
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use tokio::sync::{oneshot, Mutex, Notify};

use crate::cursor::protocol::message_ids::MessageIds;
use crate::{cursor::protocol::proto::agent::v1 as pb, model::ToolCall, Error, Result};

use super::edit::EditWrite;

#[derive(Clone, Default)]
pub struct CursorToolRuntime {
    next_id: MessageIds,
    execs: Arc<Mutex<HashMap<u32, PendingExec>>>,
    interactions: Arc<Mutex<HashMap<u32, PendingInteraction>>>,
    completed: Arc<Mutex<HashMap<u32, String>>>,
    interrupted: Arc<Mutex<HashSet<u32>>>,
    workers: Arc<Mutex<HashMap<String, ToolWork>>>,
    outgoing: Arc<Mutex<VecDeque<(PendingMessage, pb::AgentServerMessage)>>>,
    outgoing_ready: Arc<Notify>,
}

struct ToolWork {
    cancelled: Arc<AtomicBool>,
    worker: Option<tokio::task::AbortHandle>,
}

#[derive(Clone, Copy)]
pub(crate) enum PendingMessage {
    Exec(u32),
    Interaction(u32),
}

pub(crate) struct PendingExec {
    pub call: ToolCall,
    pub context: ExecContext,
    pub started_at_ms: u64,
    pub stdout: String,
    pub stderr: String,
    pub hook_additional_contexts: Vec<pb::HookAdditionalContext>,
    pub stage: ExecStage,
}

pub(crate) enum ExecStage {
    Direct,
    ShellDraining(Box<pb::ShellResult>),
    Await(oneshot::Sender<std::result::Result<pb::exec_client_message::Message, String>>),
    DynamicMcp(pb::McpToolDefinition),
    EditRead,
    Semble(Box<super::semble::SembleExecution>),
    EditWrite(EditWrite),
}

#[derive(Clone, Debug, Default)]
pub struct ExecContext {
    pub auto_review: Option<super::auto_review::AutoReviewContext>,
    pub plan: Option<PlanEdits>,
    pub image_directory: Option<String>,
    pub project_root: bool,
    pub conversation_id: String,
    pub root_conversation_id: String,
    pub agent_session_id: Option<String>,
    pub default_subagent_model: String,
    pub subagent_model: Option<SubagentModel>,
    pub allow_subagents: bool,
    pub subagents_disabled: bool,
    pub terminals_folder: String,
    pub workspace_paths: Vec<String>,
    pub admin_command_denylist: Vec<String>,
    pub mcp_routes: HashMap<(String, String), McpRoute>,
}

pub use super::edit::plan::PlanEdits;

#[derive(Clone, Debug)]
pub struct McpRoute {
    pub name: String,
    pub provider_identifier: String,
    pub tool_name: String,
    pub description: String,
}

#[derive(Clone, Debug)]
pub enum SubagentModel {
    Model(String),
    Disabled,
}

impl ExecContext {
    pub fn task_disabled(&self, call: &ToolCall) -> bool {
        if !call.name.eq_ignore_ascii_case("Task") {
            return false;
        }
        self.subagents_disabled || matches!(self.subagent_model, Some(SubagentModel::Disabled))
    }

    pub fn prepare_call(&self, call: &ToolCall) -> Result<ToolCall> {
        if !call.name.eq_ignore_ascii_case("Task") {
            return Ok(call.clone());
        }
        let arguments = call
            .arguments
            .as_object()
            .ok_or_else(|| Error::Protocol("Task arguments must be a JSON object".into()))?;
        let subagent_type = arguments
            .get("subagent_type")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("generalPurpose");
        if self.task_disabled(call) {
            return Ok(call.clone());
        }
        let model = arguments
            .get("model")
            .and_then(serde_json::Value::as_str)
            .filter(|model| *model != "inherit")
            .unwrap_or_else(|| match &self.subagent_model {
                Some(SubagentModel::Model(model)) => model,
                Some(SubagentModel::Disabled) => unreachable!("disabled Task returned above"),
                None => &self.default_subagent_model,
            })
            .to_string();
        if model.is_empty() {
            return Err(Error::Protocol(format!(
                "Task subagent type {subagent_type} has no model"
            )));
        }
        let mut prepared = call.clone();
        prepared
            .arguments
            .as_object_mut()
            .expect("Task arguments were validated")
            .insert("model".into(), serde_json::Value::String(model));
        Ok(prepared)
    }
}

pub(crate) struct PendingInteraction {
    pub call: ToolCall,
    pub context: ExecContext,
    pub work: Option<Arc<AtomicBool>>,
    pub conversation_id: String,
    pub started_at_ms: u64,
}

impl CursorToolRuntime {
    pub(crate) fn next_run(&self) -> Self {
        Self {
            next_id: self.next_id.clone(),
            execs: Arc::new(Mutex::new(HashMap::new())),
            interactions: Arc::new(Mutex::new(HashMap::new())),
            completed: Arc::new(Mutex::new(HashMap::new())),
            interrupted: self.interrupted.clone(),
            workers: Arc::new(Mutex::new(HashMap::new())),
            outgoing: Arc::new(Mutex::new(VecDeque::new())),
            outgoing_ready: Arc::new(Notify::new()),
        }
    }

    pub(crate) async fn register_worker(&self, call_id: &str) -> Arc<AtomicBool> {
        let cancelled = Arc::new(AtomicBool::new(false));
        if let Some(previous) = self.workers.lock().await.insert(
            call_id.into(),
            ToolWork {
                cancelled: cancelled.clone(),
                worker: None,
            },
        ) {
            previous.cancelled.store(true, Ordering::Release);
            if let Some(worker) = previous.worker {
                worker.abort();
            }
        }
        cancelled
    }

    pub(crate) async fn attach_worker(
        &self,
        call_id: &str,
        cancelled: &Arc<AtomicBool>,
        worker: tokio::task::AbortHandle,
    ) {
        let mut workers = self.workers.lock().await;
        if let Some(work) = workers
            .get_mut(call_id)
            .filter(|work| Arc::ptr_eq(&work.cancelled, cancelled))
        {
            work.worker = Some(worker);
        } else {
            worker.abort();
        }
    }

    pub(crate) async fn finish_worker(
        &self,
        call_id: &str,
        cancelled: &Arc<AtomicBool>,
        results: &super::tool_call_result::ToolResultSender,
        completion: Result<super::tool_call_result::ToolCompletion>,
    ) {
        let mut workers = self.workers.lock().await;
        if workers
            .get(call_id)
            .is_some_and(|owner| Arc::ptr_eq(&owner.cancelled, cancelled))
        {
            if !cancelled.load(Ordering::Acquire) {
                match completion {
                    Ok(value) => results.send(value),
                    Err(error) => results.send_error(error),
                }
            }
            workers.remove(call_id);
        }
    }

    async fn cancel_workers(&self) {
        for (_, work) in self.workers.lock().await.drain() {
            work.cancelled.store(true, Ordering::Release);
            if let Some(worker) = work.worker {
                worker.abort();
            }
        }
    }

    pub(crate) async fn release_worker(&self, call_id: &str, cancelled: &Arc<AtomicBool>) -> bool {
        let mut workers = self.workers.lock().await;
        if workers
            .get(call_id)
            .is_some_and(|owner| Arc::ptr_eq(&owner.cancelled, cancelled))
        {
            workers.remove(call_id);
            !cancelled.load(Ordering::Acquire)
        } else {
            false
        }
    }

    pub(crate) async fn reserve_await(
        &self,
        call: &ToolCall,
        context: &ExecContext,
        cancelled: &AtomicBool,
    ) -> Result<(
        u32,
        oneshot::Receiver<std::result::Result<pb::exec_client_message::Message, String>>,
    )> {
        let mut execs = self.execs.lock().await;
        if cancelled.load(Ordering::Acquire) {
            return Err(Error::Protocol("Await was cancelled".into()));
        }
        let id = self.next_id()?;
        let (sender, receiver) = oneshot::channel();
        execs.insert(
            id,
            PendingExec {
                call: call.clone(),
                context: context.clone(),
                started_at_ms: now_ms(),
                stdout: String::new(),
                stderr: String::new(),
                hook_additional_contexts: Vec::new(),
                stage: ExecStage::Await(sender),
            },
        );
        Ok((id, receiver))
    }

    pub(crate) async fn queue_exec(&self, id: u32, message: pb::AgentServerMessage) {
        self.queue_message(PendingMessage::Exec(id), message).await;
    }

    pub(crate) async fn queue_message(
        &self,
        target: PendingMessage,
        message: pb::AgentServerMessage,
    ) {
        self.outgoing.lock().await.push_back((target, message));
        self.outgoing_ready.notify_one();
    }

    pub(crate) async fn next_message(&self) -> pb::AgentServerMessage {
        loop {
            let notified = self.outgoing_ready.notified();
            {
                let execs = self.execs.lock().await;
                let interactions = self.interactions.lock().await;
                let mut outgoing = self.outgoing.lock().await;
                while let Some((target, message)) = outgoing.pop_front() {
                    // No await between removing a message and returning it: callers
                    // select this future alongside model events and cancellation.
                    let pending = match target {
                        PendingMessage::Exec(id) => execs.contains_key(&id),
                        PendingMessage::Interaction(id) => interactions.contains_key(&id),
                    };
                    if pending {
                        return message;
                    }
                }
            }
            notified.await;
        }
    }

    pub(crate) async fn reserve_semble(
        &self,
        call: &ToolCall,
        context: &ExecContext,
        state: Box<super::semble::SembleExecution>,
        started_at_ms: u64,
    ) -> Result<Vec<pb::AgentServerMessage>> {
        let mut execs = self.execs.lock().await;
        if state.cancelled.load(Ordering::Acquire) {
            return Err(Error::Protocol("Semble search was cancelled".into()));
        }
        let id = self.next_id()?;
        let messages = state.request(id, &call.model_call_id);
        execs.insert(
            id,
            PendingExec {
                call: call.clone(),
                context: context.clone(),
                started_at_ms,
                stdout: String::new(),
                stderr: String::new(),
                hook_additional_contexts: Vec::new(),
                stage: ExecStage::Semble(state),
            },
        );
        Ok(messages)
    }

    pub(crate) async fn is_await(&self, id: u32) -> bool {
        self.execs
            .lock()
            .await
            .get(&id)
            .is_some_and(|entry| matches!(entry.stage, ExecStage::Await(_)))
    }

    pub(crate) async fn is_semble(&self, id: u32) -> bool {
        self.execs
            .lock()
            .await
            .get(&id)
            .is_some_and(|entry| matches!(entry.stage, ExecStage::Semble(_)))
    }

    pub(crate) async fn append_semble_output(
        &self,
        id: u32,
        text: &str,
        stdout: bool,
    ) -> std::result::Result<(), String> {
        let mut entries = self.execs.lock().await;
        if let Some(entry) = entries.get_mut(&id) {
            let (buffer, limit) = if stdout {
                (&mut entry.stdout, crate::search::snapshot::MAX_OUTPUT_BYTES)
            } else {
                (&mut entry.stderr, 16384)
            };
            if text.len() > limit.saturating_sub(buffer.len()) {
                return Err("Semble collector output exceeded its limit".into());
            }
            buffer.push_str(text);
        }
        Ok(())
    }

    pub async fn reserve_exec(&self, call: &ToolCall, context: &ExecContext) -> Result<u32> {
        self.reserve_exec_stage(call, context, ExecStage::Direct, None)
            .await
    }

    pub(crate) async fn reserve_dynamic_mcp(
        &self,
        call: &ToolCall,
        context: &ExecContext,
        definition: &pb::McpToolDefinition,
    ) -> Result<u32> {
        self.reserve_exec_stage(
            call,
            context,
            ExecStage::DynamicMcp(definition.clone()),
            None,
        )
        .await
    }

    pub(crate) async fn reserve_edit_read(
        &self,
        call: &ToolCall,
        context: &ExecContext,
    ) -> Result<u32> {
        self.reserve_exec_stage(call, context, ExecStage::EditRead, None)
            .await
    }

    pub(crate) async fn reserve_edit_write(
        &self,
        call: &ToolCall,
        context: &ExecContext,
        write: EditWrite,
        started_at_ms: u64,
        hook_additional_contexts: Vec<pb::HookAdditionalContext>,
    ) -> Result<u32> {
        self.reserve_exec_stage_with_hooks(
            call,
            context,
            ExecStage::EditWrite(write),
            Some(started_at_ms),
            hook_additional_contexts,
        )
        .await
    }

    async fn reserve_exec_stage(
        &self,
        call: &ToolCall,
        context: &ExecContext,
        stage: ExecStage,
        started_at_ms: Option<u64>,
    ) -> Result<u32> {
        self.reserve_exec_stage_with_hooks(call, context, stage, started_at_ms, Vec::new())
            .await
    }

    async fn reserve_exec_stage_with_hooks(
        &self,
        call: &ToolCall,
        context: &ExecContext,
        stage: ExecStage,
        started_at_ms: Option<u64>,
        hook_additional_contexts: Vec<pb::HookAdditionalContext>,
    ) -> Result<u32> {
        let id = self.next_id()?;
        self.execs.lock().await.insert(
            id,
            PendingExec {
                call: call.clone(),
                context: context.clone(),
                started_at_ms: started_at_ms.unwrap_or_else(now_ms),
                stdout: String::new(),
                stderr: String::new(),
                hook_additional_contexts,
                stage,
            },
        );
        Ok(id)
    }

    pub async fn reserve_interaction(&self, call: &ToolCall, context: &ExecContext) -> Result<u32> {
        let id = self.next_id()?;
        // Establish image cancellation ownership before publishing the approval.
        // An interrupt between taking the reply and starting the worker must not
        // be able to create fresh cloud work after cancellation.
        let work = if call.name.eq_ignore_ascii_case("GenerateImage") {
            Some(self.register_worker(&call.call_id).await)
        } else {
            None
        };
        self.interactions.lock().await.insert(
            id,
            PendingInteraction {
                work,
                call: call.clone(),
                context: context.clone(),
                conversation_id: context.conversation_id.clone(),
                started_at_ms: now_ms(),
            },
        );
        Ok(id)
    }

    pub async fn exec_call(&self, id: u32) -> Option<ToolCall> {
        self.execs
            .lock()
            .await
            .get(&id)
            .map(|entry| entry.call.clone())
    }

    pub async fn append_stdout(&self, id: u32, data: &str) -> bool {
        let mut entries = self.execs.lock().await;
        let Some(entry) = entries.get_mut(&id) else {
            return false;
        };
        entry.stdout.push_str(data);
        true
    }

    pub async fn append_stderr(&self, id: u32, data: &str) -> bool {
        let mut entries = self.execs.lock().await;
        let Some(entry) = entries.get_mut(&id) else {
            return false;
        };
        entry.stderr.push_str(data);
        true
    }

    pub(crate) async fn is_shell_draining(&self, id: u32) -> bool {
        self.execs
            .lock()
            .await
            .get(&id)
            .is_some_and(|entry| matches!(entry.stage, ExecStage::ShellDraining(_)))
    }

    // A stream's terminal event ends the process, not its response stream. The
    // client may still send Hook contexts before its explicit StreamClose.
    pub(crate) async fn finish_shell_stream(
        &self,
        id: u32,
        finish: impl FnOnce(&PendingExec) -> pb::ShellResult,
    ) {
        let mut entries = self.execs.lock().await;
        if let Some(entry) = entries.get_mut(&id) {
            if !matches!(entry.stage, ExecStage::ShellDraining(_)) {
                entry.stage = ExecStage::ShellDraining(Box::new(finish(entry)));
            }
        }
    }

    pub(crate) async fn append_hook_additional_contexts(
        &self,
        id: u32,
        contexts: &[pb::HookAdditionalContext],
    ) -> bool {
        let mut entries = self.execs.lock().await;
        let Some(entry) = entries.get_mut(&id) else {
            return false;
        };
        for context in contexts {
            if !entry.hook_additional_contexts.contains(context) {
                entry.hook_additional_contexts.push(context.clone());
            }
        }
        true
    }

    pub(crate) async fn take_exec(&self, id: u32) -> Option<PendingExec> {
        let pending = self.execs.lock().await.remove(&id);
        if let Some(pending) = &pending {
            self.completed
                .lock()
                .await
                .insert(id, pending.call.call_id.clone());
        }
        pending
    }

    pub(crate) async fn take_interaction(&self, id: u32) -> Option<PendingInteraction> {
        let pending = self.interactions.lock().await.remove(&id);
        if let Some(pending) = &pending {
            self.completed
                .lock()
                .await
                .insert(id, pending.call.call_id.clone());
        }
        pending
    }

    pub async fn completed_call(&self, id: u32) -> Option<String> {
        self.completed.lock().await.get(&id).cloned()
    }

    pub async fn is_interrupted(&self, id: u32) -> bool {
        self.interrupted.lock().await.contains(&id)
    }

    pub async fn clear_completed(&self) {
        self.completed.lock().await.clear();
    }

    pub async fn discard_exec(&self, id: u32) {
        self.execs.lock().await.remove(&id);
    }

    pub async fn discard_interaction(&self, id: u32) {
        self.interactions.lock().await.remove(&id);
    }

    pub async fn drain_running(&self) -> Vec<pb::AgentServerMessage> {
        self.cancel_workers().await;
        let mut entries = self.execs.lock().await;
        let messages = abort_entries(&mut entries, false);
        self.interactions.lock().await.clear();
        self.completed.lock().await.clear();
        self.interrupted.lock().await.clear();
        messages
    }

    pub async fn interrupt_for_run_replacement(&self) -> Vec<pb::AgentServerMessage> {
        self.cancel_workers().await;
        let mut execs = self.execs.lock().await;
        let mut interrupted_ids = execs.keys().copied().collect::<Vec<_>>();
        let messages = abort_entries(&mut execs, false);
        drop(execs);

        let mut interactions = self.interactions.lock().await;
        interrupted_ids.extend(interactions.keys().copied());
        interactions.clear();
        drop(interactions);

        self.completed.lock().await.clear();
        self.interrupted.lock().await.extend(interrupted_ids);
        messages
    }

    pub async fn interrupt_for_message(&self) -> Vec<pb::AgentServerMessage> {
        self.cancel_workers().await;
        let (messages, interrupted_ids) = {
            let mut entries = self.execs.lock().await;
            let interrupted_ids = entries
                .iter()
                .filter(|(_, entry)| !entry.call.name.eq_ignore_ascii_case("Task"))
                .map(|(id, _)| *id)
                .collect::<Vec<_>>();
            (abort_entries(&mut entries, true), interrupted_ids)
        };
        let interaction_ids = {
            let mut interactions = self.interactions.lock().await;
            let ids = interactions.keys().copied().collect::<Vec<_>>();
            interactions.clear();
            ids
        };
        let mut interrupted = self.interrupted.lock().await;
        interrupted.extend(interrupted_ids);
        interrupted.extend(interaction_ids);
        messages
    }

    pub async fn running_exec_ids(&self) -> Vec<u32> {
        let mut ids = self.execs.lock().await.keys().copied().collect::<Vec<_>>();
        ids.sort_unstable();
        ids
    }

    pub async fn running_task_exec_id(&self, call_id: &str) -> Option<u32> {
        self.execs
            .lock()
            .await
            .iter()
            .filter_map(|(id, entry)| {
                (entry.call.call_id == call_id && entry.call.name.eq_ignore_ascii_case("Task"))
                    .then_some(*id)
            })
            .min()
    }

    pub(crate) async fn task_execs(&self) -> Vec<(u32, ToolCall)> {
        self.execs
            .lock()
            .await
            .iter()
            .filter(|(_, entry)| entry.call.name.eq_ignore_ascii_case("Task"))
            .map(|(id, entry)| (*id, entry.call.clone()))
            .collect()
    }

    pub(crate) fn with_message_ids(next_id: MessageIds) -> Self {
        Self {
            next_id,
            ..Self::default()
        }
    }

    fn next_id(&self) -> Result<u32> {
        self.next_id.next()
    }
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

// Close auxiliary collection cards together with their Exec ownership. These
// UI events never enter the provider's canonical tool round.
fn abort_entries(
    entries: &mut HashMap<u32, PendingExec>,
    keep_tasks: bool,
) -> Vec<pb::AgentServerMessage> {
    let mut ids = entries
        .iter()
        .filter(|(_, entry)| !keep_tasks || !entry.call.name.eq_ignore_ascii_case("Task"))
        .map(|(id, _)| *id)
        .collect::<Vec<_>>();
    ids.sort_unstable();
    let mut messages = Vec::new();
    for id in ids {
        let entry = entries.remove(&id).expect("selected running Exec");
        messages.push(super::codec::abort(id));
        if let Some(card) = super::semble::cancelled_card(&entry, "Workspace collection cancelled")
        {
            messages.push(card);
        }
    }
    messages
}
