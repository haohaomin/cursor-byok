//! Runs an isolated, bounded classification without changing conversation history.
use std::sync::Arc;

use futures_util::StreamExt;
use serde::Deserialize;
use tokio_util::sync::CancellationToken;

use crate::{
    model::{
        estimate_context_tokens, ContentPart, ModelInvocation, ModelRequest, ModelSpec,
        ProjectedContent, ProjectedMessage, PromptSpec, Role,
    },
    provider::{FinishReason, ModelEvent, Provider},
    Error, Result,
};

const PROMPT: &str = include_str!("../../../../prompt/cursor/auto_review.md");
const MAX_OUTPUT_TOKENS: u64 = 1_024;
const MAX_INPUT_BYTES: usize = 256 * 1_024;
const MAX_OUTPUT_BYTES: usize = 4 * 1_024;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Decision {
    Allow,
    Block,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Verdict {
    pub decision: Decision,
    pub reason: String,
}

pub(super) async fn classify(
    provider: &Arc<dyn Provider>,
    model_id: &str,
    conversation_id: &str,
    input: String,
    cancellation: CancellationToken,
) -> Result<Verdict> {
    if model_id.starts_with(crate::plugin::ADAPTER_ID_PREFIX) {
        return Err(Error::Protocol(
            "Plugin models do not expose strict completion provenance for approval calls".into(),
        ));
    }
    if input.len() > MAX_INPUT_BYTES {
        return Err(Error::Protocol(
            "Auto-review input exceeds its budget; manual approval is required".into(),
        ));
    }
    let run = Arc::new(crate::model::ModelRunState::default());
    let mut model = provider
        .resolve_model(ModelSpec::new(model_id), conversation_id, &run)
        .await?;
    model.inherit_model_options = false;
    model.reasoning = Default::default();
    model.extra_params = serde_json::json!({});
    // Review policy is independent of the model's foreground instructions,
    // including sources already snapshotted by a model group.
    model.system_prompt = Some(Default::default());
    let output_tokens = model
        .max_output_tokens
        .unwrap_or(MAX_OUTPUT_TOKENS)
        .min(MAX_OUTPUT_TOKENS);
    model.max_output_tokens = Some(output_tokens);
    let request = ModelRequest {
        model,
        prompt: PromptSpec {
            instructions: PROMPT.into(),
            tools: Vec::new(),
        },
        history: vec![ProjectedMessage {
            message_id: "review-input".into(),
            role: Role::User,
            content: ProjectedContent::Parts(vec![ContentPart::Text { text: input }]),
        }],
    };
    if request.model.context_window_tokens.is_some_and(|limit| {
        estimate_context_tokens(&request.prompt, &request.history).saturating_add(output_tokens)
            > limit
    }) {
        return Err(Error::Protocol(
            "Complete Auto-review input does not fit the model context".into(),
        ));
    }
    let call_id = format!("auto-review-{}", uuid::Uuid::new_v4());
    let invocation = ModelInvocation {
        require_explicit_completion: true,
        call_state: Arc::new(crate::model::ModelCallState::auxiliary(run)),
        call_id: call_id.clone(),
        run_id: call_id,
        conversation_id: conversation_id.into(),
        prompt_cache_enabled: false,
        provider_call_index: 0,
        request,
    };
    let mut stream = provider.stream(invocation, cancellation);
    let mut text = String::new();
    let mut completed = false;
    while let Some(event) = stream.next().await {
        let event = event?;
        if completed && !matches!(event, ModelEvent::Usage(_)) {
            return Err(Error::Provider(
                "Auto-review emitted data after completion".into(),
            ));
        }
        match event {
            ModelEvent::TextDelta(delta) => {
                if delta.len() > MAX_OUTPUT_BYTES.saturating_sub(text.len()) {
                    return Err(Error::Provider(
                        "Auto-review response exceeds its limit".into(),
                    ));
                }
                text.push_str(&delta);
            }
            ModelEvent::Done(FinishReason::Stop) => completed = true,
            ModelEvent::Done(_)
            | ModelEvent::ToolCallStart { .. }
            | ModelEvent::ToolCallArgumentsDelta { .. }
            | ModelEvent::ToolCallEnd { .. } => {
                return Err(Error::Provider(
                    "Auto-review did not finish with a normal text decision".into(),
                ));
            }
            _ => {}
        }
    }
    if !completed {
        return Err(Error::Provider(
            "Auto-review stream ended without a completion".into(),
        ));
    }
    let verdict: Verdict = serde_json::from_str(&text)
        .map_err(|_| Error::Provider("Auto-review did not return one valid decision".into()))?;
    if verdict.reason.trim().is_empty() {
        return Err(Error::Provider("Auto-review decision has no reason".into()));
    }
    Ok(verdict)
}
