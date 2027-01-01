//! Bounded group candidate routing through the existing single-model adapters.
use super::*;
use crate::alias::AliasSource;
mod resolution;
pub(super) use resolution::resolve_alias_model;

impl ProviderRouter {
    pub(super) fn stream_alias(
        &self,
        mut invocation: ModelInvocation,
        cancellation: CancellationToken,
    ) -> ProviderStream {
        let router = self.clone();
        Box::pin(async_stream::try_stream! {
            if cancellation.is_cancelled() { Err(Error::Cancelled)?; }
            let alias_id = invocation.request.model.model_id.clone();
            let alias = router.store.alias(&alias_id).await?
                .ok_or_else(|| Error::Config(format!("unknown model group: {alias_id}")))?;
            invocation.request.model = resolve_alias_model(
                &router.store,
                &router.plugins,
                invocation.request.model.clone(),
                &invocation.conversation_id,
                &invocation.call_state.run,
            ).await?;
            let plan = invocation.call_state.run.group.get().expect("resolved model group");
            if !alias.config.enabled {
                Err(Error::Config(format!("model group is disabled: {alias_id}")))?;
            }
            let preference = router.store.alias_preference(&invocation.conversation_id, &alias.id).await?;
            let mut targets = alias.config.targets.iter()
                .filter(|target| target.enabled)
                .filter(|target| plan.targets.iter().any(|planned| target.id.as_deref() == Some(planned.target_id.as_str()) && match &target.source {
                    AliasSource::Api { model_hash } => model_hash.as_ref() == Some(&planned.model.model_id),
                    AliasSource::Plugin { model_id } => model_id == &planned.model.model_id,
                }))
                .filter(|target| match &target.source { AliasSource::Api { model_hash } => model_hash.is_some(), AliasSource::Plugin { .. } => true })
                .collect::<Vec<_>>();
            if let Some(preferred) = preference.as_deref().filter(|_| alias.config.sticky && alias.config.return_mode == crate::alias::ReturnMode::NewSessions) {
                targets.sort_by_key(|target| (target.id.as_deref() != Some(preferred), 0_u8));
            }
            let existing_binding = invocation.call_state.run.binding();
            if let Some(binding) = existing_binding.as_ref() {
                if binding.alias_id == alias.id {
                    targets.retain(|target| target.id.as_deref() == Some(binding.target_id.as_str()));
                } else {
                    Err(Error::Config("a Run cannot change its model group".into()))?;
                }
            }
            if targets.is_empty() {
                Err(exhausted(format!("model group has no available targets: {alias_id}")))?;
            }
            let mut last_error = None;
            let settings = router.store.alias_settings().await?;
            for target in targets {
                if cancellation.is_cancelled() { Err(Error::Cancelled)?; }
                let target_id = target.id.as_deref().ok_or_else(|| Error::Provider("model group target has no ID".into()))?.to_owned();
                let source_model = match &target.source {
                    AliasSource::Api { model_hash: Some(hash) } => hash.clone(),
                    AliasSource::Plugin { model_id } => model_id.clone(),
                    _ => continue,
                };
                // Check even if all candidates are cooling and no HTTP client
                // would otherwise be acquired to notice a proxy change.
                let route = router.clients.proxy_route().await;
                if existing_binding.is_none() && router.alias_health.cooling(&source_model, route) { continue; }
                if let AliasSource::Plugin { model_id } = &target.source {
                    if !matches!(router.plugins.model_descriptor(model_id).await, Ok(model) if model.enabled) { continue; }
                }
                let health_generation = router.alias_health.begin(&source_model);
                let mut routed = invocation.clone();
                routed.call_id = format!("{}:alias:{}", invocation.call_id, target_id);
                let mut selected = match &existing_binding {
                    Some(binding) => binding.model.clone(),
                    None => plan.targets.iter().find(|planned| planned.target_id == target_id).expect("planned target").model.clone(),
                };
                selected.max_output_tokens = min_option(selected.max_output_tokens, invocation.request.model.max_output_tokens);
                selected.context_window_tokens = min_option(selected.context_window_tokens, invocation.request.model.context_window_tokens);
                if invocation.call_state.auxiliary {
                    if let Some(config) = &invocation.request.model.system_prompt {
                        selected.system_prompt = Some(config.clone());
                    }
                    selected.reasoning = invocation.request.model.reasoning.clone();
                    selected.extra_params = invocation.request.model.extra_params.clone();
                    selected.latency = invocation.request.model.latency.clone();
                }
                selected.strip_images |= invocation.request.model.strip_images;
                selected.inherit_model_options = false;
                routed.request.model = selected.clone();
                let connection = Arc::new(crate::network::ConnectionAttempt::new(Duration::from_secs(settings.connect_timeout_seconds)));
                routed.call_state = invocation.call_state.candidate(&target_id).with_alias_attempt(crate::model::ModelAliasCall {
                    group_call_id: format!("{}:{}", invocation.run_id, invocation.provider_call_index),
                    alias_id: alias.id.clone(), alias_name: alias.config.display_name.clone(), target_id: target_id.clone(),
                    attempt_index: invocation.call_state.alias_attempt_count.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
                }, connection.clone());
                let attempt_token = cancellation.child_token();
                let attempt_guard = attempt_token.clone().drop_guard();
                let mut stream = router.stream(routed, attempt_token);
                let mut buffered = Vec::new();
                let mut emitted = false;
                let mut completed = false;
                let mut error = None;
                let deadline = tokio::time::Instant::now() + Duration::from_secs(settings.first_token_timeout_seconds);
                loop {
                    let event = tokio::select! {
                        biased;
                        _ = cancellation.cancelled() => Some(Err(Error::Cancelled)),
                        _ = tokio::time::sleep_until(deadline), if !emitted => Some(Err(crate::provider::failure::ProviderFailure::timeout(Some(&connection), "model group first response timed out").into())),
                        event = stream.next() => event,
                    };
                    let Some(event) = event else { break; };
                    match event {
                        Ok(event) => {
                            if completed {
                                Err(Error::Protocol("provider emitted an event after completion".into()))?;
                            }
                            if matches!(event, crate::provider::ModelEvent::Done(_)) { completed = true; }
                            let starts_output = crate::provider::is_valid_response_event(&event) || completed;
                            buffered.push(event);
                            if buffered.len() > 128 {
                                error = Some(Error::Protocol("too many events before provider content".into()));
                                break;
                            }
                            if !emitted && starts_output {
                                if cancellation.is_cancelled() { Err(Error::Cancelled)?; }
                                let binding = crate::model::ModelBinding {
                                    alias_id: alias.id.clone(), target_id: target_id.clone(),
                                    model: selected.clone(),
                                };
                                // Auxiliary caps may differ from the foreground request.
                                if existing_binding.is_none() { invocation.call_state.run.bind(binding)?; }
                                if alias.config.sticky && !invocation.call_state.auxiliary {
                                    router.store.record_alias_preference(&invocation.conversation_id, &invocation.run_id, &alias.id, &target_id).await?;
                                }
                                if cancellation.is_cancelled() { Err(Error::Cancelled)?; }
                                emitted = true;
                                for event in buffered.drain(..) { yield event; }
                            } else if emitted {
                                yield buffered.pop().expect("buffered event");
                            }
                        }
                        Err(candidate_error) => {
                            error = Some(candidate_error);
                            break;
                        }
                    }
                }
                drop(attempt_guard);
                drop(stream);
                if cancellation.is_cancelled() { Err(Error::Cancelled)?; }
                if let Some(candidate_error) = error {
                    router.alias_health.finish(&source_model, health_generation, connection.route(), Some(&candidate_error), &settings);
                    if emitted || existing_binding.is_some() || !is_failover_error(&candidate_error) {
                        Err(candidate_error)?;
                    } else {
                        last_error = Some(candidate_error);
                        continue;
                    }
                }
                if completed {
                    router.alias_health.finish(&source_model, health_generation, None, None, &settings);
                    return;
                }
                last_error = Some(Error::Provider("provider ended before a response".into()));
            }
            Err(exhausted(last_error.map_or_else(|| "all model group targets are unavailable or cooling down".into(), |error| error.to_string())))?;
        })
    }
}

fn is_failover_error(error: &Error) -> bool {
    crate::provider::failure::failover_kind(error).is_some()
}

fn min_option(current: Option<u64>, next: Option<u64>) -> Option<u64> {
    match (current, next) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (None, value) | (value, None) => value,
    }
}

fn exhausted(message: String) -> Error {
    crate::provider::failure::ProviderFailure {
        kind: crate::provider::failure::FailureKind::Exhausted,
        message,
        retry_after_seconds: None,
        tool_hint: String::new(),
    }
    .into()
}
