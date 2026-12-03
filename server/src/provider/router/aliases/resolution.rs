//! Resolves candidate inference options once, before this Run budgets history.
use super::*;
use crate::model::{ModelRunState, ModelSpec, ResolvedModelGroup, ResolvedModelTarget};

pub(crate) async fn resolve_alias_model(
    store: &Store,
    plugins: &PluginRegistry,
    mut model: ModelSpec,
    conversation_id: &str,
    run: &ModelRunState,
) -> Result<ModelSpec> {
    let plan = run
        .group
        .get_or_try_init(|| build_plan(store, plugins, &model, conversation_id))
        .await?;
    if plan.model.model_id != model.model_id {
        return Err(Error::Config("a Run cannot change its model group".into()));
    }
    model.display_name = plan.model.display_name.clone();
    model.context_window_tokens = min_option(
        model.context_window_tokens,
        plan.model.context_window_tokens,
    );
    model.max_output_tokens = min_option(model.max_output_tokens, plan.model.max_output_tokens);
    model.strip_images |= plan.model.strip_images;
    model.inherit_model_options = false;
    Ok(model)
}

async fn build_plan(
    store: &Store,
    plugins: &PluginRegistry,
    requested: &ModelSpec,
    conversation_id: &str,
) -> Result<ResolvedModelGroup> {
    let alias = store
        .alias(&requested.model_id)
        .await?
        .ok_or_else(|| Error::Config(format!("unknown model group: {}", requested.model_id)))?;
    if !alias.config.enabled {
        return Err(Error::Config("model group is disabled".into()));
    }
    let mut model = requested.clone();
    model.display_name = Some(alias.config.display_name);
    let mut targets = Vec::new();
    for target in alias.config.targets.iter().filter(|target| target.enabled) {
        let source = match &target.source {
            AliasSource::Api {
                model_hash: Some(hash),
            } if store.model(hash).await?.is_some() => hash,
            AliasSource::Plugin { model_id } if matches!(plugins.model_descriptor(model_id).await, Ok(descriptor) if descriptor.enabled) => {
                model_id
            }
            _ => continue,
        };
        let mut input = requested.clone();
        input.model_id = source.clone();
        input.display_name = None;
        input.system_prompt = None;
        // Even an explicit summary/approval request must discover the source's
        // capacity. Its inference options remain explicit after that lookup.
        input.inherit_model_options = true;
        input.max_output_tokens = None;
        let mut selected = resolve_model(store, plugins, input, conversation_id).await?;
        selected.max_output_tokens =
            min_option(selected.max_output_tokens, requested.max_output_tokens);
        selected.context_window_tokens = min_option(
            selected.context_window_tokens,
            requested.context_window_tokens,
        );
        if !requested.inherit_model_options {
            // Auxiliary calls with explicit options do not opt into per-model prompts.
            selected.system_prompt = requested.system_prompt.clone();
            selected.reasoning = requested.reasoning.clone();
            selected.extra_params = requested.extra_params.clone();
            selected.latency = requested.latency.clone();
        }
        if let AliasSource::Plugin { .. } = &target.source {
            selected.strip_images |= !plugins.model_descriptor(source).await?.images;
        }
        model.context_window_tokens =
            min_option(model.context_window_tokens, selected.context_window_tokens);
        model.max_output_tokens = min_option(model.max_output_tokens, selected.max_output_tokens);
        model.strip_images |= selected.strip_images;
        targets.push(ResolvedModelTarget {
            target_id: target
                .id
                .clone()
                .ok_or_else(|| Error::Store("model group target has no ID".into()))?,
            model: selected,
        });
    }
    if targets.is_empty() {
        return Err(exhausted("model group has no available targets".into()));
    }
    model.inherit_model_options = false;
    Ok(ResolvedModelGroup { model, targets })
}
