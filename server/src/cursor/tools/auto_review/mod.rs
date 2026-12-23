//! Holds autonomous actions in the tool lifecycle until an isolated review settles.
mod decision;
mod message;
#[cfg(test)]
mod provider_tests;
#[cfg(test)]
mod tests;

use serde_json::{json, Value};
use std::{
    sync::{atomic::Ordering, Arc},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

use super::{
    runtime::{CursorToolRuntime, PendingMessage},
    tool_call_result::ToolResultSender,
};
use crate::{
    cursor::protocol::proto::agent::v1 as pb,
    model::{CanonicalMessage, ContentPart, MessageContent, ToolCall},
    provider::Provider,
};

#[derive(Clone, Debug)]
pub struct AutoReviewContext {
    model_id: String,
    permissions: Value,
    environment: Value,
}

impl AutoReviewContext {
    pub(crate) fn from_request(
        context: &pb::RequestContext,
        model_id: &str,
        mode: i32,
    ) -> Option<Self> {
        let env = context.env.as_ref()?;
        // Read-only/plan and unknown modes keep the native approval path.
        if model_id.starts_with(crate::plugin::ADAPTER_ID_PREFIX)
            || env.smart_mode_classifier_auto_mode_enabled != Some(true)
            || mode != pb::AgentMode::Agent as i32
        {
            return None;
        }
        let rules = |value: &Option<pb::PermissionsAutoRunInstructions>| {
            value.as_ref().map(|p| {
                json!({
                    "allow": p.allow_instructions, "block": p.block_instructions,
                })
            })
        };
        Some(Self {
            model_id: model_id.into(),
            permissions: json!({
                "user": rules(&context.user_permissions_auto_run),
                "project": rules(&context.project_permissions_auto_run),
                "administrator": rules(&context.admin_permissions_auto_run),
                "admin_command_denylist": context.admin_command_denylist,
            }),
            environment: json!({"workspace_paths":env.workspace_paths, "working_directory":env.process_working_directory,
                "shell":env.shell, "sandbox_enabled":env.sandbox_enabled, "agent_mode":mode}),
        })
    }
}

#[derive(Clone)]
pub(crate) struct AutoReviewer {
    provider: Arc<dyn Provider>,
}

impl AutoReviewer {
    pub(crate) fn new(provider: Arc<dyn Provider>) -> Self {
        Self { provider }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn hold(
        &self,
        runtime: &CursorToolRuntime,
        results: &ToolResultSender,
        call: &ToolCall,
        context: &AutoReviewContext,
        conversation_id: &str,
        history: &[CanonicalMessage],
        description: Option<&str>,
        mut request: pb::AgentServerMessage,
    ) -> Option<pb::AgentServerMessage> {
        let Some((held, target)) = message::target(&request) else {
            return Some(request);
        };
        let input =
            json!({"action":target, "raw_tool_name":call.name, "raw_arguments":call.arguments,
            "tool_description":description, "permission_rules":context.permissions,
            "environment":context.environment, "conversation":conversation(history)})
            .to_string();
        // WebFetch stays cancellable while the client confirms the reviewed request.
        let cancelled = match held {
            PendingMessage::Interaction(id) => runtime.interaction_work(id).await?,
            PendingMessage::Exec(_) => runtime.register_worker(&call.call_id).await,
        };
        let worker_cancelled = cancelled.clone();
        let worker_runtime = runtime.clone();
        let results = results.clone();
        let provider = self.provider.clone();
        let call_id = call.call_id.clone();
        let model_id = context.model_id.clone();
        let conversation_id = conversation_id.to_string();
        let worker = Box::pin(async move {
            let cancellation = CancellationToken::new();
            let _cancel_on_drop = cancellation.clone().drop_guard();
            let outcome = tokio::time::timeout(
                Duration::from_secs(30),
                decision::classify(&provider, &model_id, &conversation_id, input, cancellation),
            )
            .await;
            if worker_cancelled.load(Ordering::Acquire) {
                return;
            }
            let reason = match outcome {
                Ok(Ok(decision::Verdict {
                    decision: decision::Decision::Allow,
                    ..
                })) => {
                    message::allow(&mut request);
                    if matches!(held, PendingMessage::Interaction(_))
                        || worker_runtime
                            .release_worker(&call_id, &worker_cancelled)
                            .await
                    {
                        worker_runtime.queue_message(held, request).await;
                    }
                    return;
                }
                Ok(Ok(verdict)) => verdict.reason,
                Ok(Err(error)) => {
                    tracing::warn!(%call_id, %error, "auto-review failed closed");
                    "Auto-review could not complete; explicit user approval is required.".into()
                }
                Err(_) => "Auto-review timed out; explicit user approval is required.".into(),
            };
            match message::reject(&worker_runtime, held, &request, &reason).await {
                Ok(Some(completion)) => {
                    worker_runtime
                        .finish_worker(&call_id, &worker_cancelled, &results, Ok(completion))
                        .await
                }
                Ok(None) => {
                    worker_runtime
                        .release_worker(&call_id, &worker_cancelled)
                        .await;
                }
                Err(error) => {
                    worker_runtime
                        .finish_worker(&call_id, &worker_cancelled, &results, Err(error))
                        .await
                }
            }
        });
        runtime
            .spawn_worker(&call.call_id, &cancelled, worker)
            .await;
        None
    }
}

fn conversation(history: &[CanonicalMessage]) -> Vec<Value> {
    history.iter().map(|message| {
        let content = match &message.content {
            MessageContent::Parts { parts, .. } => Value::Array(parts.iter().map(|part| match part {
                ContentPart::Text { text } => json!({"text":text}),
                ContentPart::Image { .. } => json!({"image_not_reviewed":true}),
            }).collect()),
            MessageContent::Assistant { text, tool_calls, .. } => json!({"text":text, "tool_calls":tool_calls}),
            MessageContent::ToolResult(result) => json!({"tool":result.name, "content":result.content, "is_error":result.is_error, "has_image":result.image.is_some()}),
        };
        json!({"role":message.role, "origin":message.origin, "content":content})
    }).collect()
}
