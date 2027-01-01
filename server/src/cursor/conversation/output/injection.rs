//! Compiles live context/user batches and queues them before awaiting delivery.
use super::super::{PendingBatch, QueuedContext};
use super::{
    events, pb, CompiledMessages, ConversationId, ConversationOutput, InjectionState,
    MessageDelivery, StepBuffer,
};
use crate::{
    cursor::compile::{
        cache_duplicate_attachments, compile_injection, compile_user_message_action,
        hydrate_runtime, inherited_mode, prompt_mode,
    },
    model::CanonicalMessage,
    Error, Result,
};

#[derive(Default)]
struct InjectionContext {
    history: Vec<CanonicalMessage>,
    queued: Option<QueuedContext>,
}

impl ConversationOutput {
    fn is_initial_user(&self, id: &str) -> bool {
        !id.is_empty()
            && self
                .context
                .turn_users
                .iter()
                .any(|user| user.message_id == id)
    }

    pub(super) async fn forward_user_message(
        &mut self,
        mut action: pb::UserMessageAction,
        parts: Option<pb::RequestContextPartReferences>,
        state: InjectionState<'_>,
    ) -> Result<()> {
        // A redelivered child action still contains the notes that its first
        // delivery just committed. Compare it before removing those notes.
        let ids = self.blob_sync.replay_ids();
        let known_aliases = ids.alias_count();
        let mut child_input =
            super::super::inputs::idless_child_input(&action, ids, self.queued_mode);
        if child_input
            .as_ref()
            .is_some_and(|input| self.inputs.has_child_input(self.tasks.owner, input))
        {
            return Ok(());
        }
        let submitted_notes = action.prepend_user_messages.len();
        let copies = action.retain_unconfirmed(|id| {
            self.is_initial_user(id)
                || self.inputs.contains_user(id)
                || self.inputs.saved_bubble(id)
        });
        cache_duplicate_attachments(&action, copies, &self.blob_sync).await?;
        let user_message = action.user_message.as_mut().ok_or_else(|| {
            Error::Protocol("Cursor user message action has no UserMessage".into())
        })?;
        // Resolve idless child input before checking delivery. Explicit IDs
        // still allow a replay to skip all Blob reads.
        let idless = user_message.message_id.is_empty();
        if idless {
            // A fetched note may be blank after trimming even without a BOM.
            let referenced_note = action
                .prepend_user_messages
                .iter()
                .any(|note| note.pending_text_blob().is_some());
            self.context
                .identify_live_subagent_user(
                    user_message,
                    &mut action.prepend_user_messages,
                    action.trailing_conversation_history.as_ref(),
                    &self.blob_sync,
                )
                .await?;
            // Remember the delivered notes and newly decoded references.
            if child_input.is_none()
                || referenced_note
                || ids.alias_count() != known_aliases
                || action.prepend_user_messages.len() != submitted_notes
            {
                child_input = super::super::inputs::child_message(
                    user_message,
                    &action.prepend_user_messages,
                    action.trailing_conversation_history.as_ref(),
                    ids,
                    self.queued_mode,
                );
            }
        }
        let injection_id = format!("user-message:{}", user_message.message_id);
        // A new transport sequence number can redeliver an already accepted
        // input. Persistence deduplication is too late: queue_injection aborts
        // active tools before the runtime message reaches the Store.
        if self.is_initial_user(&user_message.message_id)
            || self.inputs.contains_user(&user_message.message_id)
        {
            if !idless {
                self.handle.replay_user(user_message)?;
            }
            return Ok(());
        }
        if self.inputs.saved_user(&user_message.message_id) {
            // Cursor removes an ordinary message from its retry list only on
            // UserMessageAppended. This receipt does not create a checkpoint turn.
            return self.confirm_persisted_input(injection_id, Some(user_message.clone()));
        }
        if !idless {
            self.blob_sync
                .hydrate_user_messages(user_message, &mut action.prepend_user_messages)
                .await?;
        }
        action.request_context = self
            .hydrate_live_context(action.request_context.as_ref(), parts.as_ref())
            .await?;
        user_message.mode = self.live_mode(user_message.mode);
        let user_message = user_message.clone();
        let message = compile_user_message_action(
            &action,
            prompt_mode(
                user_message.mode,
                self.context.context_projection.subagent_type.as_deref(),
            )?,
            &self.compiler,
            &self.blob_sync,
        )
        .await?;
        // Decode the inert history before interrupting anything. The batch
        // commits it with the user, without issuing tool calls or extra receipts.
        let history = match action.trailing_conversation_history.as_ref() {
            Some(tail) if !tail.messages.is_empty() => {
                let conversation = ConversationId::new(&self.context.exec.conversation_id);
                let previous = self.store.load_current_messages(&conversation).await?;
                crate::cursor::checkpoint::messages::import_trailing(
                    tail,
                    &self.store,
                    &injection_id,
                    crate::model::history_call_ids(&previous)
                        .chain(state.active_tool_calls.iter().map(String::as_str)),
                )
                .await?
            }
            _ => Vec::new(),
        };
        self.refresh_execution_context(action.request_context.as_ref(), user_message.mode);
        state.ready.extend(
            super::codec::interrupted_results(
                &self.tool_runtime,
                state.active_tool_calls,
                action.interrupted_pending_tool_call_resolutions,
            )
            .await?,
        );
        self.queue_injection(
            injection_id,
            Some(user_message),
            action.request_context.as_ref(),
            InjectionContext {
                history,
                queued: (!action.prepend_user_messages.is_empty()
                    || action.trailing_conversation_history.is_some())
                .then_some(QueuedContext {
                    notes: action.prepend_user_messages,
                    history: action.trailing_conversation_history,
                }),
            },
            message,
            state,
        )
        .await?;
        if let Some(input) = child_input {
            self.inputs.remember_child_input(self.tasks.owner, input);
        }
        Ok(())
    }

    pub(super) async fn forward_injection(
        &mut self,
        mut action: pb::InjectContextAction,
        parts: Option<pb::RequestContextPartReferences>,
        state: InjectionState<'_>,
    ) -> Result<()> {
        if action.injection_id.is_empty() {
            return Err(Error::Protocol(
                "InjectContextAction has no injection_id".into(),
            ));
        }
        if self.inputs.contains(&action.injection_id) {
            return Ok(());
        }
        if action.expected_run_id != self.context.request_id {
            let reason = format!(
                "InjectContextAction expected run {}, active run is {}",
                action.expected_run_id, self.context.request_id
            );
            self.handle.emit(&events::context_injection_rejected(
                action.injection_id.clone(),
                reason,
            ))?;
            self.inputs.mark_seen(action.injection_id);
            return Ok(());
        }
        let mut user_message = match action.payload.as_mut() {
            Some(pb::inject_context_action::Payload::UserContext(context)) => {
                context.user_message.as_mut()
            }
            _ => None,
        };
        let mut child_input = None;
        if let Some(user) = user_message.as_deref_mut() {
            if user.message_id.is_empty() && self.context.context_projection.subagent_type.is_some()
            {
                // An already delivered ticket does not need to fetch its text again.
                if self.inputs.saved_injection(&action.injection_id, None) {
                    return self.confirm_persisted_input(action.injection_id, None);
                }
                self.context
                    .identify_live_subagent_user(user, &mut [], None, &self.blob_sync)
                    .await?;
                child_input = super::super::inputs::child_message(
                    user,
                    &[],
                    None,
                    self.blob_sync.replay_ids(),
                    self.queued_mode,
                );
            }
            let original = format!("user-message:{}", user.message_id);
            if !user.message_id.is_empty() && self.inputs.contains(&original) {
                let id = action.injection_id;
                if self.inputs.attach_acknowledgement(&original, id.clone()) {
                    self.handle.emit(&events::context_injection_queued(id))?;
                } else {
                    return self.confirm_persisted_input(id, None);
                }
                return Ok(());
            }
        }
        if self.inputs.saved_injection(
            &action.injection_id,
            user_message.as_deref().map(|user| user.message_id.as_str()),
        ) {
            return self.confirm_persisted_input(action.injection_id, None);
        }
        // Runtime actions can arrive before the initial commit. Wait for its
        // receipt without starting another turn or interrupting a tool.
        if user_message.is_some_and(|user| self.is_initial_user(&user.message_id)) {
            if self.inputs.mark_seen(action.injection_id.clone()) {
                self.initial_claims.push(action.injection_id);
            }
            return Ok(());
        }
        let user_message = if let Some(pb::inject_context_action::Payload::UserContext(context)) =
            action.payload.as_mut()
        {
            if let Some(user) = context.user_message.as_mut() {
                self.blob_sync.hydrate_user_text(user).await?;
            }
            context.request_context = self
                .hydrate_live_context(context.request_context.as_ref(), parts.as_ref())
                .await?;
            context.user_message.clone().map(|mut user| {
                user.turn_steer = Some(true);
                user.mode = self.live_mode(user.mode);
                user
            })
        } else {
            None
        };
        let mode = user_message
            .as_ref()
            .map_or(self.queued_mode, |user| user.mode);
        let message = compile_injection(
            &action,
            prompt_mode(
                mode,
                self.context.context_projection.subagent_type.as_deref(),
            )?,
            &self.compiler,
            &self.blob_sync,
        )
        .await?;
        if let Some(pb::inject_context_action::Payload::UserContext(context)) =
            action.payload.as_ref()
        {
            self.refresh_execution_context(context.request_context.as_ref(), mode);
        }
        self.queue_injection(
            action.injection_id,
            user_message,
            match action.payload.as_ref() {
                Some(pb::inject_context_action::Payload::UserContext(context)) => {
                    context.request_context.as_ref()
                }
                _ => None,
            },
            InjectionContext::default(),
            message,
            state,
        )
        .await?;
        if let Some(input) = child_input {
            self.inputs.remember_child_input(self.tasks.owner, input);
        }
        Ok(())
    }

    async fn hydrate_live_context(
        &mut self,
        inline: Option<&pb::RequestContext>,
        parts: Option<&pb::RequestContextPartReferences>,
    ) -> Result<Option<pb::RequestContext>> {
        let mut context = hydrate_runtime(
            inline,
            parts,
            &self.context.exec.conversation_id,
            &self.context_sync,
            &self.blob_sync,
        )
        .await?;
        if let Some(snapshot) = context.as_mut() {
            self.context.complete_live_environment(snapshot);
            self.context.update_roles(snapshot);
        }
        Ok(context)
    }

    pub(super) fn delivered_claim(id: String) -> pb::AgentServerMessage {
        events::context_injection_delivered(
            id.clone(),
            id,
            crate::cursor::tools::runtime::now_ms().min(i64::MAX as u64) as i64,
        )
    }

    fn confirm_persisted_input(&self, id: String, user: Option<pb::UserMessage>) -> Result<()> {
        if self.inputs.mark_seen(id.clone()) {
            self.handle.emit(&Self::delivered_claim(id))?;
            if let Some(user) = user {
                self.handle.replay_saved_user(&user)?;
            }
        }
        Ok(())
    }

    pub(super) fn confirm_input(
        &self,
        id: &str,
        presentation: &mut StepBuffer,
    ) -> Option<pb::UserMessage> {
        let pending = self.inputs.take(id)?;
        let delivered_at_ms = crate::cursor::tools::runtime::now_ms().min(i64::MAX as u64) as i64;
        // The client may drop a queued input as soon as it receives Delivered.
        // Both receipts belong to the checkpoint that actually displays it.
        for acknowledgement in pending.acknowledgements {
            presentation.announce_after_save(events::context_injection_delivered(
                acknowledgement,
                id.to_owned(),
                delivered_at_ms,
            ));
        }
        let user = pending.user_message?;
        presentation.announce_after_save(events::user_message_appended(user.clone()));
        Some(user)
    }

    fn live_mode(&self, requested: i32) -> i32 {
        if self
            .context
            .context_projection
            .subagent_type
            .as_deref()
            .is_some_and(|role| self.context.exec.readonly_role(role))
        {
            return pb::AgentMode::Ask as i32;
        }
        inherited_mode(self.queued_mode, requested)
    }

    fn refresh_execution_context(&mut self, context: Option<&pb::RequestContext>, mode: i32) {
        self.context
            .refresh_workspace(context, mode, self.tools.supports_image_generation());
        self.queued_mode = mode;
        // Missing current configuration never inherits a previous auto-approval.
        self.context.exec.auto_review = context.and_then(|context| {
            crate::cursor::tools::auto_review::AutoReviewContext::from_request(
                context,
                &self.context.exec.default_subagent_model,
                mode,
            )
        });
    }

    async fn queue_injection(
        &mut self,
        injection_id: String,
        user_message: Option<pb::UserMessage>,
        request_context: Option<&pb::RequestContext>,
        context: InjectionContext,
        message: CanonicalMessage,
        state: InjectionState<'_>,
    ) -> Result<()> {
        let mut messages = context.history;
        let event_id = message
            .runtime_event_id
            .clone()
            .ok_or_else(|| Error::Protocol("runtime message has no event identity".into()))?;
        if user_message.is_some() {
            messages.extend(self.context.live_context(
                &event_id,
                request_context,
                self.queued_mode,
            )?);
        }
        messages.push(message);
        let detached_results = self.prepare_interruption(state).await?;
        self.inputs.remember_prepended(&messages);
        let conversation_id = ConversationId::new(&self.context.exec.conversation_id);
        let receipt = self
            .registry
            .queue_delivery(
                &conversation_id,
                PendingBatch {
                    input: CompiledMessages {
                        event_id,
                        target_run_id: Some(self.run.run_id().clone()),
                        messages,
                        delivery: MessageDelivery::BreakMessages,
                        turn_users: user_message.iter().cloned().collect(),
                    },
                    task: None,
                    context: context.queued.map(Into::into),
                },
                detached_results,
            )
            .await;
        self.inputs.queue(injection_id.clone(), user_message);
        self.handle
            .emit(&events::context_injection_queued(injection_id))?;
        let handle = self.handle.clone();
        let owner = self.tasks.owner;
        tokio::spawn(async move {
            let result = receipt.await;
            let _ = handle
                .command(crate::cursor::TransportCommand::InputDelivered { owner, result })
                .await;
        });
        Ok(())
    }

    // The parent waits on an internal receipt, never a fabricated client
    // injection. Only this generation may consume it, even during handoff.
    pub(super) async fn steer_child(
        &mut self,
        action: crate::cursor::tools::await_task::cli::Steering,
        state: InjectionState<'_>,
    ) -> Result<()> {
        let event = &action.event.event_id;
        if !action.accepts(self.run.run_id())
            || self.run.phase() != crate::run::RunPhase::Running
            || self.pending_steers.contains_key(event)
            || self.inputs.has_steer(event)
        {
            return Ok(());
        }
        let event = event.clone();
        // Queued follow-ups wait for the current cycle, including its tools.
        let interrupt = action.delivery == MessageDelivery::BreakMessages;
        let detached = if interrupt {
            self.prepare_interruption(state).await?
        } else {
            None
        };
        if let Ok(receipt) = self.run.queue_messages(
            event.clone(),
            vec![action.event.into_message()],
            interrupt,
            detached,
        ) {
            self.pending_steers.insert(event, action.delivery);
            tokio::spawn(async move {
                let _ = action.reply.send(receipt.await);
            });
        }
        Ok(())
    }

    async fn prepare_interruption(
        &mut self,
        state: InjectionState<'_>,
    ) -> Result<Option<(crate::model::ToolRoundId, Vec<crate::model::ToolResult>)>> {
        let detached_results = state
            .active_round
            .map(|round| (round.clone(), self.tasks.detach(round, state.ready)));
        // Stop pending work and clear deferred edits before accepting results.
        // Task replies route to the detached owner. Other already-decoded replies
        // still belong to this round and must precede the steering command.
        self.interrupt_execs().await;
        self.drain_received(
            state.ready,
            state.completions,
            state.interrupted_tool_calls,
            state.leading_steps,
        )
        .await?;
        state.interrupted_tool_calls.extend(
            state
                .active_tool_calls
                .iter()
                .filter(|call_id| !state.completions.contains_key(*call_id))
                .cloned(),
        );
        if let Some(round_id) = state.active_round {
            state.interrupted_rounds.insert(round_id.clone());
        }
        Ok(detached_results)
    }
}
