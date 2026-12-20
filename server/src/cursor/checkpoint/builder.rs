//! Coordinates construction of a complete Cursor checkpoint.
use std::collections::HashSet;

use prost::Message;

use crate::{
    cursor::{
        checkpoint::{messages, PendingSteps},
        protocol::proto::agent::v1 as pb,
        services::blob_sync::BlobSynchronizer,
        transport::TransportHandle,
    },
    model::{CanonicalMessage, ToolCall, ToolDefinition, ToolRoundAssistant},
    store::{BlobId, Store},
    Result,
};

use super::{derived, roots::RootFrontier, turns::TurnFrontier};

const DEFAULT_CONTEXT_WINDOW_TOKENS: u64 = 200_000;

#[derive(Clone)]
pub struct CheckpointBuilder {
    pub(super) store: Store,
    pub(super) sync: BlobSynchronizer,
    pub(super) parent_tool_call_id: Option<String>,
    pub(super) base: pb::ConversationStateStructure,
    pub(super) model: String,
    pub(super) max_context_tokens: Option<u64>,
    pub(super) instructions: String,
    system_prompt: Option<crate::model::SystemPromptConfig>,
    pub(super) tool_definitions: Vec<ToolDefinition>,
    pub(super) allowed_tools: Vec<String>,
    pub(super) dynamic_tools: HashSet<String>,
    pub(super) turn_users: Vec<pb::UserMessage>,
    pub(super) roots: Option<RootFrontier>,
    // Only for archives. A local snapshot cannot establish a client's live prompt prefix.
    pub(super) local_archive_roots: Vec<BlobId>,
    pub(super) turn: Option<TurnFrontier>,
    pub(super) turns_initialized: bool,
    pub(super) unknown_file_baselines: Option<HashSet<String>>,
    pub(super) goals: crate::cursor::goals::GoalProjection,
}

impl CheckpointBuilder {
    pub(crate) fn set_project_root(&mut self, project_root: bool) {
        if project_root || self.base.is_root_project_conversation.is_some() {
            self.base.is_root_project_conversation = Some(project_root);
        }
    }

    pub fn new(
        store: Store,
        sync: BlobSynchronizer,
        parent_tool_call_id: Option<String>,
        base: Option<pb::ConversationStateStructure>,
    ) -> Self {
        Self {
            store,
            sync,
            parent_tool_call_id,
            base: base.unwrap_or_default(),
            model: String::new(),
            max_context_tokens: None,
            instructions: String::new(),
            system_prompt: None,
            tool_definitions: Vec::new(),
            allowed_tools: Vec::new(),
            dynamic_tools: HashSet::new(),
            turn_users: Vec::new(),
            roots: None,
            local_archive_roots: Vec::new(),
            turn: None,
            turns_initialized: false,
            unknown_file_baselines: None,
            goals: Default::default(),
        }
    }

    pub(crate) fn seed_goals(&mut self, messages: &[CanonicalMessage]) {
        self.goals.seed(messages);
    }

    pub(crate) fn record_goals(
        &mut self,
        messages: &[CanonicalMessage],
    ) -> Result<Option<pb::GoalState>> {
        self.goals.apply(&mut self.base.goal_state, messages)?;
        Ok(self.base.goal_state.clone())
    }

    pub(crate) fn restore_goal(&mut self, goal: Option<pb::GoalState>) {
        self.base.goal_state = goal;
    }

    pub fn configure(
        &mut self,
        model: String,
        max_context_tokens: Option<u64>,
        instructions: String,
        tool_definitions: Vec<ToolDefinition>,
        dynamic_tools: HashSet<String>,
        turn_users: Vec<pb::UserMessage>,
    ) {
        self.model = model;
        self.max_context_tokens = max_context_tokens;
        self.instructions = instructions;
        self.allowed_tools = tool_definitions
            .iter()
            .map(|tool| tool.name.clone())
            .collect();
        self.tool_definitions = tool_definitions;
        self.dynamic_tools = dynamic_tools;
        self.turn_users = turn_users;
    }

    pub(crate) fn set_system_prompt(&mut self, config: Option<crate::model::SystemPromptConfig>) {
        self.system_prompt = config;
    }

    pub(super) fn effective_instructions(&self) -> std::borrow::Cow<'_, str> {
        self.system_prompt.as_ref().map_or(
            std::borrow::Cow::Borrowed(self.instructions.as_str()),
            |config| config.compose(&self.instructions),
        )
    }

    pub(crate) fn record_context_tokens(&mut self, used_tokens: Option<u64>) {
        let previous = self
            .base
            .token_details
            .as_ref()
            .map(|details| details.max_tokens as u64);
        let max_tokens = context_limit(self.max_context_tokens, previous);
        let Some(max_tokens) = max_tokens else {
            return;
        };
        let details = self.base.token_details.get_or_insert_with(Default::default);
        if let Some(used_tokens) = used_tokens {
            details.used_tokens = used_tokens.min(u32::MAX as u64) as u32;
        }
        details.max_tokens = max_tokens.min(u32::MAX as u64) as u32;
        details.prompt_context_usage_tree = None;
        details.prompt_context_usage_snapshot_blob_id = None;
    }

    pub async fn settled(
        &mut self,
        messages: &[CanonicalMessage],
        mode: i32,
        presentation: &PendingSteps,
    ) -> Result<pb::ConversationStateStructure> {
        self.build_state(messages, mode, Vec::new(), presentation)
            .await
    }

    pub async fn staged_tool_round(
        &mut self,
        stable_messages: &[CanonicalMessage],
        mode: i32,
        assistant: &ToolRoundAssistant,
        calls: &[ToolCall],
        started_at_ms: u64,
        presentation: &PendingSteps,
    ) -> Result<pb::ConversationStateStructure> {
        let pending = messages::staged_tool_round(
            assistant,
            calls,
            &self.model,
            &self.allowed_tools,
            &self.dynamic_tools,
            started_at_ms,
        )?;
        self.build_state(stable_messages, mode, vec![pending], presentation)
            .await
    }

    pub async fn staged_final(
        &mut self,
        stable_messages: &[CanonicalMessage],
        mode: i32,
        assistant: &CanonicalMessage,
        started_at_ms: u64,
        presentation: &PendingSteps,
    ) -> Result<pb::ConversationStateStructure> {
        let pending = messages::staged_final(
            assistant,
            &self.model,
            &self.allowed_tools,
            &self.dynamic_tools,
            started_at_ms,
        )?;
        self.build_state(stable_messages, mode, vec![pending], presentation)
            .await
    }

    async fn build_state(
        &mut self,
        messages: &[CanonicalMessage],
        mode: i32,
        pending_tool_calls: Vec<String>,
        presentation: &PendingSteps,
    ) -> Result<pb::ConversationStateStructure> {
        self.record_goals(messages)?;
        self.record_subagents(presentation);
        let root_ids = self.project_roots(messages).await?;
        let turn_ids = self.project_turns(mode, presentation).await?;
        let (todo_ids, plan_id) = self.build_derived_state(messages).await?;
        self.base.todos = todo_ids.iter().map(|id| id.as_bytes().to_vec()).collect();
        self.base.plan = plan_id.as_ref().map(|id| id.as_bytes().to_vec());
        let communicate_update_states_by_parent_tool_call_id = self
            .parent_tool_call_id
            .as_ref()
            .and_then(|parent| {
                derived::update_current_step_state(messages).map(|state| (parent.clone(), state))
            })
            .into_iter()
            .collect();

        for path in &presentation.read_paths {
            if !self.base.read_paths.contains(path) {
                self.base.read_paths.push(path.clone());
            }
        }
        let mut checkpoint = self.base.clone();
        checkpoint.root_prompt_messages_json =
            root_ids.iter().map(|id| id.as_bytes().to_vec()).collect();
        checkpoint.turns = turn_ids.iter().map(|id| id.as_bytes().to_vec()).collect();
        checkpoint.pending_tool_calls = pending_tool_calls;
        checkpoint.mode = Some(mode);
        checkpoint.communicate_update_states_by_parent_tool_call_id =
            communicate_update_states_by_parent_tool_call_id;
        if let Some(details) = checkpoint.token_details.as_mut() {
            details.breakdown = Some(crate::cursor::services::usage::breakdown(
                details.used_tokens,
                details.max_tokens,
                details.breakdown.as_ref(),
                &self.effective_instructions(),
                &self.tool_definitions,
                &self.dynamic_tools,
                messages,
            )?);
        }
        Ok(checkpoint)
    }

    fn record_subagents(&mut self, presentation: &PendingSteps) {
        for step in &presentation.steps {
            let Some(pb::conversation_step::Message::ToolCall(call)) = step.message.as_ref() else {
                continue;
            };
            self.record_subagent(call);
        }
    }

    pub(crate) fn subagent_states(
        &self,
    ) -> &std::collections::HashMap<String, pb::SubagentPersistedState> {
        &self.base.subagent_states
    }

    pub(crate) fn record_subagent(&mut self, call: &pb::ToolCall) {
        let Some(pb::tool_call::Tool::TaskToolCall(task)) = call.tool.as_ref() else {
            return;
        };
        let (Some(args), Some(result)) = (task.args.as_ref(), task.result.as_ref()) else {
            return;
        };
        let Some(pb::task_result::Result::Success(success)) = result.result.as_ref() else {
            return;
        };
        // A follow-up belongs to the already tracked run, even on replay.
        if self.sync.is_cli()
            && success.background_reason() == pb::SubagentBackgroundReason::QueuedFollowUp
        {
            return;
        }
        // CLI dispatches a fresh model selection even on a foreground resume.
        // Desktop owns its foreground state and must keep its native selection.
        let cli = self.sync.is_cli();
        if !success.is_background && !cli {
            return;
        }
        // A foreground handoff reports the parent call before the child ID is known.
        let agent_id = success.agent_id.as_ref().filter(|id| !id.is_empty());
        let Some(tool_call_id) = call.tool_call_id.as_ref().filter(|id| !id.is_empty()) else {
            return;
        };
        let started_at_ms = call
            .started_at_ms
            .unwrap_or_else(crate::cursor::tools::runtime::now_ms);
        let last_used_timestamp_ms = call.completed_at_ms.unwrap_or(started_at_ms);
        if let Some(agent_id) = agent_id {
            self.base
                .subagent_states
                .entry(agent_id.clone())
                .and_modify(|state| {
                    state.last_used_timestamp_ms = last_used_timestamp_ms;
                    if cli && args.model.is_some() {
                        state.model_id.clone_from(&args.model);
                    }
                })
                .or_insert_with(|| pb::SubagentPersistedState {
                    conversation_state: None,
                    created_timestamp_ms: started_at_ms,
                    last_used_timestamp_ms,
                    subagent_type: args.subagent_type.clone(),
                    model_id: args.model.clone(),
                    environment: args.environment,
                    cloud_subagent: None,
                    first_class_bc_id: None,
                    cloud_requested_environment_build_id: None,
                    machine: args.machine.clone(),
                });
        }
        if !success.is_background {
            return;
        }
        self.base.subagent_runs_by_parent_tool_call_id.insert(
            tool_call_id.clone(),
            pb::SubagentRunState {
                parent_tool_call_id: tool_call_id.clone(),
                subagent_id: agent_id.cloned(),
                environment: args.environment,
                status: pb::SubagentRunStatus::Backgrounded as i32,
                title: Some(args.description.clone()),
                detail: success.result_suffix.clone(),
                transcript_path: success.transcript_path.clone(),
                output_path: None,
                completed_timestamp_ms: None,
                completion_reason: None,
            },
        );
    }

    pub async fn publish(
        &self,
        handle: &TransportHandle,
        checkpoint: &pb::ConversationStateStructure,
    ) -> Result<()> {
        tracing::debug!(
            request_id = self.sync.request_id(),
            stable_roots = checkpoint.root_prompt_messages_json.len(),
            pending_assistants = checkpoint.pending_tool_calls.len(),
            "publishing Cursor checkpoint"
        );
        let result = handle.emit(&pb::AgentServerMessage {
            ttft_breakdown: None,
            message: Some(
                pb::agent_server_message::Message::ConversationCheckpointUpdate(checkpoint.clone()),
            ),
        });
        if let Some(trace) = handle.trace() {
            trace.artifact(
                "checkpoint",
                "byok_server",
                &checkpoint.encode_to_vec(),
                serde_json::json!({
                    "root_message_count": checkpoint.root_prompt_messages_json.len(),
                    "turn_count": checkpoint.turns.len(),
                    "pending_tool_call_count": checkpoint.pending_tool_calls.len(),
                    "emit_status": if result.is_ok() { "sent" } else { "error" },
                }),
            );
        }
        result
    }
}

fn context_limit(selected: Option<u64>, previous: Option<u64>) -> Option<u64> {
    selected
        .or(previous.filter(|tokens| *tokens != 0))
        .or(Some(DEFAULT_CONTEXT_WINDOW_TOKENS))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_limit_defaults_when_no_model_window_is_known() {
        assert_eq!(context_limit(None, None), Some(200_000));
        assert_eq!(context_limit(None, Some(0)), Some(200_000));
    }

    #[test]
    fn context_limit_prefers_selected_then_previous_window() {
        assert_eq!(context_limit(Some(64_000), Some(100_000)), Some(64_000));
        assert_eq!(context_limit(None, Some(100_000)), Some(100_000));
    }
}
