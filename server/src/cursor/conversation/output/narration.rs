//! Defers narration until tool cards settle, for both live output and checkpoint replay.
use std::time::Duration;

use crate::{
    cursor::{
        checkpoint::StepBuffer,
        protocol::{events, proto::agent::v1 as pb},
        transport::TransportHandle,
    },
    Result,
};

pub(super) enum Narration {
    Text(String),
    TextEnd,
    Thinking(String),
    ThinkingEnd(Duration),
}

#[derive(Default)]
pub(super) struct NarrationBuffer {
    blocked: bool,
    pending: Vec<Narration>,
}

impl NarrationBuffer {
    pub fn tools_started(&mut self, steps: &mut StepBuffer) {
        if !self.blocked {
            // Close any pre-tool segment before recording the completed tool cards.
            steps.finish_model_attempt();
            self.blocked = true;
        }
    }

    pub fn push(
        &mut self,
        event: Narration,
        handle: &TransportHandle,
        steps: &mut StepBuffer,
    ) -> Result<()> {
        if self.blocked {
            self.pending.push(event);
            Ok(())
        } else {
            event.emit(handle, steps)
        }
    }

    pub fn tools_finished(
        &mut self,
        handle: &TransportHandle,
        steps: &mut StepBuffer,
    ) -> Result<()> {
        self.blocked = false;
        for event in self.pending.drain(..) {
            event.emit(handle, steps)?;
        }
        Ok(())
    }

    pub fn discard(&mut self) {
        self.pending.clear();
        self.blocked = false;
    }
}

impl Narration {
    fn emit(self, handle: &TransportHandle, steps: &mut StepBuffer) -> Result<()> {
        let message = match self {
            Self::Text(text) => {
                steps.text_delta(&text);
                pb::interaction_update::Message::TextDelta(pb::TextDeltaUpdate {
                    text,
                    is_server_notice: false,
                })
            }
            Self::TextEnd => {
                steps.finish_text();
                return Ok(());
            }
            Self::Thinking(text) => {
                steps.thinking_delta(&text);
                pb::interaction_update::Message::ThinkingDelta(pb::ThinkingDeltaUpdate {
                    text,
                    thinking_style: Some(pb::ThinkingStyle::Default as i32),
                })
            }
            Self::ThinkingEnd(duration) => {
                let update = events::thinking_completion(duration);
                // Persist the same measured milliseconds that this completion publishes live.
                steps.finish_thinking(Duration::from_millis(update.thinking_duration_ms as u64));
                pb::interaction_update::Message::ThinkingCompleted(update)
            }
        };
        handle.emit(&pb::AgentServerMessage {
            message: Some(pb::agent_server_message::Message::InteractionUpdate(
                pb::InteractionUpdate {
                    message: Some(message),
                },
            )),
            ttft_breakdown: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        cursor::{
            prompting::{PromptAssets, PromptCompiler},
            protocol::connect,
            TransportRegistry,
        },
        model::ModelInvocation,
        provider::{Provider, ProviderStream},
    };
    use prost::Message;
    use std::sync::Arc;

    struct NoProvider;
    impl Provider for NoProvider {
        fn stream(
            &self,
            _: ModelInvocation,
            _: tokio_util::sync::CancellationToken,
        ) -> ProviderStream {
            panic!("duration reporting must not call the provider")
        }
    }

    #[tokio::test]
    async fn measured_short_phases_replay_with_the_duration_sent_live() {
        let store = crate::store::Store::connect("sqlite::memory:")
            .await
            .unwrap();
        let registry = TransportRegistry::new(
            store,
            Arc::new(NoProvider),
            PromptCompiler::new(PromptAssets::embedded().unwrap()),
        );
        let handle = registry.get_or_create("duration-test").await.unwrap();
        let mut frames = handle.subscribe();
        for deferred in [false, true] {
            for (elapsed, expected) in [
                (Duration::from_micros(500), 1),
                (Duration::ZERO, 1),
                (Duration::from_millis(17), 17),
                (Duration::from_millis(i32::MAX as u64 + 1), i32::MAX),
            ] {
                let mut steps = StepBuffer::default();
                let mut buffer = NarrationBuffer::default();
                if deferred {
                    buffer.tools_started(&mut steps);
                }
                buffer
                    .push(Narration::Thinking("phase".into()), &handle, &mut steps)
                    .unwrap();
                buffer
                    .push(Narration::ThinkingEnd(elapsed), &handle, &mut steps)
                    .unwrap();
                buffer.tools_finished(&handle, &mut steps).unwrap();
                let _delta = frames.try_recv().unwrap();
                let bytes = frames.try_recv().unwrap();
                let (_, payload) = connect::decode_frames(&bytes).unwrap().pop().unwrap();
                let live = pb::AgentServerMessage::decode(payload).unwrap();
                let Some(pb::agent_server_message::Message::InteractionUpdate(update)) =
                    live.message
                else {
                    panic!("expected interaction update")
                };
                let Some(pb::interaction_update::Message::ThinkingCompleted(done)) = update.message
                else {
                    panic!("expected completion")
                };
                assert_eq!(done.thinking_duration_ms, expected);
                let encoded = steps.take().steps.pop().unwrap().encode_to_vec();
                let saved = pb::ConversationStep::decode(encoded.as_slice()).unwrap();
                let Some(pb::conversation_step::Message::ThinkingMessage(done)) = saved.message
                else {
                    panic!("expected saved phase")
                };
                assert_eq!(
                    done.duration_ms, expected as u32,
                    "deferred={deferred}, elapsed={elapsed:?}"
                );
            }
        }
        // A forced flush without a measured end still has an unknown duration.
        let mut interrupted = StepBuffer::default();
        interrupted.thinking_delta("unfinished phase");
        interrupted.finish_model_attempt();
        let Some(pb::conversation_step::Message::ThinkingMessage(step)) =
            interrupted.take().steps.pop().unwrap().message
        else {
            panic!("expected partial phase")
        };
        assert_eq!(step.duration_ms, 0);
    }
}
