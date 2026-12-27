//! Exposes the Cursor protocol adapter and its conversation runtime.

pub mod checkpoint;
mod client_path;
pub mod compile;
pub mod conversation;
pub(crate) mod goals;
pub(crate) mod projects;
pub mod prompting;
pub mod protocol;
pub mod services;
mod todos;
pub mod tools;
pub mod transport;

pub use conversation::TransportCommand;
pub use transport::{TransportHandle, TransportParent, TransportRegistry, TransportRoute};
