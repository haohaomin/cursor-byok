//! Identify idless child instructions and the notes that belong to each one.
use std::collections::{HashMap, HashSet};

use prost::Message;

use super::{break_messages, context, hooks, images};
use crate::{
    cursor::{
        checkpoint::SavedInputs,
        client_path,
        protocol::{input_ids, proto::agent::v1 as pb},
        services::blob_sync::BlobSynchronizer,
    },
    model::{CheckpointId, ConversationId},
    store::{BlobId, Store},
    Error, Result,
};

// Only local, idless inputs can be retries of several different batches.
// Check required inputs first, then compare committed batches. Only an
// actual new note or an exact retry can rule out other committed copies.
pub(super) async fn preflight_notes(
    action: &mut pb::UserMessageAction,
    copies: &mut Vec<pb::SelectedContext>,
    role: &str,
    parent_call: Option<&str>,
    conversation: &ConversationId,
    store: &Store,
    blobs: &BlobSynchronizer,
) -> Result<()> {
    let Some(local) = store.conversation(conversation).await? else {
        return Ok(());
    };
    let events = store
        .branch_runtime_events(local.current_checkpoint_id)
        .await?;
    let saved = SavedInputs::from_history(&[], &events);
    let owners = note_owners(&events);
    copies.extend(action.retain_unconfirmed(|id| saved.has_bubble(id) && !owners.contains_key(id)));
    if !action.prepend_user_messages.iter().any(|note| {
        owners.contains_key(&note.message_id)
            && (note.pending_text_blob().is_some() || note.selected_context.is_some())
    }) {
        return Ok(());
    }

    cache_copies(action, copies, |id| !owners.contains_key(id), blobs).await?;
    let Some(user) = &mut action.user_message else {
        return Ok(());
    };
    // A new note that actually contributes to the input ID rules out every
    // committed batch. Blank placeholders and anonymous notes do not.
    for note in &mut action.prepend_user_messages {
        if owners.contains_key(&note.message_id) {
            continue;
        }
        blobs.hydrate_user_text(note).await?;
        if !note.message_id.is_empty()
            && !break_messages::user_action_context([&*note], user, blobs, true)
                .await?
                .note_ids
                .is_empty()
        {
            copies.extend(action.retain_unconfirmed(|id| owners.contains_key(id)));
            return Ok(());
        }
    }
    // A single committed batch cannot displace any other copies. Its
    // references will be checked by normal admission.
    let batches = action
        .prepend_user_messages
        .iter()
        .filter_map(|m| owners.get(&m.message_id))
        .collect::<HashSet<_>>();
    if batches.len() < 2 {
        return Ok(());
    }
    blobs.hydrate_user_text(user).await?;
    cache_copies(action, copies, |id| owners.contains_key(id), blobs).await?;
    let pending =
        pending_references(&mut action.prepend_user_messages, &owners, store, blobs).await?;
    if let Some(batch) = matching_batch(action, role, parent_call, &owners, blobs, &pending).await?
    {
        copies.extend(
            action.retain_unconfirmed(|id| owners.get(id).is_some_and(|owner| *owner != batch)),
        );
    }
    Ok(())
}

// An old copy can supply bytes without contributing any of its metadata.
// Never validate its own references until it is a candidate for a retry.
async fn cache_copies(
    action: &pb::UserMessageAction,
    copies: &[pb::SelectedContext],
    needs: impl Fn(&str) -> bool,
    blobs: &BlobSynchronizer,
) -> Result<()> {
    let batch = action
        .user_message
        .iter()
        .chain(&action.prepend_user_messages);
    let required = batch.clone().filter(|m| needs(&m.message_id));
    blobs
        .cache_matching(
            required
                .clone()
                .filter_map(pb::UserMessage::pending_text_blob),
            batch
                .clone()
                .filter(|m| !m.text.is_empty())
                .map(|m| m.text.as_bytes()),
        )
        .await?;
    context::cache_selection_copies(
        required.filter_map(|m| m.selected_context.as_ref()),
        batch
            .filter_map(|m| m.selected_context.as_ref())
            .chain(copies),
        blobs,
    )
    .await
}

// Images contribute their digest directly. Only text and review references
// need bytes to reconstruct an input ID. Group those missing by user event.
type PendingReferences<'a> = HashMap<&'a str, Vec<(BlobId, &'static str)>>;

async fn pending_references<'a>(
    notes: &mut [pb::UserMessage],
    owners: &HashMap<String, &'a str>,
    store: &Store,
    blobs: &BlobSynchronizer,
) -> Result<PendingReferences<'a>> {
    let mut pending = PendingReferences::new();
    for note in notes {
        let Some(&event) = owners.get(&note.message_id) else {
            continue;
        };
        if !blobs.hydrate_cached_text(note).await? {
            if let Some(raw) = note.pending_text_blob() {
                pending
                    .entry(event)
                    .or_default()
                    .push((BlobId::from_bytes(raw)?, "user message text"));
            }
        }
        for (raw, kind) in context::selection_references(note) {
            let id = BlobId::from_bytes(raw)?;
            if !blobs.received(&id) && store.claim_cached_blob(&id).await?.is_none() {
                pending.entry(event).or_default().push((id, kind));
            }
        }
    }
    Ok(pending)
}

// Recheck against the final head after the previous owner has settled and
// the client has supplied the remaining data.
pub(super) async fn retain_local_notes(
    action: &mut pb::UserMessageAction,
    role: &str,
    parent_call: Option<&str>,
    head: CheckpointId,
    store: &Store,
    blobs: &BlobSynchronizer,
) -> Result<()> {
    if action
        .user_message
        .as_ref()
        .is_none_or(|user| !user.message_id.is_empty())
        || action
            .prepend_user_messages
            .iter()
            .all(|m| m.message_id.is_empty())
    {
        return Ok(());
    }
    let events = store.branch_runtime_events(head).await?;
    let owners = note_owners(&events);
    let matched =
        matching_batch(action, role, parent_call, &owners, blobs, &HashMap::new()).await?;
    action.prepend_user_messages.retain(|note| {
        owners
            .get(&note.message_id)
            .is_none_or(|owner| Some(*owner) == matched)
    });
    Ok(())
}

fn note_owners(events: &[(String, String)]) -> HashMap<String, &str> {
    let mut owners = HashMap::new();
    for (wire, event) in events {
        for note in input_ids::prepended_ids(wire) {
            owners.insert(note, event.as_str());
        }
    }
    owners
}

async fn matching_batch<'a>(
    action: &mut pb::UserMessageAction,
    role: &str,
    parent_call: Option<&str>,
    owners: &HashMap<String, &'a str>,
    blobs: &BlobSynchronizer,
    pending: &PendingReferences<'_>,
) -> Result<Option<&'a str>> {
    let Some(user) = action.user_message.as_ref() else {
        return Ok(None);
    };
    let notes = &mut action.prepend_user_messages;
    let owner = |note: &pb::UserMessage| owners.get(&note.message_id).copied();
    let mut checked = HashSet::new();
    let mut events = notes
        .iter()
        .rev()
        .filter_map(owner)
        .filter(|event| checked.insert(*event))
        .collect::<Vec<_>>();
    events.sort_by_key(|event| pending.contains_key(event));
    let mut missing = HashSet::new();
    let mut failure = None;
    'candidate: for event in events {
        let Some((original, _)) = event
            .strip_prefix("cursor:user:")
            .and_then(|value| value.rsplit_once(':'))
        else {
            continue;
        };
        if !original.starts_with("subagent-input:") {
            continue;
        }
        // With no local match, normal admission would need these bytes.
        // A missing reference rules out this candidate only. Cancellation,
        // invalid data and transport errors still stop the entire request.
        if let Some(references) = pending.get(event) {
            for (id, kind) in references {
                if missing.contains(id) {
                    continue 'candidate;
                }
                if !blobs.received(id) && blobs.get(id).await?.is_none() {
                    failure.get_or_insert((id, kind));
                    missing.insert(id);
                    continue 'candidate;
                }
            }
            for note in notes.iter_mut().filter(|note| owner(note) == Some(event)) {
                blobs.hydrate_user_text(note).await?;
            }
        }
        let batch = notes
            .iter()
            .filter(|note| owner(note).is_none_or(|id| id == event))
            .collect::<Vec<_>>();
        let context = break_messages::user_action_context(batch, user, blobs, true).await?;
        let candidate = subagent_input_id(
            None,
            role,
            user,
            &context,
            parent_call,
            context::selected_context(user, blobs, true).await?,
            action.trailing_conversation_history.as_ref(),
        )?;
        if candidate == original {
            return Ok(Some(event));
        }
    }
    match failure {
        Some((id, kind)) => Err(Error::Protocol(format!(
            "missing {kind} Blob {}",
            id.to_base64()
        ))),
        None => Ok(None),
    }
}

// Anchor an idless child by both its client position and its actual instruction.
// The position alone is empty on a fresh connection. Text alone would collapse
// an intentionally repeated instruction after the next checkpoint.
pub(super) fn subagent_input_id(
    state: Option<&pb::ConversationStateStructure>,
    role: &str,
    user: &pb::UserMessage,
    action_context: &break_messages::ActionContext<'_>,
    scope: impl serde::Serialize,
    selection: Option<String>,
    trailing: Option<&pb::ConversationHistory>,
) -> Result<String> {
    let empty = Vec::new();
    let images = action_context
        .images(user)
        .map(images::identity)
        .collect::<Result<Vec<_>>>()?;
    // A new Task can deliberately repeat the prompt. The parent's transport
    // request ID, cursor position and line counts can all change on retry.
    let focused = break_messages::ide_state(user)
        .and_then(|ide| ide.visible_files.first())
        .map(|file| client_path::ide_paths(file).0)
        .filter(|path| !path.trim().is_empty())
        .map(client_path::comparison_key);
    let mut identity = serde_json::to_vec(&(
        state.map_or(&empty, |state| &state.root_prompt_messages_json),
        state.map_or(&empty, |state| &state.turns),
        state.and_then(|state| state.summary.as_ref()),
        hooks::append(
            user.replay_text().to_owned(),
            &user.hook_additional_contexts,
        ),
        &action_context.text,
        selection,
        images,
        focused,
        crate::cursor::tools::runtime::subagent_key(role),
        user.replay_thread(),
        scope,
    ))?;
    // Keep these independent of the text and each other. Empty metadata
    // must not change the identity of an ordinary retry.
    let fork = user.replay_fork();
    let sender = user
        .external_sender()
        .map(|s| (s.kind, &s.id, &s.display_name));
    let appended = input_ids::trailing_messages(trailing)
        .map(|m| BlobId::digest(&m.encode_to_vec()).to_base64())
        .collect::<Vec<_>>();
    if fork.is_some() || sender.is_some() || !appended.is_empty() {
        serde_json::to_writer(&mut identity, &(fork, sender, appended))?;
    }
    // Delegated prompts can have no structured sender. Match the transport's
    // replay check so another agent's identical instruction survives a restart.
    let agent = user.sent_by_agent_id.as_deref().unwrap_or_default();
    let prompt = user.prompt_reference_id.as_deref().unwrap_or_default();
    let simulated = user.is_simulated_msg.unwrap_or_default();
    if !agent.is_empty() || !prompt.is_empty() || simulated {
        serde_json::to_writer(&mut identity, &(agent, prompt, simulated))?;
    }
    // Distinct unconfirmed bubbles can render identically. Use their IDs in
    // both the initial input anchor and the live retry identity.
    if !action_context.note_ids.is_empty() {
        serde_json::to_writer(&mut identity, &action_context.note_ids)?;
    }
    Ok(format!(
        "subagent-input:{}",
        BlobId::digest(&identity).to_base64()
    ))
}
