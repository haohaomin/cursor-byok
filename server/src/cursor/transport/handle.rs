//! Provides the request-scoped input, subscription, and terminal interface.

use std::sync::{Arc, Mutex};

use bytes::Bytes;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::{
    cursor::{
        conversation::TransportCommand,
        protocol::{connect, message_ids::MessageIds, proto::agent::v1 as pb},
        services::{image_generation::OfficialImages, observability::CursorTraceRecorder},
    },
    Error, Result,
};

use super::{OutputHub, TransportAdmission, TransportLifecycle};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransportParent {
    pub request_id: Option<String>,
    pub tool_call_id: Option<String>,
}

impl TransportParent {
    fn complete(&self) -> bool {
        self.request_id.is_some() && self.tool_call_id.is_some()
    }
}

#[derive(Clone, Default)]
pub struct RunClient {
    pub is_cli: bool,
    pub images: Option<OfficialImages>,
}

#[derive(Default)]
struct Bindings {
    conversation_id: Option<String>,
    parent: Option<TransportParent>,
    client: Option<RunClient>,
}

#[derive(Clone)]
pub struct TransportHandle {
    request_id: String,
    message_ids: MessageIds,
    commands: mpsc::Sender<TransportCommand>,
    output: Arc<OutputHub>,
    bindings: Arc<Mutex<Bindings>>,
    pub(super) receipts: Arc<parking_lot::Mutex<super::receipts::UserReceipts>>,
    latest_checkpoint: Arc<Mutex<Option<pb::ConversationStateStructure>>>,
    trace: CursorTraceRecorder,
    traced_frames: Arc<parking_lot::Mutex<usize>>,
    lifecycle: TransportLifecycle,
    disconnect: CancellationToken,
    // Split uploads can finish before their first HTTP reader arrives.
    pub(super) first_stream: Option<CancellationToken>,
}

impl TransportHandle {
    pub(crate) fn new(
        request_id: String,
        commands: mpsc::Sender<TransportCommand>,
        output: Arc<OutputHub>,
        trace: CursorTraceRecorder,
    ) -> Self {
        Self {
            request_id,
            message_ids: MessageIds::default(),
            commands,
            output,
            bindings: Arc::default(),
            receipts: Arc::default(),
            latest_checkpoint: Arc::new(Mutex::new(None)),
            trace,
            traced_frames: Arc::default(),
            lifecycle: TransportLifecycle::new(),
            disconnect: CancellationToken::new(),
            first_stream: None,
        }
    }

    pub(crate) fn validate_ids(
        conversation_id: Option<&str>,
        parent: Option<&TransportParent>,
    ) -> Result<()> {
        if conversation_id.is_some_and(str::is_empty) {
            return Err(Error::Protocol("Cursor conversation id is required".into()));
        }
        if parent.is_some_and(|p| {
            (p.request_id.is_none() && p.tool_call_id.is_none())
                || p.request_id.as_ref().is_some_and(String::is_empty)
                || p.tool_call_id.as_ref().is_some_and(String::is_empty)
        }) {
            return Err(Error::Protocol(
                "Cursor parent ids must not be empty".into(),
            ));
        }
        Ok(())
    }

    // Check all identities under one lock before enriching any of them. A
    // rejected request must not claim a missing field on a live transport.
    // Return true only when both parent IDs first become available.
    pub(crate) fn bind_append(
        &self,
        conversation_id: Option<&str>,
        parent: Option<TransportParent>,
        client: Option<RunClient>,
    ) -> Result<bool> {
        if conversation_id.is_none() && parent.is_none() && client.is_none() {
            return Ok(false);
        }
        Self::validate_ids(conversation_id, parent.as_ref())?;
        let mut bound = self.bindings.lock().expect("transport bindings");
        if bound
            .conversation_id
            .as_deref()
            .zip(conversation_id)
            .is_some_and(|(a, b)| a != b)
        {
            return Err(Error::Protocol(format!(
                "conflicting conversation ids for request {}",
                self.request_id
            )));
        }
        if let (Some(current), Some(next)) = (&bound.parent, &parent) {
            let conflicts = |a: &Option<String>, b: &Option<String>| {
                a.as_ref().zip(b.as_ref()).is_some_and(|(a, b)| a != b)
            };
            if conflicts(&current.request_id, &next.request_id)
                || conflicts(&current.tool_call_id, &next.tool_call_id)
            {
                return Err(Error::Protocol(format!(
                    "conflicting parent ids for request {}",
                    self.request_id
                )));
            }
        }
        if let (Some(current), Some(next)) = (&bound.client, &client) {
            let same = match (&current.images, &next.images) {
                (Some(a), Some(b)) => a.same_identity(b),
                (None, None) => true,
                _ => false,
            };
            if !same {
                return Err(Error::Protocol(
                    "Cursor image identity cannot change within a transport".into(),
                ));
            }
        }
        if let Some(id) = conversation_id {
            bound.conversation_id.get_or_insert_with(|| id.into());
        }
        let was_complete = bound.parent.as_ref().is_some_and(TransportParent::complete);
        if let Some(next) = parent {
            if let Some(current) = &mut bound.parent {
                current.request_id = current.request_id.take().or(next.request_id);
                current.tool_call_id = current.tool_call_id.take().or(next.tool_call_id);
            } else {
                bound.parent = Some(next);
            }
        }
        if bound.client.is_none() {
            bound.client = client;
        }
        Ok(!was_complete && bound.parent.as_ref().is_some_and(TransportParent::complete))
    }

    pub(crate) async fn bind_subscription(&self, parent: TransportParent) -> Result<()> {
        // A terminal stream can still be replayed, but cannot accept commands.
        let admission = self.lifecycle.admit();
        if self.bind_append(None, Some(parent), None)? && self.is_cli() && admission.is_some() {
            self.command(TransportCommand::ParentReady).await?;
        }
        Ok(())
    }

    pub(crate) fn is_cli(&self) -> bool {
        self.bindings
            .lock()
            .expect("transport bindings")
            .client
            .as_ref()
            .is_some_and(|client| client.is_cli)
    }

    pub(crate) fn official_images(&self) -> Option<OfficialImages> {
        self.bindings
            .lock()
            .expect("transport bindings")
            .client
            .as_ref()
            .and_then(|client| client.images.clone())
            .filter(|images| images.enabled())
    }

    pub fn request_id(&self) -> &str {
        &self.request_id
    }

    pub(crate) fn message_ids(&self) -> MessageIds {
        self.message_ids.clone()
    }

    pub fn set_conversation_id(&self, conversation_id: &str) -> Result<()> {
        self.bind_append(Some(conversation_id), None, None)
            .map(|_| ())
    }

    pub fn conversation_id(&self) -> Option<String> {
        self.bindings
            .lock()
            .expect("transport bindings")
            .conversation_id
            .clone()
    }

    pub fn set_parent(&self, parent: TransportParent) -> Result<()> {
        self.bind_append(None, Some(parent), None).map(|_| ())
    }

    pub fn parent(&self) -> Option<TransportParent> {
        self.bindings
            .lock()
            .expect("transport bindings")
            .parent
            .clone()
    }

    pub async fn command(&self, command: TransportCommand) -> Result<()> {
        self.commands
            .send(command)
            .await
            .map_err(|_| Error::RunNotFound(self.request_id.clone()))
    }

    pub async fn disconnect(&self) {
        let _ = self.commands.send(TransportCommand::Disconnect).await;
    }

    pub(crate) fn lifecycle(&self) -> TransportLifecycle {
        self.lifecycle.clone()
    }

    pub(crate) fn attach_stream(&self) -> Result<()> {
        if !self.lifecycle.attach_stream() {
            return Err(Error::RunNotFound(self.request_id.clone()));
        }
        if let Some(first) = &self.first_stream {
            first.cancel();
        }
        Ok(())
    }

    // Split transports also release this wait on shutdown or upload expiry.
    // In that case there is no reader to start a new model call for.
    pub(crate) async fn wait_for_first_stream(&self) -> bool {
        let Some(first) = &self.first_stream else {
            return true;
        };
        if !self.disconnect.is_cancelled() {
            first.cancelled().await;
        }
        self.lifecycle.has_stream()
    }

    // Every RunSSE subscription starts at frame zero. A replacement can
    // overtake its predecessor, so claim and enqueue each position together.
    pub(crate) fn trace_delivery(&self, position: usize, frame: &Bytes) {
        let mut next = self.traced_frames.lock();
        if *next == position {
            self.trace.response_chunk("byok_server", frame.clone());
            *next += 1;
        }
    }

    pub(crate) fn detach_stream(&self, completed: bool) {
        if self.lifecycle.detach_stream() && !completed {
            if self.lifecycle.is_closed() {
                self.trace
                    .finish(Some("response stream dropped before completion"));
                return;
            }
            let commands = self.commands.clone();
            tokio::spawn(async move {
                let _ = commands
                    .send(TransportCommand::DisconnectIfUnsubscribed)
                    .await;
            });
        }
    }

    pub(crate) fn disconnect_if_unsubscribed(&self) -> bool {
        self.lifecycle.disconnect_if_unsubscribed()
    }

    pub fn subscribe(&self) -> tokio::sync::mpsc::UnboundedReceiver<Bytes> {
        self.output.subscribe()
    }

    pub fn emit_frame(&self, frame: Bytes) -> bool {
        self.output.emit(frame)
    }

    pub fn emit(&self, message: &pb::AgentServerMessage) -> Result<()> {
        match &message.message {
            Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) => {
                // Serialize checkpoint emission and its cached presentation together.
                let mut latest = self.latest_checkpoint.lock().expect("checkpoint lock");
                self.publish(message)?;
                *latest = Some(state.clone());
                Ok(())
            }
            Some(pb::agent_server_message::Message::InteractionUpdate(update))
                if matches!(
                    update.message,
                    Some(pb::interaction_update::Message::TurnEnded(_))
                ) =>
            {
                // Retries on opposite sides of the frame need separate receipts.
                let mut receipts = self.receipts.lock();
                self.publish(message)?;
                receipts.end_turn();
                Ok(())
            }
            _ => self.publish(message),
        }
    }

    fn publish(&self, message: &pb::AgentServerMessage) -> Result<()> {
        if self.emit_frame(connect::encode_message(message)?) {
            Ok(())
        } else {
            Err(Error::RunNotFound(self.request_id.clone()))
        }
    }

    pub(crate) fn latest_checkpoint(&self) -> Option<pb::ConversationStateStructure> {
        self.latest_checkpoint
            .lock()
            .expect("checkpoint lock")
            .clone()
    }

    pub(crate) fn close_output(&self) -> bool {
        self.output.close()
    }

    pub(crate) fn trace(&self) -> Option<&CursorTraceRecorder> {
        Some(&self.trace)
    }

    pub(crate) fn accepting_appends(&self) -> bool {
        self.lifecycle.is_open()
    }

    pub(crate) fn admit(&self) -> Result<TransportAdmission> {
        self.lifecycle
            .admit()
            .ok_or_else(|| Error::RunNotFound(self.request_id.clone()))
    }

    pub(crate) fn begin_close(&self) {
        self.lifecycle.begin_close();
    }

    pub(crate) fn admissions_drained(&self) -> bool {
        self.lifecycle.admissions_drained()
    }

    pub(crate) async fn wait_admissions_drained(&self) {
        self.lifecycle.wait_admissions_drained().await;
    }

    pub(crate) fn mark_draining(&self) {
        self.lifecycle.mark_draining();
    }

    pub(crate) fn reopen(&self) {
        self.lifecycle.reopen();
    }

    pub(crate) fn close_transport(&self) {
        // Until the actor closes, another HTTP subscriber can take over.
        // A still-attached stream owns delivery of the terminal frame.
        self.lifecycle.close(|| {
            self.trace
                .finish(Some("transport closed without a response stream"));
        });
    }

    pub(crate) async fn wait_transport_closed(&self) {
        self.lifecycle.wait_closed().await;
    }

    pub(crate) fn disconnect_token(&self) -> CancellationToken {
        self.disconnect.clone()
    }

    pub(crate) fn mark_disconnected(&self) {
        self.disconnect.cancel();
    }
}
