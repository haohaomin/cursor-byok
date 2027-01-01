//! Projects Run events to live Cursor output and checkpoint steps.
mod injection;
mod narration;

use narration::{Narration, NarrationBuffer};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
use prost::Message;
use tokio::sync::{mpsc, oneshot};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

use crate::{
    cursor::{
        checkpoint::StepBuffer,
        checkpoint::{
            worker::{
                CheckpointJob, CheckpointKind, CheckpointWorker, FinalCheckpoints, TurnHandoff,
            },
            CheckpointBuilder,
        },
        compile::{CursorRunContext, RuntimeAction},
        prompting::PromptCompiler,
        protocol::events,
        protocol::proto::agent::v1 as pb,
        services::blob_sync::BlobSynchronizer,
        services::context_sync::RequestContextSynchronizer,
        tools::{
            codec,
            runtime::CursorToolRuntime,
            stream::ToolCallStream,
            tool_call_result::{interrupted, ToolCompletion, ToolResultReceiver},
            ToolBatchState, ToolDispatcher,
        },
    },
    model::{ConversationId, ToolCall, ToolRoundId, Usage},
    run::{
        interruption::CANCELLED_TOOL_MESSAGE, CommandResult, CommitCause, RunEvent, RunFailure,
        RunHandle, RunOutcome, RunSession,
    },
    store::{Store, ToolRoundStatus},
    Error, Result,
};

use super::{CompiledMessages, ConversationRegistry, MessageDelivery, RunFinish, TransportFinish};
use crate::cursor::transport::TransportHandle;

const INTERRUPTED_PREVIEW: &str = "Model response was interrupted before tool execution.";

pub struct ConversationOutput {
    handle: TransportHandle,
    store: Store,
    context: CursorRunContext,
    // May lead the committed mode while the next user message is queued.
    queued_mode: i32,
    core: RunSession,
    run: RunHandle,
    registry: ConversationRegistry,
    tools: ToolDispatcher,
    results: ToolResultReceiver,
    checkpoint: CheckpointBuilder,
    tool_runtime: CursorToolRuntime,
    tasks: super::task::Tasks,
    runtime_actions: mpsc::UnboundedReceiver<RuntimeAction>,
    forwarding_input: TaskTracker,
    compiler: PromptCompiler,
    blob_sync: BlobSynchronizer,
    context_sync: RequestContextSynchronizer,
    inputs: super::inputs::Inputs,
    replaced_inputs: Vec<String>,
    initial_claims: Vec<String>,
    pending_steers: HashMap<String, MessageDelivery>,
    superseded: CancellationToken,
    user_stop: std::sync::Arc<super::UserStop>,
}

struct InjectionState<'a> {
    active_round: Option<&'a ToolRoundId>,
    active_tool_calls: &'a HashSet<String>,
    completions: &'a mut HashMap<String, ToolCompletion>,
    ready: &'a mut VecDeque<ToolCompletion>,
    leading_steps: &'a mut Vec<u8>,
    interrupted_rounds: &'a mut HashSet<ToolRoundId>,
    interrupted_tool_calls: &'a mut HashSet<String>,
}

pub(crate) struct ConversationOutputDependencies {
    pub superseded: CancellationToken,
    pub user_stop: std::sync::Arc<super::UserStop>,
    pub tools: ToolDispatcher,
    pub results: ToolResultReceiver,
    pub checkpoint: CheckpointBuilder,
    pub tool_runtime: CursorToolRuntime,
    pub tasks: super::task::Tasks,
    pub runtime_actions: mpsc::UnboundedReceiver<RuntimeAction>,
    pub forwarding_input: TaskTracker,
    pub compiler: PromptCompiler,
    pub blob_sync: BlobSynchronizer,
    pub context_sync: RequestContextSynchronizer,
    pub inputs: super::inputs::Inputs,
    pub replaced_inputs: Vec<String>,
}

impl ConversationOutput {
    pub(crate) fn new(
        handle: TransportHandle,
        store: Store,
        context: CursorRunContext,
        core: RunSession,
        run: RunHandle,
        registry: ConversationRegistry,
        runtime: ConversationOutputDependencies,
    ) -> Self {
        Self {
            handle,
            store,
            queued_mode: context.mode,
            context,
            core,
            run,
            registry,
            tools: runtime.tools,
            results: runtime.results,
            checkpoint: runtime.checkpoint,
            tool_runtime: runtime.tool_runtime,
            tasks: runtime.tasks,
            runtime_actions: runtime.runtime_actions,
            forwarding_input: runtime.forwarding_input,
            compiler: runtime.compiler,
            blob_sync: runtime.blob_sync,
            context_sync: runtime.context_sync,
            inputs: runtime.inputs,
            replaced_inputs: runtime.replaced_inputs,
            initial_claims: Vec::new(),
            pending_steers: HashMap::new(),
            superseded: runtime.superseded,
            user_stop: runtime.user_stop,
        }
    }

    pub async fn run(
        mut self,
        follow_up_id: Option<String>,
        committed: TurnHandoff,
    ) -> Result<(RunFinish, CursorRunContext)> {
        let superseded = self.superseded.clone();
        let mut worker = CheckpointWorker::spawn(
            self.store.clone(),
            self.checkpoint.clone(),
            self.handle.clone(),
            self.context.mode,
            superseded.clone(),
        );
        let result = tokio::select! {
            biased;
            _ = superseded.cancelled() => {
                // A replacement owns the next checkpoint. It must not wait for
                // the old connection to acknowledge blobs or tool callbacks.
                self.abort_execs().await;
                Ok(RunFinish::Transport(TransportFinish::Cancelled))
            }
            // The output loop owns the protocol messages for an entire tool round.
            result = Box::pin(self.run_inner(follow_up_id, &mut worker, committed)) => result,
        };
        // Close admission before draining so an input racing finalization cannot
        // be accepted into a receiver that will never process it.
        self.runtime_actions.close();
        self.reject_pending_inputs();
        if superseded.is_cancelled()
            || matches!(result, Ok(RunFinish::Transport(TransportFinish::Cancelled)))
        {
            worker.drain().await?;
        }
        for id in self.initial_claims.drain(..) {
            let _ = self.handle.emit(&events::context_injection_rejected(
                id,
                "The Run ended before confirming the initial user message".into(),
            ));
        }
        if let Err(error) = &result {
            if !self.superseded.is_cancelled() {
                self.abort_execs().await;
                let (category, summary) = match error {
                    Error::Provider(_) | Error::Http(_) => ("provider", error.to_string()),
                    Error::Store(_) | Error::Database(_) | Error::Migration(_) => {
                        ("store", error.to_string())
                    }
                    _ => (
                        "protocol",
                        match error {
                            Error::Protocol(message) => message.clone(),
                            _ => error.to_string(),
                        },
                    ),
                };
                let _ = self
                    .store
                    .finish_run(
                        self.run.run_id(),
                        crate::store::RunStatus::Failed,
                        None,
                        Some((category, summary.as_str())),
                    )
                    .await;
                self.run.cancel();
            }
        }
        result.map(|finish| (finish, self.context))
    }

    fn reject_pending_inputs(&mut self) {
        while let Ok(action) = self.runtime_actions.try_recv() {
            self.inputs
                .reject_unaccepted(&self.handle, action, &self.context.turn_users);
        }
    }

    async fn run_inner(
        &mut self,
        follow_up_id: Option<String>,
        worker: &mut CheckpointWorker,
        committed: TurnHandoff,
    ) -> Result<RunFinish> {
        // Read checkpoint todos only for a TodoWrite or a successful summary.
        let mut todo_state = None;
        if self.context.compacting {
            self.handle.emit(&events::summary_started())?;
        }
        let mut checkpoint_worker_open = true;
        let mut calls = BTreeMap::<usize, ToolCall>::new();
        let mut streams = BTreeMap::<usize, ToolCallStream>::new();
        let mut completions = HashMap::<String, ToolCompletion>::new();
        let mut completed = HashSet::<String>::new();
        let mut completed_round = None::<ToolRoundId>;
        let mut response_text = String::new();
        let mut response_thinking = String::new();
        let mut active_round = None::<ToolRoundId>;
        let mut active_tool_calls = HashSet::<String>::new();
        let mut active_mcp_routes = self.context.exec.mcp_routes.clone();
        let mut interrupted_rounds = HashSet::<ToolRoundId>::new();
        let mut interrupted_tool_calls = HashSet::<String>::new();
        let mut final_checkpoint = None::<FinalCheckpoints>;
        let mut compaction_checkpoint = None::<pb::ConversationStateStructure>;
        let mut turn_usage = None::<Usage>;
        let mut context_tokens = None::<u64>;
        let mut ready = VecDeque::new();
        let mut presentation = StepBuffer::default();
        let mut leading_steps = Vec::new();
        let mut narration = NarrationBuffer::default();
        let mut stopping = false;

        loop {
            if self.superseded.is_cancelled() {
                self.abort_execs().await;
                return Ok(RunFinish::Transport(TransportFinish::Cancelled));
            }
            let input = if !stopping && self.user_stop.signal.is_cancelled() {
                Input::Stop
            } else if let Ok(action) = self.runtime_actions.try_recv() {
                Input::RuntimeAction(Some(Box::new(action)))
            } else if let Some(completion) = ready.pop_front() {
                Input::Completion(completion)
            } else {
                tokio::select! {
                    biased;
                    _ = self.superseded.cancelled() => {
                        self.abort_execs().await;
                        return Ok(RunFinish::Transport(TransportFinish::Cancelled));
                    }
                    _ = self.user_stop.signal.cancelled(), if !stopping => Input::Stop,
                    action = self.runtime_actions.recv() => Input::RuntimeAction(action.map(Box::new)),
                    event = self.core.events.recv() => Input::Event(event),
                    completion = self.results.recv() => Input::CompletionResult(completion),
                    message = self.tools.next_message() => Input::ToolMessage(Box::new(message)),
                    failure = worker.failures.recv(), if checkpoint_worker_open => Input::CheckpointFailure(failure),
                }
            };
            match input {
                Input::Stop => {
                    stopping = true;
                    // Stop closes admission in the transport. Reject only actions still in
                    // the queue, leaving in-flight context loads to their cancellation path.
                    self.reject_pending_inputs();
                    let resolutions = self.user_stop.resolutions.lock().take();
                    ready.extend(
                        codec::interrupted_results(
                            &self.tool_runtime,
                            &active_tool_calls,
                            resolutions,
                        )
                        .await?,
                    );
                    // Await may have a complete status and an outstanding metadata read.
                    // Finish that observation, then submit results before RunCommand::Cancel.
                    self.interrupt_execs().await;
                    self.drain_received(
                        &mut ready,
                        &mut completions,
                        &interrupted_tool_calls,
                        &mut leading_steps,
                    )
                    .await?;
                    self.abort_execs().await;
                    self.run.stop_by_user();
                }
                Input::ToolMessage(message) => {
                    self.handle.emit(&message)?;
                }
                Input::CheckpointFailure(Some(error)) => return Err(error),
                Input::CheckpointFailure(None) => {
                    checkpoint_worker_open = false;
                }
                Input::Completion(completion) => {
                    if let Some(completion) = self
                        .forward_completion(
                            completion,
                            &mut completions,
                            &interrupted_tool_calls,
                            &mut leading_steps,
                        )
                        .await?
                    {
                        ready.push_back(completion);
                    }
                }
                Input::CompletionResult(Some(result)) => {
                    if let Some(completion) = self
                        .forward_completion(
                            result?,
                            &mut completions,
                            &interrupted_tool_calls,
                            &mut leading_steps,
                        )
                        .await?
                    {
                        ready.push_back(completion);
                    }
                }
                Input::CompletionResult(None) => {
                    return Err(Error::Protocol("tool result channel closed".into()));
                }
                Input::RuntimeAction(Some(action)) => {
                    // Queued actions can still be rejected on replacement. Only
                    // an action already taken by this loop needs protection.
                    let _forwarding = (!matches!(*action, RuntimeAction::Steer(_)))
                        .then(|| self.forwarding_input.token());
                    let state = InjectionState {
                        active_round: active_round.as_ref(),
                        active_tool_calls: &active_tool_calls,
                        completions: &mut completions,
                        ready: &mut ready,
                        leading_steps: &mut leading_steps,
                        interrupted_rounds: &mut interrupted_rounds,
                        interrupted_tool_calls: &mut interrupted_tool_calls,
                    };
                    let cancelled = self.run.cancellation();
                    let stop_requested = self.user_stop.signal.clone();
                    let superseded = self.superseded.clone();
                    // Context hydration can request missing blobs from Cursor.
                    // Cancellation must keep processing the Run's final events.
                    tokio::select! {
                        biased;
                        _ = cancelled.cancelled() => continue,
                        _ = stop_requested.cancelled() => continue,
                        _ = superseded.cancelled() => continue,
                        result = async {
                            match *action {
                                RuntimeAction::Steer(action) => self.steer_child(action, state).await,
                                RuntimeAction::Inject(action, parts) => self.forward_injection(action, parts, state).await,
                                RuntimeAction::UserMessage(action, parts) => self.forward_user_message(action, parts, state).await,
                            }
                        } => result?,
                    }
                }
                Input::RuntimeAction(None) => {
                    return Err(Error::Protocol("runtime action channel closed".into()));
                }
                Input::Event(None) => {
                    return Err(Error::Protocol("core event channel closed".into()));
                }
                Input::Event(Some(event)) => match event {
                    RunEvent::ModelSystemPrompt(config) => {
                        self.checkpoint.set_system_prompt(config.clone());
                        worker
                            .jobs
                            .send(CheckpointJob {
                                kind: CheckpointKind::ModelSystemPrompt(config),
                                presentation: Default::default(),
                                context_tokens,
                                ready: None,
                            })
                            .await
                            .map_err(|_| Error::Protocol("checkpoint worker closed".into()))?;
                    }
                    RunEvent::CompactionContext { max_tokens, reply } => {
                        worker
                            .jobs
                            .send(CheckpointJob {
                                kind: CheckpointKind::CompactionContext { max_tokens, reply },
                                presentation: Default::default(),
                                context_tokens,
                                ready: None,
                            })
                            .await
                            .map_err(|_| Error::Protocol("checkpoint worker closed".into()))?;
                    }
                    RunEvent::AutoCompactionStarted => {
                        self.handle.emit(&events::summary_started())?;
                    }
                    RunEvent::AutoCompactionCompleted => {
                        self.handle.emit(&events::summary_completed())?;
                    }
                    RunEvent::CycleInterrupted => {
                        // A tool-only response has no interrupted text checkpoint.
                        self.close_partial_tools(
                            &mut calls,
                            &mut presentation,
                            INTERRUPTED_PREVIEW,
                        )?;
                        response_text.clear();
                        response_thinking.clear();
                        streams.clear();
                        presentation.discard_model_output();
                        narration.discard();
                    }
                    RunEvent::ModelAttemptFailed { attempt, message } => {
                        tracing::warn!(
                            run_id = %self.run.run_id(),
                            attempt,
                            %message,
                            "retrying model call from current checkpoint"
                        );
                        self.close_partial_tools(
                            &mut calls,
                            &mut presentation,
                            &format!("Model attempt failed before tool completion: {message}"),
                        )?;
                        narration.tools_finished(&self.handle, &mut presentation)?;
                        presentation.finish_model_attempt();
                        response_text.clear();
                        response_thinking.clear();
                        streams.clear();
                    }
                    RunEvent::TextStart => {}
                    RunEvent::TextEnd => {
                        if !self.context.compacting {
                            narration.push(Narration::TextEnd, &self.handle, &mut presentation)?;
                        }
                    }
                    RunEvent::TextDelta(delta) => {
                        response_text.push_str(&delta);
                        if self.context.compacting {
                            self.handle.emit(&events::summary_delta(delta))?;
                        } else {
                            narration.push(
                                Narration::Text(delta),
                                &self.handle,
                                &mut presentation,
                            )?;
                        }
                    }
                    RunEvent::ThinkingStart => {}
                    RunEvent::ThinkingDelta(delta) => {
                        response_thinking.push_str(&delta);
                        if !self.context.compacting {
                            narration.push(
                                Narration::Thinking(delta),
                                &self.handle,
                                &mut presentation,
                            )?;
                        }
                    }
                    RunEvent::ThinkingEnd { duration } => {
                        if !self.context.compacting {
                            narration.push(
                                Narration::ThinkingEnd(duration),
                                &self.handle,
                                &mut presentation,
                            )?;
                        }
                    }
                    RunEvent::ToolCallStart {
                        index,
                        call_id,
                        name,
                        model_call_id,
                    } => {
                        narration.tools_started(&mut presentation);
                        let call = ToolCall {
                            index,
                            call_id: call_id.clone(),
                            model_call_id: model_call_id.clone(),
                            name: name.clone(),
                            arguments_text: String::new(),
                            arguments: serde_json::Value::Null,
                            argument_error: None,
                        };
                        self.emit_model_event(
                            crate::provider::ModelEvent::ToolCallStart {
                                index,
                                call_id,
                                name: name.clone(),
                            },
                            &model_call_id,
                        )?;
                        streams.insert(
                            index,
                            ToolCallStream::new(&name, self.context.dynamic_tools.get(&name)),
                        );
                        calls.insert(index, call);
                    }
                    RunEvent::ToolCallArgumentsDelta { index, delta } => {
                        let call = calls.get_mut(&index).ok_or_else(|| {
                            Error::Protocol(format!("unknown streaming tool index: {index}"))
                        })?;
                        call.arguments_text.push_str(&delta);
                        let stream = streams.get_mut(&index).ok_or_else(|| {
                            Error::Protocol(format!("missing Cursor tool stream: {index}"))
                        })?;
                        match stream.arguments_delta(call, &delta) {
                            Ok(messages) => {
                                for message in messages {
                                    self.handle.emit(&message)?;
                                }
                            }
                            Err(Error::Protocol(message)) => {
                                tracing::warn!(
                                    call_id = %call.call_id,
                                    %message,
                                    "ignoring invalid streaming tool arguments until completion"
                                );
                            }
                            Err(Error::Json(error)) => {
                                tracing::warn!(
                                    call_id = %call.call_id,
                                    %error,
                                    "ignoring invalid streaming tool arguments until completion"
                                );
                            }
                            Err(error) => return Err(error),
                        }
                    }
                    RunEvent::ToolCallEnd { index } => {
                        let call = calls.get_mut(&index).ok_or_else(|| {
                            Error::Protocol(format!("unknown completed tool index: {index}"))
                        })?;
                        // A tool call with no arguments streams no argument text.
                        // Treat empty text as an empty object, matching the model
                        // cycle, instead of failing the run on `from_str("")`.
                        call.arguments = if call.arguments_text.trim().is_empty() {
                            serde_json::json!({})
                        } else {
                            serde_json::from_str(&call.arguments_text)
                                .unwrap_or_else(|_| serde_json::json!({}))
                        };
                    }
                    RunEvent::UsageSnapshot(usage) => {
                        if !self.context.compacting {
                            if let Some(output_tokens) = usage.output_tokens {
                                self.handle.emit(&events::token_delta(output_tokens))?;
                            }
                            context_tokens = usage.context_input_tokens;
                        }
                    }
                    RunEvent::Usage(usage) => {
                        if !self.context.compacting {
                            if let Some(output_tokens) = usage.output_tokens {
                                self.handle.emit(&events::token_delta(output_tokens))?;
                            }
                        }
                        if !self.context.compacting {
                            context_tokens = usage.context_input_tokens;
                        }
                        match &mut turn_usage {
                            Some(total) => *total += usage,
                            None => turn_usage = Some(usage),
                        }
                    }
                    RunEvent::ExecuteToolRound {
                        round_id,
                        calls: mut round_calls,
                    } => {
                        // `completed` exists so that replaying ExecuteToolRound for a round
                        // does not dispatch a call this round already committed. Tool call ids
                        // are only unique *within* a round -- the schema says as much with
                        // `UNIQUE (round_id, call_id)` -- so an id retained from an earlier
                        // round would make start_batch skip a fresh call, and tool_round wait
                        // forever for a result nothing will ever produce.
                        if completed_round.as_ref() != Some(&round_id) {
                            completed.clear();
                            active_mcp_routes = self.context.exec.mcp_routes.clone();
                            completed_round = Some(round_id.clone());
                        }
                        interrupted_tool_calls.clear();
                        active_round = Some(round_id.clone());
                        active_tool_calls = round_calls
                            .iter()
                            .map(|call| call.call_id.clone())
                            .collect();
                        // Runtime actions are deliberately prioritized over core events. An
                        // injection can therefore be observed before the already-queued
                        // ToolRoundStarted event reaches this session. In that case the
                        // accepted injection is still pending delivery and this round must be
                        // detached without starting any root tools.
                        if stopping
                            || interrupted_rounds.contains(&round_id)
                            || self.inputs.has_pending()
                            || self
                                .pending_steers
                                .values()
                                .any(|d| *d == MessageDelivery::BreakMessages)
                        {
                            interrupted_rounds.insert(round_id.clone());
                            interrupted_tool_calls.extend(active_tool_calls.iter().cloned());
                            continue;
                        }
                        let messages = self
                            .store
                            .load_current_messages(&crate::model::ConversationId::new(
                                &self.context.exec.conversation_id,
                            ))
                            .await?;
                        let goal_state = self.checkpoint.record_goals(&messages)?;
                        if todo_state.is_none()
                            && round_calls.iter().any(|call| {
                                crate::cursor::tools::is_todo_write(call)
                                    && call.argument_error.is_none()
                                    && !completed.contains(&call.call_id)
                                    && !self.context.dynamic_tools.contains_key(&call.name)
                            })
                        {
                            todo_state = Some(self.checkpoint.todo_state(&messages).await?);
                        }
                        if self.handle.is_cli() {
                            // Only edit the dispatch copy. The model's original arguments
                            // remain unchanged in the committed tool round.
                            for call in &mut round_calls {
                                self.context
                                    .exec
                                    .prepare_cli_task(call, self.checkpoint.subagent_states());
                            }
                        }
                        for dispatched in self
                            .tools
                            .start_batch(
                                &round_calls,
                                ToolBatchState {
                                    completed: &completed,
                                    started: &HashSet::new(),
                                    response_text: &response_text,
                                    response_thinking: &response_thinking,
                                    goal_state,
                                    todo_state: todo_state.as_mut(),
                                },
                                &messages,
                                &self.context.dynamic_tools,
                                &self.context.exec,
                            )
                            .await?
                        {
                            self.tasks
                                .register(&round_id, self.tool_runtime.task_execs().await);
                            for message in dispatched.messages {
                                self.handle.emit(&message)?;
                            }
                            if let Some(completion) = dispatched.completion {
                                ready.push_back(completion);
                            }
                        }
                        response_text.clear();
                        response_thinking.clear();
                        calls.clear();
                        streams.clear();
                    }
                    RunEvent::MessagesCommitted(state) => {
                        let initial = match &state.cause {
                            CommitCause::InitialMessages => true,
                            CommitCause::ToolRoundStarted(id) => {
                                *id == ToolRoundId::resume(self.run.run_id())
                            }
                            _ => false,
                        };
                        let initial_ids = if initial {
                            self.store
                                .load_checkpoint_messages(state.checkpoint_id)
                                .await?
                                .into_iter()
                                .filter_map(|message| message.runtime_event_id)
                                .chain(self.replaced_inputs.drain(..))
                                .collect()
                        } else {
                            Vec::new()
                        };
                        let completion_ids = match &state.cause {
                            CommitCause::RuntimeEvents(ids) => ids,
                            _ => &initial_ids,
                        };
                        if completion_ids
                            .iter()
                            .any(|id| id.starts_with("task-completed:"))
                        {
                            let tasks = self
                                .registry
                                .task_cards(
                                    &ConversationId::new(&self.context.exec.conversation_id),
                                    self.run.run_id(),
                                    completion_ids,
                                )
                                .await;
                            for task in tasks {
                                self.record_task(&task, initial, &mut presentation).await?;
                            }
                        }
                        if initial {
                            for user in &self.context.turn_users {
                                self.inputs
                                    .mark_seen(format!("user-message:{}", user.message_id));
                                if follow_up_id.as_ref() == Some(&user.message_id)
                                    || user.simulated_msg_reason
                                        == Some(
                                            pb::SimulatedMsgReason::BackgroundTaskCompletion as i32,
                                        )
                                {
                                    presentation.announce_after_save(
                                        events::user_message_appended(user.clone()),
                                    );
                                }
                            }
                            for id in std::mem::take(&mut self.initial_claims) {
                                presentation.announce_after_save(Self::delivered_claim(id));
                            }
                        }
                        if let CommitCause::RuntimeEvents(ids) = &state.cause {
                            for event_id in ids {
                                if self.pending_steers.remove(event_id).is_some() {
                                    self.inputs.save_steer(event_id);
                                }
                            }
                            if ids.iter().any(|id| id.starts_with("background-completed:")) {
                                let users = self
                                    .registry
                                    .background_users(
                                        &ConversationId::new(&self.context.exec.conversation_id),
                                        self.run.run_id(),
                                        ids,
                                    )
                                    .await;
                                for mut user in users {
                                    user.mode = self.context.mode;
                                    presentation.announce_after_save(
                                        events::user_message_appended(user.clone()),
                                    );
                                    self.tasks.follow_user(&user);
                                    self.checkpoint.set_presentation_user(user.clone());
                                    presentation.start_next_turn(user);
                                }
                            }
                            response_text.clear();
                            response_thinking.clear();
                            calls.clear();
                            streams.clear();
                        }
                        for event_id in completion_ids {
                            // Inputs retain injection identities across internal Runs.
                            // Injections use their raw
                            // injection id and commit under `inject-context:{id}`,
                            // while runtime user messages key it by (and commit
                            // under) the full `user-message:{id}` event id. Strip
                            // the injection prefix when present and otherwise use
                            // the event id verbatim so both are cleared and emit
                            // their delivered/appended events.
                            let injection_id = event_id
                                .strip_prefix("inject-context:")
                                .unwrap_or(event_id.as_str());
                            // Initial batches were already projected by generation startup.
                            // A live commit opens a turn only after the preceding steps.
                            if let Some(user) = self.confirm_input(injection_id, &mut presentation)
                            {
                                if matches!(&state.cause, CommitCause::RuntimeEvents(_)) {
                                    self.context.mode = user.mode;
                                    self.tasks.follow_user(&user);
                                    self.checkpoint.set_presentation_user(user.clone());
                                    presentation.start_next_turn(user);
                                }
                            }
                        }
                        if let CommitCause::ToolRoundStarted(round_id) = &state.cause {
                            active_round = Some(round_id.clone());
                        }
                        let mut tool_round_settled = false;
                        if let CommitCause::ToolResult { call_id, synthetic } = &state.cause {
                            let snapshot = self
                                .store
                                .tool_round(active_round.as_ref().ok_or_else(|| {
                                    Error::Protocol("tool commit has no active round".into())
                                })?)
                                .await?
                                .ok_or_else(|| {
                                    Error::Store("active tool round disappeared".into())
                                })?;
                            let call = snapshot
                                .calls
                                .iter()
                                .find(|call| call.call_id == *call_id)
                                .ok_or_else(|| {
                                    Error::Protocol(format!(
                                        "committed call is absent from tool round: {call_id}"
                                    ))
                                })?;
                            if !synthetic {
                                let completion = completions.remove(call_id).ok_or_else(|| {
                                    Error::Protocol(format!(
                                        "core committed a tool result without typed Cursor state: {call_id}"
                                    ))
                                })?;
                                if self.handle.is_cli() {
                                    if let Some(tasks) = &self.tool_runtime.cli_tasks {
                                        tasks.committed(call_id, snapshot.round_id.as_str());
                                    }
                                    // The checkpoint worker has a separate builder and may
                                    // still be publishing when the next tool round starts.
                                    self.checkpoint.record_subagent(completion.tool_call());
                                }
                                self.handle
                                    .emit(&codec::tool_completed(call, &completion))?;
                                presentation.tool_completed(&completion);
                            }
                            completed.insert(call_id.clone());
                            // The store may already include later results whose live
                            // completion events are still queued. Wait for every dispatched
                            // card, excluding children settled in the claim transaction.
                            tool_round_settled = snapshot.status == ToolRoundStatus::Settled
                                && active_tool_calls.is_subset(&completed);
                            if tool_round_settled {
                                narration.tools_finished(&self.handle, &mut presentation)?;
                            }
                        }
                        if let CommitCause::ToolRoundCancelled(round_id) = &state.cause {
                            self.abort_execs().await;
                            let snapshot =
                                self.store.tool_round(round_id).await?.ok_or_else(|| {
                                    Error::Store("cancelled tool round disappeared".into())
                                })?;
                            for call in &snapshot.calls {
                                if !active_tool_calls.contains(&call.call_id)
                                    || completed.contains(&call.call_id)
                                {
                                    continue;
                                }
                                let completion = interrupted(
                                    call,
                                    self.context.dynamic_tools.get(&call.name),
                                    &active_mcp_routes,
                                    CANCELLED_TOOL_MESSAGE,
                                )?;
                                self.handle
                                    .emit(&codec::tool_completed(call, &completion))?;
                                presentation.tool_completed(&completion);
                                completed.insert(call.call_id.clone());
                            }
                            narration.tools_finished(&self.handle, &mut presentation)?;
                            tool_round_settled = true;
                        }
                        if state.cause == CommitCause::Interrupted {
                            self.close_partial_tools(
                                &mut calls,
                                &mut presentation,
                                INTERRUPTED_PREVIEW,
                            )?;
                            narration.tools_finished(&self.handle, &mut presentation)?;
                            presentation.finish_model_attempt();
                        }
                        let final_turn = state.cause == CommitCause::FinalTurn;
                        if let CommitCause::Compaction { summary } = &state.cause {
                            if !state.barrier.is_required() {
                                return Err(Error::Protocol(
                                    "compaction state has no completion barrier".into(),
                                ));
                            }
                            let (sender, receiver) = oneshot::channel();
                            worker
                                .jobs
                                .send(CheckpointJob {
                                    kind: CheckpointKind::Compaction {
                                        checkpoint_id: state.checkpoint_id,
                                        summary: summary.clone(),
                                        committed: self
                                            .context
                                            .compacting
                                            .then(|| committed.clone()),
                                        result: sender,
                                    },
                                    presentation: presentation.take(),
                                    context_tokens: None,
                                    ready: None,
                                })
                                .await
                                .map_err(|_| Error::Protocol("checkpoint worker closed".into()))?;
                            match receiver
                                .await
                                .map_err(|_| Error::Protocol("checkpoint worker stopped".into()))?
                            {
                                Ok(checkpoint) => {
                                    self.checkpoint.restore_goal(checkpoint.goal_state.clone());
                                    context_tokens = checkpoint_context_tokens(&checkpoint);
                                    if self.context.compacting {
                                        compaction_checkpoint = Some(checkpoint);
                                    } else if let Err(error) =
                                        self.checkpoint.publish(&self.handle, &checkpoint).await
                                    {
                                        state.barrier.complete(Err(error.to_string()));
                                        return Err(error);
                                    }
                                    state.barrier.complete(Ok(()));
                                }
                                Err(error) => {
                                    state.barrier.complete(Err(error.to_string()));
                                    return Err(error);
                                }
                            }
                            continue;
                        }
                        if final_turn {
                            if !state.barrier.is_required() {
                                return Err(Error::Protocol(
                                    "final state has no completion barrier".into(),
                                ));
                            }
                            let (sender, receiver) = oneshot::channel();
                            worker
                                .jobs
                                .send(CheckpointJob {
                                    kind: CheckpointKind::Final {
                                        checkpoint_id: state.checkpoint_id,
                                        committed: committed.clone(),
                                        result: sender,
                                    },
                                    presentation: presentation.take(),
                                    context_tokens,
                                    ready: None,
                                })
                                .await
                                .map_err(|_| Error::Protocol("checkpoint worker closed".into()))?;
                            match receiver
                                .await
                                .map_err(|_| Error::Protocol("checkpoint worker stopped".into()))?
                            {
                                Ok(checkpoints) => {
                                    final_checkpoint = Some(checkpoints);
                                    state.barrier.complete(Ok(()));
                                }
                                Err(error) => {
                                    state.barrier.complete(Err(error.to_string()));
                                    return Err(error);
                                }
                            }
                        } else if tool_round_settled
                            || !matches!(&state.cause, CommitCause::ToolResult { .. })
                        {
                            let pending = presentation.take();
                            let kind = if tool_round_settled {
                                if !state.barrier.is_required() {
                                    return Err(Error::Protocol(
                                        "settled tool round has no completion barrier".into(),
                                    ));
                                }
                                CheckpointKind::ToolSettled(state.checkpoint_id)
                            } else if let Some(round_id) = &active_round {
                                if matches!(&state.cause, CommitCause::ToolRoundStarted(_)) {
                                    // Keep the original narration if the staged turn
                                    // is never acknowledged before the first result.
                                    leading_steps.clear();
                                    for step in &pending.steps {
                                        if matches!(
                                            step.message,
                                            Some(
                                                pb::conversation_step::Message::AssistantMessage(_)
                                                    | pb::conversation_step::Message::ThinkingMessage(_)
                                            )
                                        ) {
                                            prost::Message::encode_length_delimited(
                                                step,
                                                &mut leading_steps,
                                            )?;
                                        }
                                    }
                                }
                                CheckpointKind::ToolStarted {
                                    round_id: round_id.clone(),
                                    stable_checkpoint_id: state.checkpoint_id,
                                }
                            } else if state.cause == CommitCause::AnswerBeforeInput {
                                CheckpointKind::AnswerBeforeInput(state.checkpoint_id)
                            } else {
                                CheckpointKind::Settled(state.checkpoint_id)
                            };
                            let requires_ready = state.barrier.is_required();
                            let (ready, published) = oneshot::channel();
                            worker
                                .jobs
                                .send(CheckpointJob {
                                    kind,
                                    presentation: pending,
                                    context_tokens,
                                    ready: requires_ready.then_some(ready),
                                })
                                .await
                                .map_err(|_| Error::Protocol("checkpoint worker closed".into()))?;
                            if requires_ready {
                                let result = published
                                    .await
                                    .map_err(|_| {
                                        Error::Protocol("checkpoint worker stopped".into())
                                    })?
                                    .map_err(Error::Protocol);
                                // Stop can arrive during publication of the last tool.
                                // Prevent a new model request at the barrier.
                                if tool_round_settled
                                    && !stopping
                                    && self.user_stop.signal.is_cancelled()
                                {
                                    self.run.stop_by_user();
                                }
                                if let Err(error) = result {
                                    state.barrier.complete(Err(error.to_string()));
                                    return Err(error);
                                }
                                if initial {
                                    for user in &self.context.turn_users {
                                        self.handle.initial_user_saved(user)?;
                                    }
                                    // Committing messages alone does not save their
                                    // visible turns. Retain them until both succeed.
                                    self.registry
                                        .confirm_initial_messages(
                                            &ConversationId::new(
                                                &self.context.exec.conversation_id,
                                            ),
                                            self.run.run_id(),
                                            completion_ids,
                                        )
                                        .await;
                                }
                                state.barrier.complete(Ok(()));
                            }
                            if tool_round_settled {
                                if let Some(round_id) = active_round.take() {
                                    interrupted_rounds.remove(&round_id);
                                }
                                active_tool_calls.clear();
                                self.tool_runtime.clear_completed().await;
                            }
                        }
                    }
                    RunEvent::Ended(outcome) => {
                        if self.superseded.is_cancelled() {
                            self.abort_execs().await;
                            return Ok(RunFinish::Transport(TransportFinish::Cancelled));
                        }
                        return match outcome {
                            RunOutcome::Completed => {
                                if self.context.compacting {
                                    let checkpoint =
                                        compaction_checkpoint.take().ok_or_else(|| {
                                            Error::Protocol(
                                                "Completed compaction without checkpoint".into(),
                                            )
                                        })?;
                                    self.handle.emit(&events::summary_completed())?;
                                    if !self.inputs.has_pending() {
                                        self.handle.emit(&events::turn_ended(turn_usage))?;
                                    }
                                    for _ in 0..3 {
                                        self.checkpoint.publish(&self.handle, &checkpoint).await?;
                                    }
                                    return Ok(RunFinish::TurnCompleted(
                                        Box::new(checkpoint),
                                        String::new(),
                                    ));
                                }
                                let checkpoints = final_checkpoint.take().ok_or_else(|| {
                                    Error::Protocol("Completed without final state".into())
                                })?;
                                // Initial user messages do not pass through the live input
                                // queue. Remember them before Cursor can replay an action
                                // in response to TurnEnded on this same transport.
                                for user in &self.context.turn_users {
                                    self.inputs
                                        .mark_seen(format!("user-message:{}", user.message_id));
                                }
                                // A continuation still owes the client a delivery
                                // receipt or a detached Task result.
                                if !self.tasks.has_pending() && !self.inputs.has_pending() {
                                    self.handle.emit(&events::turn_ended(turn_usage))?;
                                }
                                self.checkpoint
                                    .publish(&self.handle, &checkpoints.staged)
                                    .await?;
                                self.checkpoint
                                    .publish(&self.handle, &checkpoints.settled)
                                    .await?;
                                self.handle.emit(&pb::AgentServerMessage {
                                    ttft_breakdown: None,
                                    message: Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(checkpoints.settled.clone())),
                                })?;
                                Ok(RunFinish::TurnCompleted(
                                    Box::new(checkpoints.settled),
                                    response_text,
                                ))
                            }
                            RunOutcome::Cancelled => {
                                self.abort_execs().await;
                                Ok(RunFinish::Transport(TransportFinish::Cancelled))
                            }
                            RunOutcome::Failed(failure) => {
                                self.abort_execs().await;
                                self.close_partial_tools(
                                    &mut calls,
                                    &mut presentation,
                                    INTERRUPTED_PREVIEW,
                                )?;
                                Ok(RunFinish::Transport(TransportFinish::Failed(cursor_error(
                                    failure,
                                ))))
                            }
                        };
                    }
                },
            }
        }
    }

    fn close_partial_tools(
        &self,
        calls: &mut BTreeMap<usize, ToolCall>,
        presentation: &mut StepBuffer,
        message: &str,
    ) -> Result<()> {
        for mut call in std::mem::take(calls).into_values() {
            if call.arguments.is_null() {
                call.arguments = serde_json::from_str(&call.arguments_text)
                    .unwrap_or_else(|_| serde_json::json!({}));
            }
            // Match the preview's tool type even when the model never finished its arguments.
            let completion = interrupted(
                &call,
                self.context.dynamic_tools.get(&call.name),
                &self.context.exec.mcp_routes,
                message,
            )?;
            self.handle
                .emit(&codec::tool_completed(&call, &completion))?;
            presentation.tool_completed(&completion);
        }
        Ok(())
    }

    async fn abort_execs(&self) {
        self.tasks.cancel();
        for message in self.tool_runtime.drain_running().await {
            let _ = self.handle.emit(&message);
        }
    }

    async fn drain_received(
        &mut self,
        ready: &mut VecDeque<ToolCompletion>,
        completions: &mut HashMap<String, ToolCompletion>,
        interrupted_tool_calls: &HashSet<String>,
        leading_steps: &mut Vec<u8>,
    ) -> Result<()> {
        while let Some(completion) = ready
            .pop_front()
            .map(Ok)
            .or_else(|| self.results.try_recv())
        {
            if let Some(next) = self
                .forward_completion(
                    completion?,
                    completions,
                    interrupted_tool_calls,
                    leading_steps,
                )
                .await?
            {
                ready.push_back(next);
            }
        }
        Ok(())
    }

    async fn record_task(
        &self,
        task: &super::task::CompletedTask,
        inherited: bool,
        presentation: &mut StepBuffer,
    ) -> Result<()> {
        presentation.announce_after_save(codec::tool_completed(&task.call, &task.completion));
        if !self.checkpoint.has_presentation_turn() {
            presentation.tool_completed(&task.completion);
            return Ok(());
        }
        let user_message = if inherited {
            match &task.user {
                Some(user) => user.encode_to_vec(),
                None => self
                    .checkpoint
                    .inherited_task_user(self.context.mode)
                    .await?
                    .encode_to_vec(),
            }
        } else {
            self.checkpoint
                .presentation_user(self.context.mode)
                .await?
                .encode_to_vec()
        };
        let card = crate::store::CursorToolCard {
            round_id: task.round.clone(),
            call_id: task.call.call_id.clone(),
            request_id: self.context.request_id.clone(),
            tool_call: task.completion.tool_call().encode_to_vec(),
            user_message: user_message.into(),
            has_details: false,
        };
        self.store.save_detached_task(&card).await?;
        if inherited {
            presentation.inherit_task(card);
        } else {
            presentation.tool_completed(&task.completion);
        }
        Ok(())
    }

    async fn forward_completion(
        &mut self,
        mut completion: ToolCompletion,
        completions: &mut HashMap<String, ToolCompletion>,
        interrupted_tool_calls: &HashSet<String>,
        leading_steps: &mut Vec<u8>,
    ) -> Result<Option<ToolCompletion>> {
        if !self.tasks.accept_foreground(&completion, &self.handle) {
            return Ok(None);
        }
        if let Some(id) = completion.exec_id {
            if self.tool_runtime.is_interrupted(id).await {
                return Ok(None);
            }
        }
        if interrupted_tool_calls.contains(&completion.result().call_id) {
            return Ok(None);
        }
        let mut original = None;
        if let Some(mut image) = completion.take_image() {
            original = image.original.take();
            // Read cards carry only a blob ID. Cursor must have the bytes before
            // the tool can finish. GenerateImage keeps its bounded preview inline.
            let blob_id = if matches!(
                completion.tool_call().tool,
                Some(pb::tool_call::Tool::ReadToolCall(_))
            ) {
                let cancellation = self.run.cancellation();
                tokio::select! {
                    biased;
                    _ = cancellation.cancelled() => return Ok(None),
                    result = self.blob_sync.persist_until(&image.data, &[], Some(&self.user_stop.signal)) => match result {
                        Err(Error::Cancelled) if self.user_stop.signal.is_cancelled() => return Ok(None),
                        result => result?,
                    },
                }
            } else {
                self.store.put_blob(&image.data, &[]).await?
            };
            completion.persist_image(&blob_id, &image)?;
        }
        let refresh = completion.mcp_refresh.take();
        let result = completion.result();
        if result.call_id.is_empty() {
            return Err(Error::Protocol("tool result call_id is empty".into()));
        }
        if completions.contains_key(&result.call_id) {
            return Err(Error::Protocol(format!(
                "duplicate tool result call_id: {}",
                result.call_id
            )));
        }
        let cli = self.tool_runtime.cli_tasks.as_ref();
        let agent = cli.and_then(|tasks| tasks.received(completion.tool_call()));
        // Keep the native result for client executions and asynchronous waits.
        if completion.file_change.is_some()
            || ((completion.exec_id.is_some()
                || matches!(
                    completion.tool_call().tool,
                    Some(
                        pb::tool_call::Tool::AwaitToolCall(_)
                            | pb::tool_call::Tool::SendToAgentToolCall(_)
                    )
                )
                || cli.is_some()
                    && matches!(
                        completion.tool_call().tool,
                        Some(pb::tool_call::Tool::TaskToolCall(_))
                    ))
                && self.checkpoint.has_presentation_turn())
        {
            let user = self.checkpoint.presentation_user(self.context.mode).await?;
            let round = self
                .store
                .save_cursor_tool_completion(
                    self.run.run_id(),
                    &result.call_id,
                    &crate::store::CursorToolCompletion {
                        request_id: self.context.request_id.clone(),
                        cli_agent_id: agent.clone(),
                        tool_call: prost::Message::encode_to_vec(completion.tool_call()),
                        user_message: prost::Message::encode_to_vec(&user),
                        leading_steps: std::mem::take(leading_steps),
                        file_change: completion.file_change.as_ref(),
                    },
                )
                .await?;
            if let (Some(tasks), Some(agent)) = (cli, agent) {
                tasks.recorded(&result.call_id, &agent, round).await;
            }
        }
        if !accept_tool_completion(
            self.run.tool_result(result.clone()).await,
            &self.context.request_id,
            self.run.run_id().as_str(),
            &result.call_id,
        )? {
            return Ok(None);
        }
        if let Some(refresh) = refresh {
            refresh.apply(&mut self.context.exec);
        }
        if let Some((mime, data)) = original {
            if let Err(error) = self
                .store
                .save_generated_image(&self.context.exec.conversation_id, &mime, &data)
                .await
            {
                // The client has already saved the file and the tool result was accepted.
                tracing::warn!(%error, "could not retain generated image for download");
            }
        }
        completions.insert(result.call_id.clone(), completion.clone());
        if self.user_stop.signal.is_cancelled() {
            return Ok(None);
        }
        let Some(dispatched) = self.tools.continue_after(&result.call_id).await? else {
            return Ok(None);
        };
        for message in dispatched.messages {
            self.handle.emit(&message)?;
        }
        Ok(dispatched.completion)
    }

    async fn interrupt_execs(&self) {
        for message in self.tools.interrupt_for_message().await {
            let _ = self.handle.emit(&message);
        }
    }

    fn emit_model_event(
        &self,
        event: crate::provider::ModelEvent,
        model_call_id: &str,
    ) -> Result<()> {
        if let Some(message) =
            events::response_event(&event, model_call_id, &self.context.dynamic_tools)?
        {
            self.handle.emit(&message)?;
        }
        Ok(())
    }
}

enum Input {
    Stop,
    ToolMessage(Box<pb::AgentServerMessage>),
    Event(Option<RunEvent>),
    Completion(ToolCompletion),
    CompletionResult(Option<Result<ToolCompletion>>),
    RuntimeAction(Option<Box<RuntimeAction>>),
    CheckpointFailure(Option<Error>),
}

fn cursor_error(failure: RunFailure) -> Error {
    match failure {
        RunFailure::Protocol(message) => Error::Protocol(message),
        RunFailure::Provider(message) => Error::Provider(message),
        RunFailure::Upstream(error) => Error::Upstream(error),
        RunFailure::ProviderAccount(message) => {
            Error::ProviderAccount(crate::provider::failure::ProviderFailure::account(message))
        }
        RunFailure::ProviderRefusal(message) => Error::ProviderRefusal(message),
        RunFailure::Store(message) => Error::Store(message),
        RunFailure::Client(message) => Error::Protocol(message),
    }
}

fn accept_tool_completion(
    delivery: CommandResult,
    request_id: &str,
    run_id: &str,
    call_id: &str,
) -> Result<bool> {
    match delivery {
        CommandResult::Applied | CommandResult::Duplicate => Ok(true),
        CommandResult::RunClosing | CommandResult::RunEnded => {
            tracing::warn!(
                request_id,
                run_id,
                call_id,
                ?delivery,
                "ignoring ToolCompletion delivered after Run stopped accepting results"
            );
            Ok(false)
        }
        CommandResult::StaleTarget => Err(Error::RunNotFound(request_id.into())),
    }
}

pub(crate) fn finish_success(handle: &TransportHandle) {
    handle.emit_frame(crate::cursor::protocol::connect::encode_end_stream());
    handle.close_output();
}

pub(crate) fn finish_failed(handle: &TransportHandle, error: &Error) -> Result<()> {
    use crate::cursor::protocol::connect::{
        encode_end_stream, encode_error_end_stream, ConnectCode, ConnectErrorDetail,
        ConnectStreamError,
    };
    use crate::cursor::protocol::proto::aiserver::v1 as ai;

    let plain = |code, message| ConnectStreamError {
        code,
        message,
        details: Vec::new(),
    };
    let stream_error = match error {
        Error::Provider(_)
        | Error::Upstream(_)
        | Error::ProviderAccount(_)
        | Error::ProviderRefusal(_)
        | Error::Http(_) => {
            let refused = matches!(error, Error::ProviderRefusal(_));
            let terminal = refused
                || matches!(error, Error::ProviderAccount(_))
                || matches!(error, Error::Provider(message) if crate::provider::failure::rejected_request(message))
                || matches!(error, Error::Upstream(failure) if !failure.is_retryable());
            let detail = ai::ErrorDetails {
                error: ai::error_details::Error::ProviderError as i32,
                details: Some(ai::CustomErrorDetails {
                    title: if refused { "Provider Refusal" } else { "Provider Error" }.into(),
                    detail: error.to_string(),
                    allow_command_links_potentially_unsafe_please_only_use_for_handwritten_trusted_markdown: Some(false),
                    is_retryable: Some(!terminal),
                    show_request_id: Some(true),
                    should_show_immediate_error: Some(terminal),
                }),
                is_expected: Some(true),
            };
            ConnectStreamError {
                code: ConnectCode::Unavailable,
                message: error.to_string(),
                details: vec![ConnectErrorDetail {
                    type_name: "aiserver.v1.ErrorDetails".into(),
                    value: STANDARD_NO_PAD.encode(detail.encode_to_vec()),
                }],
            }
        }
        Error::Protocol(message) => plain(ConnectCode::InvalidArgument, message.clone()),
        Error::Decode(_) | Error::Json(_) => plain(ConnectCode::InvalidArgument, error.to_string()),
        Error::RunNotFound(_) => plain(ConnectCode::NotFound, error.to_string()),
        Error::Cancelled => plain(ConnectCode::Canceled, error.to_string()),
        _ => plain(ConnectCode::Internal, error.to_string()),
    };
    handle
        .emit_frame(encode_error_end_stream(&stream_error).unwrap_or_else(|_| encode_end_stream()));
    handle.close_output();
    Ok(())
}

pub(crate) fn finish_cancelled(handle: &TransportHandle) -> Result<()> {
    use crate::cursor::protocol::connect::{
        encode_end_stream, encode_error_end_stream, ConnectCode, ConnectStreamError,
    };
    let error = ConnectStreamError {
        code: ConnectCode::Canceled,
        message: "run was cancelled".into(),
        details: Vec::new(),
    };
    handle.emit_frame(encode_error_end_stream(&error).unwrap_or_else(|_| encode_end_stream()));
    handle.close_output();
    Ok(())
}

fn checkpoint_context_tokens(checkpoint: &pb::ConversationStateStructure) -> Option<u64> {
    checkpoint
        .token_details
        .as_ref()
        .map(|details| u64::from(details.used_tokens))
}

#[cfg(test)]
mod tests {
    use super::{accept_tool_completion, checkpoint_context_tokens};
    use crate::{cursor::protocol::proto::agent::v1 as pb, run::CommandResult, Error};

    #[test]
    fn compacted_checkpoint_replaces_the_in_memory_context_usage() {
        let compacted = pb::ConversationStateStructure {
            token_details: Some(pb::ConversationTokenDetails {
                used_tokens: 20_000,
                ..Default::default()
            }),
            ..Default::default()
        };

        assert_eq!(checkpoint_context_tokens(&compacted), Some(20_000));
        assert_eq!(
            checkpoint_context_tokens(&pb::ConversationStateStructure::default()),
            None
        );
    }

    #[test]
    fn closing_and_ended_runs_ignore_known_tool_completions() {
        for delivery in [CommandResult::RunClosing, CommandResult::RunEnded] {
            assert!(!accept_tool_completion(delivery, "request", "run", "call").unwrap());
        }
    }

    #[test]
    fn stale_target_remains_an_error() {
        assert!(matches!(
            accept_tool_completion(CommandResult::StaleTarget, "request", "run", "call"),
            Err(Error::RunNotFound(request_id)) if request_id == "request"
        ));
    }
}
