//! Exposes Cursor wire protocol primitives outside the Tool protocol.

pub mod connect;
pub mod events;
pub(crate) mod input_ids;
pub mod json_stream;
pub(crate) mod message_ids;
pub mod proto;
