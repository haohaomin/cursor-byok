//! Keeps accepted input identities and delivery presentation across internal Runs.
use crate::{
    cursor::{
        checkpoint::SavedInputs,
        client_path,
        compile::{
            inline_selections, normalize_replay_hooks, project_replay_selection, RuntimeAction,
        },
        protocol::{events, input_ids, proto::agent::v1 as pb},
        services::blob_sync::{ReplayBlobIds, ReplayFormat},
        transport::TransportHandle,
    },
    model::CanonicalMessage,
    store::BlobId,
};
use parking_lot::Mutex;
use prost::Message;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

#[derive(Clone, Default)]
pub(crate) struct Inputs(Arc<Mutex<State>>);

type ChildNotes = Vec<(String, BlobId)>;

#[derive(Default)]
struct State {
    seen: HashSet<String>,
    idless_children: HashMap<(u64, BlobId), HashSet<ChildNotes>>,
    injected_users: HashSet<String>,
    pending: HashMap<String, PendingInput>,
    saved: SavedInputs,
}

impl State {
    fn contains_user(&self, id: &str) -> bool {
        self.injected_users.contains(id) || self.seen.contains(&format!("user-message:{id}"))
    }
}

// Keep notes separate from the instruction. Cursor can resend older
// acknowledged bubbles interleaved with the notes that belong to this turn.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ChildInput {
    instruction: BlobId,
    notes: ChildNotes,
}

// After TurnEnded the transport itself handles KV replies. It cannot wait
// for a Blob read to identify a replay. Compare the submitted instruction,
// using the same content address for inline and referenced text.
pub(super) fn idless_child_input(
    action: &pb::UserMessageAction,
    ids: &ReplayBlobIds,
    inherited_mode: i32,
) -> Option<ChildInput> {
    let user = action.user_message.as_ref()?;
    if !user.message_id.is_empty() {
        return None;
    }
    child_message(
        user,
        &action.prepend_user_messages,
        action.trailing_conversation_history.as_ref(),
        ids,
        inherited_mode,
    )
}

// Live inputs reach here after hydration and assignment of their generated ID.
pub(super) fn child_message(
    user: &pb::UserMessage,
    prepended: &[pb::UserMessage],
    trailing: Option<&pb::ConversationHistory>,
    ids: &ReplayBlobIds,
    inherited_mode: i32,
) -> Option<ChildInput> {
    let mut user = user.clone();
    user.message_id.clear();
    // The same turn may be redelivered without its mode. Resolve that
    // omission only on the comparison copy, preserving explicit switches.
    if user.mode == pb::AgentMode::Unspecified as i32 {
        user.mode = inherited_mode;
    }
    let messages: Vec<_> = input_ids::trailing_messages(trailing).cloned().collect();
    let mut input = pb::UserMessageAction {
        user_message: Some(user),
        prepend_user_messages: prepended.to_vec(),
        trailing_conversation_history: (!messages.is_empty()).then_some(pb::ConversationHistory {
            messages,
            replace_user_info: None,
        }),
        ..Default::default()
    };
    input.retain_unconfirmed(|_| false);
    // A reference can precede its inline copy, even in another bubble.
    // Register the raw-to-decoded mapping before comparing either one.
    for text in input
        .user_message
        .iter()
        .chain(&input.prepend_user_messages)
        .filter_map(|m| m.selected_context.as_ref())
        .flat_map(inline_selections)
    {
        if let Some(decoded) = text.strip_prefix('\u{feff}') {
            ids.remember(
                ReplayFormat::Text,
                BlobId::digest(text.as_bytes()),
                BlobId::digest(decoded.as_bytes()),
            );
        }
    }
    for (index, message) in input
        .user_message
        .iter_mut()
        .chain(&mut input.prepend_user_messages)
        .enumerate()
    {
        // Match subagent_input_id on both the question and its notes. Only
        // the comparison copy changes, never the visible checkpoint.
        message.thread_id = message.replay_thread().map(str::to_owned);
        if message.replay_fork().is_none() {
            message.forked_context = None;
        }
        normalize_replay_hooks(&mut message.hook_additional_contexts);
        message.rich_text = None;
        message.rich_text_blob_id = None;
        // Agent Host can attach the pre-turn snapshot after composing the
        // message. A new Run selects its branch via AgentRunRequest, not this
        // per-bubble reference on a redelivery to the same child.
        message.conversation_state_blob_id.clear();
        // A committed injection is marked as a steer for the Cursor UI.
        // Its original request may not have had that flag or empty fields.
        message.turn_steer = None;
        if message.is_simulated_msg == Some(false) {
            message.is_simulated_msg = None;
        }
        for field in [
            &mut message.sent_by_agent_id,
            &mut message.prompt_reference_id,
            &mut message.subagent_system_reminder,
        ] {
            if field.as_deref() == Some("") {
                *field = None;
            }
        }
        if message.sender.as_ref() == Some(&pb::MessageSender::default()) {
            message.sender = None;
        }
        // Only ordinary prepended bubbles are trimmed by message_body.
        // The same Blob may also be used verbatim in the question or a notice.
        let trim_note = index != 0 && message.external_sender().is_none();
        if !message.text.is_empty() {
            let text = message.replay_text();
            let mut id = BlobId::digest(text.as_bytes());
            if text.len() != message.text.len() {
                ids.remember(
                    ReplayFormat::Text,
                    BlobId::digest(message.text.as_bytes()),
                    id.clone(),
                );
            }
            let body = if trim_note { text.trim() } else { text };
            if body.len() != text.len() {
                let trimmed = BlobId::digest(body.as_bytes());
                ids.remember(ReplayFormat::NoteText, id, trimmed.clone());
                id = trimmed;
            }
            message.text_blob_id = (!body.is_empty()).then(|| id.as_bytes().to_vec());
            message.text.clear();
        } else if let Some(raw) = message.pending_text_blob() {
            let mut id = ids.resolve(ReplayFormat::Text, raw)?;
            if trim_note {
                id = ids.resolve(ReplayFormat::NoteText, id.as_bytes())?;
            }
            message.text_blob_id = (id != BlobId::digest(b"")).then(|| id.as_bytes().to_vec());
        } else {
            message.text_blob_id = None;
        }
        if let Some(selected) = &mut message.selected_context {
            normalize_attachments(selected, ids)?;
            if *selected == pb::SelectedContext::default() {
                message.selected_context = None;
            }
        }
    }
    let notes = input
        .prepend_user_messages
        .drain(..)
        // As in user_action_context, a note ID counts only if the note
        // contributes a body, a hook, or an attachment to this turn.
        .filter(|note| {
            note.text_blob_id.is_some()
                || note.external_sender().is_some()
                || note.forked_context.is_some()
                || !note.hook_additional_contexts.is_empty()
                || note.selected_context.is_some()
        })
        .map(|mut note| {
            // A prepended note supplies context. Only the current instruction
            // selects the mode for this turn.
            note.mode = pb::AgentMode::Unspecified as i32;
            let digest = BlobId::digest(&note.encode_to_vec());
            (note.message_id, digest)
        })
        .collect();
    Some(ChildInput {
        instruction: BlobId::digest(&input.encode_to_vec()),
        notes,
    })
}

// Match selected_context's entries-first ordering and first occurrence wins.
// Only the temporary copy used for replay detection is modified.
fn normalize_attachments(selected: &mut pb::SelectedContext, ids: &ReplayBlobIds) -> Option<()> {
    use pb::{extra_context_entry::DataOrBlobId as Text, selected_image::DataOrBlobId as Image};

    let entries = std::mem::take(&mut selected.extra_context_entries)
        .into_iter()
        .filter_map(|entry| entry.data_or_blob_id)
        .chain(selected.extra_context.drain(..).map(Text::Data));
    let mut seen = HashSet::new();
    for entry in entries {
        let id = match entry {
            Text::Data(text) => {
                let value = text.strip_prefix('\u{feff}').unwrap_or(&text);
                if value.is_empty() {
                    continue;
                }
                BlobId::digest(value.as_bytes())
            }
            Text::BlobId(raw) => {
                let id = ids.resolve(ReplayFormat::Text, &raw)?;
                if id == BlobId::digest(b"") {
                    continue;
                }
                id
            }
        };
        if seen.insert(id.clone()) {
            selected.extra_context_entries.push(pb::ExtraContextEntry {
                data_or_blob_id: Some(Text::BlobId(id.as_bytes().to_vec())),
            });
        }
    }
    for image in &mut selected.selected_images {
        let id = match image.data_or_blob_id.take() {
            Some(Image::Data(bytes)) => BlobId::digest(&bytes).as_bytes().to_vec(),
            Some(Image::BlobIdWithData(pair)) => {
                // Leave a conflicting pair to normal input validation.
                if !pair.data.is_empty()
                    && BlobId::digest(&pair.data).as_bytes() != pair.blob_id.as_slice()
                {
                    return None;
                }
                pair.blob_id
            }
            Some(Image::BlobId(id)) => id,
            None => continue,
        };
        image.data_or_blob_id = Some(Image::BlobId(id));
        // Path-only Task attachments took the None branch above. An
        // embedded image is identified by its bytes and MIME type.
        image.mime_type = image.mime_type.trim().into();
        image.path.clear();
        image.uuid.clear();
        image.dimension = None;
    }
    // Task file references can pick up a display UUID and basename on
    // redelivery. Keep alternate names and all embedded media intact.
    for video in &mut selected.selected_videos {
        if video.data_or_blob_id.is_none() && !video.path.trim().is_empty() {
            video.uuid.clear();
            if video.filename == client_path::file_name(&video.path) {
                video.filename.clear();
            }
        }
    }
    for pr in &mut selected.selected_pull_requests {
        let id = review_id(ids, ReplayFormat::PullRequest, pr.blob_id.take(), pr, |p| {
            &mut p.folder_path
        })?;
        *pr = pb::SelectedPullRequest {
            blob_id: Some(id.as_bytes().to_vec()),
            ..Default::default()
        };
    }
    for diff in &mut selected.git_pr_diff_selections {
        let id = review_id(ids, ReplayFormat::Diff, diff.blob_id.take(), diff, |d| {
            &mut d.file_path
        })?;
        *diff = pb::SelectedGitPrDiffSelection {
            blob_id: Some(id.as_bytes().to_vec()),
            ..Default::default()
        };
    }
    if let std::borrow::Cow::Owned(key) = client_path::selection_key(selected) {
        *selected = key;
    }
    project_replay_selection(selected);
    // Preserve the full directory snapshots, command sources and attachment
    // references. Display labels and link UUIDs do not identify new content.
    for folder in &mut selected.folders {
        // Match folder::compile without truncating the snapshot to its visible listing.
        if folder.relative_path.as_deref() == Some("") {
            folder.relative_path = None;
        }
        if let Some(root) = &mut folder.directory_tree {
            if root.abs_path == folder.path {
                root.abs_path.clear();
            }
            normalize_directory(root);
        }
    }
    for command in &mut selected.cursor_commands {
        command.display_name = None;
        command.full_path = command
            .full_path
            .take()
            .filter(|path| !path.is_empty())
            .map(|path| client_path::windows_key(&path).unwrap_or(path));
    }
    for link in &mut selected.external_links {
        link.uuid.clear();
    }
    if let Some(pb::invocation_context::Data::IdeState(ide)) = selected
        .invocation_context
        .as_mut()
        .and_then(|context| context.data.as_mut())
    {
        // IDE activity is not a new instruction. Keep the ordered file lists
        // and workspace names, independent of cursor and command state.
        ide.currently_viewed_prs.clear();
        for file in ide
            .visible_files
            .iter_mut()
            .chain(&mut ide.recently_viewed_files)
        {
            let (path, relative) = client_path::ide_paths(file);
            *file = pb::invocation_context::ide_state::File {
                path: client_path::comparison_key(path).into_owned(),
                relative_path: relative.map(|name| {
                    client_path::relative_key(path, name).unwrap_or_else(|| name.to_owned())
                }),
                ..Default::default()
            };
        }
        if *ide == pb::invocation_context::IdeState::default() {
            selected.invocation_context = None;
        }
    } else if selected.invocation_context.as_ref() == Some(&pb::InvocationContext::default()) {
        selected.invocation_context = None;
    }
    Some(())
}

// The reference identifies the complete protobuf. A stale preview must
// neither change a replay nor stand in for an unknown reference.
fn review_id<T: Message>(
    ids: &ReplayBlobIds,
    format: ReplayFormat,
    raw: Option<Vec<u8>>,
    value: &mut T,
    path: fn(&mut T) -> &mut String,
) -> Option<BlobId> {
    if let Some(id) = raw.filter(|id| !id.is_empty()) {
        return ids.resolve(format, &id);
    }
    let original = BlobId::digest(&value.encode_to_vec());
    let field = path(value);
    if let Some(key) = client_path::windows_key(field).filter(|key| key != field) {
        *field = key;
        let projected = BlobId::digest(&value.encode_to_vec());
        ids.remember(format, original, projected.clone());
        return Some(projected);
    }
    Some(original)
}

fn normalize_directory(root: &mut pb::LsDirectoryTreeNode) {
    // folder::list sorts siblings by name and never includes terminal activity.
    for file in &mut root.children_files {
        file.terminal_metadata = None;
    }
    root.children_files
        .sort_unstable_by(|a, b| a.name.cmp(&b.name));
    root.children_dirs.sort_by(|a, b| {
        client_path::file_name(&a.abs_path).cmp(client_path::file_name(&b.abs_path))
    });
    for child in &mut root.children_dirs {
        if let Some(path) = client_path::windows_key(&child.abs_path) {
            child.abs_path = path;
        }
        normalize_directory(child);
    }
}

pub(crate) struct PendingInput {
    pub user_message: Option<pb::UserMessage>,
    pub acknowledgements: Vec<String>,
}

impl Inputs {
    pub(super) fn remember_child_input(&self, owner: u64, input: ChildInput) {
        self.0
            .lock()
            .idless_children
            .entry((owner, input.instruction))
            .or_default()
            .insert(input.notes);
    }

    pub(super) fn has_child_input(&self, owner: u64, input: &ChildInput) -> bool {
        let state = self.0.lock();
        let Some(batches) = state
            .idless_children
            .get(&(owner, input.instruction.clone()))
        else {
            return false;
        };
        // A confirmed note is filtered by ID before delivery. Compare it by
        // that same ID here, or a changed copy can replay the question alone.
        // Unconfirmed and anonymous notes still require the original digest.
        batches.iter().any(|batch| {
            if batch.len() > input.notes.len() {
                return false;
            }
            let mut expected = batch.iter().peekable();
            for note in &input.notes {
                if expected.next_if_eq(&note).is_some() {
                    continue;
                }
                let id = &note.0;
                if id.is_empty() || !state.saved.has_bubble(id) && !state.contains_user(id) {
                    return false;
                }
                // A known extra bubble must not change the order of the batch.
                expected.next_if(|(original, _)| original == id);
            }
            expected.next().is_none()
        })
    }

    pub fn restore(&self, messages: &[CanonicalMessage], archived: &[(String, String)]) {
        let saved = SavedInputs::from_history(messages, archived);
        self.0.lock().saved = saved;
    }
    pub fn has_steer(&self, event: &str) -> bool {
        self.0.lock().saved.steers.contains(event)
    }

    pub fn save_steer(&self, event: &str) {
        self.0.lock().saved.steers.insert(event.to_owned());
    }

    pub fn saved_user(&self, id: &str) -> bool {
        self.0.lock().saved.has_user(id)
    }
    pub fn saved_bubble(&self, id: &str) -> bool {
        self.0.lock().saved.has_bubble(id)
    }
    pub fn remember_prepended(&self, messages: &[CanonicalMessage]) {
        let mut state = self.0.lock();
        for message in messages {
            state.saved.record_prepended(&message.message_id);
        }
    }
    pub fn saved_injection(&self, id: &str, user_id: Option<&str>) -> bool {
        let state = self.0.lock();
        state.saved.injections.contains(id)
            || user_id.is_some_and(|user| state.saved.users.contains(user))
    }

    pub fn contains(&self, id: &str) -> bool {
        self.0.lock().seen.contains(id)
    }
    pub fn contains_user(&self, message_id: &str) -> bool {
        self.0.lock().contains_user(message_id)
    }
    pub fn mark_seen(&self, id: String) -> bool {
        self.0.lock().seen.insert(id)
    }
    // An input still in the ordered inbox and one already queued for the
    // output owner share a single receipt, even when stop separates retries.
    pub fn reject_unaccepted(
        &self,
        handle: &TransportHandle,
        action: RuntimeAction,
        initial: &[pb::UserMessage],
    ) {
        self.reject_once(handle, action, initial, |id| self.mark_seen(id));
    }

    pub(super) fn reject_once(
        &self,
        handle: &TransportHandle,
        action: RuntimeAction,
        initial: &[pb::UserMessage],
        first_rejection: impl FnOnce(String) -> bool,
    ) {
        let id = match action {
            RuntimeAction::Steer(_) => return,
            RuntimeAction::Inject(action, _) => {
                if action.injection_id.is_empty()
                    || self.saved_injection(&action.injection_id, None)
                {
                    return;
                }
                action.injection_id
            }
            RuntimeAction::UserMessage(action, _) => {
                let Some(user) = action.user_message else {
                    return;
                };
                let id = user.message_id;
                if id.is_empty()
                    || self.contains_user(&id)
                    || self.saved_user(&id)
                    || initial.iter().any(|input| input.message_id == id)
                {
                    return;
                }
                format!("user-message:{id}")
            }
        };
        if first_rejection(id.clone()) {
            let _ = handle.emit(&events::context_injection_rejected(
                id,
                "The target Run ended before accepting this input; submit it in a new turn".into(),
            ));
        }
    }

    pub fn queue(&self, id: String, user_message: Option<pb::UserMessage>) {
        let mut state = self.0.lock();
        state.seen.insert(id.clone());
        if let Some(user) = &user_message {
            if id != format!("user-message:{}", user.message_id) {
                state.injected_users.insert(user.message_id.clone());
            }
        }
        state.pending.insert(
            id.clone(),
            PendingInput {
                user_message,
                acknowledgements: vec![id],
            },
        );
    }
    // An explicit claim of an ordinary input shares its commit, but the
    // client still waits for the claim's own delivery notification.
    pub fn attach_acknowledgement(&self, original: &str, id: String) -> bool {
        let mut state = self.0.lock();
        let Some(pending) = state.pending.get_mut(original) else {
            return false;
        };
        pending.acknowledgements.push(id.clone());
        state.seen.insert(id);
        true
    }
    pub fn has_pending(&self) -> bool {
        !self.0.lock().pending.is_empty()
    }

    pub(super) fn reject_deferred(&self, handle: &TransportHandle, id: &str) {
        if let Some(input) = self.take(id) {
            for claim in input.acknowledgements {
                let _ = handle.emit(&events::context_injection_rejected(
                    claim,
                    "The summary stopped before this input was delivered. Submit it in a new turn."
                        .into(),
                ));
            }
        }
    }

    pub fn take(&self, id: &str) -> Option<PendingInput> {
        self.0.lock().pending.remove(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Origin, Role};

    fn saved(id: &str) -> CanonicalMessage {
        let mut message = CanonicalMessage::text(id, Role::User, Origin::Runtime, "same text");
        message.runtime_event_id = input_ids::runtime_event_id(id);
        message
    }

    #[test]
    fn child_retry_keeps_populated_trailing_messages_in_order() {
        use pb::conversation_history_message::Message;
        let key = |entries: &[Option<Message>], replace_user_info| {
            let tail = pb::ConversationHistory {
                messages: entries
                    .iter()
                    .cloned()
                    .map(|message| pb::ConversationHistoryMessage { message })
                    .collect(),
                replace_user_info,
            };
            child_message(
                &pb::UserMessage::default(),
                &[],
                Some(&tail),
                &ReplayBlobIds::default(),
                0,
            )
            .unwrap()
        };
        let a = Some(Message::User(Default::default()));
        let b = Some(Message::Assistant(Default::default()));
        let both = key(&[a.clone(), b.clone()], None);
        assert_eq!(both, key(&[a.clone(), None, b.clone()], Some(true)));
        assert_ne!(both, key(std::slice::from_ref(&b), None));
        assert_ne!(both, key(&[b, a], None));
    }

    #[test]
    fn child_retry_ignores_delivery_markers_but_keeps_sender_and_prompt_identity() {
        let ids = ReplayBlobIds::default();
        let key = |user: &pb::UserMessage| child_message(user, &[], None, &ids, 0).unwrap();
        let mut user = pb::UserMessage {
            text: "follow up".into(),
            ..Default::default()
        };
        let sent = key(&user);
        user.turn_steer = Some(true);
        user.is_simulated_msg = Some(false);
        user.sent_by_agent_id = Some(String::new());
        user.sender = Some(pb::MessageSender::default());
        user.prompt_reference_id = Some(String::new());
        user.selected_context = Some(pb::SelectedContext {
            invocation_context: Some(pb::InvocationContext {
                data: Some(pb::invocation_context::Data::IdeState(Default::default())),
            }),
            ..Default::default()
        });
        assert_eq!(sent, key(&user));
        user.is_simulated_msg = Some(true);
        assert_ne!(sent, key(&user));
        user.is_simulated_msg = None;
        user.sent_by_agent_id = Some("worker".into());
        assert_ne!(sent, key(&user));
        user.sent_by_agent_id = None;
        user.prompt_reference_id = Some("another prompt".into());
        assert_ne!(sent, key(&user));
        user.prompt_reference_id = None;
        user.sender.as_mut().unwrap().kind = pb::message_sender::Kind::ProjectTeammate as i32;
        assert_ne!(sent, key(&user));
    }

    #[test]
    fn child_retry_compares_empty_reminders_and_note_metadata_like_the_question() {
        let ids = ReplayBlobIds::default();
        let key = |user: &pb::UserMessage| {
            child_message(user, std::slice::from_ref(user), None, &ids, 0).unwrap()
        };
        let mut user = pb::UserMessage {
            text: "review".into(),
            thread_id: Some("thread".into()),
            ..Default::default()
        };
        let original = key(&user);
        user.thread_id = Some(" thread ".into());
        user.forked_context = Some(String::new());
        user.subagent_system_reminder = Some(String::new());
        assert_eq!(key(&user), original);
        user.subagent_system_reminder = Some("new reminder".into());
        assert_ne!(key(&user).instruction, original.instruction);
        user.forked_context = Some("new branch".into());
        user.subagent_system_reminder = None;
        assert_ne!(key(&user).notes, original.notes);
    }

    #[test]
    fn child_retry_only_takes_the_mode_from_the_current_instruction() {
        use pb::AgentMode::{Agent, Ask, Plan, Unspecified};
        let ids = ReplayBlobIds::default();
        let key = |mode, note_mode, text: &str| {
            let user = pb::UserMessage {
                text: "edit".into(),
                mode: mode as i32,
                ..Default::default()
            };
            let note = pb::UserMessage {
                text: text.into(),
                mode: note_mode as i32,
                ..Default::default()
            };
            child_message(&user, &[note], None, &ids, Agent as i32).unwrap()
        };
        let sent = key(Agent, Plan, "context");
        assert_eq!(sent, key(Agent, Unspecified, "context"));
        assert_eq!(sent, key(Unspecified, Ask, "context"));
        assert_ne!(sent, key(Ask, Plan, "context"));
        assert_ne!(sent, key(Agent, Plan, "edited"));
    }

    #[test]
    fn child_retry_trims_ordinary_notes_without_reinterpreting_other_text() {
        let ids = ReplayBlobIds::default();
        let key = |user: &pb::UserMessage, notes: &[pb::UserMessage]| {
            child_message(user, notes, None, &ids, 0).unwrap()
        };
        let user = pb::UserMessage::default();
        let note = |text: &str| pb::UserMessage {
            message_id: "note".into(),
            text: text.into(),
            ..Default::default()
        };
        let reference = |text: &str| pb::UserMessage {
            text_blob_id: Some(BlobId::digest(text.as_bytes()).as_bytes().to_vec()),
            ..note("")
        };
        let empty = key(&user, &[]);
        let padded = "\u{feff} \n";
        assert_eq!(empty, key(&user, &[note(padded)]));
        assert_eq!(empty, key(&user, &[reference(padded)]));
        assert_ne!(empty, key(&user, &[reference("unknown")]));
        assert_ne!(empty, key(&reference(padded), &[]));
        assert_eq!(key(&note(padded), &[]), key(&reference(padded), &[]));

        let plain = key(&user, &[note("content")]);
        assert_eq!(plain, key(&user, &[note(" content ")]));
        assert_eq!(plain, key(&user, &[reference(" content ")]));
        let mut external = note(" content ");
        external.sender = Some(pb::MessageSender {
            kind: pb::message_sender::Kind::ProjectTeammate as i32,
            ..Default::default()
        });
        let spaced = key(&user, &[external.clone()]);
        external.text = "content".into();
        assert_ne!(spaced, key(&user, &[external]));

        let mut attached = note("");
        attached.selected_context = Some(pb::SelectedContext {
            extra_context: vec!["attachment".into()],
            ..Default::default()
        });
        assert_ne!(empty, key(&user, &[attached]));
    }

    #[test]
    fn child_retry_compares_only_delivered_hook_bodies_in_order() {
        let ids = ReplayBlobIds::default();
        let key = |hooks: &[&str], event: &str| {
            let user = pb::UserMessage {
                text: "check".into(),
                hook_additional_contexts: hooks
                    .iter()
                    .map(|content| pb::HookAdditionalContext {
                        hook_event_name: event.into(),
                        content: content.to_string(),
                    })
                    .collect(),
                ..Default::default()
            };
            child_message(&user, std::slice::from_ref(&user), None, &ids, 0).unwrap()
        };
        let first = key(&["one", "two"], "original");
        assert_eq!(first, key(&[" one", "\u{feff}", "two\n"], "replay"));
        assert_ne!(
            first.instruction,
            key(&["two", "one"], "original").instruction
        );
        assert_ne!(first.notes, key(&["one", "edited"], "original").notes);
        let plain = key(&[], "");
        assert_eq!(plain, key(&[&"🙂".repeat(5001)], "long"));
        assert_ne!(plain, key(&[&"🙂".repeat(5000)], "limit"));
    }

    #[test]
    fn child_text_replays_compare_exactly_one_leading_bom_in_either_form() {
        let ids = ReplayBlobIds::default();
        let key = |text: &str, blob: Option<&str>| {
            let message = pb::UserMessage {
                text: text.into(),
                text_blob_id: blob.map(|body| BlobId::digest(body.as_bytes()).as_bytes().to_vec()),
                ..Default::default()
            };
            let action = pb::UserMessageAction {
                user_message: Some(message.clone()),
                prepend_user_messages: vec![message],
                ..Default::default()
            };
            idless_child_input(&action, &ids, 0).unwrap()
        };
        let one = "\u{feff}review";
        let two = "\u{feff}\u{feff}review";
        let plain = key("review", None);
        assert_eq!(plain, key(one, None));
        assert_eq!(plain, key("", Some(one)));
        let double = key(two, None);
        assert_ne!(plain, double);
        assert_eq!(double, key("", Some(two)));
        assert_eq!(double, key(one, Some(two)));
        assert_ne!(plain, key("re\u{feff}view", None));
        assert_ne!(plain, key("\u{feff}changed", Some(one)));
        assert_eq!(key("", None), key("\u{feff}", None));

        let mut copies = pb::UserMessageAction {
            prepend_user_messages: vec![
                pb::UserMessage {
                    message_id: "note".into(),
                    text_blob_id: Some(BlobId::digest(two.as_bytes()).as_bytes().to_vec()),
                    ..Default::default()
                },
                pb::UserMessage {
                    message_id: "note".into(),
                    text: two.into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        copies.retain_unconfirmed(|_| false);
        assert_eq!(copies.prepend_user_messages.len(), 1);
        let note = &copies.prepend_user_messages[0];
        assert_eq!(note.text, one);
        assert_eq!(note.replay_text(), one);
        assert!(note.pending_text_blob().is_none());
    }

    #[test]
    fn late_child_replays_match_text_references_only_in_the_original_turn() {
        let inputs = Inputs::default();
        let message = |body: &str| pb::UserMessage {
            text: body.into(),
            ..Default::default()
        };
        let mut action = pb::UserMessageAction {
            user_message: Some(message("review")),
            prepend_user_messages: vec![message("first")],
            ..Default::default()
        };
        let ids = ReplayBlobIds::default();
        let original = idless_child_input(&action, &ids, 0).unwrap();
        inputs.remember_child_input(1, original.clone());
        for user in action
            .user_message
            .iter_mut()
            .chain(&mut action.prepend_user_messages)
        {
            user.text_blob_id = Some(BlobId::digest(user.text.as_bytes()).as_bytes().to_vec());
            user.text.clear();
        }
        let replay = idless_child_input(&action, &ids, 0).unwrap();
        assert_eq!(original, replay);
        assert!(inputs.has_child_input(1, &replay));
        assert!(!inputs.has_child_input(2, &replay));
        action.prepend_user_messages.clear();
        assert!(!inputs.has_child_input(1, &idless_child_input(&action, &ids, 0).unwrap()));
    }

    #[test]
    fn child_retries_skip_only_known_extras_and_require_the_delivered_note_order() {
        let inputs = Inputs::default();
        let key = |notes: &[&str]| {
            let mut action = pb::UserMessageAction {
                user_message: Some(pb::UserMessage::default()),
                ..Default::default()
            };
            for &id in notes {
                action.prepend_user_messages.push(pb::UserMessage {
                    message_id: id.into(),
                    text: "same text".into(),
                    ..Default::default()
                });
            }
            idless_child_input(&action, &ReplayBlobIds::default(), 0).unwrap()
        };
        inputs.remember_child_input(1, key(&["a", "b"]));
        let saved_id = input_ids::user_message_id("user-message:first", &["a", "b", "older"]);
        inputs.restore(&[saved(&saved_id)], &[]);
        let retry = key(&["first", "a", "older", "b"]);
        assert!(inputs.has_child_input(1, &retry));
        for changed in [
            key(&["b", "a"]),
            key(&["b", "older", "a"]),
            key(&["a", "b", "new"]),
            key(&["a", "", "b"]),
            key(&["a"]),
        ] {
            assert!(!inputs.has_child_input(1, &changed));
        }
        inputs.restore(&[], &[]);
        assert!(!inputs.has_child_input(1, &retry));
    }

    #[test]
    fn changed_note_copies_match_by_id_only_on_the_branch_that_accepted_them() {
        let inputs = Inputs::default();
        let key = |text: &str| {
            child_message(
                &pb::UserMessage::default(),
                &[pb::UserMessage {
                    message_id: "note".into(),
                    text: text.into(),
                    ..Default::default()
                }],
                None,
                &ReplayBlobIds::default(),
                0,
            )
            .unwrap()
        };
        inputs.remember_child_input(1, key("original"));
        let retry = key("changed");
        assert!(!inputs.has_child_input(1, &retry));
        let id = input_ids::user_message_id("user-message:first", &["note"]);
        inputs.restore(&[saved(&id)], &[]);
        assert!(inputs.has_child_input(1, &retry));
        assert!(!inputs.has_child_input(2, &retry));
        inputs.restore(&[], &[]);
        assert!(!inputs.has_child_input(1, &retry));
    }

    #[test]
    fn repeated_note_copies_do_not_change_a_child_retry() {
        let ids = ReplayBlobIds::default();
        let mut action = pb::UserMessageAction {
            user_message: Some(pb::UserMessage {
                text: "review".into(),
                ..Default::default()
            }),
            prepend_user_messages: vec![pb::UserMessage {
                message_id: "note".into(),
                text: "first".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let original = idless_child_input(&action, &ids, 0).unwrap();
        let mut pending = action.prepend_user_messages[0].clone();
        pending.text_blob_id = Some(BlobId::digest(b"first").as_bytes().to_vec());
        pending.text.clear();
        action.prepend_user_messages.insert(0, pending);
        assert_eq!(idless_child_input(&action, &ids, 0).unwrap(), original);
        action.prepend_user_messages[0].text_blob_id =
            Some(BlobId::digest(b"edit").as_bytes().to_vec());
        assert_ne!(idless_child_input(&action, &ids, 0).unwrap(), original);
    }

    #[test]
    fn child_retry_can_supply_the_bom_text_after_its_reference() {
        use pb::extra_context_entry::DataOrBlobId::{BlobId as Reference, Data};
        let key = |entries: Vec<_>| {
            child_selection(Some(pb::SelectedContext {
                extra_context_entries: entries
                    .into_iter()
                    .map(|data_or_blob_id| pb::ExtraContextEntry {
                        data_or_blob_id: Some(data_or_blob_id),
                    })
                    .collect(),
                ..Default::default()
            }))
            .unwrap()
        };
        let text = "\u{feff}intro";
        let reference = Reference(BlobId::digest(text.as_bytes()).as_bytes().to_vec());
        let inline = Data(text.into());
        let first = key(vec![inline.clone()]);
        assert_eq!(key(vec![reference.clone(), inline.clone()]), first);
        assert_eq!(key(vec![inline, reference]), first);
        assert_ne!(key(vec![Data(format!("\u{feff}{text}"))]), first);
    }

    #[test]
    fn late_child_replays_compare_attachment_text_in_model_order() {
        use pb::extra_context_entry::DataOrBlobId::{BlobId as Reference, Data};
        let entry = |data| pb::ExtraContextEntry {
            data_or_blob_id: Some(data),
        };
        let mut selected = pb::SelectedContext {
            extra_context: vec!["first".into(), "second".into()],
            ..Default::default()
        };
        let original = child_selection(Some(selected.clone()));
        selected.extra_context.reverse();
        assert_ne!(child_selection(Some(selected.clone())), original);
        selected.extra_context_entries = vec![
            entry(Reference(BlobId::digest(b"first").as_bytes().to_vec())),
            entry(Data("second".into())),
        ];
        assert_eq!(child_selection(Some(selected.clone())), original);
        selected.extra_context_entries[1] = entry(Data("different".into()));
        assert_ne!(child_selection(Some(selected)), original);
        assert_eq!(
            child_selection(None),
            child_selection(Some(pb::SelectedContext {
                extra_context: vec![String::new()],
                extra_context_entries: vec![entry(Reference(
                    BlobId::digest(b"").as_bytes().to_vec()
                ))],
                ..Default::default()
            }))
        );
    }

    fn child_selection(selected_context: Option<pb::SelectedContext>) -> Option<ChildInput> {
        idless_child_input(
            &pb::UserMessageAction {
                user_message: Some(pb::UserMessage {
                    text: "review".into(),
                    selected_context,
                    ..Default::default()
                }),
                ..Default::default()
            },
            &ReplayBlobIds::default(),
            0,
        )
    }

    #[test]
    fn child_retries_only_normalize_relative_names_for_windows_attachments() {
        use pb::invocation_context::{ide_state::File, Data, IdeState};
        let key = |path: &str, name: &str| {
            child_selection(Some(pb::SelectedContext {
                code_selections: vec![pb::SelectedCodeSelection {
                    path: path.into(),
                    relative_path: Some(name.into()),
                    content: r"api\demo".into(),
                    ..Default::default()
                }],
                folders: vec![pb::SelectedFolder {
                    path: path.into(),
                    relative_path: Some(name.into()),
                    ..Default::default()
                }],
                invocation_context: Some(pb::InvocationContext {
                    data: Some(Data::IdeState(IdeState {
                        recently_viewed_files: vec![File {
                            path: path.into(),
                            relative_path: Some(name.into()),
                            ..Default::default()
                        }],
                        ..Default::default()
                    })),
                }),
                ..Default::default()
            }))
            .unwrap()
        };
        for path in [r"C:\work\demo", "//host/share/demo"] {
            assert_eq!(key(path, r"app\demo"), key(path, "app/demo"));
            assert_ne!(key(path, r"app\demo"), key(path, "app/Demo"));
            assert_ne!(key(path, r"app\demo"), key(path, "backend/demo"));
        }
        for path in ["", "src/demo", "/work/demo"] {
            assert_ne!(key(path, r"app\demo"), key(path, "app/demo"));
        }
        assert_ne!(key("/work/demo", r"C:\demo"), key("/work/demo", "C:/demo"));
    }

    #[test]
    fn child_retries_compare_nested_folder_paths_and_attached_command_paths() {
        let key = |path: &str, name: &str| {
            child_selection(Some(pb::SelectedContext {
                folders: vec![pb::SelectedFolder {
                    directory_tree: Some(pb::LsDirectoryTreeNode {
                        children_dirs: vec![pb::LsDirectoryTreeNode {
                            abs_path: path.into(),
                            ..Default::default()
                        }],
                        ..Default::default()
                    }),
                    ..Default::default()
                }],
                cursor_commands: vec![pb::SelectedCursorCommand {
                    full_path: Some(name.into()),
                    content: "review".into(),
                    ..Default::default()
                }],
                ..Default::default()
            }))
        };
        let original = key(r"C:\前端\src", r"C:\前端\review.md").unwrap();
        assert_eq!(
            key("c:/前端/src", "C:/前端/review.md"),
            Some(original.clone())
        );
        assert_ne!(key("c:/前端/Src", "C:/前端/review.md").unwrap(), original);
        assert_ne!(key("c:/前端/src", "C:/后端/review.md").unwrap(), original);
    }

    #[test]
    fn child_replays_ignore_display_details_but_preserve_the_focused_file() {
        use pb::invocation_context::{ide_state, Data, IdeState};
        let mut user = pb::UserMessageAction {
            user_message: Some(pb::UserMessage {
                text: "review".into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let mut key = |path: &str, line: i32| {
            let message = user.user_message.as_mut().unwrap();
            message.rich_text = Some(format!("view {line}"));
            message.selected_context = Some(pb::SelectedContext {
                invocation_context: Some(pb::InvocationContext {
                    data: Some(Data::IdeState(IdeState {
                        visible_files: vec![ide_state::File {
                            path: path.into(),
                            total_lines: line,
                            cursor_position: Some(ide_state::file::CursorPosition {
                                line,
                                ..Default::default()
                            }),
                            ..Default::default()
                        }],
                        ..Default::default()
                    })),
                }),
                selected_images: vec![pb::SelectedImage {
                    mime_type: "image/png".into(),
                    data_or_blob_id: Some(pb::selected_image::DataOrBlobId::Data(vec![1, 2])),
                    uuid: format!("attachment-{line}"),
                    path: format!("preview-{line}.png"),
                    ..Default::default()
                }],
                ..Default::default()
            });
            idless_child_input(&user, &ReplayBlobIds::default(), 0).unwrap()
        };
        assert_eq!(key("a.rs", 4), key("a.rs", 6));
        assert_ne!(key("a.rs", 4), key("b.rs", 4));
        assert_eq!(key(r"C:\work\a.rs", 4), key("c:/work/a.rs", 6));
        assert_ne!(key(r"C:\work\a.rs", 4), key("d:/work/a.rs", 4));
        assert_ne!(key(r"C:\work\a.rs", 4), key("C:/work/A.rs", 4));
        assert_ne!(key(r"/work/a\b.rs", 4), key("/work/a/b.rs", 4));
    }

    #[test]
    fn late_child_replays_compare_image_contents_and_validate_paired_bytes() {
        use pb::selected_image::{BlobIdWithData, DataOrBlobId};
        let key = |payload| {
            child_selection(Some(pb::SelectedContext {
                selected_images: vec![pb::SelectedImage {
                    mime_type: "image/png".into(),
                    data_or_blob_id: Some(payload),
                    ..Default::default()
                }],
                ..Default::default()
            }))
        };
        let data = b"image-a".to_vec();
        let id = BlobId::digest(&data).as_bytes().to_vec();
        let original = key(DataOrBlobId::Data(data.clone())).unwrap();
        let paired = |data| {
            DataOrBlobId::BlobIdWithData(BlobIdWithData {
                blob_id: id.clone(),
                data,
            })
        };
        assert_eq!(
            key(DataOrBlobId::BlobId(id.clone())).as_ref(),
            Some(&original)
        );
        assert_eq!(key(paired(data)).as_ref(), Some(&original));
        assert_ne!(
            key(DataOrBlobId::Data(b"image-b".to_vec())).as_ref(),
            Some(&original)
        );
        assert_eq!(key(paired(b"wrong".to_vec())), None);
    }

    #[test]
    fn restored_steering_belongs_only_to_the_selected_branch() {
        let inputs = Inputs::default();
        let event = "task-steer:call";
        inputs.save_steer(event);
        assert!(inputs.has_steer(event));
        let id = format!("runtime:{event}");
        inputs.restore(&[saved(&id)], &[]);
        assert!(inputs.has_steer(event));
        inputs.restore(&[], &[(id, event.into())]);
        assert!(inputs.has_steer(event));
        assert!(!inputs.contains(event));
        inputs.restore(&[], &[]);
        assert!(!inputs.has_steer(event));
    }

    #[test]
    fn selected_branch_replaces_saved_receipts_without_losing_pending_input() {
        let inputs = Inputs::default();
        inputs.queue("awaiting".into(), None);
        let user = "user:甲:1";
        let injection = "claim:乙:2";
        inputs.restore(&[saved(&input_ids::injected_user(user, injection))], &[]);
        assert!(inputs.saved_user(user));
        assert!(inputs.saved_injection(injection, None));
        assert!(!inputs.saved_user(injection));
        assert!(!inputs.saved_injection(user, None));
        inputs.restore(&[saved("runtime:cursor:user:other:input:digest")], &[]);
        assert!(!inputs.saved_user(user));
        assert!(!inputs.saved_injection(injection, None));
        assert!(inputs.saved_user("other:input"));
        assert!(inputs.saved_injection("new-claim", Some("other:input")));
        assert!(inputs.take("awaiting").is_some());
    }

    #[test]
    fn system_claim_and_tool_ids_do_not_reserve_ordinary_users() {
        let inputs = Inputs::default();
        let mut tool = saved("runtime:user-message:call");
        tool.role = Role::Tool;
        tool.origin = Origin::Tool;
        inputs.restore(&[tool, saved("runtime:inject-context:notice")], &[]);
        assert!(inputs.saved_injection("notice", None));
        assert!(!inputs.saved_user("notice"));
        assert!(!inputs.saved_user("call"));
        assert!(!inputs.saved_injection("different", Some("call")));
    }
}
