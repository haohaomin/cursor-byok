//! Reserves conversation ownership, prepares one generation, and joins its Run.
use super::*;
use crate::{
    cursor::{
        checkpoint::CheckpointBuilder,
        conversation::{
            background, Activation, CompiledMessages, ConversationOutput,
            ConversationOutputDependencies, MessageDelivery,
        },
        goals::GoalAction,
    },
    run::{RunEngine, RunPort, RunSession},
};

struct FinishGeneration(CancellationToken);

impl Drop for FinishGeneration {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

pub(super) struct ReservedRun {
    conversation_id: crate::model::ConversationId,
    port: RunPort,
    core: RunSession,
    handle: RunHandle,
}

fn is_idless_child(request: &pb::AgentRunRequest) -> bool {
    let Some(pb::conversation_action::Action::UserMessageAction(action)) =
        request.action.as_ref().and_then(|a| a.action.as_ref())
    else {
        return false;
    };
    request.subagent_type_name.is_some()
        && action
            .user_message
            .as_ref()
            .is_some_and(|m| m.message_id.is_empty())
}

fn pending_user(
    request: &mut pb::AgentRunRequest,
) -> Option<(&mut pb::UserMessage, &mut [pb::UserMessage])> {
    let pb::conversation_action::Action::UserMessageAction(user) =
        request.action.as_mut()?.action.as_mut()?
    else {
        return None;
    };
    let current = user.user_message.as_mut()?;
    std::iter::once(&*current)
        .chain(&user.prepend_user_messages)
        .any(|message| message.pending_text_blob().is_some())
        .then_some((current, &mut user.prepend_user_messages))
}

pub(super) fn reserve(
    registry: &ConversationRegistry,
    handle: &TransportHandle,
    request: &pb::AgentRunRequest,
    start: GenerationStart,
) -> ReservedRun {
    use pb::conversation_action::Action;
    let conversation_id = crate::model::ConversationId::new(
        request
            .conversation_id
            .as_deref()
            .unwrap_or(handle.request_id()),
    );
    let (port, core, run) =
        crate::run::channel(compile::execution_run_id(handle.request_id()), 256);
    if start != GenerationStart::Continuation
        && !matches!(
            request.action.as_ref().and_then(|a| a.action.as_ref()),
            Some(Action::GoalContinuationAction(_) | Action::BackgroundTaskCompletionAction(_))
        )
    {
        registry.begin_preparation(&conversation_id, run.clone());
    }
    ReservedRun {
        conversation_id,
        port,
        core,
        handle: run,
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn spawn_run_request(
    registry: ConversationRegistry,
    handle: TransportHandle,
    request: pb::AgentRunRequest,
    reserved: ReservedRun,
    dependencies: ConversationDependencies,
    blob_sync: BlobSynchronizer,
    context_sync: RequestContextSynchronizer,
    generation: RunGeneration,
    previous_finished: Option<(CancellationToken, TurnHandoff)>,
    results: ToolResultReceiver,
) {
    tokio::spawn(async move {
        let _finished = FinishGeneration(generation.finished.clone());
        let ReservedRun {
            conversation_id: reserved_conversation_id,
            port,
            core,
            handle: run_handle,
        } = reserved;
        let reserved_run_id = run_handle.run_id().clone();
        let run_cancellation = run_handle.cancellation();
        let superseded = generation.superseded.child_token();
        async {
            let previous_final = if let Some((finished, committed)) = previous_finished {
                tokio::select! {
                    biased;
                    _ = generation.superseded.cancelled() => return,
                    _ = finished.cancelled() => {}
                }
                // Only a follow-up inherits an unconsumed final checkpoint.
                // Explicit requests select their own branch, and internal
                // continuations already have a prepared Run.
                committed.take().filter(|_| generation.start == GenerationStart::FollowUp)
            } else {
                None
            };
            if generation.superseded.is_cancelled() {
                return;
            }

            // Reject repeated completion actions before importing their potentially
            // stale checkpoint or preparing a fresh model invocation.
            let mut request = request;
            let continuation = generation.prepared.lock().clone();
            let automatic_goal = continuation.is_none()
                && matches!(
                    request
                        .action
                        .as_ref()
                        .and_then(|action| action.action.as_ref()),
                    Some(pb::conversation_action::Action::GoalContinuationAction(_))
                );
            let _goal_guard = if automatic_goal {
                let guard = registry
                    .claim_goal(
                        request
                            .conversation_id
                            .as_deref()
                            .unwrap_or(handle.request_id()),
                    )
                    .await;
                if guard.is_none() {
                    let _ = handle
                        .command(TransportCommand::RunFinished {
                            generation: generation.id,
                            finish: RunFinish::Transport(TransportFinish::Acknowledged),
                        })
                        .await;
                    return;
                }
                guard
            } else {
                None
            };
            let supplied = generation.request.conversation_state.as_ref();
            let publish_idle = |selected| registry.publish_idle_checkpoint(
                &handle, reserved_conversation_id.as_str(), &blob_sync, supplied, selected,
            );
            let _completion_guard = if continuation.is_none() {
                match registry
                    .admit_background(handle.request_id(), &mut request)
                    .await
                {
                    Ok(background::Admission::New(guard)) => Some(guard),
                    Ok(background::Admission::Ordinary) => None,
                    result => {
                        let finish = match result {
                            Ok(
                                background::Admission::Ignored | background::Admission::Duplicate,
                            ) => {
                                if crate::cursor::checkpoint::subagents::has_updates(&request) {
                                    tokio::select! {
                                        biased;
                                        _ = generation.superseded.cancelled() => return,
                                        result = publish_idle(None) => match result {
                                            Ok(()) => TransportFinish::Acknowledged,
                                            Err(error) => TransportFinish::Failed(error),
                                        },
                                    }
                                } else {
                                    TransportFinish::Acknowledged
                                }
                            }
                            Err(error) => TransportFinish::Failed(error),
                            _ => unreachable!(),
                        };
                        let _ = handle
                            .command(TransportCommand::RunFinished {
                                generation: generation.id,
                                finish: RunFinish::Transport(finish),
                            })
                            .await;
                        return;
                    }
                }
            } else {
                None
            };
            let background_request = _completion_guard.is_some();
            let activate = |activation| {
                *generation.run.lock() = Some(run_handle.clone());
                registry.activate(
                    reserved_conversation_id.clone(),
                    reserved_run_id.clone(),
                    run_handle.clone(),
                    generation.finished.clone(),
                    superseded.clone(),
                    activation,
                )
            };
            // Validate client history before replacing another transport. Defer
            // background follow-ups until we can rule out /summarize.
            let mut inputs = None;
            let restore_goal = if continuation.is_none() {
                let prepare = async {
                    let wakeup = if automatic_goal {
                        // A wakeup can simply return the stored state without a model.
                        let goal = crate::cursor::goals::prepare_action(&mut request, &dependencies.store).await?;
                        if !matches!(goal, GoalAction::Run { .. }) {
                            return Ok(goal);
                        }
                        Some(goal)
                    } else {
                        None
                    };
                    let compacting = request.action.as_ref().and_then(|a| a.action.as_ref())
                        .is_some_and(compile::is_compaction) || pending_user(&mut request).is_some();
                    // Preflight may wait for history, attachments or context.
                    // Queue notifications behind the first foreground request
                    // on an idle conversation without interrupting an active one.
                    if !automatic_goal && !background_request {
                        activate(Activation::Prepare { compacting }).await;
                    }
                    let preflight = async {
                        // The parent's tool call distinguishes an intentional
                        // repeat from a retry of the same idless child. Let
                        // the first RunSSE contribute it before hashing input.
                        if generation.start == GenerationStart::Request
                            && is_idless_child(&request)
                            && handle.parent().is_none_or(|p| p.tool_call_id.is_none())
                            && !handle.wait_for_first_stream().await
                        {
                            return Err(crate::Error::Cancelled);
                        }
                        if let Some(id) = previous_final {
                            request.conversation_state = Some(crate::cursor::checkpoint::resume_final(
                                &dependencies.store, &blob_sync, supplied, id,
                            ).await?);
                        }
                        let parent_call = if generation.start == GenerationStart::Request {
                            blob_sync.parent_tool_call_id()
                        } else {
                            None
                        };
                        compile::preflight(
                            &mut request, &blob_sync, &context_sync, &dependencies.store,
                            parent_call.as_deref(),
                        ).await
                    };
                    inputs = Some(tokio::select! {
                        biased;
                        _ = generation.superseded.cancelled() => return Err(crate::Error::Cancelled),
                        _ = run_cancellation.cancelled() => return Err(crate::Error::Cancelled),
                        result = preflight => result?,
                    });
                    if let Some(goal) = wakeup {
                        return Ok(goal);
                    }
                    if let Some((user, notes)) = pending_user(&mut request) {
                        // Receive queued input on an idle conversation, but never
                        // interrupt a running owner for missing or invalid text.
                        if !background_request {
                            activate(Activation::AwaitText).await;
                        }
                        tokio::select! {
                            biased;
                            _ = generation.superseded.cancelled() => return Err(crate::Error::Cancelled),
                            _ = run_cancellation.cancelled() => return Err(crate::Error::Cancelled),
                            result = blob_sync.hydrate_user_messages(user, notes) => result?,
                        }
                    }
                    if !background_request {
                        let compacting = request.action.as_ref().and_then(|a| a.action.as_ref())
                            .is_some_and(compile::is_compaction);
                        if !activate(if compacting { Activation::Compact } else { Activation::Replace }).await {
                            return Err(crate::Error::Cancelled);
                        }
                    }
                    // Cancellation can settle the previous owner's tool round.
                    // Select any stored goal only after those writes have finished.
                    tokio::select! {
                        biased;
                        _ = generation.superseded.cancelled() => Err(crate::Error::Cancelled),
                        _ = run_cancellation.cancelled() => Err(crate::Error::Cancelled),
                        result = crate::cursor::goals::prepare_action(&mut request, &dependencies.store) => result,
                    }
                };
                match prepare.await {
                    Err(_) if generation.superseded.is_cancelled() => return,
                    Ok(GoalAction::Run { restore }) => restore,
                    result => {
                        let reply = match result {
                            Ok(GoalAction::Reply(state)) => handle.emit(&pb::AgentServerMessage {
                                message: Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(*state)),
                                ..Default::default()
                            }),
                            Ok(GoalAction::PublishStored(state)) => tokio::select! {
                                biased;
                                _ = generation.superseded.cancelled() => return,
                                result = publish_idle(Some(&state)) => result,
                            },
                            Err(error) => Err(error),
                            _ => unreachable!(),
                        };
                        let finish = match reply {
                            Ok(_) => TransportFinish::Acknowledged,
                            Err(crate::Error::Cancelled) => TransportFinish::Cancelled,
                            Err(error) => TransportFinish::Failed(error),
                        };
                        let _ = handle
                            .command(TransportCommand::RunFinished {
                                generation: generation.id,
                                finish: RunFinish::Transport(finish),
                            })
                            .await;
                        return;
                    }
                }
            } else {
                false
            };
            if (automatic_goal || continuation.is_some()) && !activate(Activation::IfIdle).await {
                let _ = handle
                    .command(TransportCommand::RunFinished {
                        generation: generation.id,
                        finish: RunFinish::Transport(TransportFinish::Acknowledged),
                    })
                    .await;
                return;
            }
            // Resolve inherited user identities before compiling any prepended
            // notes. A background notification only claims a Run below if idle.
            let mut pending = if background_request {
                Vec::new()
            } else {
                registry.inherit_pending(&reserved_conversation_id, &reserved_run_id).await
            };
            let inherit_user = !pending.is_empty() && continuation.is_none()
                && matches!(request.action.as_ref().and_then(|a| a.action.as_ref()),
                    Some(pb::conversation_action::Action::UserMessageAction(_)));
            let replaced_inputs = if inherit_user {
                super::super::reconcile_user_input(&mut pending, &mut request)
            } else {
                Vec::new()
            };
            // A local goal can live on a presentation older than the final
            // tool settlement. Only an automatic wakeup selects its history.
            // An ordinary request without client state still uses the local head.
            let local_goal = if restore_goal && !automatic_goal {
                request.conversation_state.take().and_then(|state| state.goal_state)
            } else {
                None
            };
            let mut checkpoint = CheckpointBuilder::new(
                dependencies.store.clone(),
                blob_sync.clone(),
                request.conversation_state.clone(),
            );
            if local_goal.is_some() {
                checkpoint.restore_goal(local_goal);
            }
            let prepared = if let Some((mut prepared, mut context)) = continuation {
                // An internal continuation has no new client mode/permission
                // snapshot. Keep native approval instead of reusing an old allow
                // configuration. Client Resume/background requests are compiled
                // separately from their current RequestContext.
                context.exec.auto_review = None;
                prepared.run_id = reserved_run_id.clone();
                // Detached results arrive via inherit_pending, just like queued
                // user input. Never reuse the previous Run's initial messages.
                prepared.initial_messages.clear();
                prepared.action = crate::model::RunAction::Resume {
                    pending_tool_round: None,
                };
                context.turn_users.clear();
                context.background_completion = false;
                if context.compacting {
                    // The manual summary has a separate, tool-free prompt.
                    prepared.prompt.clone_from(&context.checkpoint_prompt);
                    context.compacting = false;
                }
                tokio::select! {
                    biased;
                    _ = generation.superseded.cancelled() => return,
                    _ = run_cancellation.cancelled() => Err(crate::Error::Cancelled),
                    base = dependencies.store.ensure_conversation(&prepared.conversation_id) => base.map(|checkpoint| {
                        prepared.base_checkpoint_id = checkpoint;
                        context.presentation_base = checkpoint;
                        (prepared, context)
                    }),
                }
            } else {
                tokio::select! {
                    biased;
                    _ = generation.superseded.cancelled() => return,
                    _ = run_cancellation.cancelled() => Err(crate::Error::Cancelled),
                    prepared = compile::prepare(
                        handle.request_id(),
                        &mut request,
                        inputs.expect("client Run passed preflight"),
                        compile::PrepareDependencies {
                            inherit_user,
                            can_report: generation.tool_runtime.cli_reporter.is_some(),
                            parent: if generation.start == GenerationStart::Request { handle.parent() } else { None },
                            supports_image_generation: generation.tools.supports_image_generation(),
                            compiler: &dependencies.compiler,
                            store: &dependencies.store,
                            plugins: dependencies.plugins.as_ref(),
                            checkpoint: &mut checkpoint,
                            blob_sync: &blob_sync,
                            local_rules_dir: dependencies.local_rules_dir.as_deref(),
                        },
                    ) => prepared,
                }
            };
            // Recover before spawning the checkpoint worker so omitted client state
            // cannot erase compacted todos or the project's sent-message turns.
            let prepared = match prepared {
                Ok(prepared) if restore_goal && automatic_goal => tokio::select! {
                    biased;
                    _ = generation.superseded.cancelled() => return,
                    _ = run_cancellation.cancelled() => Err(crate::Error::Cancelled),
                    result = crate::cursor::checkpoint::publish_missing(
                        &dependencies.store, &blob_sync, supplied,
                        request.conversation_state.as_ref().expect("selected goal checkpoint"),
                    ) => result.map(|()| prepared),
                },
                Ok(prepared) if request.conversation_state.is_none() => tokio::select! {
                    biased;
                    _ = generation.superseded.cancelled() => return,
                    _ = run_cancellation.cancelled() => Err(crate::Error::Cancelled),
                    result = checkpoint.restore_local_presentation(prepared.1.presentation_base) => result.map(|()| prepared),
                },
                result => result,
            };
            let (mut prepared, mut context) = match prepared {
                Ok(prepared) => prepared,
                Err(error) => {
                    if generation.superseded.is_cancelled() {
                        return;
                    }
                    tracing::error!(
                        request_id = handle.request_id(),
                        %error,
                        "failed to prepare Cursor Run"
                    );
                    let _ = handle
                        .command(TransportCommand::RunFinished {
                            generation: generation.id,
                            finish: RunFinish::Transport(
                                if matches!(error, crate::Error::Cancelled) {
                                    TransportFinish::Cancelled
                                } else {
                                    TransportFinish::Failed(error)
                                },
                            ),
                        })
                        .await;
                    return;
                }
            };
            prepared.run_id = reserved_run_id.clone();
            // Use the selected branch's filtered notes, not the unprocessed
            // bubbles in the original wire request.
            let kickoff = request.action.as_ref().and_then(|a| a.action.as_ref());
            if let Some(pb::conversation_action::Action::UserMessageAction(action)) =
                kickoff.filter(|_| context.kickoff_replay.is_some())
            {
                if let Some(input) = super::super::inputs::idless_child_input(action, blob_sync.replay_ids(), context.mode) {
                    generation.inputs.remember_child_input(generation.tasks.owner, input);
                }
            }
            if context.background_completion {
                if prepared.initial_messages.is_empty() {
                    if !generation.superseded.is_cancelled() {
                        let _ = handle
                            .command(TransportCommand::RunFinished {
                                generation: generation.id,
                                finish: RunFinish::Transport(TransportFinish::Acknowledged),
                            })
                            .await;
                    }
                    return;
                }
                let event_id = prepared
                    .initial_messages
                    .first()
                    .and_then(|message| message.runtime_event_id.clone())
                    .unwrap_or_else(|| format!("background:{}", prepared.run_id));
                match registry
                    .deliver(
                        &prepared.conversation_id,
                        CompiledMessages {
                            event_id,
                            target_run_id: None,
                            messages: prepared.initial_messages.clone(),
                            delivery: MessageDelivery::BackgroundCompletion,
                            turn_users: std::mem::take(&mut context.turn_users),
                        },
                    )
                    .await
                {
                    CommandResult::Applied | CommandResult::Duplicate => {
                        if !generation.superseded.is_cancelled() {
                            let _ = handle
                                .command(TransportCommand::RunFinished {
                                    generation: generation.id,
                                    finish: RunFinish::Transport(TransportFinish::Acknowledged),
                                })
                                .await;
                        }
                        return;
                    }
                    CommandResult::RunClosing => {
                        prepared.initial_messages.clear();
                        tokio::select! {
                            biased;
                            _ = generation.superseded.cancelled() => return,
                            _ = registry.wait_until_idle(&prepared.conversation_id) => {}
                        }
                    }
                    CommandResult::RunEnded => {
                        prepared.initial_messages.clear();
                    }
                    CommandResult::StaleTarget => {
                        if !generation.superseded.is_cancelled() {
                            let _ = handle
                                .command(TransportCommand::RunFinished {
                                    generation: generation.id,
                                    finish: RunFinish::Transport(TransportFinish::Acknowledged),
                                })
                                .await;
                        }
                        return;
                    }
                }
                if !activate(Activation::IfIdle).await {
                    let _ = handle
                        .command(TransportCommand::RunFinished {
                            generation: generation.id,
                            finish: RunFinish::Transport(TransportFinish::Acknowledged),
                        })
                        .await;
                    return;
                }
                pending = registry.inherit_pending(&prepared.conversation_id, &prepared.run_id).await;
            }
            let mut pending = pending.into_iter().map(|batch| batch.input).collect::<Vec<_>>();
            // User requests selected their branch before importing history.
            // Background and continuation runs can only do so after activation.
            if !pending.is_empty() {
                let inherited = async {
                    if !inherit_user {
                        prepared.base_checkpoint_id = checkpoint.inherit_pending(
                            &prepared.conversation_id, prepared.base_checkpoint_id,
                        ).await?;
                    }
                    let delivered = super::super::reconcile_pending_turns(
                        &mut pending, checkpoint.presentation(), &prepared.model.model_id,
                    )?;
                    if !delivered.is_empty() {
                        registry.confirm_initial_messages(&prepared.conversation_id, &prepared.run_id, &delivered).await;
                    }
                    Ok(())
                };
                let inherited = tokio::select! {
                    biased;
                    _ = generation.superseded.cancelled() => return,
                    _ = run_cancellation.cancelled() => Err(crate::Error::Cancelled),
                    result = inherited => result,
                };
                if let Err(error) = inherited {
                    let finish = if matches!(error, crate::Error::Cancelled) {
                        TransportFinish::Cancelled
                    } else {
                        TransportFinish::Failed(error)
                    };
                    let _ = handle.command(TransportCommand::RunFinished {
                        generation: generation.id,
                        finish: RunFinish::Transport(finish),
                    }).await;
                    return;
                }
            }
            // A promoted action still belongs to Cursor's unprocessed list.
            // Capture only its own user, before prepending inherited batches.
            let follow_up_id = if generation.start == GenerationStart::FollowUp && !context.compacting {
                context.turn_users.first().map(|user| user.message_id.clone())
            } else {
                None
            };
            // Inherited batches precede this Run's own input. A background
            // request also takes this path when it acquires an idle parent.
            let mut turn_users = pending.iter()
                .flat_map(|batch| batch.turn_users.iter().cloned())
                .collect::<Vec<_>>();
            turn_users.append(&mut context.turn_users);
            context.turn_users = turn_users;
            checkpoint.set_project_root(context.exec.project_root);
            checkpoint.set_system_prompt(prepared.model.system_prompt.clone());
            checkpoint.configure(
                prepared.model.model_id.clone(),
                prepared.model.context_window_tokens,
                context.checkpoint_prompt.instructions.clone(),
                context.checkpoint_prompt.tools.clone(),
                context.dynamic_tools.keys().cloned().collect(),
                context.turn_users.clone(),
            );
            let restore_inputs = async {
                let base = prepared.base_checkpoint_id;
                let store = &dependencies.store;
                let messages = store.load_checkpoint_messages(base).await?;
                // A compacted branch still owns acknowledgements for inputs
                // that have left the model's active history.
                let archived = if messages.iter().any(crate::model::CanonicalMessage::is_summary) {
                    store.archived_runtime_events(base).await?
                } else {
                    Vec::new()
                };
                // Without a new input the engine can replace the history before
                // publishing any checkpoint on this connection.
                if request.conversation_state.is_none()
                    && context.presentation_base == base
                    && pending.is_empty()
                    && prepared.initial_messages.is_empty()
                    && matches!(prepared.action, crate::model::RunAction::Compact
                        | crate::model::RunAction::Resume { pending_tool_round: None })
                {
                    checkpoint.complete_summary_source(base, &messages).await?;
                }
                checkpoint.seed_goals(&messages);
                generation.inputs.restore(&messages, &archived);
                crate::Result::Ok(())
            };
            let restored = tokio::select! {
                biased;
                _ = generation.superseded.cancelled() => return,
                _ = run_cancellation.cancelled() => Err(crate::Error::Cancelled),
                result = restore_inputs => result,
            };
            if let Err(error) = restored {
                let finish = if matches!(error, crate::Error::Cancelled) {
                    TransportFinish::Cancelled
                } else {
                    TransportFinish::Failed(error)
                };
                let _ = handle
                    .command(TransportCommand::RunFinished {
                        generation: generation.id,
                        finish: RunFinish::Transport(finish),
                    })
                    .await;
                return;
            }
            if generation.superseded.is_cancelled() {
                return;
            }

            let run_id = prepared.run_id.clone();
            let conversation_id = prepared.conversation_id.clone();
            if run_cancellation.is_cancelled() {
                let _ = handle
                    .command(TransportCommand::RunFinished {
                        generation: generation.id,
                        finish: RunFinish::Transport(TransportFinish::Cancelled),
                    })
                    .await;
                return;
            }
            let mut messages = pending
                .into_iter()
                .flat_map(|pending| pending.messages)
                .collect::<Vec<_>>();
            messages.extend(prepared.initial_messages);
            generation.inputs.remember_prepended(&messages);
            prepared.initial_messages = messages;
            let Some(runtime_actions) = generation.preparing.lock().take() else {
                // The transport already closed or replaced this preparation.
                return;
            };
            let cancellation = run_handle.cancellation();
            *generation.prepared.lock() = Some((prepared.clone(), context.clone()));
            let engine = RunEngine::new(
                dependencies.store.clone(),
                dependencies.provider.clone(),
                dependencies.compiler.compaction_prompts_dir(),
            )
            .with_agent_reports(generation.tool_runtime.cli_tasks.is_some())
            .with_compaction_prompt_override(context.compaction_prompt_override.clone());
            if let Some(child) = generation.child() {
                child.activate(&run_id, &request, &generation.runtime_actions);
            }
            let core_run =
                tokio::spawn(async move { engine.run(prepared, port, cancellation).await });
            let output = ConversationOutput::new(
                handle.clone(),
                dependencies.store.clone(),
                context,
                core,
                run_handle,
                registry.clone(),
                ConversationOutputDependencies {
                    superseded,
                    user_stop: generation.user_stop.clone(),
                    tools: generation.tools.clone(),
                    results,
                    runtime_actions,
                    forwarding_input: generation.forwarding_input.clone(),
                    compiler: dependencies.compiler.clone(),
                    blob_sync,
                    context_sync,
                    checkpoint,
                    tool_runtime: generation.tool_runtime.clone(),
                    tasks: generation.tasks.clone(),
                    inputs: generation.inputs.clone(),
                    replaced_inputs,
                },
            );
            let mut finish = match output.run(follow_up_id, generation.committed.clone()).await {
                Ok((finish, context)) => {
                    // Internal continuations inherit the latest native execution
                    // restrictions, not the snapshot from the original Run start.
                    if let Some((_, saved_context)) = generation.prepared.lock().as_mut() {
                        *saved_context = context;
                    }
                    finish
                }
                Err(error) => {
                    if generation.superseded.is_cancelled() {
                        RunFinish::Transport(TransportFinish::Cancelled)
                    } else {
                        tracing::error!(
                            request_id = handle.request_id(),
                            %error,
                            "Cursor session failed"
                        );
                        RunFinish::Transport(TransportFinish::Failed(error))
                    }
                }
            };
            let _ = core_run.await;
            if let Err(error) = registry
                .release(&conversation_id, &run_id, &handle, &generation.inputs, &mut finish)
                .await
            {
                finish = RunFinish::Transport(TransportFinish::Failed(error));
            }
            if generation
                .run
                .lock()
                .as_ref()
                .is_some_and(|run| run.run_id() == &run_id)
            {
                *generation.run.lock() = None;
            }
            if !generation.superseded.is_cancelled() {
                let _ = handle
                    .command(TransportCommand::RunFinished {
                        generation: generation.id,
                        finish,
                    })
                    .await;
            }
        }
        .await;
        registry
            .forget(&reserved_conversation_id, &reserved_run_id)
            .await;
        if generation
            .run
            .lock()
            .as_ref()
            .is_some_and(|run| run.run_id() == &reserved_run_id)
        {
            *generation.run.lock() = None;
        }
    });
}
