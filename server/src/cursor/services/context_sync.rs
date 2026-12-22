//! Hydrates request context blobs supplied by Cursor.
use std::{sync::Arc, time::Duration};

use parking_lot::Mutex;
use prost::Message;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::{
    cursor::{protocol::proto::agent::v1 as pb, transport::TransportHandle},
    store::{BlobId, Store},
    Error, Result,
};

struct PendingContext {
    id: u32,
    sender: oneshot::Sender<Result<pb::RequestContext>>,
    stream_closed: CancellationToken,
}

/// A cancelled or superseded load must release its slot without touching a
/// later request. IDs also prevent a late client reply from resolving that load.
struct PendingLoad {
    id: u32,
    pending: Arc<Mutex<Option<PendingContext>>>,
}

impl Drop for PendingLoad {
    fn drop(&mut self) {
        let mut pending = self.pending.lock();
        if pending
            .as_ref()
            .is_some_and(|request| request.id == self.id)
        {
            pending.take();
        }
    }
}

#[derive(Clone)]
pub(crate) struct RequestContextSynchronizer {
    handle: TransportHandle,
    store: Store,
    pending: Arc<Mutex<Option<PendingContext>>>,
}

impl RequestContextSynchronizer {
    pub(crate) fn new(handle: TransportHandle, store: Store) -> Self {
        Self {
            handle,
            store,
            pending: Arc::new(Mutex::new(None)),
        }
    }

    pub(crate) fn is_cli(&self) -> bool {
        self.handle.is_cli()
    }

    pub(crate) async fn refresh_if_missing(
        &self,
        references: &pb::RequestContextPartReferences,
        conversation_id: &str,
    ) -> Result<Option<pb::RequestContext>> {
        if !self.has_missing_part(references).await? {
            return Ok(None);
        }
        let context = self.load(conversation_id).await?;
        self.cache_parts(&context).await?;
        Ok(Some(context))
    }

    pub(crate) async fn get(&self, id: &BlobId) -> Result<Option<Vec<u8>>> {
        self.store.get_blob(id).await
    }

    pub(crate) async fn load(&self, conversation_id: &str) -> Result<pb::RequestContext> {
        let id = self.handle.message_ids().next()?;
        let (sender, receiver) = oneshot::channel();
        let stream_closed = CancellationToken::new();
        {
            let mut pending = self.pending.lock();
            if pending.is_some() {
                return Err(Error::Protocol(
                    "Cursor request context is already being loaded".into(),
                ));
            }
            *pending = Some(PendingContext {
                id,
                sender,
                stream_closed: stream_closed.clone(),
            });
        }
        let _pending = PendingLoad {
            id,
            pending: self.pending.clone(),
        };

        tracing::info!(
            request_id = self.handle.request_id(),
            conversation_id,
            "requesting uncached Cursor context"
        );

        self.handle.emit(&pb::AgentServerMessage {
            ttft_breakdown: None,
            message: Some(pb::agent_server_message::Message::ExecServerMessage(
                pb::ExecServerMessage {
                    id,
                    message: Some(pb::exec_server_message::Message::RequestContextArgs(
                        pb::RequestContextArgs {
                            notes_session_id: Some(conversation_id.into()),
                            ..Default::default()
                        },
                    )),
                    ..Default::default()
                },
            )),
        })?;

        let cancellation = self.handle.disconnect_token();
        tokio::select! {
            biased;
            result = receiver => result.map_err(|_| Error::Protocol("request context response channel closed".into()))?,
            _ = cancellation.cancelled() => Err(Error::Cancelled),
            // Cursor may send StreamClose just before the separate result append.
            // Keep the same ID registered briefly without blocking the command loop.
            _ = async {
                stream_closed.cancelled().await;
                tokio::time::sleep(Duration::from_millis(500)).await;
            } => Err(Error::Protocol("Cursor request context stream closed before returning a result".into())),
            _ = tokio::time::sleep(Duration::from_secs(60)) => Err(Error::Protocol("request context timed out".into())),
        }
    }

    pub(crate) async fn handle_client(&self, message: &pb::ExecClientMessage) -> bool {
        let Some(pb::exec_client_message::Message::RequestContextResult(result)) =
            message.message.as_ref()
        else {
            return false;
        };
        let Some(request) = self.take(message.id) else {
            tracing::warn!(
                request_id = self.handle.request_id(),
                "unexpected Cursor request context result"
            );
            return true;
        };
        use pb::request_context_result::Result as ContextResult;
        let result = match result.result.as_ref() {
            Some(ContextResult::Success(success)) => success
                .request_context
                .clone()
                .ok_or_else(|| Error::Protocol("Cursor returned empty request context".into())),
            Some(ContextResult::Error(error)) => Err(Error::Protocol(format!(
                "Cursor request context failed: {}",
                error.error
            ))),
            Some(ContextResult::Rejected(rejected)) => Err(Error::Protocol(format!(
                "Cursor rejected request context: {}",
                rejected.reason
            ))),
            None => Err(Error::Protocol(
                "Cursor returned no request context result".into(),
            )),
        };
        let _ = request.sender.send(result);
        true
    }

    pub(crate) async fn handle_stream_close(&self, id: u32) -> bool {
        let pending = self.pending.lock();
        let Some(request) = pending.as_ref().filter(|request| request.id == id) else {
            return false;
        };
        request.stream_closed.cancel();
        true
    }

    pub(crate) async fn handle_throw(&self, id: u32, message: String) -> bool {
        let Some(request) = self.take(id) else {
            return false;
        };
        let _ = request.sender.send(Err(Error::Protocol(message)));
        true
    }

    fn take(&self, id: u32) -> Option<PendingContext> {
        let mut pending = self.pending.lock();
        if pending.as_ref().is_some_and(|request| request.id == id) {
            pending.take()
        } else {
            None
        }
    }

    async fn has_missing_part(&self, parts: &pb::RequestContextPartReferences) -> Result<bool> {
        for raw_id in [
            parts.rules_blob_id.as_slice(),
            parts.skills_blob_id.as_slice(),
            parts.subagents_blob_id.as_slice(),
            parts.mcps_blob_id.as_slice(),
        ] {
            if raw_id.is_empty() {
                continue;
            }
            let id = BlobId::from_bytes(raw_id)?;
            if self.store.get_blob(&id).await?.is_none() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    async fn cache_parts(&self, context: &pb::RequestContext) -> Result<()> {
        self.cache_part(&pb::RequestContextRulesPart {
            rules: context.rules.clone(),
            non_file_rules: context.non_file_rules.clone(),
            cloud_rule: context.cloud_rule.clone(),
        })
        .await?;
        self.cache_part(&pb::RequestContextSkillsPart {
            agent_skills: context.agent_skills.clone(),
            skill_options: context.skill_options.clone(),
        })
        .await?;
        self.cache_part(&pb::RequestContextSubagentsPart {
            custom_subagents: context.custom_subagents.clone(),
        })
        .await?;
        self.cache_part(&pb::RequestContextMcpsPart {
            tools: context.tools.clone(),
            mcp_instructions: context.mcp_instructions.clone(),
            mcp_file_system_options: context.mcp_file_system_options.clone(),
            mcp_meta_tool_options: context.mcp_meta_tool_options.clone(),
        })
        .await
    }

    async fn cache_part<T: Message>(&self, part: &T) -> Result<()> {
        let data = part.encode_to_vec();
        self.store.put_blob(&data, &[]).await?;
        Ok(())
    }
}

#[cfg(test)]
mod close_tests {
    use super::*;
    use crate::cursor::{
        protocol::connect, services::observability::CursorTraceService, transport::OutputHub,
    };
    use bytes::Bytes;
    use tokio::{sync::mpsc, task::JoinHandle};

    type ContextTask = JoinHandle<Result<pb::RequestContext>>;

    async fn fixture() -> (RequestContextSynchronizer, mpsc::UnboundedReceiver<Bytes>) {
        let store = Store::connect("sqlite::memory:").await.unwrap();
        let transport_id = "context-close-fixture";
        let (commands, _receiver) = mpsc::channel(1);
        let handle = TransportHandle::new(
            transport_id.into(),
            commands,
            Arc::new(OutputHub::default()),
            CursorTraceService::new(store.clone()).recorder(transport_id),
        );
        let output = handle.subscribe();
        (RequestContextSynchronizer::new(handle, store), output)
    }

    async fn start(
        sync: &RequestContextSynchronizer,
        output: &mut mpsc::UnboundedReceiver<Bytes>,
    ) -> (u32, ContextTask) {
        let sync = sync.clone();
        let task = tokio::spawn(async move { sync.load("same-conversation").await });
        let frame = tokio::time::timeout(Duration::from_secs(1), output.recv())
            .await
            .expect("the context read did not start")
            .expect("transport ended before the read started");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        assert_eq!(flags, 0);
        let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) =
            pb::AgentServerMessage::decode(payload).unwrap().message
        else {
            panic!("expected an Exec request");
        };
        assert!(matches!(
            exec.message,
            Some(pb::exec_server_message::Message::RequestContextArgs(_))
        ));
        (exec.id, task)
    }

    async fn complete(sync: &RequestContextSynchronizer, id: u32, name: &str) {
        assert!(
            sync.handle_client(&pb::ExecClientMessage {
                id,
                message: Some(pb::exec_client_message::Message::RequestContextResult(
                    pb::RequestContextResult {
                        result: Some(pb::request_context_result::Result::Success(
                            pb::RequestContextSuccess {
                                request_context: Some(pb::RequestContext {
                                    cloud_rule: Some(name.into()),
                                    ..Default::default()
                                }),
                                ..Default::default()
                            },
                        )),
                    },
                )),
                ..Default::default()
            })
            .await
        );
    }

    #[tokio::test]
    async fn a_result_can_follow_the_close_of_its_own_stream() {
        let (sync, mut output) = fixture().await;
        tokio::time::pause();
        let (id, waiter) = start(&sync, &mut output).await;
        assert!(sync.handle_stream_close(id).await);
        tokio::time::advance(Duration::from_millis(100)).await;
        assert!(sync.handle_stream_close(id).await);
        complete(&sync, id, "after close").await;
        assert_eq!(
            waiter.await.unwrap().unwrap().cloud_rule.as_deref(),
            Some("after close")
        );
    }

    #[tokio::test]
    async fn an_explicit_context_close_without_a_result_does_not_wait_for_the_timeout() {
        let (sync, mut output) = fixture().await;
        tokio::time::pause();
        let (closed, mut waiter) = start(&sync, &mut output).await;

        assert!(sync.handle_stream_close(closed).await);
        let outcome = tokio::time::timeout(Duration::from_secs(1), &mut waiter).await;
        if outcome.is_err() {
            waiter.abort();
            let _ = waiter.await;
        }
        let error = outcome
            .expect("an explicit close without a result left the context waiter pending")
            .unwrap()
            .unwrap_err();
        assert!(
            matches!(&error, Error::Protocol(message) if message.contains("stream closed before returning a result")),
            "expected a specific context-close error, got {error}"
        );
        assert!(sync.pending.lock().is_none());

        let (retry, waiter) = start(&sync, &mut output).await;
        assert_ne!(retry, closed);
        assert!(!sync.handle_stream_close(closed).await);
        assert!(!waiter.is_finished());
        complete(&sync, retry, "retry result").await;
        assert_eq!(
            waiter.await.unwrap().unwrap().cloud_rule.as_deref(),
            Some("retry result")
        );
    }

    #[tokio::test]
    async fn cancelled_context_releases_its_request_without_needing_stream_close() {
        let (sync, mut output) = fixture().await;
        tokio::time::pause();
        let (cancelled, waiter) = start(&sync, &mut output).await;
        waiter.abort();
        assert!(waiter.await.unwrap_err().is_cancelled());
        assert!(sync.pending.lock().is_none());

        let (retry, waiter) = start(&sync, &mut output).await;
        assert_ne!(retry, cancelled);
        assert!(!sync.handle_stream_close(cancelled).await);
        assert_eq!(
            sync.pending.lock().as_ref().map(|load| load.id),
            Some(retry)
        );
        sync.handle.mark_disconnected();
        let stopped = tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("disconnection cancelled the context read promptly")
            .unwrap();
        assert!(matches!(stopped, Err(Error::Cancelled)));
        assert!(sync.pending.lock().is_none());
        assert!(!sync.handle_stream_close(retry).await);
    }

    #[tokio::test]
    async fn context_without_a_result_or_close_still_uses_the_sixty_second_timeout() {
        let (sync, mut output) = fixture().await;
        tokio::time::pause();
        let (id, mut waiter) = start(&sync, &mut output).await;
        let started = tokio::time::Instant::now();
        assert!(tokio::time::timeout(Duration::from_secs(59), &mut waiter)
            .await
            .is_err());
        assert_eq!(sync.pending.lock().as_ref().map(|load| load.id), Some(id));

        let result = tokio::time::timeout_at(started + Duration::from_secs(61), &mut waiter)
            .await
            .expect("a missing response must give up at the existing deadline")
            .unwrap();
        assert!(started.elapsed() >= Duration::from_secs(60));
        assert!(
            matches!(result, Err(Error::Protocol(message)) if message == "request context timed out")
        );
        assert!(sync.pending.lock().is_none());
    }

    #[tokio::test]
    async fn delayed_context_stays_pending_and_late_close_cannot_replace_a_result() {
        let (sync, mut output) = fixture().await;
        tokio::time::pause();
        let (first, waiter) = start(&sync, &mut output).await;
        let unrelated = first.checked_add(1).unwrap();
        assert!(!sync.handle_stream_close(unrelated).await);
        tokio::time::advance(Duration::from_secs(45)).await;
        assert!(
            !waiter.is_finished(),
            "a slow ordinary read has not been closed"
        );
        complete(&sync, first, "delayed result").await;
        // The bridge normally sends close after the result. Even if the waiter
        // has not yet been scheduled it will see the result already handed off.
        assert!(!sync.handle_stream_close(first).await);
        assert_eq!(
            waiter.await.unwrap().unwrap().cloud_rule.as_deref(),
            Some("delayed result")
        );
    }
}
