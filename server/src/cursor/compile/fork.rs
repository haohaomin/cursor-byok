//! Resolve a local Task fork without requiring a parent for independent subagent runs.
use prost::Message;

use crate::{
    cursor::{
        checkpoint::{messages, same_turn},
        protocol::proto::agent::v1 as pb,
        tools::runtime::{subagent_key, ExecContext, TaskTarget},
        TransportParent,
    },
    model::{RunKind, SubagentKind},
    store::Store,
    Result,
};

/// A self-fork copies the parent's committed history before adding its own
/// instruction. Headers alone do not establish ownership of a pending Task.
pub(super) async fn parent(
    store: &Store,
    parent: Option<TransportParent>,
    request: &pb::AgentRunRequest,
    exec: &ExecContext,
) -> Result<Option<RunKind>> {
    let Some(TransportParent {
        request_id: Some(request_id),
        tool_call_id: Some(id),
    }) = parent
    else {
        return Ok(None);
    };
    let (Some(role), Some(state), Some(child)) = (
        request.subagent_type_name.as_deref(),
        request.conversation_state.as_ref(),
        request.conversation_id.as_deref(),
    ) else {
        return Ok(None);
    };
    if child.trim().is_empty()
        || state.turns.is_empty()
        || state.root_prompt_messages_json.is_empty()
    {
        return Ok(None);
    }
    let Some(pb::conversation_action::Action::UserMessageAction(action)) = request
        .action
        .as_ref()
        .and_then(|action| action.action.as_ref())
    else {
        return Ok(None);
    };
    let Some(user) = action.user_message.as_ref() else {
        return Ok(None);
    };
    let Some(round_id) = store.fork_source(&request_id, &id, child).await? else {
        return Ok(None);
    };
    let Some(round) = store.tool_round(&round_id).await? else {
        return Ok(None);
    };
    let Some(call) = round.calls.iter().find(|call| call.call_id == id) else {
        return Ok(None);
    };
    let args = &call.arguments;
    if !matches!(TaskTarget::from_call(call), Ok(TaskTarget::Fork))
        || args["prompt"].as_str() != Some(user.text.as_str())
        || subagent_key(exec.task_role(call)) != subagent_key(role)
    {
        return Ok(None);
    }
    let Some(bytes) = store.cursor_checkpoint(round.base_checkpoint_id).await? else {
        return Ok(None);
    };
    let source = pb::ConversationStateStructure::decode(bytes.as_slice())?;
    if source.root_prompt_messages_json != state.root_prompt_messages_json
        || source.summary != state.summary
    {
        return Ok(None);
    }
    match state.pending_tool_calls.as_slice() {
        [] if source.turns == state.turns => {}
        [raw]
            if messages::decode_pending(raw).is_ok_and(|batch| round.matches_pending(&batch))
                && same_turn(store, &source.turns, &state.turns).await? => {}
        _ => return Ok(None),
    }
    Ok(Some(RunKind::Subagent {
        parent_run_id: round.run_id,
        parent_tool_call_id: id,
        kind: SubagentKind::Named(subagent_key(role).to_owned()),
        background: args["run_in_background"].as_bool().unwrap_or_default(),
    }))
}
