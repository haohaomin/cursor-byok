//! Executes one Run across model cycles, Tool rounds, and message commits.
use std::time::Duration;
use std::{path::PathBuf, sync::Arc};

mod compaction;

use tokio_util::sync::CancellationToken;

use crate::{
    model::{
        context_usage_digest, CanonicalMessage, ContextUsageAnchor, MessageContent, Origin,
        PreparedRun, Role, RunAction, ToolRoundAssistant, ToolRoundId, Usage,
    },
    provider::Provider,
    store::{RunStatus, Store},
};

use super::{
    consume_model_cycle, model_retry::retry_delay, CommitBarrier, CommitCause, MessagesCommitted,
    RunCommand, RunEvent, RunFailure, RunOutcome, RunPort,
};

pub struct RunEngine {
    store: Store,
    provider: Arc<dyn Provider>,
    compaction_prompts_dir: Option<PathBuf>,
    compaction_prompt_override: Option<String>,
    receive_agent_reports: bool,
}

// Persist ordinary continuation prompts so later responses cannot displace
// a message that a previous provider request already included.
const CONTINUE_INSTRUCTION: &str = "Continue from where you left off.";

impl RunEngine {
    pub fn new(
        store: Store,
        provider: Arc<dyn Provider>,
        compaction_prompts_dir: Option<PathBuf>,
    ) -> Self {
        Self {
            store,
            provider,
            compaction_prompts_dir,
            compaction_prompt_override: None,
            receive_agent_reports: false,
        }
    }

    pub(crate) fn with_agent_reports(mut self, enabled: bool) -> Self {
        self.receive_agent_reports = enabled;
        self
    }

    pub fn with_compaction_prompt_override(mut self, prompt: Option<String>) -> Self {
        self.compaction_prompt_override = prompt;
        self
    }

    #[tracing::instrument(
        skip_all,
        fields(run_id = %prepared.run_id, conversation_id = %prepared.conversation_id)
    )]
    pub async fn run(
        &self,
        mut prepared: PreparedRun,
        mut client: RunPort,
        cancellation: CancellationToken,
    ) -> RunOutcome {
        let claimed = match self.store.claim_run(&prepared).await {
            Ok(claimed) => claimed,
            Err(error) => {
                let outcome = RunOutcome::Failed(error.into());
                client.phase.finish();
                let _ = client.events.send(RunEvent::Ended(outcome.clone())).await;
                tracing::info!(outcome = ?outcome, "Run claim failed");
                return outcome;
            }
        };
        prepared.base_checkpoint_id = claimed.head_checkpoint_id;
        if let RunAction::Resume {
            pending_tool_round: pending,
        } = &mut prepared.action
        {
            if let Some(round) = pending {
                for id in &claimed.recovered_task_ids {
                    round.remove_committed(id);
                }
                if round.calls.is_empty() {
                    *pending = None;
                }
            }
        }
        let outcome = self
            .run_claimed(&prepared, claimed, &mut client, &cancellation)
            .await;
        let usage = outcome.1;
        // A replacement transport may close the receiver while a cancelled run
        // publishes its final recovery checkpoint. That remains a cancellation.
        let outcome = match outcome.0 {
            RunOutcome::Failed(RunFailure::Client(_))
                if cancellation.is_cancelled() && client.events.is_closed() =>
            {
                RunOutcome::Cancelled
            }
            outcome => outcome,
        };
        let (status, failure) = match &outcome {
            RunOutcome::Completed => (RunStatus::Completed, None),
            RunOutcome::Cancelled => (RunStatus::Cancelled, None),
            RunOutcome::Failed(failure) => (
                RunStatus::Failed,
                Some((failure.category(), failure_message(failure))),
            ),
        };
        let failure_ref = failure
            .as_ref()
            .map(|(category, summary)| (*category, summary.as_str()));
        if let Err(error) = self
            .store
            .finish_run(&prepared.run_id, status, usage, failure_ref)
            .await
        {
            tracing::error!(run_id = %prepared.run_id, %error, "failed to persist Run outcome");
        }
        client.phase.finish();
        let _ = client.events.send(RunEvent::Ended(outcome.clone())).await;
        tracing::info!(outcome = ?outcome, usage = ?usage, "Run ended");
        outcome
    }

    async fn run_claimed(
        &self,
        prepared: &PreparedRun,
        claimed: crate::store::ClaimedRun,
        client: &mut RunPort,
        cancellation: &CancellationToken,
    ) -> (RunOutcome, Option<Usage>) {
        let mut checkpoint = claimed.head_checkpoint_id;
        let mut usage = None;
        let compaction_settings = match self.store.compaction_settings().await {
            Ok(settings) => settings,
            Err(error) => return (RunOutcome::Failed(error.into()), usage),
        };
        let reserve = compaction_settings.auto_compaction_reserve_tokens;
        let mut context_usage_anchor = match self
            .store
            .context_usage(prepared.conversation_id.as_str())
            .await
        {
            Ok(anchor) => anchor,
            Err(error) => return (RunOutcome::Failed(error.into()), usage),
        };
        tracing::info!(
            checkpoint_id = checkpoint.0,
            "Run claimed conversation ownership"
        );
        if !prepared.initial_messages.is_empty() && claimed.staged_resume_base.is_none() {
            match super::messages::append(
                &self.store,
                prepared,
                checkpoint,
                &prepared.initial_messages,
            )
            .await
            {
                Ok((next, _)) => checkpoint = next,
                Err(error) => return (RunOutcome::Failed(error.into()), usage),
            };
        }
        // A replacement must publish its remaining calls with the new context.
        // An intervening settled checkpoint would lose them on disconnect.
        if let RunAction::Resume {
            pending_tool_round: Some(round),
        } = &prepared.action
        {
            checkpoint = match super::tool_round::execute(
                &self.store,
                prepared,
                client,
                cancellation,
                checkpoint,
                super::tool_round::ToolRound {
                    id: ToolRoundId::resume(&prepared.run_id),
                    assistant: round.assistant.clone(),
                    calls: round.calls.clone(),
                    recovered_started_at_ms: Some(round.started_at_ms),
                    staged_base: claimed.staged_resume_base,
                },
                Vec::new(),
            )
            .await
            {
                Ok(checkpoint) => checkpoint,
                Err(outcome) => return (outcome, usage),
            };
        } else if !prepared.initial_messages.is_empty() || !claimed.recovered_task_ids.is_empty() {
            // Publish the claimed head even when the transfer settled every call.
            let (barrier, ready) = CommitBarrier::before_continue();
            if emit(
                client,
                RunEvent::MessagesCommitted(MessagesCommitted {
                    checkpoint_id: checkpoint,
                    tool_round_version: 0,
                    cause: CommitCause::InitialMessages,
                    barrier,
                }),
            )
            .await
            .is_err()
            {
                return (client_failure(), usage);
            }
            if let Err(outcome) = wait_for_state_ready(ready, cancellation).await {
                return (outcome, usage);
            }
        }

        let model_run = Arc::new(crate::model::ModelRunState::default());
        let mut resolved = prepared.clone();
        resolved.model = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return (RunOutcome::Cancelled, None),
            result = self.provider.resolve_model(resolved.model, prepared.conversation_id.as_str(), &model_run) => match result {
                Ok(model) => model,
                Err(error) => return (RunOutcome::Failed(error.into()), None),
            },
        };
        let prepared = &resolved;
        if prepared.action != RunAction::Compact {
            if let Err(error) = super::compaction::validate_reserve(prepared, reserve) {
                return (RunOutcome::Failed(error.into()), usage);
            }
        }
        let compaction_run = compaction::CompactionRun {
            prepared,
            model_run: &model_run,
            settings: compaction_settings,
        };

        // Don't compact an already refused retry again. Once the provider
        // accepts the input, a later tool result or follow-up can overflow
        // independently in the same Run.
        let mut overflow_compacted = false;
        'model: loop {
            if cancellation.is_cancelled() {
                return (RunOutcome::Cancelled, usage);
            }
            if self.receive_agent_reports && prepared.action != RunAction::Compact {
                match super::messages::receive_reports(
                    &self.store,
                    prepared,
                    client,
                    cancellation,
                    checkpoint,
                )
                .await
                {
                    Ok(Some(next)) => checkpoint = next,
                    Ok(None) => {}
                    Err(outcome) => return (outcome, usage),
                }
            }
            let mut messages = match self.store.load_checkpoint_messages(checkpoint).await {
                Ok(messages) => messages,
                Err(error) => return (RunOutcome::Failed(error.into()), usage),
            };
            if prepared.action != RunAction::Compact
                && messages
                    .last()
                    .is_some_and(|message| message.role == Role::Assistant)
            {
                let continuation = CanonicalMessage::text(
                    format!("{}:continue:{}", prepared.run_id, checkpoint.0),
                    Role::User,
                    Origin::Prompt,
                    CONTINUE_INSTRUCTION,
                );
                checkpoint = match self
                    .store
                    .append_checkpoint(
                        &prepared.conversation_id,
                        &prepared.run_id,
                        checkpoint,
                        std::slice::from_ref(&continuation),
                    )
                    .await
                {
                    Ok(next) => next,
                    Err(error) => return (RunOutcome::Failed(error.into()), usage),
                };
                messages.push(continuation);
            }
            let history = match project_history(prepared, &messages) {
                Ok(history) => history,
                Err(error) => return (RunOutcome::Failed(error.into()), usage),
            };
            let compaction_estimate = (prepared.action != RunAction::Compact)
                .then(|| {
                    super::compaction::compaction_estimate(
                        prepared,
                        &history,
                        context_usage_anchor,
                        &model_run,
                        reserve,
                    )
                })
                .flatten();
            if let Some(estimated_tokens) = compaction_estimate {
                if emit(
                    client,
                    RunEvent::UsageSnapshot(context_usage_snapshot(estimated_tokens)),
                )
                .await
                .is_err()
                {
                    return (client_failure(), usage);
                }
                match self
                    .auto_compact(
                        &compaction_run,
                        checkpoint,
                        &messages,
                        client,
                        cancellation,
                        &mut usage,
                    )
                    .await
                {
                    Ok(next_checkpoint) => {
                        checkpoint = next_checkpoint;
                        context_usage_anchor = None;
                        continue 'model;
                    }
                    Err(outcome) => return (outcome, usage),
                }
            }
            let provider_call_index = match self.store.begin_provider_call(&prepared.run_id).await {
                Ok(index) => index,
                Err(error) => return (RunOutcome::Failed(error.into()), usage),
            };
            tracing::debug!(
                provider_call_index,
                checkpoint_id = checkpoint.0,
                "starting model call"
            );
            let mut request_digest =
                match context_usage_digest(&prepared.prompt, &prepared.model, &history) {
                    Ok(digest) => digest,
                    Err(error) => return (RunOutcome::Failed(error.into()), usage),
                };
            let mut history = history;
            if let Err(error) = hydrate_tool_images(&self.store, &mut history).await {
                return (RunOutcome::Failed(error.into()), usage);
            }
            // The usage anchor counts persisted messages only; a transient
            // tail is provider-visible but never committed.
            let mut anchored_messages = history.len();
            let history = if prepared.action == RunAction::Compact {
                super::history::user_terminated(
                    history,
                    "compaction:instruction",
                    super::compaction::INSTRUCTIONS,
                )
            } else {
                history
            };
            let mut request = crate::model::ModelRequest {
                prompt: prepared.prompt.clone(),
                model: prepared.model.clone(),
                history,
            };
            let mut retries = 0_u32;
            let call_state = Arc::new(crate::model::ModelCallState::for_run(model_run.clone()));
            let mut pending_insertions = Vec::new();
            let cycle = 'attempt: loop {
                let call_id = if retries == 0 {
                    format!("{}:{provider_call_index}", prepared.run_id)
                } else {
                    format!("{}:{provider_call_index}:retry-{retries}", prepared.run_id)
                };
                let invocation = crate::model::ModelInvocation {
                    require_explicit_completion: false,
                    call_state: call_state.clone(),
                    call_id,
                    run_id: prepared.run_id.to_string(),
                    conversation_id: prepared.conversation_id.to_string(),
                    prompt_cache_enabled: true,
                    provider_call_index,
                    request: request.clone(),
                };
                let cycle_cancellation = cancellation.child_token();
                let cycle_events = client.events.clone();
                let cycle = consume_model_cycle(
                    self.provider.stream(invocation, cycle_cancellation.clone()),
                    &cycle_events,
                    &cycle_cancellation,
                    &model_run,
                );
                tokio::pin!(cycle);
                let cycle = loop {
                    tokio::select! {
                        biased;
                        command = client.commands.recv() => {
                            let interruption = match command {
                                Some(RunCommand::InsertMessages(insertion)) => {
                                    pending_insertions.push(insertion);
                                    continue;
                                }
                                Some(RunCommand::BreakMessages(messages)) => messages,
                                Some(RunCommand::Cancel(_)) => {
                                    cycle_cancellation.cancel();
                                    let (text, cycle_usage) = match cycle.await {
                                        Ok(cycle) => (cycle.text, cycle.usage),
                                        Err(failure) => (failure.partial_text, failure.usage),
                                    };
                                    if let Some(cycle_usage) = cycle_usage {
                                        accumulate_usage(&mut usage, cycle_usage);
                                    }
                                    if let Err(outcome) = super::interruption::preserve_text(
                                        &self.store, prepared, client, checkpoint,
                                        &format!("{provider_call_index}:{retries}"), &text,
                                    ).await {
                                        return (outcome, usage);
                                    }
                                    let _ = emit(client, RunEvent::CycleInterrupted).await;
                                    return (RunOutcome::Cancelled, usage);
                                }
                                Some(RunCommand::ToolResult(_)) => {
                                    cycle_cancellation.cancel();
                                    let _ = cycle.await;
                                    let _ = emit(client, RunEvent::CycleInterrupted).await;
                                    return (
                                        RunOutcome::Failed(RunFailure::Protocol(
                                            "received a tool result while the model was running".into(),
                                        )),
                                        usage,
                                    );
                                }
                                None => {
                                    cycle_cancellation.cancel();
                                    let _ = cycle.await;
                                    let _ = emit(client, RunEvent::CycleInterrupted).await;
                                    return (client_failure(), usage);
                                }
                            };
                            cycle_cancellation.cancel();
                            let interrupted = cycle.await;
                            let text = match interrupted {
                                Ok(cycle) => {
                                    if let Some(cycle_usage) = cycle.usage {
                                        if let Err(error) = update_context_usage_anchor(
                                            &self.store, prepared, &mut context_usage_anchor,
                                            cycle_usage, anchored_messages, request_digest, &model_run,
                                        ).await {
                                            return (RunOutcome::Failed(error.into()), usage);
                                        }
                                        accumulate_usage(&mut usage, cycle_usage);
                                    }
                                    cycle.text
                                }
                                Err(failure) => {
                                    if let Some(cycle_usage) = failure.usage {
                                        if let Err(error) = update_context_usage_anchor(
                                            &self.store, prepared, &mut context_usage_anchor,
                                            cycle_usage, anchored_messages, request_digest, &model_run,
                                        ).await {
                                            return (RunOutcome::Failed(error.into()), usage);
                                        }
                                        accumulate_usage(&mut usage, cycle_usage);
                                    }
                                    failure.partial_text
                                }
                            };
                            checkpoint = match super::interruption::preserve_text(
                                &self.store, prepared, client, checkpoint,
                                &format!("{provider_call_index}:{retries}"), &text,
                            ).await {
                                Ok(checkpoint) => checkpoint,
                                Err(outcome) => return (outcome, usage),
                            };
                            if emit(client, RunEvent::CycleInterrupted).await.is_err() {
                                return (client_failure(), usage);
                            }
                            checkpoint = match super::messages::append_batches(
                                &self.store,
                                prepared,
                                client,
                                cancellation,
                                checkpoint,
                                std::mem::take(&mut pending_insertions),
                            )
                            .await
                            {
                                Ok((checkpoint, _)) => checkpoint,
                                Err(outcome) => return (outcome, usage),
                            };
                            checkpoint = match super::messages::append_batches(
                                &self.store,
                                prepared,
                                client,
                                cancellation,
                                checkpoint,
                                vec![interruption],
                            )
                            .await
                            {
                                Ok((checkpoint, _)) => checkpoint,
                                Err(outcome) => return (outcome, usage),
                            };
                            continue 'model;
                        },
                        result = &mut cycle => break result,
                    }
                };
                match cycle {
                    Ok(cycle) => {
                        overflow_compacted = false;
                        break 'attempt cycle;
                    }
                    Err(cycle_failure) => {
                        if let Some(cycle_usage) = cycle_failure.usage {
                            if let Err(error) = update_context_usage_anchor(
                                &self.store,
                                prepared,
                                &mut context_usage_anchor,
                                cycle_usage,
                                anchored_messages,
                                request_digest,
                                &model_run,
                            )
                            .await
                            {
                                return (RunOutcome::Failed(error.into()), usage);
                            }
                            accumulate_usage(&mut usage, cycle_usage);
                        }
                        let previous_checkpoint = checkpoint;
                        checkpoint = match super::interruption::preserve_text(
                            &self.store,
                            prepared,
                            client,
                            checkpoint,
                            &format!("{provider_call_index}:{retries}"),
                            &cycle_failure.partial_text,
                        )
                        .await
                        {
                            Ok(checkpoint) => checkpoint,
                            Err(outcome) => return (outcome, usage),
                        };
                        if checkpoint != previous_checkpoint {
                            let messages =
                                match self.store.load_checkpoint_messages(checkpoint).await {
                                    Ok(messages) => messages,
                                    Err(error) => return (RunOutcome::Failed(error.into()), usage),
                                };
                            let mut history = match project_history(prepared, &messages) {
                                Ok(history) => history,
                                Err(error) => return (RunOutcome::Failed(error.into()), usage),
                            };
                            request_digest = match context_usage_digest(
                                &prepared.prompt,
                                &prepared.model,
                                &history,
                            ) {
                                Ok(digest) => digest,
                                Err(error) => return (RunOutcome::Failed(error.into()), usage),
                            };
                            if let Err(error) = hydrate_tool_images(&self.store, &mut history).await
                            {
                                return (RunOutcome::Failed(error.into()), usage);
                            }
                            anchored_messages = history.len();
                            request.history = history;
                        }
                        if cancellation.is_cancelled() {
                            let _ = emit(client, RunEvent::CycleInterrupted).await;
                            return (RunOutcome::Cancelled, usage);
                        }
                        // The estimate that cleared the compaction check can
                        // still land over the real limit: it trails the
                        // provider's own count by whatever the request adds
                        // after the anchor was taken. The provider is the
                        // authority, so treat its refusal as the trigger the
                        // estimate missed. Without this a conversation that
                        // crosses the line is wedged: every retry rebuilds the
                        // same prompt and gets the same refusal.
                        if !overflow_compacted
                            && prepared.action != RunAction::Compact
                            && super::compaction::context_rejected(&cycle_failure.failure)
                        {
                            tracing::warn!(
                                provider_call_index,
                                checkpoint_id = checkpoint.0,
                                "provider rejected the prompt as over-limit; compacting and retrying"
                            );
                            overflow_compacted = true;
                            checkpoint = match super::messages::append_batches(
                                &self.store,
                                prepared,
                                client,
                                cancellation,
                                checkpoint,
                                std::mem::take(&mut pending_insertions),
                            )
                            .await
                            {
                                Ok((checkpoint, _)) => checkpoint,
                                Err(outcome) => return (outcome, usage),
                            };
                            let messages =
                                match self.store.load_checkpoint_messages(checkpoint).await {
                                    Ok(messages) => messages,
                                    Err(error) => return (RunOutcome::Failed(error.into()), usage),
                                };
                            match self
                                .auto_compact(
                                    &compaction_run,
                                    checkpoint,
                                    &messages,
                                    client,
                                    cancellation,
                                    &mut usage,
                                )
                                .await
                            {
                                Ok(next_checkpoint) => {
                                    checkpoint = next_checkpoint;
                                    context_usage_anchor = None;
                                    continue 'model;
                                }
                                Err(outcome) => return (outcome, usage),
                            }
                        }
                        let Some(retry_delay) = retry_delay(&cycle_failure, retries) else {
                            return (RunOutcome::Failed(cycle_failure.failure), usage);
                        };
                        retries += 1;
                        let message = failure_message(&cycle_failure.failure);
                        tracing::warn!(
                            provider_call_index,
                            retries,
                            max_retries = super::model_retry::MAX_MODEL_RETRIES,
                            delay_ms = retry_delay.as_millis() as u64,
                            %message,
                            checkpoint_id = checkpoint.0,
                            "model attempt failed; retrying from current checkpoint"
                        );
                        if emit(
                            client,
                            RunEvent::ModelAttemptFailed {
                                attempt: retries,
                                message,
                            },
                        )
                        .await
                        .is_err()
                        {
                            return (client_failure(), usage);
                        }

                        let delay = tokio::time::sleep(retry_delay);
                        tokio::pin!(delay);
                        loop {
                            tokio::select! {
                                biased;
                                command = client.commands.recv() => {
                                    let interruption = match command {
                                        Some(RunCommand::InsertMessages(insertion)) => {
                                            pending_insertions.push(insertion);
                                            continue;
                                        }
                                        Some(RunCommand::BreakMessages(messages)) => messages,
                                        Some(RunCommand::Cancel(_)) => {
                                            let _ = emit(client, RunEvent::CycleInterrupted).await;
                                            return (RunOutcome::Cancelled, usage);
                                        }
                                        Some(RunCommand::ToolResult(_)) => {
                                            return (
                                                RunOutcome::Failed(RunFailure::Protocol(
                                                    "received a tool result while waiting to retry the model".into(),
                                                )),
                                                usage,
                                            );
                                        }
                                        None => return (client_failure(), usage),
                                    };
                                    if emit(client, RunEvent::CycleInterrupted).await.is_err() {
                                        return (client_failure(), usage);
                                    }
                                    checkpoint = match super::messages::append_batches(
                                        &self.store,
                                        prepared,
                                        client,
                                        cancellation,
                                        checkpoint,
                                        std::mem::take(&mut pending_insertions),
                                    )
                                    .await
                                    {
                                        Ok((checkpoint, _)) => checkpoint,
                                        Err(outcome) => return (outcome, usage),
                                    };
                                    checkpoint = match super::messages::append_batches(
                                        &self.store,
                                        prepared,
                                        client,
                                        cancellation,
                                        checkpoint,
                                        vec![interruption],
                                    )
                                    .await
                                    {
                                        Ok((checkpoint, _)) => checkpoint,
                                        Err(outcome) => return (outcome, usage),
                                    };
                                    continue 'model;
                                }
                                _ = cancellation.cancelled() => {
                                    let _ = emit(client, RunEvent::CycleInterrupted).await;
                                    return (RunOutcome::Cancelled, usage);
                                }
                                _ = &mut delay => break,
                            }
                        }
                    }
                }
            };
            if let Some(cycle_usage) = cycle.usage {
                if let Err(error) = update_context_usage_anchor(
                    &self.store,
                    prepared,
                    &mut context_usage_anchor,
                    cycle_usage,
                    anchored_messages,
                    request_digest,
                    &model_run,
                )
                .await
                {
                    return (RunOutcome::Failed(error.into()), usage);
                }
                accumulate_usage(&mut usage, cycle_usage);
            }

            if prepared.action == RunAction::Compact {
                if !cycle.calls.is_empty() {
                    return (
                        RunOutcome::Failed(RunFailure::Protocol(
                            "compaction model returned tool calls".into(),
                        )),
                        usage,
                    );
                }
                let summary = cycle.text.trim().to_string();
                if summary.is_empty() {
                    return (
                        RunOutcome::Failed(RunFailure::Protocol(
                            "compaction model returned an empty summary".into(),
                        )),
                        usage,
                    );
                }
                let summary_message = CanonicalMessage::summary(prepared.run_id.as_str(), &summary);
                let mut replacement = messages
                    .iter()
                    .rev()
                    .find(|message| message.message_id.starts_with("request-context:"))
                    .cloned()
                    .into_iter()
                    .chain(std::iter::once(summary_message))
                    .collect::<Vec<_>>();
                // A manual summary can still be saved when there is no
                // input budget left for optional context.
                let budget = compaction_run.context_budget(&replacement).unwrap_or(0);
                if let Err(outcome) = compaction_run
                    .retain_context(client, cancellation, &mut replacement, budget)
                    .await
                {
                    return (outcome, usage);
                }
                checkpoint = match self
                    .store
                    .replace_checkpoint(
                        &prepared.conversation_id,
                        &prepared.run_id,
                        checkpoint,
                        &replacement,
                    )
                    .await
                {
                    Ok(checkpoint) => checkpoint,
                    Err(error) => return (RunOutcome::Failed(error.into()), usage),
                };
                if !pending_insertions.is_empty() {
                    checkpoint = match super::messages::append_batches(
                        &self.store,
                        prepared,
                        client,
                        cancellation,
                        checkpoint,
                        pending_insertions,
                    )
                    .await
                    {
                        Ok((next, _)) => next,
                        Err(outcome) => return (outcome, usage),
                    };
                }
                client.phase.begin_finalizing();
                let closing_insertions = match super::messages::drain_accepted(client) {
                    Ok(insertions) => insertions,
                    Err(outcome) => return (outcome, usage),
                };
                if !closing_insertions.is_empty() {
                    checkpoint = match super::messages::append_batches(
                        &self.store,
                        prepared,
                        client,
                        cancellation,
                        checkpoint,
                        closing_insertions,
                    )
                    .await
                    {
                        Ok((next, _)) => next,
                        Err(outcome) => return (outcome, usage),
                    };
                }
                let (barrier, ready) = CommitBarrier::before_continue();
                if emit(
                    client,
                    RunEvent::MessagesCommitted(MessagesCommitted {
                        checkpoint_id: checkpoint,
                        tool_round_version: 0,
                        cause: CommitCause::Compaction { summary },
                        barrier,
                    }),
                )
                .await
                .is_err()
                {
                    return (client_failure(), usage);
                }
                if let Err(outcome) = wait_for_state_ready(ready, cancellation).await {
                    return (outcome, usage);
                }
                return (RunOutcome::Completed, usage);
            }

            if cycle.calls.is_empty() {
                let assistant = CanonicalMessage {
                    message_id: format!("{}:assistant:{provider_call_index}", prepared.run_id),
                    role: Role::Assistant,
                    origin: Origin::Assistant,
                    content: MessageContent::Assistant {
                        text: cycle.text,
                        thinking: cycle.reasoning,
                        tool_round_id: None,
                        replay_state: cycle.replay_state,
                        tool_calls: Vec::new(),
                    },
                    runtime_event_id: None,
                };
                checkpoint = match self
                    .store
                    .append_checkpoint(
                        &prepared.conversation_id,
                        &prepared.run_id,
                        checkpoint,
                        &[assistant],
                    )
                    .await
                {
                    Ok(checkpoint) => checkpoint,
                    Err(error) => return (RunOutcome::Failed(error.into()), usage),
                };
                if !pending_insertions.is_empty() {
                    let inserted = match super::messages::append_after_answer(
                        &self.store,
                        prepared,
                        client,
                        cancellation,
                        checkpoint,
                        pending_insertions,
                    )
                    .await
                    {
                        Ok((next, inserted)) => {
                            checkpoint = next;
                            inserted
                        }
                        Err(outcome) => return (outcome, usage),
                    };
                    if inserted {
                        continue 'model;
                    }
                }
                // A worker can report while the parent is streaming its last answer.
                if self.receive_agent_reports {
                    match super::messages::receive_reports(
                        &self.store,
                        prepared,
                        client,
                        cancellation,
                        checkpoint,
                    )
                    .await
                    {
                        Ok(Some(next)) => {
                            checkpoint = next;
                            continue 'model;
                        }
                        Ok(None) => {}
                        Err(outcome) => return (outcome, usage),
                    }
                }
                client.phase.begin_finalizing();
                let closing_insertions = match super::messages::drain_accepted(client) {
                    Ok(insertions) => insertions,
                    Err(outcome) => return (outcome, usage),
                };
                if !closing_insertions.is_empty() {
                    checkpoint = match super::messages::append_after_answer(
                        &self.store,
                        prepared,
                        client,
                        cancellation,
                        checkpoint,
                        closing_insertions,
                    )
                    .await
                    {
                        Ok((next, _)) => next,
                        Err(outcome) => return (outcome, usage),
                    };
                    client.phase.resume_running();
                    continue 'model;
                }
                let (barrier, ready) = CommitBarrier::before_continue();
                if emit(
                    client,
                    RunEvent::MessagesCommitted(MessagesCommitted {
                        checkpoint_id: checkpoint,
                        tool_round_version: 0,
                        cause: CommitCause::FinalTurn,
                        barrier,
                    }),
                )
                .await
                .is_err()
                {
                    return (client_failure(), usage);
                }
                if let Err(outcome) = wait_for_state_ready(ready, cancellation).await {
                    return (outcome, usage);
                }
                return (RunOutcome::Completed, usage);
            }

            let round_id =
                ToolRoundId::new(format!("{}:round:{provider_call_index}", prepared.run_id));
            checkpoint = match super::tool_round::execute(
                &self.store,
                prepared,
                client,
                cancellation,
                checkpoint,
                super::tool_round::ToolRound {
                    id: round_id,
                    assistant: ToolRoundAssistant {
                        text: cycle.text,
                        thinking: cycle.reasoning,
                        model_call_id: cycle.model_call_id,
                        replay_state: cycle.replay_state,
                    },
                    calls: cycle.calls,
                    recovered_started_at_ms: None,
                    staged_base: None,
                },
                pending_insertions,
            )
            .await
            {
                Ok(checkpoint) => checkpoint,
                Err(outcome) => return (outcome, usage),
            };
        }
    }
}

// Apply the resolved model's input policy before counting tokens, hashing
// the provider history, or fetching any tool image bytes from the blob store.
fn project_history(
    prepared: &PreparedRun,
    messages: &[CanonicalMessage],
) -> crate::Result<Vec<crate::model::ProjectedMessage>> {
    let mut history = crate::model::project_messages(messages)?;
    if prepared.model.strip_images {
        crate::model::strip_images(&mut history);
    }
    Ok(history)
}

async fn hydrate_tool_images(
    store: &Store,
    messages: &mut [crate::model::ProjectedMessage],
) -> crate::Result<()> {
    use crate::{
        model::{ContentPart, ProjectedContent, ToolResultMedia, ToolResultPart},
        store::BlobId,
        Error,
    };

    async fn load(store: &Store, blob_id: &str, mime_type: &str) -> crate::Result<ContentPart> {
        let id = BlobId::from_base64(blob_id)?;
        let data = store
            .get_blob(&id)
            .await?
            .ok_or_else(|| Error::Protocol(format!("Read image Blob is missing: {blob_id}")))?;
        Ok(ContentPart::Image {
            mime_type: mime_type.to_owned(),
            data,
        })
    }

    for message in messages {
        let ProjectedContent::ToolResult(result) = &mut message.content else {
            continue;
        };
        result.provider_parts = match &result.image {
            None => continue,
            Some(ToolResultMedia::File(image)) => vec![
                ContentPart::Text {
                    text: result.content.clone(),
                },
                load(store, &image.blob_id, &image.mime_type).await?,
            ],
            Some(ToolResultMedia::Inline(parts)) => {
                let mut content = Vec::with_capacity(parts.len());
                for part in parts {
                    content.push(match part {
                        ToolResultPart::Text { range } => ContentPart::Text {
                            text: result
                                .content
                                .get(range.clone())
                                .ok_or_else(|| Error::Protocol("invalid tool text range".into()))?
                                .to_owned(),
                        },
                        ToolResultPart::Image { blob_id, mime_type } => {
                            load(store, blob_id, mime_type).await?
                        }
                    });
                }
                content
            }
        };
    }
    Ok(())
}

fn context_usage_snapshot(tokens: u64) -> Usage {
    Usage {
        input_tokens: Some(tokens),
        context_input_tokens: Some(tokens),
        output_tokens: Some(0),
        total_tokens: Some(tokens),
        cache_read_tokens: Some(0),
        cache_write_tokens: Some(0),
        reasoning_tokens: Some(0),
    }
}

async fn update_context_usage_anchor(
    store: &Store,
    prepared: &PreparedRun,
    anchor: &mut Option<ContextUsageAnchor>,
    usage: Usage,
    message_count: usize,
    request_digest: [u8; 32],
    model_run: &crate::model::ModelRunState,
) -> crate::Result<()> {
    // Summary calls measure the discarded transcript, not the new conversation.
    if prepared.action == RunAction::Compact {
        return Ok(());
    }
    if let Some(context_input_tokens) = usage.context_input_tokens {
        let binding = model_run.binding();
        let request_digest = crate::model::context_usage_source_digest(
            request_digest,
            binding.as_ref().map(|binding| &binding.model),
        )?;
        let measured = ContextUsageAnchor {
            context_input_tokens,
            message_count,
            request_digest,
        };
        store
            .save_context_usage(prepared.conversation_id.as_str(), measured)
            .await?;
        *anchor = Some(measured);
    }
    Ok(())
}

fn accumulate_usage(total: &mut Option<Usage>, usage: Usage) {
    match total {
        Some(total) => *total += usage,
        None => *total = Some(usage),
    }
}

pub(super) async fn wait_for_state_ready(
    ready: tokio::sync::oneshot::Receiver<std::result::Result<(), String>>,
    cancellation: &CancellationToken,
) -> std::result::Result<(), RunOutcome> {
    let result = tokio::select! {
        biased;
        result = ready => result,
        _ = cancellation.cancelled() => return Err(RunOutcome::Cancelled),
    };
    match result {
        Ok(Ok(())) => Ok(()),
        Ok(Err(error)) => Err(RunOutcome::Failed(RunFailure::Client(error))),
        // A replacement can drop the checkpoint waiter before the event
        // receiver closes. The core was already asked to stop.
        Err(_) if cancellation.is_cancelled() => Err(RunOutcome::Cancelled),
        Err(_) => Err(client_failure()),
    }
}

pub(super) async fn emit(client: &RunPort, event: RunEvent) -> Result<(), ()> {
    client.events.send(event).await.map_err(|_| ())
}

pub(super) fn client_failure() -> RunOutcome {
    RunOutcome::Failed(RunFailure::Client("client event channel closed".into()))
}

fn failure_message(failure: &RunFailure) -> String {
    match failure {
        RunFailure::Upstream(error) => error.message.clone(),
        RunFailure::Protocol(message)
        | RunFailure::Provider(message)
        | RunFailure::ProviderAccount(message)
        | RunFailure::ProviderRefusal(message)
        | RunFailure::Store(message)
        | RunFailure::Client(message) => message.clone(),
    }
}
