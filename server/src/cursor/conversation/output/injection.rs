//! Compiles live context/user batches and queues them before awaiting delivery.
use super::{
    events, pb, CompiledMessages, ConversationId, ConversationOutput, InjectionState,
    MessageDelivery,
};
use crate::{
    cursor::compile::{compile_injection, compile_user_message_action, hydrate_runtime},
    Error, Result,
};

impl ConversationOutput {
    pub(super) async fn forward_user_message(
        &mut self,
        mut action: pb::UserMessageAction,
        parts: Option<pb::RequestContextPartReferences>,
        state: InjectionState<'_>,
    ) -> Result<()> {
        let user_message = action.user_message.clone().ok_or_else(|| {
            Error::Protocol("Cursor user message action has no UserMessage".into())
        })?;
        let injection_id = format!("user-message:{}", user_message.message_id);
        // A new transport sequence number can redeliver an already accepted
        // input. Persistence deduplication is too late: queue_injection aborts
        // active tools before the runtime message reaches the Store.
        if !user_message.message_id.is_empty()
            && (self.inputs.contains(&injection_id)
                || self
                    .context
                    .turn_user
                    .as_ref()
                    .is_some_and(|initial| initial.message_id == user_message.message_id))
        {
            return Ok(());
        }
        if self
            .confirm_persisted_input(&injection_id, &injection_id, Some(user_message.clone()))
            .await?
        {
            return Ok(());
        }
        action.request_context = self
            .hydrate_live_context(action.request_context.as_ref(), parts.as_ref())
            .await?;
        let message = compile_user_message_action(
            &action,
            self.context.mode,
            &self.compiler,
            &self.blob_sync,
        )
        .await?;
        self.refresh_execution_context(action.request_context.as_ref(), user_message.mode);
        self.queue_injection(
            injection_id,
            Some(user_message),
            action.request_context.as_ref(),
            message,
            state,
        )
        .await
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
            self.inputs.reject(action.injection_id);
            return Ok(());
        }
        let user_message = match action.payload.as_ref() {
            Some(pb::inject_context_action::Payload::UserContext(context)) => {
                context.user_message.clone()
            }
            _ => None,
        };
        if self
            .confirm_persisted_input(
                &action.injection_id,
                &format!("inject-context:{}", action.injection_id),
                user_message.clone(),
            )
            .await?
        {
            return Ok(());
        }
        if let Some(pb::inject_context_action::Payload::UserContext(context)) =
            action.payload.as_mut()
        {
            context.request_context = self
                .hydrate_live_context(context.request_context.as_ref(), parts.as_ref())
                .await?;
        }
        let message =
            compile_injection(&action, self.context.mode, &self.compiler, &self.blob_sync).await?;
        if let Some(pb::inject_context_action::Payload::UserContext(context)) =
            action.payload.as_ref()
        {
            self.refresh_execution_context(
                context.request_context.as_ref(),
                context
                    .user_message
                    .as_ref()
                    .map_or(self.context.mode, |user| user.mode),
            );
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
            message,
            state,
        )
        .await
    }

    async fn hydrate_live_context(
        &self,
        inline: Option<&pb::RequestContext>,
        parts: Option<&pb::RequestContextPartReferences>,
    ) -> Result<Option<pb::RequestContext>> {
        hydrate_runtime(
            inline,
            parts,
            &self.context.exec.conversation_id,
            &self.context_sync,
            self.registry.dependencies().local_rules_dir.as_deref(),
        )
        .await
    }

    async fn confirm_persisted_input(
        &mut self,
        id: &str,
        event_id: &str,
        user_message: Option<pb::UserMessage>,
    ) -> Result<bool> {
        let history = self
            .store
            .load_current_messages(&ConversationId::new(&self.context.exec.conversation_id))
            .await?;
        if !history
            .iter()
            .any(|message| message.runtime_event_id.as_deref() == Some(event_id))
        {
            return Ok(false);
        }
        // Transport memory can be new while the exact input is already durable.
        // Reconcile before interrupting tools or the provider, or recompiling a
        // timestamp. A retry must not start another model invocation.
        self.inputs.queue(id.to_owned(), user_message);
        self.confirm_input(id)?;
        Ok(true)
    }

    pub(super) fn confirm_input(&self, id: &str) -> Result<()> {
        if let Some(pending) = self.inputs.take(id) {
            let delivered_at_ms =
                crate::cursor::tools::runtime::now_ms().min(i64::MAX as u64) as i64;
            self.handle.emit(&events::context_injection_delivered(
                id.to_owned(),
                pending.delivery_batch_id,
                delivered_at_ms,
            ))?;
            if let Some(user_message) = pending.user_message {
                self.handle
                    .emit(&events::user_message_appended(user_message))?;
            }
        }
        Ok(())
    }

    fn refresh_execution_context(&mut self, context: Option<&pb::RequestContext>, mode: i32) {
        if mode != pb::AgentMode::Unspecified as i32 {
            self.auto_review_mode = mode;
        }
        if self.tools.supports_image_generation() {
            self.context.exec.image_directory = crate::cursor::tools::image_generation::workspace(
                context.and_then(|context| context.env.as_ref()),
                self.auto_review_mode,
            );
        }
        if let Some(context) = context {
            // A supplied context replaces the environment for subsequent tools.
            // Omission keeps it; an explicit empty snapshot clears it.
            let env = context.env.as_ref();
            self.context.exec.workspace_paths = env
                .map(|env| env.workspace_paths.clone())
                .unwrap_or_default();
            self.context.exec.terminals_folder = env
                .map(|env| env.terminals_folder.clone())
                .unwrap_or_default();
            if self.context.exec.plan.is_some() {
                self.context.exec.plan = Some(crate::cursor::tools::runtime::PlanEdits::new(env));
            }
            self.context.exec.admin_command_denylist = context.admin_command_denylist.clone();
        }
        // Missing current configuration never inherits a previous auto-approval.
        self.context.exec.auto_review = context.and_then(|context| {
            crate::cursor::tools::auto_review::AutoReviewContext::from_request(
                context,
                &self.context.exec.default_subagent_model,
                self.auto_review_mode,
            )
        });
    }

    async fn queue_injection(
        &mut self,
        injection_id: String,
        user_message: Option<pb::UserMessage>,
        request_context: Option<&pb::RequestContext>,
        message: crate::model::CanonicalMessage,
        state: InjectionState<'_>,
    ) -> Result<()> {
        let event_id = message
            .runtime_event_id
            .clone()
            .ok_or_else(|| Error::Protocol("runtime message has no event identity".into()))?;
        let mut messages = request_context
            .map(|context| self.context.context_projection.compile(&event_id, context))
            .transpose()?
            .flatten()
            .into_iter()
            .collect::<Vec<_>>();
        messages.push(message);
        let detached_results = state
            .active_round
            .map(|round| (round.clone(), self.tasks.detach(round)));
        // Results decoded before detach are still owned here. Transfer them before
        // the foreground run can finish and drop its receiver.
        while let Some(result) = self.results.try_recv() {
            self.tasks.accept_foreground(&result?, &self.handle);
        }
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
        self.interrupt_execs().await;
        let conversation_id = ConversationId::new(&self.context.exec.conversation_id);
        let receipt = self
            .registry
            .queue_delivery(
                &conversation_id,
                CompiledMessages {
                    event_id,
                    target_run_id: Some(self.run.run_id().clone()),
                    messages,
                    delivery: MessageDelivery::BreakMessages,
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
}
