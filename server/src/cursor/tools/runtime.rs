//! Tracks running Tool executions and coordinates cancellation and cleanup.
mod interruption;

use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use futures_util::future::BoxFuture;
use tokio::sync::{oneshot, Mutex, Notify};

use crate::cursor::protocol::message_ids::MessageIds;
use crate::{cursor::protocol::proto::agent::v1 as pb, model::ToolCall, Error, Result};

use super::{edit::EditWrite, shell_output::ShellOutput};

#[derive(Clone, Default)]
pub struct CursorToolRuntime {
    pub(crate) cli_reporter: Option<super::await_task::cli::Reporter>,
    pub(crate) cli_tasks: Option<Arc<super::await_task::cli::CliTasks>>,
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
    worker: Option<Worker>,
}

pub(crate) enum Worker {
    Abort(tokio::task::AbortHandle),
    Await {
        steer: tokio_util::sync::CancellationToken,
        task: tokio::task::JoinHandle<()>,
    },
}

impl From<tokio::task::AbortHandle> for Worker {
    fn from(handle: tokio::task::AbortHandle) -> Self {
        Self::Abort(handle)
    }
}

impl Worker {
    fn abort(self) {
        match self {
            Self::Abort(handle) => handle.abort(),
            Self::Await { task, .. } => task.abort(),
        }
    }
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
    pub(super) shell: ShellOutput,
    pub hook_additional_contexts: Vec<pb::HookAdditionalContext>,
    pub stage: ExecStage,
}

impl PendingExec {
    pub(crate) fn append_partial_shell_output(&mut self, error: &mut String) {
        std::mem::take(&mut self.shell).append_error(error);
    }

    pub(crate) fn take_shell_output(&mut self) -> (String, String, String) {
        std::mem::take(&mut self.shell).finish()
    }
}

pub(crate) enum ExecStage {
    Direct,
    ShellDraining(Box<pb::ShellResult>),
    Await(oneshot::Sender<std::result::Result<pb::exec_client_message::Message, String>>),
    DynamicMcp(pb::McpToolDefinition),
    McpState(Option<regex::Regex>),
    EditRead,
    Semble(Box<super::semble::SembleExecution>),
    EditWrite(EditWrite),
}

#[derive(Clone, Debug, Default)]
pub struct ExecContext {
    pub auto_review: Option<super::auto_review::AutoReviewContext>,
    pub edits: EditPolicy,
    pub image_directory: Option<String>,
    pub project_root: bool,
    pub conversation_id: String,
    pub root_conversation_id: String,
    pub agent_session_id: Option<String>,
    pub default_subagent_model: String,
    pub subagent_models: BTreeMap<String, SubagentModel>,
    pub subagent_roles: Arc<[crate::model::SubagentRole]>,
    pub model_parameters: BTreeMap<String, Vec<pb::requested_model::ModelParameterValue>>,
    pub allow_subagents: bool,
    pub terminals_folder: String,
    pub workspace_paths: Vec<String>,
    pub admin_command_denylist: Vec<String>,
    // An in-flight round keeps the catalog it used for dispatch, even if a
    // concurrent GetMcpTools replaces some of its routes.
    pub mcp_routes: Arc<McpRoutes>,
}

// The client can be on another OS. Never join its terminal paths with the host's separator.
pub(super) fn terminal_file_path(folder: &str, id: &str) -> String {
    let separator = if folder.contains('\\') && !folder.contains('/') {
        '\\'
    } else {
        '/'
    };
    let folder = folder.trim_end_matches(crate::cursor::client_path::separators(folder));
    format!("{folder}{separator}{id}.txt")
}

pub(super) fn is_shell_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())
}

pub(in crate::cursor) fn terminal_path_for_task(folder: &str, id: &str) -> Option<String> {
    let folder = super::text::nonblank(folder)?;
    is_shell_id(id).then(|| terminal_file_path(folder, id))
}

pub use super::edit::policy::EditPolicy;

pub type McpRoutes = HashMap<(String, String), McpRoute>;

#[derive(Clone, Debug)]
pub struct McpRoute {
    pub name: String,
    pub provider_identifier: String,
    pub tool_name: String,
    pub description: String,
    // A name-only descriptor says nothing about whether an empty call is valid.
    pub input_schema: Arc<serde_json::Value>,
}

#[derive(Clone, Debug)]
pub enum SubagentModel {
    Automatic(String),
    Inherit,
    Model {
        id: String,
        parameters: Vec<pb::requested_model::ModelParameterValue>,
    },
    Disabled,
}

/// Match the built-in Cursor names used by task cards. Keep custom role names exact.
pub(crate) fn subagent_key(kind: &str) -> &str {
    match kind.to_ascii_lowercase().as_str() {
        "" | "generalpurpose" => "generalPurpose",
        "explore" => "explore",
        "browser-use" | "browseruse" => "browser-use",
        "shell" => "shell",
        "bash" => "bash",
        "debug" => "debug",
        "cursor-guide" | "cursorguide" => "cursor-guide",
        "computer-use" | "computeruse" => "computer-use",
        _ => kind,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum TaskTarget<'a> {
    New,
    Fork,
    Resume(&'a str),
}

impl<'a> TaskTarget<'a> {
    pub(crate) fn from_call(call: &'a ToolCall) -> Result<Self> {
        use serde_json::Value;
        let id = match call.arguments.get("resume") {
            None | Some(Value::Null) => return Ok(Self::New),
            Some(Value::String(id)) if id.is_empty() => return Ok(Self::New),
            Some(Value::String(id)) => id.trim_matches(super::text::js_whitespace),
            _ => return Err(Error::Protocol("Task resume ID must be a string".into())),
        };
        if id.is_empty() {
            return Err(Error::Protocol("Task resume ID cannot be blank".into()));
        }
        if id.eq_ignore_ascii_case("self") {
            Ok(Self::Fork)
        } else {
            Ok(Self::Resume(id))
        }
    }
}

// Inverse of the Task card's built-in types. Custom names are case-sensitive.
fn cli_role_name(kind: &pb::subagent_type::Type) -> Option<&str> {
    use pb::subagent_type::Type;
    Some(match kind {
        Type::Custom(role) if !role.name.is_empty() => &role.name,
        Type::Explore(_) => "explore",
        Type::BrowserUse(_) => "browser-use",
        Type::Shell(_) => "shell",
        Type::Bash(_) => "bash",
        Type::Debug(_) => "debug",
        Type::CursorGuide(_) => "cursor-guide",
        Type::ComputerUse(_) => "computer-use",
        _ => return None,
    })
}

fn explicit_model(call: &ToolCall) -> Option<&str> {
    call.arguments
        .get("model")
        .and_then(serde_json::Value::as_str)
        .map(|model| model.trim_matches(super::text::js_whitespace))
        .filter(|model| !model.is_empty() && !model.eq_ignore_ascii_case("inherit"))
}

impl ExecContext {
    pub(crate) fn readonly_role(&self, kind: &str) -> bool {
        subagent_key(kind) == "cursor-guide"
            || (!kind.is_empty()
                && self
                    .subagent_roles
                    .iter()
                    .any(|r| r.name == kind && r.readonly))
    }

    // Dispatch and fork recovery must agree on the role. Prefer exact names
    // in the directory or settings before removing model-supplied padding.
    pub(crate) fn task_role<'a>(&self, call: &'a ToolCall) -> &'a str {
        let name = call.arguments["subagent_type"]
            .as_str()
            .unwrap_or("generalPurpose");
        let trimmed = name.trim_matches(super::text::js_whitespace);
        if name != trimmed
            && (self.subagent_roles.iter().any(|role| role.name == name)
                || self.subagent_models.contains_key(name))
        {
            return name;
        }
        trimmed
    }

    fn task_model(&self, call: &ToolCall) -> Option<&SubagentModel> {
        self.subagent_models.get(subagent_key(self.task_role(call)))
    }

    /// Resolve after Task.model has been finalized. A role override belongs
    /// only to that role and model. A resumed task keeps its client-side state.
    pub(super) fn task_parameters(
        &self,
        call: &ToolCall,
        target: TaskTarget<'_>,
    ) -> Vec<pb::requested_model::ModelParameterValue> {
        match target {
            TaskTarget::Resume(_) => return vec![],
            // A fork copies the parent's settings even if this role uses the same model ID.
            TaskTarget::Fork => {
                return self
                    .model_parameters
                    .get(&self.default_subagent_model)
                    .cloned()
                    .unwrap_or_default()
            }
            TaskTarget::New => {}
        }
        let Some(model) = call
            .arguments
            .get("model")
            .and_then(serde_json::Value::as_str)
        else {
            return vec![];
        };
        if let Some(SubagentModel::Model { id, parameters }) = self.task_model(call) {
            if id == model {
                return parameters.clone();
            }
        }
        self.model_parameters
            .get(model)
            .cloned()
            .unwrap_or_default()
    }

    pub fn task_disabled(&self, call: &ToolCall) -> bool {
        call.name.eq_ignore_ascii_case("Task")
            && matches!(self.task_model(call), Some(SubagentModel::Disabled))
    }

    pub(crate) fn prepare_cli_task(
        &self,
        call: &mut ToolCall,
        states: &HashMap<String, pb::SubagentPersistedState>,
    ) {
        if !call.name.eq_ignore_ascii_case("Task") || !call.arguments.is_object() {
            return;
        }
        let state = match TaskTarget::from_call(call) {
            Ok(TaskTarget::Resume(agent)) => states.get(agent),
            Ok(TaskTarget::New | TaskTarget::Fork) => None,
            Err(_) => return,
        };
        // The schema allows omission, but CLI needs a nonempty type to
        // persist a Task and to identify its next request as a child.
        if call
            .arguments
            .get("subagent_type")
            .and_then(serde_json::Value::as_str)
            .and_then(super::text::nonblank)
            .is_none()
        {
            let kind = state
                .and_then(|s| s.subagent_type.as_ref())
                .and_then(|kind| kind.r#type.as_ref())
                .and_then(cli_role_name)
                .unwrap_or("generalPurpose");
            call.arguments["subagent_type"] = kind.into();
        }
        if self.task_disabled(call) || explicit_model(call).is_some() {
            return;
        }
        if let Some(model) = state
            .and_then(|s| s.model_id.as_deref())
            .filter(|id| !id.is_empty() && self.model_parameters.contains_key(*id))
        {
            call.arguments["model"] = model.into();
        }
    }

    pub fn prepare_call(&self, call: &ToolCall) -> Result<ToolCall> {
        if !call.name.eq_ignore_ascii_case("Task") {
            return Ok(call.clone());
        }
        if !call.arguments.is_object() {
            return Err(Error::Protocol(
                "Task arguments must be a JSON object".into(),
            ));
        }
        let subagent_type = self.task_role(call);
        let mut prepared = call.clone();
        if call.arguments["subagent_type"]
            .as_str()
            .is_some_and(|name| name != subagent_type)
        {
            prepared.arguments["subagent_type"] = subagent_type.into();
        }
        if self.task_disabled(call) {
            return Ok(prepared);
        }
        let target = TaskTarget::from_call(call)?;
        if let TaskTarget::Resume(id) = target {
            prepared.arguments["resume"] = id.into();
        }
        let role = self.subagent_roles.iter().find(|role| {
            target == TaskTarget::New && !role.name.is_empty() && role.name == subagent_type
        });
        let explicit =
            explicit_model(call).filter(|_| !role.is_some_and(|r| r.force_default_model));
        // A project role may select only a model supplied by this client.
        let role_model = role.map(|r| r.model.as_str()).filter(|id| {
            !id.is_empty()
                && !id.eq_ignore_ascii_case("inherit")
                && self.model_parameters.contains_key(*id)
        });
        let model = match (target, explicit, self.task_model(call)) {
            (TaskTarget::Fork, _, _) => self.default_subagent_model.as_str(),
            (_, Some(model), _) => model,
            (TaskTarget::New, _, Some(SubagentModel::Automatic(model))) => model,
            (_, _, Some(SubagentModel::Model { id, .. })) => id,
            (TaskTarget::New, _, None) => role_model.unwrap_or(&self.default_subagent_model),
            _ => &self.default_subagent_model,
        };
        if model.is_empty() {
            return Err(Error::Protocol(format!(
                "Task subagent type {subagent_type} has no model"
            )));
        }
        prepared.arguments["model"] = model.to_owned().into();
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
            cli_tasks: None,
            cli_reporter: None,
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

    // Review and approved network work share an owner. Publish each abort
    // handle under the same lock as the ownership check, before the next
    // stage can replace it or an interrupt can drain it.
    pub(crate) async fn spawn_worker(
        &self,
        call_id: &str,
        cancelled: &Arc<AtomicBool>,
        task: BoxFuture<'static, ()>,
    ) {
        let mut workers = self.workers.lock().await;
        if let Some(work) = workers.get_mut(call_id).filter(|work| {
            Arc::ptr_eq(&work.cancelled, cancelled) && !cancelled.load(Ordering::Acquire)
        }) {
            work.worker = Some(Worker::Abort(tokio::spawn(task).abort_handle()));
        }
    }

    pub(crate) async fn attach_worker(
        &self,
        call_id: &str,
        cancelled: &Arc<AtomicBool>,
        worker: impl Into<Worker>,
    ) {
        let worker = worker.into();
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
                shell: ShellOutput::default(),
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
            // The previous page may already own its completion card. Let it
            // close normally without reserving an Exec for a cancelled search.
            return Ok(Vec::new());
        }
        let id = self.next_id()?;
        let messages = state.request(id, &call.model_call_id);
        execs.insert(
            id,
            PendingExec {
                call: call.clone(),
                context: context.clone(),
                started_at_ms,
                shell: ShellOutput::default(),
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
            if let ExecStage::Semble(state) = &mut entry.stage {
                state.append(text, stdout)?;
            }
        }
        Ok(())
    }

    pub async fn reserve_exec(&self, call: &ToolCall, context: &ExecContext) -> Result<u32> {
        let id = self
            .reserve_exec_stage(call, context, ExecStage::Direct, None)
            .await?;
        if let Some(cli) = &self.cli_tasks {
            if call.name.eq_ignore_ascii_case("Task") {
                let background = call.arguments["run_in_background"] == true
                    && call
                        .arguments
                        .get("environment")
                        .is_none_or(|v| v == "local");
                cli.start(&call.call_id, background);
            }
        }
        Ok(id)
    }

    pub(super) async fn reserve_mcp_state(
        &self,
        call: &ToolCall,
        context: &ExecContext,
        pattern: Option<regex::Regex>,
    ) -> Result<u32> {
        self.reserve_exec_stage(call, context, ExecStage::McpState(pattern), None)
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
                shell: ShellOutput::default(),
                hook_additional_contexts,
                stage,
            },
        );
        Ok(id)
    }

    pub async fn reserve_interaction(&self, call: &ToolCall, context: &ExecContext) -> Result<u32> {
        let id = self.next_id()?;
        // Keep the same owner from approval through the last network response.
        // A reply taken just before an interrupt must not start new work.
        let work = if matches!(
            super::tool_call_dispatch::normalized(&call.name).as_str(),
            "generateimage" | "webfetch" | "websearch"
        ) {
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
        entry.shell.append(true, data);
        true
    }

    pub async fn append_stderr(&self, id: u32, data: &str) -> bool {
        let mut entries = self.execs.lock().await;
        let Some(entry) = entries.get_mut(&id) else {
            return false;
        };
        entry.shell.append(false, data);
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
        finish: impl FnOnce(&mut PendingExec) -> pb::ShellResult,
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

    pub(crate) async fn interaction_work(&self, id: u32) -> Option<Arc<AtomicBool>> {
        self.interactions.lock().await.get(&id)?.work.clone()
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
        let pending = self.interactions.lock().await.remove(&id);
        if let Some(PendingInteraction {
            call,
            work: Some(owner),
            ..
        }) = pending
        {
            self.release_worker(&call.call_id, &owner).await;
        }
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
        // Await can already have a client result while collecting optional
        // metadata. Let it consume ready replies, never wait for another one.
        // Keep ownership in the map until finish_worker publishes the result.
        let mut observers = Vec::new();
        {
            let mut workers = self.workers.lock().await;
            for work in workers.values_mut() {
                match work.worker.take() {
                    Some(Worker::Await { steer, task }) => {
                        steer.cancel();
                        observers.push(task);
                    }
                    worker => {
                        work.cancelled.store(true, Ordering::Release);
                        if let Some(worker) = worker {
                            worker.abort();
                        }
                    }
                }
            }
        }
        for observer in observers {
            let _ = observer.await;
        }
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
