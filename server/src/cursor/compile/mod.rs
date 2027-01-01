//! Compiles Cursor requests and actions into provider-independent Run inputs.

mod action;
mod agent_stores;
mod break_messages;
mod child_input;
mod context;
mod context_projection;
mod explore;
mod fork;
mod hooks;
mod images;
mod insert_messages;
mod model;
mod run;
mod subagents;

pub use action::*;
pub(crate) use break_messages::{compile_injection, compile_user_message_action, RuntimeAction};
pub(crate) use context::{cache_duplicate_attachments, hydrate_runtime};
pub(super) use context::{inline_selections, project_replay_selection};
pub(crate) use context_projection::ContextProjection;
pub(super) use hooks::normalize_replay_hooks;
pub use run::*;

pub(crate) use insert_messages::{background_task_id, task_completion};

#[cfg(test)]
mod subagent_models_tests;

#[cfg(test)]
mod rule_scope_tests;

#[cfg(test)]
mod agent_store_tests;

#[cfg(test)]
mod workspace_context_tests;

#[cfg(test)]
mod channel_tests;
