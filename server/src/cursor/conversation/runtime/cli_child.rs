//! Bind a CLI child once both parent headers have arrived on its transport.
use super::{ConversationRegistry, RunGeneration, TransportHandle};
use crate::cursor::tools::await_task::cli::Child;
use std::sync::{Arc, OnceLock};

pub(super) struct CliChild {
    agent: String,
    // An unsuccessful lookup with a complete identity is final. A later Task
    // reusing the same IDs must not acquire an unrelated child.
    binding: OnceLock<Option<Arc<Child>>>,
}

impl CliChild {
    pub(super) fn new(agent: String) -> Arc<Self> {
        Arc::new(Self {
            agent,
            binding: OnceLock::new(),
        })
    }

    pub(super) fn bound(&self) -> Option<&Arc<Child>> {
        self.binding.get()?.as_ref()
    }

    // The transport actor is the sole writer. Its worker can read this link
    // during preparation, and a continuation inherits the existing binding.
    pub(super) async fn bind(
        &self,
        registry: &ConversationRegistry,
        handle: &TransportHandle,
    ) -> Option<&Arc<Child>> {
        if self.binding.get().is_some() {
            return None;
        }
        let parent = handle.parent()?;
        parent.request_id.as_ref()?;
        parent.tool_call_id.as_ref()?;
        let child = registry
            .cli()
            .connect(&parent, &self.agent, handle.lifecycle())
            .await;
        self.binding.set(child).ok()?;
        self.bound()
    }
}

impl RunGeneration {
    pub(super) fn child(&self) -> Option<&Arc<Child>> {
        self.cli_child.as_ref()?.bound()
    }

    pub(super) async fn bind_cli_parent(
        &self,
        registry: &ConversationRegistry,
        handle: &TransportHandle,
    ) {
        let Some(link) = &self.cli_child else { return };
        if self.superseded.is_cancelled() {
            return;
        }
        if let Some(child) = link.bind(registry, handle).await {
            // The worker activates the target itself if preparation is still
            // pending. Never change the tools of an already compiled prompt.
            if let Some(run) = self.run.lock().as_ref() {
                child.activate(run.run_id(), &self.request, &self.runtime_actions);
            }
        }
    }
}
