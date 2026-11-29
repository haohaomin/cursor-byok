//! Resolves output limits before budgeting and applies the same limit on the wire.
use serde_json::{json, Value};

use crate::{config::ProviderKind, model::ModelSpec, Error, Result};

const ANTHROPIC_DEFAULT: u64 = 65_000;

fn parameter(kind: &ProviderKind, extra: &Value) -> Result<&'static str> {
    match kind {
        ProviderKind::OpenAiChat => {
            if extra.get("max_tokens").is_some() {
                if extra.get("max_completion_tokens").is_some() {
                    return Err(Error::Config(
                        "specify only one OpenAI Chat output limit".into(),
                    ));
                }
                Ok("max_tokens")
            } else {
                Ok("max_completion_tokens")
            }
        }
        ProviderKind::OpenAiResponses => Ok("max_output_tokens"),
        ProviderKind::Anthropic => Ok("max_tokens"),
    }
}

pub(super) fn resolve(
    mut model: ModelSpec,
    kind: &ProviderKind,
    configured: Option<u64>,
) -> Result<ModelSpec> {
    let field = parameter(kind, &model.extra_params)?;
    let default = matches!(kind, ProviderKind::Anthropic).then_some(ANTHROPIC_DEFAULT);
    model.max_output_tokens = if model.inherit_model_options {
        match model.extra_params.get(field) {
            Some(Value::Null) if !matches!(kind, ProviderKind::Anthropic) => None,
            Some(value) => Some(
                value
                    .as_u64()
                    .filter(|value| *value > 0)
                    .ok_or_else(|| Error::Config(format!("{field} must be a positive integer")))?,
            ),
            None => model.max_output_tokens.or(configured).or(default),
        }
    } else {
        // Explicit options, including a smaller summary cap, are authoritative.
        model.max_output_tokens.or(default)
    };
    if model.max_output_tokens == Some(0) {
        return Err(Error::Config("model output limit must be positive".into()));
    }
    model.inherit_model_options = false;
    Ok(model)
}

pub(super) fn apply(
    body: &mut Value,
    model: &ModelSpec,
    kind: &ProviderKind,
    configured: Option<u64>,
) -> Result<()> {
    let resolved = resolve(model.clone(), kind, configured)?;
    let field = parameter(kind, &model.extra_params)?;
    let object = body
        .as_object_mut()
        .ok_or_else(|| Error::Provider("request body must be an object".into()))?;
    if matches!(kind, ProviderKind::OpenAiChat) {
        object.remove("max_tokens");
        object.remove("max_completion_tokens");
    }
    if let Some(tokens) = resolved.max_output_tokens {
        object.insert(field.into(), json!(tokens));
    } else {
        object.remove(field);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolved_limits_are_stable_and_auxiliary_caps_override_extras() {
        for (kind, field) in [
            (ProviderKind::OpenAiChat, "max_completion_tokens"),
            (ProviderKind::OpenAiChat, "max_tokens"),
            (ProviderKind::OpenAiResponses, "max_output_tokens"),
            (ProviderKind::Anthropic, "max_tokens"),
        ] {
            let mut model = ModelSpec::new("test");
            model.max_output_tokens = Some(1024);
            model.extra_params = json!({(field): 60_000});
            let resolved = resolve(model, &kind, Some(2048)).unwrap();
            assert_eq!(resolved.max_output_tokens, Some(60_000));
            assert!(!resolved.inherit_model_options);
            assert_eq!(
                resolve(resolved.clone(), &kind, Some(99_000)).unwrap(),
                resolved
            );

            let mut summary = resolved;
            summary.max_output_tokens = Some(512);
            let mut body = summary.extra_params.clone();
            apply(&mut body, &summary, &kind, Some(99_000)).unwrap();
            assert_eq!(body[field], 512);
        }
    }

    #[test]
    fn defaults_and_openai_null_match_the_serialized_request() {
        let model = ModelSpec::new("test");
        assert_eq!(
            resolve(model.clone(), &ProviderKind::Anthropic, None)
                .unwrap()
                .max_output_tokens,
            Some(65_000)
        );
        for (kind, field) in [
            (ProviderKind::OpenAiChat, "max_completion_tokens"),
            (ProviderKind::OpenAiResponses, "max_output_tokens"),
        ] {
            assert_eq!(
                resolve(model.clone(), &kind, None)
                    .unwrap()
                    .max_output_tokens,
                None
            );
            let mut model = model.clone();
            model.max_output_tokens = Some(4096);
            model.extra_params = json!({(field): null});
            let resolved = resolve(model, &kind, Some(8192)).unwrap();
            assert_eq!(resolved.max_output_tokens, None);
            let mut body = json!({(field): 8192});
            apply(&mut body, &resolved, &kind, Some(8192)).unwrap();
            assert!(body.get(field).is_none());
        }
    }

    #[test]
    fn invalid_or_ambiguous_limits_fail_before_dispatch() {
        for value in [json!(0), json!(-1), json!(1.5), json!("60000"), json!(null)] {
            let mut model = ModelSpec::new("test");
            model.extra_params = json!({"max_tokens": value});
            assert!(resolve(model, &ProviderKind::Anthropic, None).is_err());
        }
        let mut model = ModelSpec::new("test");
        model.extra_params = json!({"max_tokens": 1000, "max_completion_tokens": 2000});
        assert!(resolve(model, &ProviderKind::OpenAiChat, None).is_err());
        let mut model = ModelSpec::new("test");
        model.max_output_tokens = Some(0);
        assert!(resolve(model, &ProviderKind::OpenAiResponses, None).is_err());
    }
}
