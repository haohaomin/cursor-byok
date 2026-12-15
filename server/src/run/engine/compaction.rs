//! Executes bounded summary calls and commits only the final complete summary.
use std::collections::HashSet;

use super::*;
use crate::run::compaction;

/// Even with a huge context window the halving loop must terminate: a batch
/// that keeps hitting the output cap or the provider's input limit is retried
/// at most this many times before the whole compaction gives up and preserves
/// the original history.
const MAX_COMPACTION_BATCH_RETRIES: u32 = 3;
/// A successful batch restores the per-batch retry budget, but one automatic
/// compaction still shares a bounded total number of truncation retries so a
/// saturated summary cannot keep halving and retrying for tens of minutes.
const MAX_COMPACTION_TOTAL_RETRIES: u32 = 6;

/// The resolved model and reserve are fixed for one Run, including its retries.
pub(super) struct CompactionRun<'a> {
    pub prepared: &'a PreparedRun,
    pub model_run: &'a crate::model::ModelRunState,
    pub reserve: Option<u64>,
}

impl RunEngine {
    pub(super) async fn auto_compact(
        &self,
        run: &CompactionRun<'_>,
        checkpoint: crate::model::CheckpointId,
        messages: &[CanonicalMessage],
        client: &mut RunPort,
        cancellation: &CancellationToken,
    ) -> std::result::Result<(crate::model::CheckpointId, Option<Usage>), RunOutcome> {
        let prepared = run.prepared;
        let model_run = run.model_run;
        let current_ids = prepared
            .initial_messages
            .iter()
            .map(|message| message.message_id.as_str())
            .collect::<HashSet<_>>();
        let (compactable, retained_request_context) = compaction::partition(messages, &current_ids);
        if compactable.is_empty() {
            let projected = crate::model::project_messages(messages)
                .map_err(|error| RunOutcome::Failed(error.into()))?;
            let message = compaction::validate_compacted(
                prepared,
                &projected,
                model_run,
                run.reserve,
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
        let compaction_settings = match self.store.compaction_settings().await {
            Ok(settings) => settings,
            Err(error) => {
                tracing::warn!(
                    %error,
                    "failed to load compaction settings; using defaults"
                );
                crate::store::CompactionSettings::default()
            }
        };
        let compaction_deadline =
            Duration::from_secs(compaction_settings.auto_compaction_timeout_secs);
        let output_cap = compaction_settings
            .auto_compaction_output_tokens
            .min(prepared.model.max_output_tokens.unwrap_or(u64::MAX));
        let mut model = prepared.model.clone();
        model.reasoning.enabled = false;
        model.reasoning.effort = None;
        let summary_window = model
            .context_window_tokens
            .unwrap_or(compaction::DEFAULT_CONTEXT_WINDOW);
        let summary_limit = compaction::summary_length_budget(summary_window, output_cap);
        let length_instruction = format!(
            "Summary length budget: keep the complete updated summary under {summary_limit} tokens (roughly {} English characters; fewer for CJK text). If the instructions above specify a smaller limit, follow that. Merge or omit stale low-value details, never paste raw code blocks, logs, or long tool outputs, and stay well below the model output limit.",
            summary_limit.saturating_mul(4)
        );
        let instructions = match self.compaction_prompt_override.as_deref() {
            Some(text) => Ok(text.replace(
                "{{FAKE_MODEL_NAME}}",
                prepared
                    .model
                    .display_name
                    .as_deref()
                    .unwrap_or(&prepared.model.model_id),
            )),
            None => compaction::instructions(
                &compaction_settings.auto_compaction_prompt_file,
                self.compaction_prompts_dir.as_deref(),
                &prepared.model,
            ),
        };
        let prompt = instructions
            .map(|instructions| crate::model::PromptSpec {
                instructions: format!(
                    "{instructions}\n\n{}\n\n{length_instruction}",
                    compaction::TRUST_INSTRUCTION
                ),
                tools: Vec::new(),
            })
            .map_err(RunFailure::from);
        let mut pending_insertions = Vec::new();
        let mut summary = String::new();
        let mut compaction_usage = None;
        let mut last_call_index = None;
        let mut retry_history = None;
        let summary_run = Arc::new(model_run.auxiliary());
        let mut call_state = Arc::new(crate::model::ModelCallState::auxiliary(summary_run.clone()));
        let mut batch_retries = 0u32;
        let mut total_retries = 0u32;
        let mut transcript_limit = None;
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
            let drain =
                tokio::spawn(async move { while discarded_events.recv().await.is_some() {} });
            let mut timed_out = false;
            let mut break_messages = None;
            let cycle = {
                let cycle = consume_model_cycle(
                    self.provider.stream(invocation, cycle_cancellation.clone()),
                    &silent_events,
                    &cycle_cancellation,
                    &summary_run,
                );
                tokio::pin!(cycle);
                let deadline = tokio::time::sleep(compaction_deadline);
                tokio::pin!(deadline);
                loop {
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
                            Some(RunCommand::Cancel) => {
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
                }
            };
            drop(silent_events);
            let _ = drain.await;
            let cycle_usage = match &cycle {
                Ok(cycle) => cycle.usage,
                Err(failure) => failure.usage,
            };
            if let Some(usage) = cycle_usage {
                accumulate_usage(&mut compaction_usage, usage);
            }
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
            if (compaction::is_context_overflow(&format!("{failure:?}")) || truncated)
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
        let summary = match summary_result {
            Ok(summary) => summary,
            Err(failure) => {
                // Incoming messages belong to the conversation even if summarization
                // failed. No partial summary has been committed at this point.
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
        let provider_call_index = last_call_index.expect("compaction produced a summary");
        let event_id = format!("summary:auto:{}:{provider_call_index}", prepared.run_id);
        let summary_message = CanonicalMessage {
            message_id: format!("runtime:{event_id}"),
            role: Role::User,
            origin: Origin::Runtime,
            content: MessageContent::Parts {
                parts: vec![crate::model::ContentPart::Text {
                    text: format!("<conversation_summary>\n{summary}\n</conversation_summary>"),
                }],
            },
            runtime_event_id: Some(event_id),
        };
        let mut replacement = retained_request_context.into_iter().collect::<Vec<_>>();
        replacement.push(summary_message);
        replacement.extend(prepared.initial_messages.iter().cloned());
        let projected_replacement = crate::model::project_messages(&replacement)
            .map_err(|error| RunOutcome::Failed(error.into()))?;
        compaction::validate_compacted(prepared, &projected_replacement, model_run, run.reserve)
            .map_err(|message| RunOutcome::Failed(RunFailure::Protocol(message)))?;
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
        Ok((checkpoint, compaction_usage))
    }
}
