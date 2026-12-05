//! Keeps accepted input identities and delivery presentation across internal Runs.
use crate::cursor::protocol::proto::agent::v1 as pb;
use parking_lot::Mutex;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

#[derive(Clone, Default)]
pub(crate) struct Inputs(Arc<Mutex<State>>);

#[derive(Default)]
struct State {
    seen: HashSet<String>,
    pending: HashMap<String, PendingInput>,
}

pub(crate) struct PendingInput {
    pub user_message: Option<pb::UserMessage>,
    pub delivery_batch_id: String,
}

impl Inputs {
    pub fn contains(&self, id: &str) -> bool {
        self.0.lock().seen.contains(id)
    }
    pub fn reject(&self, id: String) {
        self.0.lock().seen.insert(id);
    }
    pub fn queue(&self, id: String, user_message: Option<pb::UserMessage>) {
        let mut state = self.0.lock();
        state.seen.insert(id.clone());
        state.pending.insert(
            id.clone(),
            PendingInput {
                user_message,
                delivery_batch_id: id,
            },
        );
    }
    pub fn has_pending(&self) -> bool {
        !self.0.lock().pending.is_empty()
    }
    pub fn take(&self, id: &str) -> Option<PendingInput> {
        self.0.lock().pending.remove(id)
    }
}
