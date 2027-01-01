//! Maps conversation IDs to active conversation runtimes.

use std::{collections::HashMap, sync::Arc};

use tokio::sync::{mpsc, oneshot, Mutex, Notify};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

use crate::{
    cursor::{
        prompting::PromptCompiler, protocol::proto::agent::v1 as pb,
        services::blob_sync::BlobSynchronizer, transport::TransportHandle,
    },
    model::{ConversationId, RunId},
    provider::Provider,
    run::{CommandResult, RunHandle},
    search::WebCache,
    store::Store,
};

use super::{
    CompiledMessages, MessageDelivery, PendingBatch, PendingMessages, TaskCard, TransportCommand,
};

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;

#[derive(Clone)]
pub struct ConversationRegistry {
    inner: Arc<RegistryInner>,
}

#[derive(Clone)]
pub(crate) struct ConversationDependencies {
    pub store: Store,
    pub provider: Arc<dyn Provider>,
    pub plugins: Option<crate::plugin::PluginRegistry>,
    pub compiler: PromptCompiler,
    pub web_cache: WebCache,
    /// 本地 rules 服务的 md 存储目录;编译请求上下文时合并其中的规则。
    pub local_rules_dir: Option<std::path::PathBuf>,
}

struct RegistryInner {
    history: Arc<tokio::sync::RwLock<()>>,
    cli: crate::cursor::tools::await_task::cli::Parents,
    background: super::background::BackgroundCompletions,
    goals: crate::cursor::goals::GoalAdmissions,
    // In arrival order, only until each foreground request passes or fails admission.
    preparing: parking_lot::Mutex<HashMap<ConversationId, Vec<RunHandle>>>,
    current: Mutex<HashMap<ConversationId, ActiveRun>>,
    pending: Mutex<HashMap<ConversationId, PendingMessages>>,
    changed: Notify,
    pub dependencies: ConversationDependencies,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Activation {
    /// Receive queued input during preflight only if the slot is free.
    Prepare {
        compacting: bool,
    },
    /// Reserve an idle slot after preflight, pending the opening text.
    AwaitText,
    Replace,
    Compact,
    IfIdle,
}

#[derive(Clone)]
struct ActiveRun {
    run_id: RunId,
    handle: RunHandle,
    finished: CancellationToken,
    superseded: CancellationToken,
    pending: Arc<parking_lot::Mutex<PendingMessages>>,
    deliveries: TaskTracker,
    compacting: bool,
}

impl ConversationRegistry {
    pub fn new(
        store: Store,
        provider: Arc<dyn Provider>,
        compiler: PromptCompiler,
        web_cache: WebCache,
        local_rules_dir: Option<std::path::PathBuf>,
        plugins: Option<crate::plugin::PluginRegistry>,
    ) -> Self {
        Self {
            inner: Arc::new(RegistryInner {
                history: Default::default(),
                background: super::background::BackgroundCompletions::default(),
                goals: Default::default(),
                cli: crate::cursor::tools::await_task::cli::Parents::new(store.clone()),
                preparing: Default::default(),
                current: Mutex::new(HashMap::new()),
                pending: Mutex::new(HashMap::new()),
                changed: Notify::new(),
                dependencies: ConversationDependencies {
                    store,
                    provider,
                    plugins,
                    compiler,
                    web_cache,
                    local_rules_dir,
                },
            }),
        }
    }

    pub(super) fn cli(&self) -> &crate::cursor::tools::await_task::cli::Parents {
        &self.inner.cli
    }

    pub(crate) fn dependencies(&self) -> &ConversationDependencies {
        &self.inner.dependencies
    }

    pub(super) fn history(&self) -> Arc<tokio::sync::RwLock<()>> {
        self.inner.history.clone()
    }

    pub(crate) async fn clear_conversations(
        &self,
        preview: crate::store::ConversationStorage,
    ) -> crate::Result<bool> {
        // Include preflight and final settlement, when there may be no active
        // run in SQLite. Never interrupt an admitted stream for maintenance.
        let Ok(_exclusive) = self.inner.history.try_write() else {
            return Ok(false);
        };
        if !self.inner.current.lock().await.is_empty()
            || !self.inner.preparing.lock().is_empty()
            || self
                .inner
                .pending
                .lock()
                .await
                .values()
                .any(|batch| !batch.is_empty())
        {
            return Ok(false);
        }
        self.dependencies().store.clear_conversations(preview).await
    }

    pub(crate) async fn claim_goal(
        &self,
        conversation: &str,
    ) -> Option<crate::cursor::goals::GoalGuard> {
        let guard = self.inner.goals.claim(conversation)?;
        if self
            .inner
            .current
            .lock()
            .await
            .contains_key(&ConversationId::new(conversation))
        {
            return None;
        }
        Some(guard)
    }

    pub(super) async fn admit_background(
        &self,
        request_id: &str,
        request: &mut crate::cursor::protocol::proto::agent::v1::AgentRunRequest,
    ) -> crate::Result<super::background::Admission> {
        crate::cursor::checkpoint::subagents::record(
            &self.inner.dependencies.store,
            request_id,
            request,
        )
        .await?;
        self.inner
            .background
            .admit(&self.inner.dependencies.store, request_id, request)
            .await
    }

    pub(super) async fn publish_idle_checkpoint(
        &self,
        handle: &TransportHandle,
        conversation_id: &str,
        sync: &BlobSynchronizer,
        supplied: Option<&pb::ConversationStateStructure>,
        selected: Option<&pb::ConversationStateStructure>,
    ) -> crate::Result<()> {
        use prost::Message;
        let id = ConversationId::new(conversation_id);
        if self.inner.current.lock().await.contains_key(&id) {
            return Ok(());
        }
        let store = &self.inner.dependencies.store;
        let Some(conversation) = store.conversation(&id).await? else {
            return Ok(());
        };
        let checkpoint = conversation.current_checkpoint_id;
        let Some(bytes) = store.cursor_checkpoint(checkpoint).await? else {
            return Ok(());
        };
        let state = pb::ConversationStateStructure::decode(bytes.as_slice())?;
        // An authorized goal reply must never switch to a different snapshot.
        if selected.is_some_and(|expected| expected != &state) {
            return Ok(());
        }
        // A client may withhold acknowledgements. Never hold activation across IO to Cursor.
        crate::cursor::checkpoint::publish_missing(store, sync, supplied, &state).await?;
        let current = self.inner.current.lock().await;
        if current.contains_key(&id)
            || store
                .conversation(&id)
                .await?
                .is_none_or(|head| head.current_checkpoint_id != checkpoint)
            || store.cursor_checkpoint(checkpoint).await?.as_ref() != Some(&bytes)
        {
            return Ok(());
        }
        handle.emit(&pb::AgentServerMessage {
            message: Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)),
            ..Default::default()
        })?;
        Ok(())
    }

    pub(crate) fn bind_transport(
        &self,
        handle: TransportHandle,
        receiver: mpsc::Receiver<TransportCommand>,
    ) {
        super::ConversationRuntime::spawn(self.clone(), handle, receiver);
    }

    pub(super) fn begin_preparation(&self, id: &ConversationId, handle: RunHandle) {
        self.inner
            .preparing
            .lock()
            .entry(id.clone())
            .or_default()
            .push(handle);
    }

    fn finish_preparation(&self, id: &ConversationId, run: &RunId, accepted: bool) {
        let mut preparing = self.inner.preparing.lock();
        let Some(requests) = preparing.get_mut(id) else {
            return;
        };
        let Some(index) = requests.iter().position(|request| request.run_id() == run) else {
            return;
        };
        requests.remove(index);
        if accepted {
            // A later validation failure must never interrupt an older candidate.
            for earlier in requests.drain(..index) {
                earlier.cancel();
            }
        }
        if requests.is_empty() {
            preparing.remove(id);
        }
    }

    pub(crate) async fn activate(
        &self,
        conversation_id: ConversationId,
        run_id: RunId,
        handle: RunHandle,
        finished: CancellationToken,
        superseded: CancellationToken,
        activation: Activation,
    ) -> bool {
        let mut current = self.inner.current.lock().await;
        if superseded.is_cancelled() || handle.cancellation().is_cancelled() {
            return false;
        }
        // Check cancellation and retire earlier candidates under the same lock
        // as owner publication. A late preflight cannot replace its successor.
        let compacting = match activation {
            Activation::Prepare { .. } | Activation::AwaitText | Activation::IfIdle
                if current.contains_key(&conversation_id) =>
            {
                return false
            }
            Activation::Prepare { compacting } => {
                // A younger candidate cannot be the current owner when an older
                // candidate completes admission. Keep both eligible until one wins.
                let preparing = self.inner.preparing.lock();
                if preparing
                    .get(&conversation_id)
                    .and_then(|requests| requests.first())
                    .is_none_or(|first| first.run_id() != &run_id)
                {
                    return false;
                }
                compacting
            }
            Activation::IfIdle => false,
            Activation::AwaitText | Activation::Compact | Activation::Replace => {
                self.finish_preparation(&conversation_id, &run_id, true);
                // Until the text arrives it might be a summary command.
                let compacting = activation != Activation::Replace;
                // Promote an idle reservation in place. Its queue and outstanding
                // delivery receipts already belong to this Run.
                if let Some(active) = current
                    .get_mut(&conversation_id)
                    .filter(|old| old.run_id == run_id)
                {
                    active.compacting = compacting;
                    return true;
                }
                compacting
            }
        };
        let previous = current.insert(
            conversation_id.clone(),
            ActiveRun {
                run_id: run_id.clone(),
                handle,
                finished,
                superseded,
                pending: Arc::default(),
                deliveries: TaskTracker::new(),
                compacting,
            },
        );
        drop(current);
        if let Some(previous) = previous {
            previous.handle.cancel();
            previous.superseded.cancel();
            // A replacement must compile from the final durable head. Keep
            // ownership reserved while the predecessor flushes accepted input.
            // Even a superseded preparation waits for its predecessor, so a
            // third connection cannot overtake that unfinished write.
            previous.finished.cancelled().await;
            self.retain_pending(&conversation_id, &previous).await;
        }
        true
    }

    pub(crate) async fn forget(&self, conversation_id: &ConversationId, run_id: &RunId) {
        self.finish_preparation(conversation_id, run_id, false);
        let mut current = self.inner.current.lock().await;
        if current
            .get(conversation_id)
            .is_some_and(|run| &run.run_id == run_id)
        {
            let active = current.remove(conversation_id).expect("matched active Run");
            self.retain_pending(conversation_id, &active).await;
            self.inner.changed.notify_waiters();
        }
    }

    async fn retain_pending(&self, conversation_id: &ConversationId, active: &ActiveRun) {
        // The core has stopped; all receipts can now settle independently of
        // their callers. Only unsuccessful batches cross the ownership boundary.
        active.deliveries.close();
        active.deliveries.wait().await;
        let mut pending = self.inner.pending.lock().await;
        for batch in active.pending.lock().drain() {
            pending
                .entry(conversation_id.clone())
                .or_default()
                .push(batch);
        }
    }

    pub async fn deliver(
        &self,
        conversation_id: &ConversationId,
        compiled: CompiledMessages,
    ) -> CommandResult {
        self.deliver_with_detached_results(conversation_id, compiled, None)
            .await
    }

    pub(crate) async fn deliver_with_detached_results(
        &self,
        conversation_id: &ConversationId,
        compiled: CompiledMessages,
        detached_results: Option<(crate::model::ToolRoundId, Vec<crate::model::ToolResult>)>,
    ) -> CommandResult {
        self.queue_delivery(conversation_id, compiled, detached_results)
            .await
            .await
    }

    /// Reserve delivery order before returning the acknowledgement future.
    /// The output loop must keep running to publish the Run's commit barrier.
    pub(super) async fn queue_delivery(
        &self,
        conversation_id: &ConversationId,
        batch: impl Into<PendingBatch>,
        detached_results: Option<(crate::model::ToolRoundId, Vec<crate::model::ToolResult>)>,
    ) -> impl std::future::Future<Output = CommandResult> + Send + 'static {
        let batch = batch.into();
        let compiled = &batch.input;
        let current = self.inner.current.lock().await;
        let active = current.get(conversation_id).cloned();
        let queued = match active.as_ref() {
            _ if compiled.delivery == MessageDelivery::Ignore => Err(CommandResult::Applied),
            None => Err(CommandResult::RunEnded),
            Some(active)
                if compiled
                    .target_run_id
                    .as_ref()
                    .is_some_and(|target| target != &active.run_id) =>
            {
                Err(CommandResult::StaleTarget)
            }
            Some(active) if active.compacting && compiled.delivery.needs_follow_up() => {
                // The summary must not absorb a new request or acknowledge it
                // before the answering Run commits it.
                tracing::debug!(name: "run.background.deferred", "follow-up waiting for summary");
                Err(CommandResult::RunClosing)
            }
            Some(active) => active.handle.queue_messages(
                compiled.event_id.clone(),
                compiled.messages.clone(),
                compiled.delivery == MessageDelivery::BreakMessages,
                detached_results,
            ),
        };
        // Keep unconfirmed input with its owning generation before returning
        // the receipt. Handoff transfers that generation's remaining batches;
        // it never consumes input already queued to the replacement itself.
        let event_id = compiled.event_id.clone();
        if matches!(
            queued,
            Ok(_) | Err(CommandResult::RunClosing | CommandResult::RunEnded)
        ) {
            if let Some(active) = &active {
                active.pending.lock().push(batch);
            } else {
                self.inner
                    .pending
                    .lock()
                    .await
                    .entry(conversation_id.clone())
                    .or_default()
                    .push(batch);
            }
        }
        let delivered = match queued {
            Ok(receipt) => {
                let active = active.expect("only an active Run accepts a queued batch");
                let (sender, delivered) = oneshot::channel();
                active.deliveries.spawn(async move {
                    let result = receipt.await;
                    if matches!(result, CommandResult::Applied | CommandResult::Duplicate) {
                        active.pending.lock().remove(&event_id);
                    }
                    let _ = sender.send(result);
                });
                Ok(delivered)
            }
            Err(result) => Err(result),
        };
        drop(current);
        async move {
            match delivered {
                Ok(receipt) => receipt.await.unwrap_or(CommandResult::RunEnded),
                Err(result) => result,
            }
        }
    }

    pub(crate) async fn release(
        &self,
        conversation_id: &ConversationId,
        run_id: &RunId,
        handle: &TransportHandle,
        inputs: &super::inputs::Inputs,
        finish: &mut super::RunFinish,
    ) -> crate::Result<()> {
        let mut current = self.inner.current.lock().await;
        if current
            .get(conversation_id)
            .is_some_and(|run| &run.run_id == run_id)
        {
            // A record-only notification can arrive after the final payload was
            // built. Refresh before releasing ownership; a later side transport
            // can only publish once this synchronous emit has completed.
            let refreshed = async {
                let mut interrupted = handle.latest_checkpoint();
                let state = match finish {
                    super::RunFinish::TurnCompleted(state, _) => Some(state.as_mut()),
                    super::RunFinish::Transport(_) => interrupted.as_mut(),
                };
                if let Some(state) = state {
                    let store = &self.inner.dependencies.store;
                    if let Some(conversation) = store.conversation(conversation_id).await? {
                        let before = state.subagent_runs_by_parent_tool_call_id.clone();
                        crate::cursor::checkpoint::subagents::refresh(
                            store,
                            conversation.current_checkpoint_id,
                            state,
                        )
                        .await?;
                        if before != state.subagent_runs_by_parent_tool_call_id {
                            use crate::cursor::protocol::proto::agent::v1 as pb;
                            handle.emit(&pb::AgentServerMessage {
                                message: Some(
                                    pb::agent_server_message::Message::ConversationCheckpointUpdate(
                                        state.clone(),
                                    ),
                                ),
                                ..Default::default()
                            })?;
                        }
                    }
                }
                Ok(())
            }
            .await;
            let active = current.remove(conversation_id).expect("matched active Run");
            // A stopped or failed summary has no answering Run. Reject its
            // queued claims before closing, so a retry cannot replay them twice.
            // A replacement transport takes ownership of pending input instead.
            if active.compacting
                && !active.superseded.is_cancelled()
                && (refreshed.is_err() || matches!(finish, super::RunFinish::Transport(_)))
            {
                let rejected = active.pending.lock().take_deferred_inputs();
                for id in rejected {
                    inputs.reject_deferred(handle, &id);
                }
            }
            self.retain_pending(conversation_id, &active).await;
            self.inner.changed.notify_waiters();
            return refreshed;
        }
        Ok(())
    }

    pub(crate) async fn wait_until_idle(&self, conversation_id: &ConversationId) {
        loop {
            let changed = self.inner.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if !self
                .inner
                .current
                .lock()
                .await
                .contains_key(conversation_id)
            {
                return;
            }
            changed.await;
        }
    }

    #[cfg(test)]
    pub(crate) async fn has_pending(&self, conversation_id: &ConversationId) -> bool {
        self.inner
            .pending
            .lock()
            .await
            .get(conversation_id)
            .is_some_and(|pending| !pending.is_empty())
    }

    /// Transfer inherited input to its new owner without discarding the retry copy.
    /// Engine startup can fail before committing any initial messages.
    pub(super) async fn inherit_pending(
        &self,
        conversation_id: &ConversationId,
        run_id: &RunId,
    ) -> Vec<PendingBatch> {
        let current = self.inner.current.lock().await;
        let Some(active) = current
            .get(conversation_id)
            .filter(|run| &run.run_id == run_id)
        else {
            return Vec::new();
        };
        let mut pending = self.inner.pending.lock().await;
        let Some(mut inherited) = pending.remove(conversation_id) else {
            return Vec::new();
        };
        let (deferred, batches): (Vec<_>, Vec<_>) = inherited
            .drain()
            .partition(|batch| active.compacting && batch.input.delivery.needs_follow_up());
        // A second summary can replace the one that deferred these inputs.
        // Keep them at conversation scope until a normal Run can follow up;
        // committing them as summary input would consume their durable identity.
        for batch in deferred {
            pending
                .entry(conversation_id.clone())
                .or_default()
                .push(batch);
        }
        let mut owned = active.pending.lock();
        // Inherited input precedes messages accepted during this preparation.
        for batch in batches.iter().cloned().chain(owned.drain()) {
            inherited.push(batch);
        }
        *owned = inherited;
        batches
    }

    pub(super) async fn task_cards(
        &self,
        conversation_id: &ConversationId,
        run_id: &RunId,
        ids: &[String],
    ) -> Vec<TaskCard> {
        let current = self.inner.current.lock().await;
        let Some(active) = current
            .get(conversation_id)
            .filter(|run| &run.run_id == run_id)
        else {
            return Vec::new();
        };
        let pending = active.pending.lock();
        ids.iter().filter_map(|id| pending.task(id)).collect()
    }

    // The active owner retains the batch until the commit barrier is acknowledged.
    pub(super) async fn background_users(
        &self,
        conversation_id: &ConversationId,
        run_id: &RunId,
        event_ids: &[String],
    ) -> Vec<pb::UserMessage> {
        let current = self.inner.current.lock().await;
        let Some(active) = current
            .get(conversation_id)
            .filter(|run| &run.run_id == run_id)
        else {
            return Vec::new();
        };
        let users = active.pending.lock().background_users(event_ids);
        users
    }

    pub(crate) async fn confirm_initial_messages(
        &self,
        conversation_id: &ConversationId,
        run_id: &RunId,
        event_ids: &[String],
    ) {
        let current = self.inner.current.lock().await;
        if let Some(active) = current
            .get(conversation_id)
            .filter(|run| &run.run_id == run_id)
        {
            let mut pending = active.pending.lock();
            for event_id in event_ids {
                pending.remove(event_id);
            }
        }
    }

    #[cfg(test)]
    pub(crate) async fn take_pending(
        &self,
        conversation_id: &ConversationId,
    ) -> Vec<CompiledMessages> {
        self.inner
            .pending
            .lock()
            .await
            .remove(conversation_id)
            .map(|mut pending| pending.drain().map(|batch| batch.input).collect())
            .unwrap_or_default()
    }

    pub async fn shutdown(&self) {
        let mut current = self.inner.current.lock().await;
        for request in self
            .inner
            .preparing
            .lock()
            .drain()
            .flat_map(|(_, requests)| requests)
        {
            request.cancel();
        }
        for (_, active) in current.drain() {
            active.handle.cancel();
        }
    }
}
