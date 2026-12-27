//! Exposes the extensible Cursor Tool system.
use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
};

use tokio::sync::Mutex;

pub mod auto_review;
pub(crate) mod await_task;
mod client_path;
pub mod codec;
pub(crate) mod compat;
pub(crate) mod edit;
pub(crate) mod image_generation;
mod mcp;
pub(crate) mod registry;
pub mod runtime;
mod schedule;
pub(crate) mod semble;
pub(crate) mod send_message;
pub(crate) mod send_to_agent;
mod shell_output;
pub(crate) mod stream;
pub(super) mod text;
mod tool_call_dispatch;
pub(crate) mod tool_call_result;

use crate::{
    model::{CanonicalMessage, MessageContent, Role, ToolCall},
    search::{WebCache, WebFetch, WebSearch},
    store::Store,
    Error, Result,
};

use self::schedule::{DeferredEdit, EditSchedule};
use self::tool_call_result::{ToolCompletion, ToolResultSender};
use super::protocol::proto::agent::v1 as pb;
use runtime::{CursorToolRuntime, ExecContext};

#[derive(Clone)]
pub struct ToolDispatcher {
    runtime: CursorToolRuntime,
    results: ToolResultSender,
    search: WebSearch,
    fetch: WebFetch,
    store: Option<Store>,
    edit_schedule: Arc<Mutex<EditSchedule>>,
    reviewer: Option<auto_review::AutoReviewer>,
    images: Option<image_generation::ImageExecutor>,
}

pub struct DispatchedTool {
    pub messages: Vec<pb::AgentServerMessage>,
    pub completion: Option<ToolCompletion>,
}

pub struct ToolBatchState<'a> {
    pub completed: &'a HashSet<String>,
    pub started: &'a HashSet<String>,
    pub response_text: &'a str,
    pub response_thinking: &'a str,
    pub goal_state: Option<pb::GoalState>,
    pub todo_state: Option<&'a mut serde_json::Value>,
}

pub enum ClientToolEvent {
    Completed(Box<ToolCompletion>),
    Pending,
}

pub(crate) fn is_todo_write(call: &ToolCall) -> bool {
    tool_call_dispatch::normalized(&call.name) == "todowrite"
}

impl ToolDispatcher {
    pub fn new(runtime: CursorToolRuntime) -> Self {
        let (results, _) = tool_call_result::tool_result_channel();
        Self {
            runtime,
            results,
            search: WebSearch::built_in(),
            fetch: WebFetch::built_in(),
            store: None,
            edit_schedule: Arc::new(Mutex::new(EditSchedule::default())),
            reviewer: None,
            images: None,
        }
    }

    pub fn with_results(
        runtime: CursorToolRuntime,
        results: ToolResultSender,
        store: Store,
        web_cache: WebCache,
    ) -> Self {
        Self {
            runtime,
            results,
            search: WebSearch::managed(store.clone()),
            fetch: WebFetch::managed(store.clone(), web_cache),
            store: Some(store),
            edit_schedule: Arc::new(Mutex::new(EditSchedule::default())),
            reviewer: None,
            images: None,
        }
    }

    pub(crate) fn with_auto_review(mut self, provider: Arc<dyn crate::provider::Provider>) -> Self {
        self.reviewer = Some(auto_review::AutoReviewer::new(provider));
        self
    }

    pub(crate) fn with_image_generation(
        mut self,
        service: Option<crate::cursor::services::image_generation::OfficialImages>,
        blobs: crate::cursor::services::blob_sync::BlobSynchronizer,
    ) -> Self {
        self.images = service.map(|service| image_generation::ImageExecutor { service, blobs });
        self
    }

    pub(crate) fn supports_image_generation(&self) -> bool {
        self.images.is_some()
    }

    pub async fn start_batch(
        &self,
        calls: &[ToolCall],
        state: ToolBatchState<'_>,
        messages: &[CanonicalMessage],
        dynamic_mcp: &BTreeMap<String, pb::McpToolDefinition>,
        context: &ExecContext,
    ) -> Result<Vec<DispatchedTool>> {
        let first_tool_index = current_turn_step_count(messages)
            + usize::from(!state.response_thinking.is_empty())
            + usize::from(!state.response_text.is_empty())
            + 1;
        let mut dispatched = Vec::new();
        let mut empty = serde_json::Value::Null;
        let todo_state = state.todo_state.unwrap_or(&mut empty);
        let mut goal_state = state.goal_state;
        if let Some(goal) = goal_state.as_mut() {
            goal.idle_continuations_without_tool_calls = 0;
        }
        for (position, call) in calls.iter().enumerate() {
            if state.completed.contains(&call.call_id) {
                continue;
            }
            let message_index = first_tool_index + position;
            let publish_started = !state.started.contains(&call.call_id);
            if let Some(definition) = dynamic_mcp.get(&call.name) {
                if let Some(error) = mcp::dynamic_argument_error(call, definition) {
                    dispatched.push(DispatchedTool {
                        messages: Vec::new(),
                        completion: Some(tool_call_result::dynamic_mcp_failure(
                            call, definition, error,
                        )?),
                    });
                    continue;
                }
            } else {
                if let Some(error) = &call.argument_error {
                    dispatched.push(validation_failure(call, error.clone())?);
                    continue;
                }
                let completion = if is_todo_write(call) {
                    Some(tool_call_result::todo_write(call, todo_state))
                } else if super::goals::is_goal_tool(&call.name) {
                    Some(super::goals::execute(call, context, &mut goal_state)?)
                } else {
                    None
                };
                if completion.is_some() {
                    dispatched.push(DispatchedTool {
                        messages: if publish_started {
                            vec![codec::tool_started(call, None)?]
                        } else {
                            Vec::new()
                        },
                        completion,
                    });
                    continue;
                }
            }
            let edit_path = if dynamic_mcp.contains_key(&call.name) {
                None
            } else {
                match edit::execution_path(call) {
                    Ok(path) => path,
                    Err(error) => {
                        dispatched.push(recover_validation_failure(call, error)?);
                        continue;
                    }
                }
            };
            if let Some(path) = edit_path {
                let next = self.edit_schedule.lock().await.start_or_defer(
                    path,
                    DeferredEdit {
                        call: call.clone(),
                        message_index,
                        publish_started,
                        context: context.clone(),
                    },
                );
                let Some(next) = next else {
                    continue;
                };
                let started = self
                    .start(
                        &next.call,
                        next.message_index,
                        next.publish_started,
                        dynamic_mcp,
                        &next.context,
                        messages,
                    )
                    .await;
                dispatched.push(match started {
                    Ok(started) => started,
                    Err(error) => recover_validation_failure(&next.call, error)?,
                });
                continue;
            }
            let started = self
                .start(
                    call,
                    message_index,
                    publish_started,
                    dynamic_mcp,
                    context,
                    messages,
                )
                .await;
            dispatched.push(match started {
                Ok(started) => started,
                Err(error) => recover_validation_failure(call, error)?,
            });
        }
        Ok(dispatched)
    }

    pub(crate) async fn continue_after(&self, call_id: &str) -> Result<Option<DispatchedTool>> {
        let next = self.edit_schedule.lock().await.complete(call_id)?;
        let Some(next) = next else {
            return Ok(None);
        };
        match self
            .start(
                &next.call,
                next.message_index,
                next.publish_started,
                &BTreeMap::new(),
                &next.context,
                &[],
            )
            .await
        {
            Ok(started) => Ok(Some(started)),
            Err(error) => recover_validation_failure(&next.call, error).map(Some),
        }
    }

    pub(crate) async fn next_message(&self) -> pb::AgentServerMessage {
        self.runtime.next_message().await
    }

    pub async fn interrupt_for_message(&self) -> Vec<pb::AgentServerMessage> {
        self.edit_schedule.lock().await.clear();
        self.runtime.interrupt_for_message().await
    }

    #[allow(clippy::too_many_arguments)]
    async fn start(
        &self,
        call: &ToolCall,
        message_index: usize,
        publish_started: bool,
        dynamic_mcp: &BTreeMap<String, pb::McpToolDefinition>,
        context: &ExecContext,
        history: &[CanonicalMessage],
    ) -> Result<DispatchedTool> {
        let call = context.prepare_call(call)?;
        let mut messages = if publish_started {
            vec![codec::tool_started(&call, dynamic_mcp.get(&call.name))?]
        } else {
            Vec::new()
        };
        let started = tool_call_dispatch::start(
            &self.runtime,
            &self.results,
            &call,
            message_index,
            dynamic_mcp,
            context,
            self.store.as_ref(),
        )
        .await?;
        let description = dynamic_mcp
            .get(&call.name)
            .map(|tool| tool.description.as_str())
            .or_else(|| {
                let server = call.arguments.get("server")?.as_str()?;
                let tool = call.arguments.get("toolName")?.as_str()?;
                context
                    .mcp_routes
                    .get(&(server.into(), tool.into()))
                    .map(|route| route.description.as_str())
            });
        for message in started.messages {
            let message = if let (Some(reviewer), Some(review_context)) =
                (&self.reviewer, &context.auto_review)
            {
                reviewer
                    .hold(
                        &self.runtime,
                        &self.results,
                        &call,
                        review_context,
                        &context.conversation_id,
                        history,
                        description,
                        message,
                    )
                    .await
            } else {
                Some(message)
            };
            messages.extend(message);
        }
        Ok(DispatchedTool {
            messages,
            completion: started.completion,
        })
    }

    pub async fn interaction_response(
        &self,
        response: &pb::InteractionResponse,
    ) -> Result<ClientToolEvent> {
        if self.runtime.is_interrupted(response.id).await {
            return Ok(ClientToolEvent::Pending);
        }
        let pending = match self.runtime.take_interaction(response.id).await {
            Some(pending) => pending,
            None if self.runtime.completed_call(response.id).await.is_some() => {
                tracing::warn!(
                    id = response.id,
                    "ignoring duplicate terminal interaction response"
                );
                return Ok(ClientToolEvent::Pending);
            }
            None => {
                tracing::warn!(
                    id = response.id,
                    "ignoring response for unknown interaction"
                );
                return Ok(ClientToolEvent::Pending);
            }
        };
        if let (
            Some(executor),
            Some(pb::interaction_response::Result::GenerateImageRequestResponse(
                pb::GenerateImageRequestResponse {
                    result: Some(pb::generate_image_request_response::Result::Approved(approved)),
                },
            )),
        ) = (&self.images, response.result.as_ref())
        {
            if pending.call.name.eq_ignore_ascii_case("GenerateImage") {
                executor
                    .start(
                        &self.runtime,
                        &self.results,
                        pending,
                        approved.description.clone(),
                    )
                    .await;
                return Ok(ClientToolEvent::Pending);
            }
        }
        let call = pending.call.clone();
        let continuation = match tool_call_dispatch::resume_interaction(
            &self.runtime,
            &self.results,
            &self.search,
            &self.fetch,
            pending,
            response,
        )
        .await
        {
            Ok(continuation) => continuation,
            Err(Error::Protocol(message)) => {
                return Ok(ClientToolEvent::Completed(Box::new(
                    compat::failure_with_message(&call, message),
                )));
            }
            Err(Error::Json(error)) => {
                return Ok(ClientToolEvent::Completed(Box::new(
                    compat::failure_with_message(&call, error.to_string()),
                )));
            }
            Err(error) => return Err(error),
        };
        Ok(match continuation {
            tool_call_dispatch::InteractionContinuation::Completed(completion) => {
                ClientToolEvent::Completed(completion)
            }
            tool_call_dispatch::InteractionContinuation::Pending => ClientToolEvent::Pending,
        })
    }
}

fn validation_failure(call: &ToolCall, message: String) -> Result<DispatchedTool> {
    let completion = match tool_call_dispatch::normalized(&call.name).as_str() {
        "task" => tool_call_result::task_failure(call, &message)?,
        "await" => await_task::validation_failure(call, message),
        "sendmessage" => send_message::failure(call, message),
        "sendtoagent" => send_to_agent::failure(call, message),
        _ => compat::failure_with_message(call, message),
    };
    Ok(DispatchedTool {
        messages: Vec::new(),
        completion: Some(completion),
    })
}

fn recover_validation_failure(call: &ToolCall, error: Error) -> Result<DispatchedTool> {
    match error {
        Error::Protocol(message) => validation_failure(call, message),
        Error::Json(error) => validation_failure(call, error.to_string()),
        error => Err(error),
    }
}

fn current_turn_step_count(messages: &[CanonicalMessage]) -> usize {
    let turn_start = messages
        .iter()
        .rposition(|message| message.role == Role::User)
        .map_or(0, |position| position + 1);
    messages[turn_start..]
        .iter()
        .map(|message| match &message.content {
            MessageContent::Assistant {
                text,
                thinking,
                tool_calls,
                ..
            } => {
                usize::from(!thinking.is_empty()) + usize::from(!text.is_empty()) + tool_calls.len()
            }
            _ => 0,
        })
        .sum()
}
