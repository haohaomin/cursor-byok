//! Executes bounded summary calls and commits only the final complete summary.
use super::*;
use crate::run::compaction;

/// Even with a huge context window the halving loop must terminate: a batch
/// that keeps hitting the output cap or the provider's input limit is retried
/// at most this many times before the whole compaction gives up and preserves
/// the original history.
const MAX_COMPACTION_BATCH_RETRIES: u32 = 3;

/// A successful segment resets only the batch limit. Repeatedly shrinking
/// later segments can otherwise turn one summary into many tiny requests.
const MAX_COMPACTION_TOTAL_RETRIES: u32 = 6;

/// The resolved model, timeout and token budgets are fixed for one Run.
pub(super) struct CompactionRun<'a> {
    pub prepared: &'a PreparedRun,
    pub model_run: &'a crate::model::ModelRunState,
    pub settings: crate::store::CompactionSettings,
}

impl CompactionRun<'_> {
    /// Account for the summary, latest context and unanswered inputs once,
    /// before the adapter chooses what can fit in one extra text message.
    pub(super) fn context_budget(
        &self,
        replacement: &[CanonicalMessage],
    ) -> Result<u64, RunFailure> {
        let reserve = self.settings.auto_compaction_reserve_tokens;
        let projected = project_history(self.prepared, replacement)?;
        let used =
            compaction::validate_compacted(self.prepared, &projected, self.model_run, reserve)
                .map_err(RunFailure::Protocol)?;
        let remaining = compaction::input_budget(self.prepared, reserve)
            .unwrap_or(u64::MAX)
            .saturating_sub(used)
            .saturating_sub(crate::model::TOKENS_PER_MESSAGE_OVERHEAD);
        Ok(self.settings.auto_compaction_output_tokens.min(remaining))
    }

    /// Ask the adapter for state the summarizer cannot reconstruct from the
    /// transcript alone. Keep it inside the replacement, before unanswered inputs.
    pub(super) async fn retain_context(
        &self,
        client: &RunPort,
        cancellation: &CancellationToken,
        replacement: &mut Vec<CanonicalMessage>,
        max_tokens: u64,
    ) -> Result<(), RunOutcome> {
        if max_tokens == 0 {
            return Ok(());
        }
        let (reply, state) = tokio::sync::oneshot::channel();
        emit(client, RunEvent::CompactionContext { max_tokens, reply })
            .await
            .map_err(|_| client_failure())?;
        let context = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(RunOutcome::Cancelled),
            state = state => state.unwrap_or_default(),
        };
        // The adapter cannot displace user inputs or exceed the output cap.
        if let Some(text) = context.filter(|s| crate::model::estimate_text_tokens(s) <= max_tokens)
        {
            let index = replacement
                .iter()
                .position(CanonicalMessage::is_summary)
                .expect("compaction replacement includes a summary");
            let event_id = format!("compaction-context:{}", replacement[index].message_id);
            let mut message = CanonicalMessage::text(
                format!("runtime:{event_id}"),
                Role::User,
                Origin::Runtime,
                text,
            );
            message.runtime_event_id = Some(event_id);
            replacement.insert(index, message);
        }
        Ok(())
    }
}

impl RunEngine {
    pub(super) async fn auto_compact(
        &self,
        run: &CompactionRun<'_>,
        checkpoint: crate::model::CheckpointId,
        messages: &[CanonicalMessage],
        client: &mut RunPort,
        cancellation: &CancellationToken,
        turn_usage: &mut Option<Usage>,
    ) -> std::result::Result<crate::model::CheckpointId, RunOutcome> {
        let prepared = run.prepared;
        let model_run = run.model_run;
        let compaction::Partition {
            history: compactable,
            context,
            current,
        } = compaction::partition(messages, &prepared.initial_messages);
        if compactable.is_empty() {
            let projected = project_history(prepared, messages)
                .map_err(|error| RunOutcome::Failed(error.into()))?;
            let message = compaction::validate_compacted(
                prepared,
                &projected,
                model_run,
                run.settings.auto_compaction_reserve_tokens,
            )
            .err()
            .unwrap_or_else(|| {
                "context overflow after compaction: no conversation history can be compacted".into()
            });
            return Err(RunOutcome::Failed(RunFailure::Protocol(message)));
        }

        emit(client, RunEvent::AutoCompactionStarted)
            .await
            .map_err(|_| client_failure())?;
        let mut history = crate::model::project_messages(&compactable)
            .map_err(|error| RunOutcome::Failed(error.into()))?;
        if !prepared.model.strip_images {
            hydrate_tool_images(&self.store, &mut history)
                .await
                .map_err(|error| RunOutcome::Failed(error.into()))?;
        }
        let mut batches = compaction::Batches::new(history, prepared.model.strip_images)
            .map_err(|error| RunOutcome::Failed(error.into()))?;
        let compaction_deadline = Duration::from_secs(run.settings.auto_compaction_timeout_secs);
        let output_cap = run
            .settings
            .auto_compaction_output_tokens
            .min(prepared.model.max_output_tokens.unwrap_or(u64::MAX));
        let mut model = prepared.model.clone();
        model.reasoning.enabled = false;
        model.reasoning.effort = None;
        let instructions = match self.compaction_prompt_override.as_deref() {
            Some(text) => Ok(text.replace(
                "{{FAKE_MODEL_NAME}}",
                prepared
                    .model
                    .display_name
                    .as_deref()
                    .unwrap_or(&prepared.model.model_id),
            )),
            // Pick the file once per summary. A later switch cannot change
            // instructions between batches or while retrying a rejected batch.
            None => self.store.compaction_settings().await.and_then(|settings| {
                let path = crate::config::compaction::selected(
                    self.compaction_prompts_dir.as_deref(),
                    &settings.auto_compaction_prompt_file,
                )?;
                compaction::instructions(path.as_deref(), &prepared.model)
            }),
        };
        let prompt = instructions
            .map(|instructions| crate::model::PromptSpec {
                instructions: format!("{instructions}\n\n{}", compaction::TRUST_INSTRUCTION),
                tools: Vec::new(),
            })
            .map_err(RunFailure::from);
        let mut pending_insertions = Vec::new();
        let mut summary = String::new();
        let mut last_call_index = None;
        let mut retry_history = None;
        let summary_run = Arc::new(model_run.auxiliary());
        let mut call_state = Arc::new(crate::model::ModelCallState::auxiliary(summary_run.clone()));
        let mut batch_retries = 0u32;
        let mut total_retries = 0u32;
        let mut transcript_limit = None;
        let summary_window = model
            .context_window_tokens
            .unwrap_or(compaction::DEFAULT_CONTEXT_WINDOW);
        let summary_result = loop {
            let prompt = match &prompt {
                Ok(prompt) => prompt,
                Err(failure) => break Err(failure.clone()),
            };
            if cancellation.is_cancelled() {
                return Err(RunOutcome::Cancelled);
            }
            let budget_prompt =
                summary_run.budget_prompt(prompt, &model, compaction::instruction_tokens);
            let output_tokens =
                compaction::output_tokens(&summary, &budget_prompt, summary_window, output_cap);
            if output_tokens == 0 {
                break Err(RunFailure::Protocol("automatic compaction has no room for summary output; original history has been preserved".into()));
            }
            model.max_output_tokens = Some(output_tokens);
            let next = match retry_history.take() {
                Some(history) => Ok(Some(history)),
                None => batches.next(
                    &summary,
                    &budget_prompt,
                    compaction::context_budget(summary_window).saturating_sub(output_tokens),
                    transcript_limit,
                ),
            };
            let history = match next {
                Ok(Some(history)) => history,
                Ok(None) => break Ok(summary),
                Err(message) => break Err(RunFailure::Protocol(message)),
            };
            let provider_call_index = self
                .store
                .begin_provider_call(&prepared.run_id)
                .await
                .map_err(|error| RunOutcome::Failed(error.into()))?;
            last_call_index = Some(provider_call_index);
            let invocation = crate::model::ModelInvocation {
                require_explicit_completion: false,
                call_state: call_state.clone(),
                call_id: format!("{}:{provider_call_index}", prepared.run_id),
                run_id: prepared.run_id.to_string(),
                conversation_id: prepared.conversation_id.to_string(),
                prompt_cache_enabled: true,
                provider_call_index,
                request: crate::model::ModelRequest {
                    prompt: prompt.clone(),
                    model: model.clone(),
                    history: history.clone(),
                },
            };
            let cycle_cancellation = cancellation.child_token();
            let (silent_events, mut discarded_events) = tokio::sync::mpsc::channel(256);
            // A rejected summary still used model work. Count only the Usage
            // accepted by the silent cycle, not the context occupancy snapshot.
            let drain = tokio::spawn(async move {
                let mut usage = None;
                while let Some(event) = discarded_events.recv().await {
                    if let RunEvent::Usage(value) = event {
                        usage = Some(value);
                    }
                }
                usage
            });
            let mut timed_out = false;
            let mut break_messages = None;
            let cycle = async {
                let cycle = consume_model_cycle(
                    self.provider.stream(invocation, cycle_cancellation.clone()),
                    &silent_events,
                    &cycle_cancellation,
                    &summary_run,
                );
                tokio::pin!(cycle);
                let deadline = tokio::time::sleep(compaction_deadline);
                tokio::pin!(deadline);
                let result = loop {
                    tokio::select! {
                        biased;
                        command = client.commands.recv() => match command {
                            Some(RunCommand::InsertMessages(insertion)) => {
                                pending_insertions.push(insertion);
                            }
                            Some(RunCommand::BreakMessages(messages)) => {
                                cycle_cancellation.cancel();
                                break_messages = Some(messages);
                                break cycle.await;
                            }
                            Some(RunCommand::Cancel(_)) => {
                                cycle_cancellation.cancel();
                                let _ = cycle.await;
                                return Err(RunOutcome::Cancelled);
                            }
                            Some(RunCommand::ToolResult(_)) => {
                                cycle_cancellation.cancel();
                                let _ = cycle.await;
                                return Err(RunOutcome::Failed(RunFailure::Protocol(
                                    "received a tool result while automatic compaction was running".into(),
                                )));
                            }
                            None => {
                                cycle_cancellation.cancel();
                                let _ = cycle.await;
                                return Err(client_failure());
                            }
                        },
                        result = &mut cycle => break result,
                        _ = &mut deadline => {
                            timed_out = true;
                            cycle_cancellation.cancel();
                            break Err(Box::new(crate::run::ModelCycleFailure {
                                failure: RunFailure::Provider(format!(
                                    "automatic compaction timed out after {} seconds",
                                    compaction_deadline.as_secs()
                                )),
                                partial_text: String::new(),
                                partial_reasoning: String::new(),
                                usage: None,
                                retryable: false,
                                finish_reason: None,
                            }));
                        }
                    }
                };
                Ok(result)
            }
            .await;
            drop(silent_events);
            if let Ok(Some(usage)) = drain.await {
                accumulate_usage(turn_usage, usage);
            }
            let cycle = cycle?;
            if let Some(messages) = break_messages {
                // An injected user message interrupts this provider call, not the
                // compaction transaction. Retry the same source segment, then deliver
                // the new message after the complete summary has been committed.
                pending_insertions.push(messages);
                retry_history = Some(history);
                continue;
            }
            if let Ok(cycle) = &cycle {
                if !timed_out
                    && cycle.calls.is_empty()
                    && cycle.finish_reason == crate::provider::FinishReason::Stop
                    && !cycle.text.trim().is_empty()
                {
                    summary = cycle.text.trim().to_string();
                    batch_retries = 0;
                    call_state =
                        Arc::new(crate::model::ModelCallState::auxiliary(summary_run.clone()));
                    continue;
                }
            }
            let truncated = matches!(&cycle, Err(failure) if failure.finish_reason == Some(crate::provider::FinishReason::Length));
            let failure = match cycle {
                Err(failure) => failure.failure,
                Ok(_) => RunFailure::Provider(
                    "automatic summary was truncated, empty, or requested tools".into(),
                ),
            };
            if (compaction::context_rejected(&failure) || truncated)
                && batch_retries < MAX_COMPACTION_BATCH_RETRIES
                && total_retries < MAX_COMPACTION_TOTAL_RETRIES
            {
                batch_retries += 1;
                total_retries += 1;
                transcript_limit = Some(compaction::transcript_tokens(&history) / 2);
                batches.rewind(history);
                tracing::warn!(
                    transcript_limit,
                    truncated,
                    retry = batch_retries,
                    total_retries,
                    "compaction batch exceeded provider context or its output cap; retrying smaller batch"
                );
                continue;
            }
            tracing::warn!(
                ?failure,
                "automatic compaction failed; preserving original history"
            );
            break Err(failure);
        };
        let validated = summary_result.and_then(|summary| {
            let provider_call_index = last_call_index.expect("compaction produced a summary");
            let key = format!("auto:{}:{provider_call_index}", prepared.run_id);
            let summary_message = CanonicalMessage::summary(&key, &summary);
            let replacement = context
                .into_iter()
                .chain(std::iter::once(summary_message))
                .chain(current)
                .collect::<Vec<_>>();
            let budget = run.context_budget(&replacement)?;
            Ok((summary, replacement, budget))
        });
        let (summary, mut replacement, budget) = match validated {
            Ok(validated) => validated,
            Err(failure) => {
                // Incoming messages belong to the conversation even if summarization
                // or replacement validation failed. No partial summary has been committed at this point.
                client.phase.begin_finalizing();
                pending_insertions.extend(crate::run::messages::drain_accepted(client)?);
                crate::run::messages::append_batches(
                    &self.store,
                    prepared,
                    client,
                    cancellation,
                    checkpoint,
                    pending_insertions,
                )
                .await?;
                return Err(RunOutcome::Failed(failure));
            }
        };
        run.retain_context(client, cancellation, &mut replacement, budget)
            .await?;
        let mut checkpoint = self
            .store
            .replace_checkpoint(
                &prepared.conversation_id,
                &prepared.run_id,
                checkpoint,
                &replacement,
            )
            .await
            .map_err(|error| RunOutcome::Failed(error.into()))?;
        let (barrier, ready) = CommitBarrier::before_continue();
        emit(
            client,
            RunEvent::MessagesCommitted(MessagesCommitted {
                checkpoint_id: checkpoint,
                tool_round_version: 0,
                cause: CommitCause::Compaction { summary },
                barrier,
            }),
        )
        .await
        .map_err(|_| client_failure())?;
        wait_for_state_ready(ready, cancellation).await?;
        emit(client, RunEvent::AutoCompactionCompleted)
            .await
            .map_err(|_| client_failure())?;
        emit(client, RunEvent::UsageSnapshot(context_usage_snapshot(0)))
            .await
            .map_err(|_| client_failure())?;
        checkpoint = crate::run::messages::append_batches(
            &self.store,
            prepared,
            client,
            cancellation,
            checkpoint,
            pending_insertions,
        )
        .await?
        .0;
        Ok(checkpoint)
    }
}
