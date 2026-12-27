//! Provides isolated stores and canonical message fixtures for tests.
#![allow(dead_code)]

use cursor_server::{
    cursor::protocol::proto::agent::v1::ConversationStateStructure,
    model::{CanonicalMessage, Origin, Role},
    store::Store,
};

pub async fn temp_store() -> (tempfile::TempDir, Store) {
    let directory = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", directory.path().join("test.db").display());
    let store = Store::connect(&url).await.unwrap();
    (directory, store)
}

pub fn user(id: &str, text: &str) -> CanonicalMessage {
    CanonicalMessage::text(id, Role::User, Origin::User, text)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClientCheckpoint {
    Supplied,
    Omitted,
    Empty,
    Mode(i32),
}

impl ClientCheckpoint {
    pub fn send(self, state: ConversationStateStructure) -> Option<ConversationStateStructure> {
        match self {
            Self::Supplied => Some(state),
            Self::Omitted => None,
            Self::Empty => Some(Default::default()),
            Self::Mode(mode) => Some(ConversationStateStructure {
                mode: Some(mode),
                ..Default::default()
            }),
        }
    }
}
