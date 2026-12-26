//! A reconnecting client can only open references it supplied or acknowledged.
use cursor_server::{cursor::protocol::proto::agent::v1 as pb, store::BlobId};
use prost::Message;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub(super) struct Cache {
    supplied: HashSet<Vec<u8>>,
    received: HashMap<Vec<u8>, Vec<u8>>,
}

impl Cache {
    pub(super) fn from_state(state: Option<&pb::ConversationStateStructure>) -> Self {
        let Some(state) = state else {
            return Self::default();
        };
        Self {
            supplied: state
                .turns
                .iter()
                .chain(&state.todos)
                .chain(&state.root_prompt_messages_json)
                .chain(&state.plan)
                .chain(&state.summary)
                .chain(&state.summary_archive)
                .chain(&state.summary_archives)
                .chain(
                    state
                        .file_states_v2
                        .values()
                        .flat_map(|f| f.initial_content.iter().chain(&f.content)),
                )
                .cloned()
                .collect(),
            ..Self::default()
        }
    }

    pub(super) fn put(&mut self, args: pb::SetBlobArgs) {
        assert_eq!(
            BlobId::digest(&args.blob_data).as_bytes(),
            args.blob_id.as_slice()
        );
        assert!(
            !self.supplied.contains(&args.blob_id),
            "KV SET repeated a client-supplied blob ({} bytes)",
            args.blob_data.len()
        );
        assert!(
            self.received.insert(args.blob_id, args.blob_data).is_none(),
            "duplicate KV SET"
        );
    }

    pub(super) fn check_history(&self, id: &str, state: &pb::ConversationStateStructure) {
        for raw in state
            .root_prompt_messages_json
            .iter()
            .chain(&state.plan)
            .chain(&state.summary)
        {
            assert!(
                self.supplied.contains(raw) || self.received.contains_key(raw),
                "{id}: unavailable prompt, plan or summary"
            );
        }
        for raw in state.summary_archive.iter().chain(&state.summary_archives) {
            if self.supplied.contains(raw) {
                continue;
            }
            let bytes = self
                .received
                .get(raw)
                .unwrap_or_else(|| panic!("{id}: unavailable archive"));
            let archive = pb::ConversationSummaryArchive::decode(bytes.as_slice()).unwrap();
            for child in archive
                .summarized_messages
                .iter()
                .chain([&archive.summary_message])
            {
                assert!(
                    self.supplied.contains(child) || self.received.contains_key(child),
                    "{id}: unavailable archived message"
                );
            }
        }
    }

    pub(super) fn check(&self, id: &str, state: &pb::ConversationStateStructure) {
        for raw in &state.todos {
            if !self.supplied.contains(raw) {
                let bytes = self
                    .received
                    .get(raw)
                    .unwrap_or_else(|| panic!("{id}: unavailable todo"));
                pb::TodoItem::decode(bytes.as_slice()).unwrap();
            }
        }
        for (path, file) in &state.file_states_v2 {
            for raw in file.initial_content.iter().chain(&file.content) {
                assert!(
                    self.supplied.contains(raw) || self.received.contains_key(raw),
                    "{id}: unavailable Review content for {path}"
                );
            }
        }
        for raw in &state.turns {
            if self.supplied.contains(raw) {
                continue;
            }
            let bytes = self
                .received
                .get(raw)
                .unwrap_or_else(|| panic!("{id}: unavailable turn"));
            let wrapper = pb::ConversationTurnStructure::decode(bytes.as_slice()).unwrap();
            let Some(pb::conversation_turn_structure::Turn::AgentConversationTurn(turn)) =
                wrapper.turn
            else {
                panic!()
            };
            // An extended client-supplied turn can reuse its existing user and steps.
            if self.supplied.is_empty() {
                let user = self
                    .received
                    .get(&turn.user_message)
                    .unwrap_or_else(|| panic!("{id}: unavailable user"));
                pb::UserMessage::decode(user.as_slice()).unwrap();
                for step in &turn.steps {
                    let bytes = self
                        .received
                        .get(step)
                        .unwrap_or_else(|| panic!("{id}: unavailable step"));
                    pb::ConversationStep::decode(bytes.as_slice()).unwrap();
                }
            }
        }
    }
}
