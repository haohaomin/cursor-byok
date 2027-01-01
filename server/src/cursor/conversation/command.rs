//! Defines commands accepted by a Conversation runtime.

use crate::{cursor::protocol::proto::agent::v1 as pb, Error};

#[derive(Debug)]
pub enum RunFinish {
    TurnCompleted(Box<pb::ConversationStateStructure>, String),
    Transport(TransportFinish),
}

#[derive(Debug)]
pub enum TransportFinish {
    Success,
    /// Accepts a background notification without running a model turn on this transport.
    Acknowledged,
    Failed(Error),
    Cancelled,
}

#[derive(Debug)]
pub enum TransportCommand {
    /// RunSSE supplied the remaining parent ID. No more uploads may follow.
    ParentReady,
    Append {
        seqno: i64,
        message: Box<pb::AgentClientMessage>,
    },
    RunFinished {
        generation: u64,
        finish: RunFinish,
    },
    /// A detached Task result, owned by the original transport execution scope.
    TaskCompleted {
        owner: u64,
        message: crate::model::CanonicalMessage,
    },
    TaskDelivered {
        owner: u64,
        event_id: String,
        result: crate::run::CommandResult,
    },
    /// A live user input may need a new Run after the previous one finalized.
    InputDelivered {
        owner: u64,
        result: crate::run::CommandResult,
    },
    Disconnect,
    DisconnectIfUnsubscribed,
}
