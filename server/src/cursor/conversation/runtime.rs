//! Owns the current Run and coordinates the Conversation lifecycle.
use std::sync::Arc;

use tokio::sync::mpsc;
use tokio_util::{sync::CancellationToken, task::TaskTracker};

use crate::{
    cursor::{
        checkpoint::worker::TurnHandoff,
        compile,
        protocol::{events, proto::agent::v1 as pb},
        services::{blob_sync::BlobSynchronizer, context_sync::RequestContextSynchronizer},
        tools::{
            codec,
            runtime::CursorToolRuntime,
            tool_call_result::{tool_result_channel, ToolResultReceiver, ToolResultSender},
            ClientToolEvent, ToolDispatcher,
        },
        transport::{OrderedInbox, TransportHandle, APPEND_WAIT},
    },
    run::{CommandResult, RunHandle, RunPhase},
};

use super::{
    ConversationDependencies, ConversationRegistry, RunFinish, TransportCommand, TransportFinish,
};

mod cli_child;
mod generation;
#[cfg(test)]
mod queued_tests;
use generation::spawn_run_request;

pub struct ConversationRuntime;

#[derive(Default)]
pub(crate) struct UserStop {
    pub signal: CancellationToken,
    pub resolutions: parking_lot::Mutex<Option<pb::InterruptedPendingToolCallResolutions>>,
}

const CONTINUATION_IDLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

#[derive(Clone, Copy, PartialEq, Eq)]
enum GenerationStart {
    Request,
    FollowUp,
    Continuation,
}

#[derive(Clone)]
struct RunGeneration {
    cli_child: Option<Arc<cli_child::CliChild>>,
    cli_answer: Arc<str>,
    start: GenerationStart,
    id: u64,
    request: pb::AgentRunRequest,
    superseded: CancellationToken,
    user_stop: Arc<UserStop>,
    finished: CancellationToken,
    committed: TurnHandoff,
    run: Arc<parking_lot::Mutex<Option<RunHandle>>>,
    results: ToolResultSender,
    runtime_actions: mpsc::UnboundedSender<compile::RuntimeAction>,
    forwarding_input: TaskTracker,
    // The transport owns undelivered actions until ConversationOutput takes them.
    preparing: Arc<parking_lot::Mutex<Option<mpsc::UnboundedReceiver<compile::RuntimeAction>>>>,
    tool_runtime: CursorToolRuntime,
    tools: ToolDispatcher,
    tasks: super::task::Tasks,
    inputs: super::inputs::Inputs,
    prepared:
        Arc<parking_lot::Mutex<Option<(crate::model::PreparedRun, compile::CursorRunContext)>>>,
}

impl RunGeneration {
    fn reject_preparation_inputs(&self, handle: &TransportHandle) {
        let Some(mut actions) = self.preparing.lock().take() else {
            return;
        };
        actions.close();
        let initial = match self.request.action.as_ref().and_then(|a| a.action.as_ref()) {
            Some(pb::conversation_action::Action::UserMessageAction(user)) => {
                user.user_message.as_slice()
            }
            _ => &[],
        };
        // Duplicates in this queue share a rejection. The same input may
        // legitimately be submitted to the replacement on this transport.
        let mut rejected = std::collections::HashSet::new();
        while let Ok(action) = actions.try_recv() {
            self.inputs.reject_once(handle, action, initial, |id| {
                !self.inputs.contains(&id) && rejected.insert(id)
            });
        }
    }

    fn reject_stopped_input(&self, handle: &TransportHandle, action: pb::ConversationAction) {
        use pb::conversation_action::Action;
        let input = match action.action {
            Some(Action::UserMessageAction(user)) => {
                compile::RuntimeAction::UserMessage(user, None)
            }
            Some(Action::InjectContextAction(injection)) => {
                compile::RuntimeAction::Inject(injection, None)
            }
            _ => return,
        };
        let prepared = self.prepared.lock();
        let initial = prepared
            .as_ref()
            .map(|(_, context)| context.turn_users.as_slice())
            .unwrap_or_default();
        self.inputs.reject_unaccepted(handle, input, initial);
    }

    // Only a fresh message without a live receiver needs to start another turn.
    fn handles_user_message(
        &self,
        handle: &TransportHandle,
        blobs: &BlobSynchronizer,
        action: pb::UserMessageAction,
        parts: Option<pb::RequestContextPartReferences>,
    ) -> bool {
        if let Some(user) = action.user_message.as_ref().filter(|user| {
            !user.message_id.is_empty() && self.inputs.contains_user(&user.message_id)
        }) {
            let _ = handle.replay_user(user);
            return true;
        }
        let action = if self.accepts_user_message() {
            // The output owner can close admission between the phase check and
            // the send. A failed send must take the same replay path as idle.
            match self
                .runtime_actions
                .send(compile::RuntimeAction::UserMessage(action, parts))
            {
                Ok(()) => return true,
                Err(mpsc::error::SendError(compile::RuntimeAction::UserMessage(action, _))) => {
                    action
                }
                Err(_) => unreachable!("only sent UserMessage"),
            }
        } else {
            action
        };
        if self.request.subagent_type_name.is_some() {
            let mode = self
                .prepared
                .lock()
                .as_ref()
                .map_or(0, |(_, context)| context.mode);
            if super::inputs::idless_child_input(&action, blobs.replay_ids(), mode)
                .is_some_and(|input| self.inputs.has_child_input(self.tasks.owner, &input))
            {
                return true;
            }
        }
        // After TurnEnded the manager still needs to clear a replay from its
        // unprocessed list. The receipt alone must not start another turn.
        let Some(user) = action
            .user_message
            .filter(|user| self.inputs.saved_user(&user.message_id))
        else {
            return false;
        };
        if self
            .inputs
            .mark_seen(format!("user-message:{}", user.message_id))
        {
            let _ = handle.replay_saved_user(&user);
        }
        true
    }

    fn accepts_user_message(&self) -> bool {
        if let Some(run) = self.run.lock().as_ref() {
            // The model can finish while an earlier action is waiting for a
            // client reply. A new Run would cancel that action before handoff.
            return run.phase() == RunPhase::Running || !self.forwarding_input.is_empty();
        }
        // Explicit resumes must restore their checkpoint and context before a
        // queued input is checked for replay. Like ordinary turns they already
        // own an action channel, even while waiting for their predecessor.
        // Background and internal continuations can acknowledge without running.
        !self.superseded.is_cancelled()
            && self.prepared.lock().is_none()
            && matches!(
                self.request.action.as_ref().and_then(|action| action.action.as_ref()),
                Some(action @ (pb::conversation_action::Action::UserMessageAction(_)
                    | pb::conversation_action::Action::ResumeAction(_)))
                    if !compile::is_compaction(action)
            )
    }
}

struct TransportActorGuard(TransportHandle);

impl Drop for TransportActorGuard {
    fn drop(&mut self) {
        self.0.close_transport();
    }
}

impl ConversationRuntime {
    pub(crate) fn spawn(
        registry: ConversationRegistry,
        handle: TransportHandle,
        mut receiver: mpsc::Receiver<TransportCommand>,
    ) {
        // Reserve before spawning so an already admitted transport cannot
        // slip between the idle check and deletion of its checkpoint.
        let history = registry.history();
        let reservation = history.clone().try_read_owned();
        tokio::spawn(async move {
            let _actor_guard = TransportActorGuard(handle.clone());
            let _history = match reservation {
                Ok(guard) => guard,
                Err(_) => history.read_owned().await,
            };
            let dependencies = registry.dependencies().clone();
            let blob_sync = BlobSynchronizer::new(
                handle.request_id().into(),
                dependencies.store.clone(),
                handle.clone(),
            );
            let mut inbox = OrderedInbox::starting_at(0);
            let tool_runtime_factory = CursorToolRuntime::with_message_ids(handle.message_ids());
            let context_sync =
                RequestContextSynchronizer::new(handle.clone(), dependencies.store.clone());
            let mut current = None::<RunGeneration>;
            let mut next_generation = 1_u64;
            let mut pending_finish = None::<(Option<u64>, TransportFinish)>;
            let mut prewarm_deadline = None;
            let mut draining = false;
            let mut waiting_for_action = false;
            let mut continuation_needed = false;
            loop {
                if waiting_for_action && continuation_needed {
                    if let Some(previous) = current
                        .as_ref()
                        .filter(|generation| !generation.tasks.is_cancelled())
                    {
                        let mut request = previous.request.clone();
                        request.pre_fetched_blobs.clear();
                        waiting_for_action = false;
                        continuation_needed = false;
                        start_generation(
                            &registry,
                            &handle,
                            &dependencies,
                            &blob_sync,
                            &context_sync,
                            &tool_runtime_factory,
                            &mut current,
                            &mut next_generation,
                            request,
                            GenerationStart::Continuation,
                        )
                        .await;
                    }
                }
                let command = if draining {
                    if !handle.admissions_drained() {
                        tokio::select! {
                            command = receiver.recv() => match command {
                                Some(command) => command,
                                None => {
                                    finish_pending(&handle, &current, pending_finish.take());
                                    break;
                                }
                            },
                            _ = handle.wait_admissions_drained() => continue,
                        }
                    } else {
                        handle.mark_draining();
                        match receiver.try_recv() {
                            Ok(command) => command,
                            Err(mpsc::error::TryRecvError::Empty)
                            | Err(mpsc::error::TryRecvError::Disconnected) => {
                                finish_pending(&handle, &current, pending_finish.take());
                                break;
                            }
                        }
                    }
                } else if let Some((sequence, deadline)) = inbox.gap() {
                    // Buffered appends are already admitted. Wait for ordering
                    // even after TurnEnded, without extending a gap on heartbeat.
                    tokio::select! {
                        biased;
                        _ = tokio::time::sleep_until(deadline) => {
                            disconnect(&handle, current.as_ref()).await;
                            let error = crate::Error::Protocol(format!(
                                "timed out waiting for BidiAppend sequence {sequence}"
                            ));
                            let _ = super::finish_failed(&handle, &error);
                            break;
                        }
                        command = receiver.recv() => command.unwrap_or(TransportCommand::Disconnect),
                    }
                } else if let Some(deadline) = prewarm_deadline {
                    // A prewarm reserves a route, never a model turn. Drain any Run
                    // already admitted at expiry, without renewing on heartbeats.
                    tokio::select! {
                        biased;
                        _ = tokio::time::sleep_until(deadline) => {
                            handle.begin_close();
                            pending_finish = Some((None, TransportFinish::Success));
                            draining = true;
                            continue;
                        }
                        command = receiver.recv() => command.unwrap_or(TransportCommand::Disconnect),
                    }
                } else if waiting_for_action {
                    tokio::select! {
                        command = receiver.recv() => match command {
                            Some(command) => command,
                            None => {
                                handle.mark_disconnected();
                                super::finish_success(&handle);
                                break;
                            }
                        },
                        _ = tokio::time::sleep(CONTINUATION_IDLE_TIMEOUT), if current.as_ref().is_none_or(|generation| !generation.tasks.has_pending()) => {
                            let Some(generation) = current.as_ref() else {
                                super::finish_success(&handle);
                                break;
                            };
                            handle.begin_close();
                            pending_finish = Some((Some(generation.id), TransportFinish::Success));
                            draining = true;
                            waiting_for_action = false;
                            continue;
                        }
                    }
                } else {
                    match receiver.recv().await {
                        Some(command) => command,
                        None => {
                            handle.mark_disconnected();
                            if let Some(generation) = current.as_ref() {
                                generation.superseded.cancel();
                                if let Some(run) = generation.run.lock().clone() {
                                    run.cancel();
                                }
                            }
                            super::finish_cancelled(&handle).ok();
                            break;
                        }
                    }
                };
                match command {
                    TransportCommand::DisconnectIfUnsubscribed
                        if !handle.disconnect_if_unsubscribed() =>
                    {
                        continue
                    }
                    TransportCommand::Disconnect | TransportCommand::DisconnectIfUnsubscribed => {
                        // A generation without a RunHandle may still be preparing.
                        // Read its state before disconnect itself can end the Run.
                        let turn_completed = waiting_for_action
                            || current.as_ref().is_some_and(|generation| {
                                generation.run.lock().as_ref().map_or_else(
                                    || generation.finished.is_cancelled(),
                                    |run| run.phase() != RunPhase::Running,
                                )
                            });
                        disconnect(&handle, current.as_ref()).await;
                        // Cleanup may race the drain of an already selected
                        // outcome. Preserve that result for the same generation.
                        if finish_pending(&handle, &current, pending_finish.take()) {
                            break;
                        }
                        if turn_completed {
                            super::finish_success(&handle);
                        } else {
                            super::finish_cancelled(&handle).ok();
                        }
                        break;
                    }
                    TransportCommand::TaskCompleted { owner, message } => {
                        let Some(generation) = current.as_ref().filter(|generation| {
                            generation.tasks.owner == owner && !generation.tasks.is_cancelled()
                        }) else {
                            continue;
                        };
                        let Some(batch) = generation.tasks.pending(message) else {
                            continue;
                        };
                        let event_id = batch.input.event_id.clone();
                        // Like a client background notification, a detached result
                        // needs a retry copy until its owning Run actually commits it.
                        let conversation = crate::model::ConversationId::new(
                            generation
                                .request
                                .conversation_id
                                .as_deref()
                                .unwrap_or(handle.request_id()),
                        );
                        let receipt = registry.queue_delivery(&conversation, batch, None).await;
                        let handle = handle.clone();
                        tokio::spawn(async move {
                            let result = receipt.await;
                            let _ = handle
                                .command(TransportCommand::TaskDelivered {
                                    owner,
                                    event_id,
                                    result,
                                })
                                .await;
                        });
                    }
                    TransportCommand::TaskDelivered {
                        owner,
                        event_id,
                        result,
                    } => {
                        let Some(generation) = current.as_ref().filter(|generation| {
                            generation.tasks.owner == owner && !generation.tasks.is_cancelled()
                        }) else {
                            continue;
                        };
                        continuation_needed |= generation.tasks.delivered(&event_id, result);
                    }
                    TransportCommand::InputDelivered { owner, result } => {
                        if current.as_ref().is_some_and(|generation| {
                            generation.tasks.owner == owner && !generation.tasks.is_cancelled()
                        }) {
                            continuation_needed |= matches!(
                                result,
                                CommandResult::RunClosing | CommandResult::RunEnded
                            );
                        }
                    }
                    TransportCommand::RunFinished { generation, finish } => {
                        if current
                            .as_ref()
                            .is_none_or(|current| current.id != generation)
                        {
                            continue;
                        }
                        match finish {
                            RunFinish::TurnCompleted(checkpoint, answer) => {
                                if let Some(current) = current.as_mut() {
                                    // The normal path already has the refreshed presentation.
                                    current.committed.take();
                                    current.request.conversation_state = Some(*checkpoint);
                                    if current.cli_child.is_some() {
                                        current.cli_answer = answer.into();
                                    }
                                }
                                pending_finish = None;
                                draining = false;
                                waiting_for_action = true;
                            }
                            RunFinish::Transport(finish) => {
                                if let Some(current) = current.as_ref() {
                                    current.tasks.cancel();
                                    for message in current.tool_runtime.drain_running().await {
                                        let _ = handle.emit(&message);
                                    }
                                }
                                waiting_for_action = false;
                                handle.begin_close();
                                pending_finish = Some((Some(generation), finish));
                                draining = true;
                            }
                        }
                    }
                    TransportCommand::ParentReady => {
                        if let Some(generation) = &current {
                            generation.bind_cli_parent(&registry, &handle).await;
                        }
                    }
                    TransportCommand::Append { seqno, message } => {
                        if let Some(generation) = &current {
                            generation.bind_cli_parent(&registry, &handle).await;
                        }
                        let ready = inbox.push(seqno, *message);
                        // An append admitted before idle close may land here
                        // before the earlier packet. Keep admission open for it.
                        if inbox.gap().is_some()
                            && matches!(pending_finish, Some((_, TransportFinish::Success)))
                        {
                            handle.reopen();
                            pending_finish = None;
                            draining = false;
                            waiting_for_action = true;
                        }
                        for (_seqno, message) in ready {
                            {
                                // Keep checkpoint receipts flowing while the output owner settles
                                // earlier replies. Later tool replies cannot cross a manual stop.
                                if let Some(stopped) = current
                                    .as_ref()
                                    .filter(|g| g.user_stop.signal.is_cancelled())
                                {
                                    use pb::agent_client_message::Message;
                                    match message.message {
                                        Some(
                                            Message::KvClientMessage(_) | Message::RunRequest(_),
                                        ) => {}
                                        Some(Message::ConversationAction(action)) => {
                                            stopped.reject_stopped_input(&handle, action);
                                            continue;
                                        }
                                        _ => continue,
                                    }
                                }
                                match message.message {
                                    Some(pb::agent_client_message::Message::PrewarmRequest(_))
                                        if current.is_none() =>
                                    {
                                        prewarm_deadline.get_or_insert_with(|| {
                                            tokio::time::Instant::now() + APPEND_WAIT
                                        });
                                    }
                                    Some(pb::agent_client_message::Message::RunRequest(
                                        request,
                                    )) => {
                                        prewarm_deadline = None;
                                        waiting_for_action = false;
                                        continuation_needed = false;
                                        if draining {
                                            handle.reopen();
                                            draining = false;
                                            pending_finish = None;
                                        }
                                        if let Some(conversation_id) =
                                            request.conversation_id.as_deref()
                                        {
                                            if let Err(error) =
                                                handle.set_conversation_id(conversation_id)
                                            {
                                                tracing::error!(
                                                    request_id = handle.request_id(),
                                                    %error,
                                                    "invalid Cursor conversation id"
                                                );
                                                let _ = super::finish_failed(&handle, &error);
                                                return;
                                            }
                                        }
                                        if let Some(state) = &request.conversation_state {
                                            blob_sync.remember_supplied(state);
                                        }
                                        start_generation(
                                            &registry,
                                            &handle,
                                            &dependencies,
                                            &blob_sync,
                                            &context_sync,
                                            &tool_runtime_factory,
                                            &mut current,
                                            &mut next_generation,
                                            request,
                                            GenerationStart::Request,
                                        )
                                        .await;
                                    }
                                    Some(pb::agent_client_message::Message::ExecClientMessage(
                                        message,
                                    )) => {
                                        if context_sync.handle_client(&message).await {
                                            continue;
                                        }
                                        let Some(generation) = current.as_ref() else {
                                            continue;
                                        };
                                        match codec::client_event(
                                            &message,
                                            &generation.tool_runtime,
                                        )
                                        .await
                                        {
                                            Ok(codec::ClientExecEvent::Messages(messages)) => {
                                                for message in messages {
                                                    let _ = handle.emit(&message);
                                                }
                                            }
                                            Ok(codec::ClientExecEvent::Delta(message)) => {
                                                let _ = handle.emit(&message);
                                            }
                                            Ok(codec::ClientExecEvent::Message(message)) => {
                                                let _ = handle.emit(&message);
                                            }
                                            Ok(codec::ClientExecEvent::Completed(mut result)) => {
                                                result.exec_id = Some(message.id);
                                                generation.tasks.receive(
                                                    *result,
                                                    &generation.results,
                                                    &handle,
                                                );
                                            }
                                            Ok(codec::ClientExecEvent::Pending) => {}
                                            Err(error) => generation.results.send_error(error),
                                        }
                                    }
                                    Some(
                                        pb::agent_client_message::Message::ExecClientControlMessage(
                                            message,
                                        ),
                                    ) => {
                                        use pb::exec_client_control_message::Message;
                                        let (id, failure) = match message.message {
                                            Some(Message::StreamClose(close)) => {
                                                if context_sync.handle_stream_close(close.id).await
                                                {
                                                    continue;
                                                }
                                                (close.id, None)
                                            }
                                            Some(Message::Throw(throw)) => {
                                                if context_sync
                                                    .handle_throw(
                                                        throw.id,
                                                        format!(
                                                            "Cursor request context failed: {}",
                                                            throw.error
                                                        ),
                                                    )
                                                    .await
                                                {
                                                    continue;
                                                }
                                                (throw.id, Some(throw.error))
                                            }
                                            Some(Message::Heartbeat(_)) | None => continue,
                                        };
                                        let Some(generation) = current.as_ref() else {
                                            continue;
                                        };
                                        match codec::exec_ended(
                                            id,
                                            failure.as_deref(),
                                            &generation.tool_runtime,
                                        )
                                        .await
                                        {
                                            Ok(codec::ClientExecEvent::Completed(
                                                mut completion,
                                            )) => {
                                                completion.exec_id = Some(id);
                                                generation.tasks.receive(
                                                    *completion,
                                                    &generation.results,
                                                    &handle,
                                                );
                                            }
                                            Ok(codec::ClientExecEvent::Messages(messages)) => {
                                                for message in messages {
                                                    let _ = handle.emit(&message);
                                                }
                                            }
                                            Ok(_) => {}
                                            Err(error) => generation.results.send_error(error),
                                        }
                                    }
                                    Some(
                                        pb::agent_client_message::Message::InteractionResponse(
                                            message,
                                        ),
                                    ) => {
                                        let Some(generation) = current.as_ref() else {
                                            continue;
                                        };
                                        match generation.tools.interaction_response(&message).await
                                        {
                                            Ok(ClientToolEvent::Completed(completion)) => {
                                                generation.results.send(*completion)
                                            }
                                            Ok(ClientToolEvent::Pending) => {}
                                            Err(error) => generation.results.send_error(error),
                                        }
                                    }
                                    Some(pb::agent_client_message::Message::KvClientMessage(
                                        message,
                                    )) => {
                                        let _ = blob_sync.handle_client(message).await;
                                    }
                                    // TODO: ConversationAction has two different delivery paths that
                                    // must not be conflated:
                                    //
                                    // 1. AgentRunRequest.action starts/resumes a Run. compile::prepare
                                    //    currently consumes UserMessageAction,
                                    //    BackgroundTaskCompletionAction, SummarizeAction and
                                    //    ExecutePlanAction. ResumeAction is consumed explicitly by
                                    //    compile::prepare, including ResumeAction.request_context and
                                    //    a hidden continuation prompt when no pending tool result exists.
                                    // 2. AgentClientMessage::ConversationAction arrives while a Bidi Run
                                    //    is already active and needs a runtime dispatcher here. Supporting
                                    //    an Action in compile::prepare does not mean this path supports it.
                                    //
                                    // Cursor 3.16 sends a queued follow-up as InjectContextAction.
                                    // It targets expected_run_id and asks the active Run to yield to the
                                    // queued message. The session owns this path because interruption must
                                    // abort active execs and publish a recoverable checkpoint before the
                                    // old Run ends. It must not be reduced to handle.cancel() here.
                                    //
                                    // The remaining unimplemented Action variants are
                                    // ShellCommandAction, StartPlanAction,
                                    // AsyncAskQuestionCompletionAction,
                                    // SubscriptionNotificationAction and GoalContinuationAction.
                                    // Variants whose wire behavior is not captured yet need evidence
                                    // before assigning semantics. Every unsupported runtime Action must
                                    // return an explicit Protocol Error rather than falling through silently.
                                    Some(
                                        pb::agent_client_message::Message::ConversationAction(
                                            conversation_action,
                                        ),
                                    ) => match conversation_action.action.clone() {
                                        Some(
                                            pb::conversation_action::Action::UserMessageAction(
                                                action,
                                            ),
                                        ) => {
                                            let Some(previous) = current.as_ref() else {
                                                continue;
                                            };
                                            if previous.tasks.is_cancelled()
                                                || previous.handles_user_message(
                                                    &handle,
                                                    &blob_sync,
                                                    action,
                                                    conversation_action
                                                        .request_context_parts
                                                        .clone(),
                                                )
                                            {
                                                continue;
                                            }
                                            if draining {
                                                // This append was admitted before idle close.
                                                // Only a successful idle finish can be withdrawn.
                                                if !matches!(
                                                    pending_finish,
                                                    Some((_, TransportFinish::Success))
                                                ) {
                                                    continue;
                                                }
                                                handle.reopen();
                                                draining = false;
                                                pending_finish = None;
                                            }
                                            let mut request = previous.request.clone();
                                            request.action = Some(conversation_action);
                                            request.pre_fetched_blobs.clear();
                                            waiting_for_action = false;
                                            continuation_needed = false;
                                            start_generation(
                                                &registry,
                                                &handle,
                                                &dependencies,
                                                &blob_sync,
                                                &context_sync,
                                                &tool_runtime_factory,
                                                &mut current,
                                                &mut next_generation,
                                                request,
                                                GenerationStart::FollowUp,
                                            )
                                            .await;
                                        }
                                        Some(
                                            pb::conversation_action::Action::BackgroundShellAction(_)
                                            | pb::conversation_action::Action::BackgroundSubagentAction(_),
                                        ) => {
                                            // The local executor already accepted the handoff. The ID
                                            // alone is not a result. Wait for the exec or interruption.
                                            continue;
                                        }
                                        Some(pb::conversation_action::Action::CancelAction(action)) => {
                                            continuation_needed = false;
                                            if let Some(generation) = current.as_ref() {
                                                if let Some(run) = generation.run.lock().clone() {
                                                    if run.phase() == RunPhase::Running
                                                        && generation.prepared.lock().is_some()
                                                    {
                                                        // Only the output owner can submit already decoded
                                                        // completions before cancelling the core tool round.
                                                        *generation.user_stop.resolutions.lock() =
                                                            action.interrupted_pending_tool_call_resolutions;
                                                        generation.user_stop.signal.cancel();
                                                        continue;
                                                    }
                                                    run.stop_by_user();
                                                } else if !waiting_for_action {
                                                    // Cancellation also owns the preparation window
                                                    // before a continuation publishes its RunHandle.
                                                    generation.superseded.cancel();
                                                    handle.begin_close();
                                                    pending_finish = Some((
                                                        Some(generation.id),
                                                        TransportFinish::Cancelled,
                                                    ));
                                                    draining = true;
                                                }
                                                generation.tasks.cancel();
                                                for message in
                                                    generation.tool_runtime.drain_running().await
                                                {
                                                    let _ = handle.emit(&message);
                                                }
                                            }
                                        }
                                        Some(
                                            pb::conversation_action::Action::InjectContextAction(
                                                action,
                                            ),
                                        ) => {
                                            let Some(generation) = current.as_ref() else {
                                                let _ =
                                                    handle
                                                        .emit(&events::context_injection_rejected(
                                                        action.injection_id,
                                                        "No active Run can accept this injection"
                                                            .into(),
                                                    ));
                                                continue;
                                            };
                                            let injection_id = action.injection_id.clone();
                                            if generation.inputs.contains(&injection_id) {
                                                continue;
                                            }
                                            if generation
                                                .runtime_actions
                                                .send(compile::RuntimeAction::Inject(
                                                    action,
                                                    conversation_action.request_context_parts,
                                                ))
                                                .is_err()
                                            {
                                                generation.inputs.mark_seen(injection_id.clone());
                                                let _ = handle
                                                    .emit(&events::context_injection_rejected(
                                                    injection_id,
                                                    "The target Run stopped accepting injections"
                                                        .into(),
                                                ));
                                            }
                                        }
                                        Some(
                                            pb::conversation_action::Action::CancelSubagentAction(
                                                action,
                                            ),
                                        ) => {
                                            if let Some(generation) = current.as_ref() {
                                                if let Some(id) = generation
                                                    .tool_runtime
                                                    .running_task_exec_id(&action.subagent_id)
                                                    .await
                                                {
                                                    let _ = handle.emit(&codec::abort(id));
                                                }
                                            }
                                        }
                                        Some(action) => {
                                            let action_name = runtime_action_name(&action);
                                            let error = crate::Error::Protocol(format!(
                                                "unsupported runtime ConversationAction: {action_name}"
                                            ));
                                            if let Some(generation) = current.as_ref() {
                                                generation.results.send_error(error);
                                            } else {
                                                tracing::warn!(
                                                    request_id = handle.request_id(),
                                                    action = action_name,
                                                    "received unsupported runtime ConversationAction without an active Run"
                                                );
                                            }
                                        }
                                        None => {
                                            if let Some(generation) = current.as_ref() {
                                                generation.results.send_error(
                                                    crate::Error::Protocol(
                                                        "runtime ConversationAction has no action"
                                                            .into(),
                                                    ),
                                                );
                                            }
                                        }
                                    },
                                    _ => {}
                                }
                            }
                        }
                    }
                }
            }
            // The stream is already closed. Keep the transport alive until the
            // interrupted Run has persisted its final tool settlements. Closing
            // the inbox also wakes a sender racing disconnect on a full channel.
            receiver.close();
            if let Some(child) = current.as_ref().and_then(RunGeneration::child) {
                child.closed(registry.cli()).await;
            }
            if let Some(generation) = current.filter(|g| g.superseded.is_cancelled()) {
                generation.finished.cancelled().await;
            }
            // Retain terminal output for a late RunSSE, within the existing
            // upload deadline. No more commands or model calls are accepted.
            handle.wait_for_first_stream().await;
        });
    }
}

#[allow(clippy::too_many_arguments)]
async fn start_generation(
    registry: &ConversationRegistry,
    handle: &TransportHandle,
    dependencies: &ConversationDependencies,
    blob_sync: &BlobSynchronizer,
    context_sync: &RequestContextSynchronizer,
    tool_runtime_factory: &CursorToolRuntime,
    current: &mut Option<RunGeneration>,
    next_generation: &mut u64,
    request: pb::AgentRunRequest,
    start: GenerationStart,
) {
    // Register before waiting for the old tool runtime or the CLI parent.
    let reserved = generation::reserve(registry, handle, &request, start);
    // A continuation on this child connection is part of the same Task.
    let child = current
        .as_ref()
        .filter(|previous| {
            request.subagent_type_name.is_some()
                && previous.request.conversation_id == request.conversation_id
        })
        .and_then(|previous| previous.cli_child.clone());
    let mut retained = None;
    // Queued messages belong to this transport's conversation, including when
    // an explicit replacement consumes the previous Run's pending batches.
    let inputs = current
        .as_ref()
        .map(|previous| previous.inputs.clone())
        .unwrap_or_default();
    let previous_finished = if let Some(previous) = current.take() {
        if start == GenerationStart::Continuation {
            retained = Some((
                previous.tool_runtime.clone(),
                previous.tasks.clone(),
                previous.prepared.clone(),
            ));
        } else {
            previous.tasks.cancel();
            previous.superseded.cancel();
            previous.reject_preparation_inputs(handle);
            if let Some(run) = previous.run.lock().clone() {
                run.cancel();
            }
            for message in previous.tool_runtime.interrupt_for_run_replacement().await {
                let _ = handle.emit(&message);
            }
        }
        Some((previous.finished, previous.committed))
    } else {
        None
    };
    let (results, result_receiver) = tool_result_channel();
    let (runtime_actions, runtime_action_receiver) =
        mpsc::unbounded_channel::<compile::RuntimeAction>();
    let (mut tool_runtime, tasks, prepared) = retained.unwrap_or_else(|| {
        (
            {
                let mut runtime = tool_runtime_factory.next_run();
                if handle.is_cli() && request.subagent_type_name.is_none() {
                    runtime.cli_tasks = Some(registry.cli().open(handle.request_id()));
                }
                runtime
            },
            super::task::Tasks::new(*next_generation),
            Arc::default(),
        )
    });
    let cli_child = if child.is_some() {
        child
    } else if handle.is_cli()
        && request.subagent_type_name.is_some()
        && start == GenerationStart::Request
    {
        request
            .conversation_id
            .clone()
            .map(cli_child::CliChild::new)
    } else {
        None
    };
    if let Some(link) = &cli_child {
        link.bind(registry, handle).await;
    }
    tool_runtime.cli_reporter = cli_child
        .as_ref()
        .and_then(|link| link.bound())
        .and_then(|child| child.reporter(registry.cli(), &runtime_actions));
    let tools = ToolDispatcher::with_results(
        tool_runtime.clone(),
        results.clone(),
        dependencies.store.clone(),
        dependencies.web_cache.clone(),
    )
    .with_auto_review(dependencies.provider.clone())
    .with_image_generation(handle.official_images(), blob_sync.clone());
    let generation = RunGeneration {
        cli_child,
        cli_answer: Arc::default(),
        start,
        id: *next_generation,
        request: request.clone(),
        superseded: CancellationToken::new(),
        user_stop: Arc::default(),
        finished: CancellationToken::new(),
        committed: TurnHandoff::default(),
        run: Arc::new(parking_lot::Mutex::new(None)),
        results,
        runtime_actions,
        forwarding_input: TaskTracker::new(),
        preparing: Arc::new(parking_lot::Mutex::new(Some(runtime_action_receiver))),
        tool_runtime,
        tools,
        tasks,
        prepared,
        inputs,
    };
    *next_generation = next_generation.saturating_add(1);
    *current = Some(generation.clone());
    spawn_run_request(
        registry.clone(),
        handle.clone(),
        request,
        reserved,
        dependencies.clone(),
        blob_sync.clone(),
        context_sync.clone(),
        generation,
        previous_finished,
        result_receiver,
    );
}

async fn disconnect(handle: &TransportHandle, current: Option<&RunGeneration>) {
    handle.begin_close();
    handle.mark_disconnected();
    if let Some(generation) = current {
        generation.tasks.cancel();
        generation.superseded.cancel();
        if let Some(run) = generation.run.lock().clone() {
            run.cancel();
        }
        for message in generation.tool_runtime.drain_running().await {
            let _ = handle.emit(&message);
        }
    }
}

fn finish_pending(
    handle: &TransportHandle,
    current: &Option<RunGeneration>,
    pending: Option<(Option<u64>, TransportFinish)>,
) -> bool {
    let Some((generation, finish)) = pending else {
        return false;
    };
    if current.as_ref().map(|current| current.id) == generation {
        if let Some(current) = current {
            current.reject_preparation_inputs(handle);
        }
        // TurnEnded still permits more appends. The CLI will reject a Task
        // resume until its previous child stream has actually ended.
        let outcome = match finish {
            TransportFinish::Acknowledged => None,
            TransportFinish::Success => Some(true),
            TransportFinish::Failed(_) | TransportFinish::Cancelled => Some(false),
        };
        finish_transport(handle, finish);
        if let (Some(generation), Some(success)) = (current, outcome) {
            if let Some(child) = generation.child() {
                child.settle(success.then(|| generation.cli_answer.clone()));
            }
        }
        true
    } else {
        false
    }
}

fn finish_transport(handle: &TransportHandle, finish: TransportFinish) {
    match finish {
        TransportFinish::Success => super::finish_success(handle),
        TransportFinish::Acknowledged => {
            // Cursor retries even an error-free EOF unless this event precedes it.
            // Do not publish a checkpoint: this transport owns no model turn and
            // its incoming checkpoint may be older than the active conversation.
            match handle.emit(&events::turn_ended(None)) {
                Ok(()) => super::finish_success(handle),
                Err(error) => {
                    super::finish_failed(handle, &error).ok();
                }
            }
        }
        TransportFinish::Failed(error) => {
            let _ = super::finish_failed(handle, &error);
        }
        TransportFinish::Cancelled => {
            let _ = super::finish_cancelled(handle);
        }
    }
}

fn runtime_action_name(action: &pb::conversation_action::Action) -> &'static str {
    use pb::conversation_action::Action;

    match action {
        Action::UserMessageAction(_) => "UserMessageAction",
        Action::ResumeAction(_) => "ResumeAction",
        Action::CancelAction(_) => "CancelAction",
        Action::SummarizeAction(_) => "SummarizeAction",
        Action::ShellCommandAction(_) => "ShellCommandAction",
        Action::StartPlanAction(_) => "StartPlanAction",
        Action::ExecutePlanAction(_) => "ExecutePlanAction",
        Action::AsyncAskQuestionCompletionAction(_) => "AsyncAskQuestionCompletionAction",
        Action::CancelSubagentAction(_) => "CancelSubagentAction",
        Action::BackgroundTaskCompletionAction(_) => "BackgroundTaskCompletionAction",
        Action::BackgroundShellAction(_) => "BackgroundShellAction",
        Action::BackgroundSubagentAction(_) => "BackgroundSubagentAction",
        Action::SubscriptionNotificationAction(_) => "SubscriptionNotificationAction",
        Action::GoalContinuationAction(_) => "GoalContinuationAction",
        Action::InjectContextAction(_) => "InjectContextAction",
    }
}
