//! Keeps accepted input identities and delivery presentation across internal Runs.
use crate::{
    cursor::{
        checkpoint::SavedInputs,
        compile::RuntimeAction,
        protocol::{events, proto::agent::v1 as pb},
        services::blob_sync::TextBlobIds,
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

#[derive(Default)]
struct State {
    seen: HashSet<String>,
    idless_children: HashSet<(u64, BlobId)>,
    injected_users: HashSet<String>,
    pending: HashMap<String, PendingInput>,
    saved: SavedInputs,
}

// After TurnEnded the transport itself handles KV replies. It cannot wait
// for a Blob read to identify a replay. Compare the submitted instruction,
// using the same content address for inline and referenced text.
pub(super) fn idless_child_input(
    action: &pb::UserMessageAction,
    ids: &TextBlobIds,
) -> Option<BlobId> {
    let user = action.user_message.as_ref()?;
    if !user.message_id.is_empty() {
        return None;
    }
    child_message(
        user,
        &action.prepend_user_messages,
        action.trailing_conversation_history.as_ref(),
        ids,
    )
}

// Live inputs reach here after hydration and assignment of their generated ID.
pub(super) fn child_message(
    user: &pb::UserMessage,
    prepended: &[pb::UserMessage],
    trailing: Option<&pb::ConversationHistory>,
    ids: &TextBlobIds,
) -> Option<BlobId> {
    let mut user = user.clone();
    user.message_id.clear();
    let mut input = pb::UserMessageAction {
        user_message: Some(user),
        prepend_user_messages: prepended.to_vec(),
        trailing_conversation_history: trailing.cloned(),
        ..Default::default()
    };
    input.retain_unconfirmed(|_| false);
    for message in input
        .user_message
        .iter_mut()
        .chain(&mut input.prepend_user_messages)
    {
        message.rich_text = None;
        message.rich_text_blob_id = None;
        if !message.text.is_empty() {
            message.text_blob_id =
                Some(BlobId::digest(message.text.as_bytes()).as_bytes().to_vec());
            message.text.clear();
        } else if let Some(raw) = message.pending_text_blob() {
            let id = ids.resolve(raw)?;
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
    Some(BlobId::digest(&input.encode_to_vec()))
}

// Match selected_context's entries-first ordering and first occurrence wins.
// Only the temporary copy used for replay detection is modified.
fn normalize_attachments(selected: &mut pb::SelectedContext, ids: &TextBlobIds) -> Option<()> {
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
                let id = ids.resolve(&raw)?;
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
    if let Some(pb::invocation_context::Data::IdeState(ide)) = selected
        .invocation_context
        .as_mut()
        .and_then(|context| context.data.as_mut())
    {
        for file in ide
            .visible_files
            .iter_mut()
            .chain(&mut ide.recently_viewed_files)
        {
            for path in std::iter::once(&mut file.path).chain(&mut file.relative_path) {
                if let Some(key) = crate::cursor::client_path::windows_key(path) {
                    *path = key;
                }
            }
            file.cursor_position = None;
            file.total_lines = 0;
        }
    }
    Some(())
}

pub(crate) struct PendingInput {
    pub user_message: Option<pb::UserMessage>,
    pub acknowledgements: Vec<String>,
}

impl Inputs {
    pub fn remember_child_input(&self, owner: u64, input: BlobId) {
        self.0.lock().idless_children.insert((owner, input));
    }

    pub fn has_child_input(&self, owner: u64, input: BlobId) -> bool {
        self.0.lock().idless_children.contains(&(owner, input))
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
        let state = self.0.lock();
        state.injected_users.contains(message_id)
            || state.seen.contains(&format!("user-message:{message_id}"))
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
    use crate::{
        cursor::protocol::input_ids,
        model::{Origin, Role},
    };

    fn saved(id: &str) -> CanonicalMessage {
        let mut message = CanonicalMessage::text(id, Role::User, Origin::Runtime, "same text");
        message.runtime_event_id = input_ids::runtime_event_id(id);
        message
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
        let ids = TextBlobIds::default();
        let original = idless_child_input(&action, &ids).unwrap();
        inputs.remember_child_input(1, original.clone());
        for user in action
            .user_message
            .iter_mut()
            .chain(&mut action.prepend_user_messages)
        {
            user.text_blob_id = Some(BlobId::digest(user.text.as_bytes()).as_bytes().to_vec());
            user.text.clear();
        }
        let replay = idless_child_input(&action, &ids).unwrap();
        assert_eq!(original, replay);
        assert!(inputs.has_child_input(1, replay.clone()));
        assert!(!inputs.has_child_input(2, replay));
        action.prepend_user_messages.clear();
        assert!(!inputs.has_child_input(1, idless_child_input(&action, &ids).unwrap()));
    }

    #[test]
    fn repeated_note_copies_do_not_change_a_child_retry() {
        let ids = TextBlobIds::default();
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
        let original = idless_child_input(&action, &ids).unwrap();
        let mut pending = action.prepend_user_messages[0].clone();
        pending.text_blob_id = Some(BlobId::digest(b"first").as_bytes().to_vec());
        pending.text.clear();
        action.prepend_user_messages.insert(0, pending);
        assert_eq!(idless_child_input(&action, &ids).unwrap(), original);
        action.prepend_user_messages[0].text_blob_id =
            Some(BlobId::digest(b"edit").as_bytes().to_vec());
        assert_ne!(idless_child_input(&action, &ids).unwrap(), original);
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

    fn child_selection(selected_context: Option<pb::SelectedContext>) -> Option<BlobId> {
        idless_child_input(
            &pb::UserMessageAction {
                user_message: Some(pb::UserMessage {
                    text: "review".into(),
                    selected_context,
                    ..Default::default()
                }),
                ..Default::default()
            },
            &TextBlobIds::default(),
        )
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
            idless_child_input(&user, &TextBlobIds::default()).unwrap()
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
