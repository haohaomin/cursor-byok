//! Behavioral regressions for a configured model's supplemental system instructions.
#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;

use cursor_server::{
    cursor::{
        prompting::{Mode, PromptAssets, PromptCompiler},
        protocol::{connect, proto::agent::v1 as pb},
        TransportCommand, TransportRegistry,
    },
    model::{ModelConfigInput, ModelSpec, OPENAI_CHAT_ENDPOINT},
    provider::{FinishReason, ModelEvent},
};
use prost::Message;
use std::{sync::Arc, time::Duration};

const CUSTOM: &str = "PR208_CUSTOM_MODEL_INSTRUCTIONS";

#[tokio::test]
async fn disabled_supplement_preserves_builtin_instructions() {
    check(false, "after").await;
}

#[tokio::test]
async fn configured_supplement_precedes_builtin_instructions() {
    check(true, "before").await;
}

#[tokio::test]
async fn configured_supplement_follows_builtin_instructions() {
    check(true, "after").await;
}

async fn check(enabled: bool, position: &str) {
    let (_directory, store) = fixtures::temp_store().await;
    let input: ModelConfigInput = serde_json::from_value(serde_json::json!({
        "display_name": "Prompt model",
        "type": "openai", "base_url": "https://example.invalid/v1",
        "api_key": "isolated-test-key", "tooltip_data": "isolated prompt test",
        "model_id": "prompt-model", "openai_endpoint": OPENAI_CHAT_ENDPOINT,
        "system_prompt_enabled": enabled,
        "system_prompt": CUSTOM,
        "system_prompt_position": position
    }))
    .unwrap();
    let configured = store.create_model(&input).await.unwrap();
    let stored =
        serde_json::to_value(store.model(&configured.model_hash).await.unwrap().unwrap()).unwrap();
    eprintln!(
        "enabled={enabled} position={position} persisted_prompt_field={}",
        stored.get("system_prompt").is_some()
    );
    let compiler = PromptCompiler::new(PromptAssets::embedded().unwrap());
    let mut model = ModelSpec::new("prompt-model");
    model.display_name = Some("Prompt model".into());
    let builtin = compiler
        .prompt_spec(Mode::Agent, &model, &[], false)
        .unwrap()
        .instructions;
    let provider = fake_provider::FakeProvider::default();
    provider.push(vec![
        ModelEvent::Start {
            model_call_id: "prompt-call".into(),
        },
        ModelEvent::TextStart,
        ModelEvent::TextDelta("ok".into()),
        ModelEvent::TextEnd,
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let registry = TransportRegistry::new(store, Arc::new(provider.clone()), compiler);
    let handle = registry.get_or_create("prompt-request").await.unwrap();
    let mut output = handle.subscribe();
    handle
        .command(TransportCommand::Append {
            seqno: 0,
            message: Box::new(pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::RunRequest(
                    pb::AgentRunRequest {
                        conversation_id: Some("prompt-conversation".into()),
                        requested_model: Some(pb::RequestedModel {
                            model_id: configured.model_hash,
                            ..Default::default()
                        }),
                        action: Some(pb::ConversationAction {
                            action: Some(pb::conversation_action::Action::UserMessageAction(
                                pb::UserMessageAction {
                                    user_message: Some(pb::UserMessage {
                                        text: "hello".into(),
                                        message_id: "prompt-user".into(),
                                        mode: pb::AgentMode::Agent as i32,
                                        ..Default::default()
                                    }),
                                    ..Default::default()
                                },
                            )),
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                )),
            }),
        })
        .await
        .unwrap();
    let mut blobs = std::collections::HashMap::new();
    let mut root = None;
    let mut seqno = 1;
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(5), output.recv())
            .await
            .expect("transport finishes")
            .expect("output remains open");
        let (flags, payload) = connect::decode_frames(&frame).unwrap().pop().unwrap();
        if flags & connect::END_STREAM_FLAG != 0 {
            let end: serde_json::Value = serde_json::from_slice(&payload).unwrap();
            assert!(
                end.get("error").is_none(),
                "transport must complete successfully: {end}"
            );
            break;
        }
        let message = pb::AgentServerMessage::decode(payload).unwrap().message;
        if let Some(pb::agent_server_message::Message::ConversationCheckpointUpdate(state)) =
            &message
        {
            root = state.root_prompt_messages_json.first().cloned();
        }
        if let Some(pb::agent_server_message::Message::KvServerMessage(kv)) = message {
            if let Some(pb::kv_server_message::Message::SetBlobArgs(set)) = kv.message {
                blobs.insert(set.blob_id, set.blob_data);
            }
            handle
                .command(TransportCommand::Append {
                    seqno,
                    message: Box::new(pb::AgentClientMessage {
                        message: Some(pb::agent_client_message::Message::KvClientMessage(
                            pb::KvClientMessage {
                                id: kv.id,
                                message: Some(pb::kv_client_message::Message::SetBlobResult(
                                    pb::SetBlobResult { error: None },
                                )),
                            },
                        )),
                    }),
                })
                .await
                .unwrap();
            seqno += 1;
        }
    }
    registry.shutdown().await;
    let requests = provider.requests();
    assert_eq!(requests.len(), 1);
    let actual = requests[0]
        .model
        .instructions(&requests[0].prompt.instructions);
    let expected = if !enabled {
        builtin
    } else if position == "before" {
        format!("{CUSTOM}\n\n{builtin}")
    } else {
        format!("{builtin}\n\n{CUSTOM}")
    };
    let root: serde_json::Value =
        serde_json::from_slice(&blobs[&root.expect("checkpoint has a system root")]).unwrap();
    assert_eq!(
        root["content"][0]["text"], expected,
        "checkpoint instructions match provider projection"
    );
    assert!(actual == expected, "configured enabled={enabled} position={position} supplement must reach the provider exactly once without replacing builtin instructions; marker_count={}", actual.matches(CUSTOM).count());
}

#[path = "model_system_prompt/persistence.rs"]
mod persistence;
#[path = "model_system_prompt/runtime.rs"]
mod runtime;
#[path = "model_system_prompt/wire.rs"]
mod wire;
