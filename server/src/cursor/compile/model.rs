//! Resolves Cursor model selections to configured provider models.
use crate::{
    cursor::protocol::proto::agent::v1 as pb,
    cursor::tools::runtime::{subagent_key, SubagentModel},
    model::{parse_token_count, ModelLatency, ModelSpec},
    Error, Result,
};
use std::collections::{BTreeMap, BTreeSet};

pub fn requested_model(request: &pb::AgentRunRequest) -> Result<ModelSpec> {
    let id = request
        .selected_model_id()
        .ok_or_else(|| Error::Protocol("Cursor Run does not select a model".into()))?;
    let mut spec = ModelSpec::new(id);
    if let Some(details) = request.model_details.as_ref() {
        spec.display_name =
            (!details.display_name.is_empty()).then(|| details.display_name.clone());
        spec.reasoning.enabled = details.thinking_details.is_some();
    }
    if let Some(requested) = request.requested_model.as_ref() {
        apply_parameters(&mut spec, requested)?;
    }
    Ok(spec)
}

pub fn overrides(request: &pb::AgentRunRequest) -> Result<BTreeMap<String, SubagentModel>> {
    use pb::subagent_model_override::Selection;
    let mut overrides = BTreeMap::new();
    for value in &request.subagent_model_overrides {
        let kind = subagent_key(&value.subagent_type);
        let selection = match value.selection.as_ref() {
            Some(Selection::Model(model)) if model.model_id == "default" => SubagentModel::Inherit,
            Some(Selection::Model(model)) if !model.model_id.is_empty() => {
                apply_parameters(&mut ModelSpec::new(&model.model_id), model)?;
                SubagentModel::Model {
                    id: model.model_id.clone(),
                    parameters: model.parameters.clone(),
                }
            }
            Some(Selection::Inherit(true)) => SubagentModel::Inherit,
            Some(Selection::Disabled(true)) => SubagentModel::Disabled,
            _ => {
                return Err(Error::Protocol(format!(
                    "Cursor subagent model override {kind} has no active selection"
                )))
            }
        };
        if overrides.insert(kind.to_owned(), selection).is_some() {
            return Err(Error::Protocol(format!(
                "duplicate Cursor subagent model override for {kind}"
            )));
        }
    }
    Ok(overrides)
}

pub(super) fn selected_subagents(request: &pb::AgentRunRequest) -> Vec<&str> {
    request
        .selected_subagent_models
        .iter()
        .map(|model| model.model_id.as_str())
        .chain(
            request
                .selected_subagent_model_details
                .iter()
                .map(|model| model.model_id.as_str()),
        )
        .collect()
}

/// Independent aliases do not belong to the local model catalog.
pub(super) async fn has_hidden_selection(
    request: &pb::AgentRunRequest,
    store: &crate::store::Store,
    model: &ModelSpec,
    subagent_model_overrides: &BTreeMap<String, SubagentModel>,
) -> Result<bool> {
    let catalog = store.cursor_model_catalog().await?;
    let mut selected = selected_subagents(request);
    selected.push(&model.model_id);
    for selection in subagent_model_overrides.values() {
        if let SubagentModel::Model { id, .. } = selection {
            selected.push(id);
        }
    }
    for id in selected {
        if catalog
            .all
            .iter()
            .any(|configured| configured.model_hash == id)
            && !catalog
                .published
                .iter()
                .any(|configured| configured.model_hash == id)
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn apply_parameters(spec: &mut ModelSpec, model: &pb::RequestedModel) -> Result<()> {
    spec.reasoning.enabled |= model.max_mode;
    if let Some(fast) = model.fast_parameter() {
        spec.latency = if parse_bool(fast)? {
            ModelLatency::Fast
        } else {
            ModelLatency::Standard
        };
    }
    for parameter in &model.parameters {
        match parameter.id.as_str() {
            "effort" | "reasoning" => {
                let effort = parameter.value.trim();
                if effort.eq_ignore_ascii_case("disabled") || effort.eq_ignore_ascii_case("none") {
                    // Treat an explicit off selection as no reasoning. OpenAI-
                    // compatible endpoints accept "none", not "disabled".
                    spec.reasoning.effort = Some("none".into());
                    spec.reasoning.enabled = false;
                } else if !effort.is_empty() {
                    spec.reasoning.effort = Some(effort.into());
                    spec.reasoning.enabled = true;
                }
            }
            "thinking" => {
                let enabled = parse_bool(parameter)?;
                if spec.reasoning.effort.is_none() {
                    spec.reasoning.enabled |= enabled;
                }
            }
            "context" => {
                let tokens = parse_token_count(&parameter.value).ok_or_else(|| {
                    Error::Protocol(format!(
                        "invalid Cursor context token count: {}",
                        parameter.value
                    ))
                })?;
                // Zero conveys no window and would force even an empty turn to compact.
                if tokens > 0 {
                    spec.context_window_tokens = Some(tokens);
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn parse_bool(parameter: &pb::requested_model::ModelParameterValue) -> Result<bool> {
    match parameter.value.as_str() {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err(Error::Protocol(format!(
            "invalid Cursor boolean model parameter {}={}",
            parameter.id, parameter.value
        ))),
    }
}

/// Cursor can send just the IDs of the models selected for a review. Resolve
/// only those IDs and explicit role settings, reading each plugin catalog once.
pub(super) async fn selected_model_names(
    request: &pb::AgentRunRequest,
    overrides: &BTreeMap<String, SubagentModel>,
    store: &crate::store::Store,
    plugins: Option<&crate::plugin::PluginRegistry>,
) -> Result<BTreeMap<String, String>> {
    let mut selected: BTreeSet<_> = selected_subagents(request).into_iter().collect();
    selected.extend(overrides.values().filter_map(|selection| match selection {
        SubagentModel::Model { id, .. } => Some(id.as_str()),
        _ => None,
    }));
    let mut names = BTreeMap::new();
    if selected.is_empty() {
        return Ok(names);
    }
    names.extend(
        store
            .models()
            .await?
            .into_iter()
            .filter(|model| selected.contains(model.model_hash.as_str()))
            .map(|model| (model.model_hash, model.display_name)),
    );
    if selected
        .iter()
        .any(|id| id.starts_with(crate::alias::ALIAS_ID_PREFIX))
    {
        names.extend(
            store
                .aliases()
                .await?
                .into_iter()
                .filter(|alias| alias.config.enabled && selected.contains(alias.id.as_str()))
                .map(|alias| (alias.id, alias.config.display_name)),
        );
    }
    if let Some(plugins) = plugins {
        let providers = selected
            .iter()
            .filter_map(|id| crate::plugin::parse_model_id(id))
            .map(|(plugin, provider, _)| (plugin, provider))
            .collect::<BTreeSet<_>>();
        for (plugin, provider) in providers {
            // An unreadable label must not block a Run or change its routing.
            if let Ok(saved) = plugins.saved_model_names(plugin, provider).await {
                names.extend(
                    saved
                        .into_iter()
                        .filter(|(id, _)| selected.contains(id.as_str())),
                );
            }
        }
    }
    Ok(names)
}

/// Projects only model identity into the append-only context, never credentials.
/// Keep the Task schema stable when the client's selected models change.
pub(super) fn subagent_model_context(
    request: &pb::AgentRunRequest,
    local_model_names: &BTreeMap<String, String>,
    overrides: &BTreeMap<String, SubagentModel>,
) -> String {
    let mut models = std::collections::BTreeMap::<&str, &str>::new();
    for model in &request.selected_subagent_models {
        if !model.model_id.is_empty() {
            models.entry(&model.model_id).or_default();
        }
    }
    for details in &request.selected_subagent_model_details {
        if !details.model_id.is_empty() {
            models
                .entry(&details.model_id)
                .and_modify(|name| {
                    if !details.display_name.is_empty()
                        && (name.is_empty() || details.display_name.as_str() < *name)
                    {
                        *name = &details.display_name;
                    }
                })
                .or_insert(&details.display_name);
        }
    }
    // Cursor sends local model hashes without labels. Resolve only identities
    // present in this request; never advertise unrelated local configurations.
    for (id, name) in &mut models {
        if let Some(local_name) = local_model_names.get(*id).filter(|name| !name.is_empty()) {
            *name = local_name;
        }
    }
    let mut configured = BTreeMap::new();
    for (kind, selection) in overrides {
        let setting = match selection {
            SubagentModel::Automatic(id) => serde_json::json!({"mode":"automatic","model_id":id}),
            SubagentModel::Model { id, .. } => serde_json::json!({
                "mode":"configured", "model_id":id,
                "display_name":local_model_names.get(id).map(String::as_str)
                    .or_else(|| models.get(id.as_str()).copied()).unwrap_or_default()
            }),
            SubagentModel::Inherit => serde_json::json!({"mode":"inherit_parent"}),
            SubagentModel::Disabled => serde_json::json!({"mode":"disabled"}),
        };
        configured.insert(kind, setting);
    }
    let data =
        serde_json::json!({"client_selected_models":models, "cursor_settings_by_type":configured});
    // Escape markup delimiters in client labels without serializing credential fields.
    let data = data
        .to_string()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!("<subagent_models>\nCursor-supplied model IDs mapped to display names (local BYOK names resolve local IDs), and effective settings keyed by subagent_type. An empty map means no model list was supplied, not that subagents are unavailable. An empty display name means the label is unknown, not that the model is unavailable. When the user names a model, match its display name and pass the corresponding map key as Task.model, never a guessed ID or display name. Use inherit by default. For a new subagent, an explicit Task.model takes precedence over the Cursor setting. If Task.model is omitted or inherit, use the setting for that type only (default type generalPurpose). Automatic selects a lower-priced model for a new Explore task only. An absent entry or inherit_parent uses the parent model. A disabled entry prevents launching that type even with an explicit model. A different configured model is a default, not a conflict; honor the user's explicitly requested model without silently substituting another model. This latest selection policy supersedes older model-selection instructions in the conversation.\n{data}\n</subagent_models>")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_requested_id_uses_the_same_model_as_bidi_and_keeps_options() {
        let mut request = pb::AgentRunRequest {
            requested_model: Some(pb::RequestedModel {
                parameters: vec![pb::requested_model::ModelParameterValue {
                    id: "reasoning".into(),
                    value: "high".into(),
                }],
                ..Default::default()
            }),
            model_details: Some(pb::ModelDetails {
                model_id: "alias:group".into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let model = requested_model(&request).unwrap();
        assert_eq!(model.model_id, "alias:group");
        assert_eq!(model.reasoning.effort.as_deref(), Some("high"));
        request.model_details = None;
        assert!(requested_model(&request).is_err());
    }

    #[test]
    fn repeated_fast_options_use_the_first_value_like_cursor() {
        for (values, latency) in [
            (["true", "false"], ModelLatency::Fast),
            (["false", "true"], ModelLatency::Standard),
        ] {
            let model = pb::RequestedModel {
                parameters: values
                    .map(|value| pb::requested_model::ModelParameterValue {
                        id: "fast".into(),
                        value: value.into(),
                    })
                    .into(),
                ..Default::default()
            };
            let mut spec = ModelSpec::new("test-model");
            apply_parameters(&mut spec, &model).unwrap();
            assert_eq!(spec.latency, latency);
        }
    }

    #[test]
    fn explicit_off_is_independent_of_the_thinking_flag_order() {
        for values in [
            [("thinking", "true"), ("reasoning", "disabled")],
            [("reasoning", "disabled"), ("thinking", "true")],
            [("effort", "NONE"), ("thinking", "true")],
        ] {
            let requested = pb::RequestedModel {
                max_mode: true,
                parameters: values
                    .map(|(id, value)| pb::requested_model::ModelParameterValue {
                        id: id.into(),
                        value: value.into(),
                    })
                    .into(),
                ..Default::default()
            };
            let mut spec = ModelSpec::new("test-model");
            apply_parameters(&mut spec, &requested).unwrap();
            assert!(!spec.reasoning.enabled);
            assert_eq!(spec.reasoning.effort.as_deref(), Some("none"));
        }
    }

    #[test]
    fn disabled_effort_parameter_maps_to_supported_none() {
        for id in ["effort", "reasoning"] {
            let requested = pb::RequestedModel {
                model_id: "gpt-6.3-astra".into(),
                parameters: vec![pb::requested_model::ModelParameterValue {
                    id: id.into(),
                    value: "disabled".into(),
                }],
                ..Default::default()
            };

            let model = requested_model(&pb::AgentRunRequest {
                requested_model: Some(requested),
                ..Default::default()
            })
            .unwrap();

            assert_eq!(model.reasoning.effort.as_deref(), Some("none"));
            assert!(!model.reasoning.enabled);
        }
    }

    #[test]
    fn ignores_unknown_cursor_model_parameters() {
        let requested = pb::RequestedModel {
            model_id: "test-model".into(),
            parameters: vec![pb::requested_model::ModelParameterValue {
                id: "optimize_for".into(),
                value: "quality".into(),
            }],
            ..Default::default()
        };

        let model = requested_model(&pb::AgentRunRequest {
            requested_model: Some(requested),
            ..Default::default()
        })
        .expect("unknown parameter should be ignored");

        assert_eq!(model.model_id, "test-model");
        assert_eq!(model.latency, ModelLatency::Standard);
        assert!(!model.reasoning.enabled);
    }
}
