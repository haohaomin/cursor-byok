//! Regression tests for assistant turns that carry more than one replay state.
use cursor_server::{
    model::{merge_replay_states, ProviderReplayState},
    provider::{FinishReason, ModelEvent},
    run::consume_model_cycle,
};
use futures_util::stream;
use serde_json::json;
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn duplicate_provider_replay_states_are_kept_in_order() {
    let stream = Box::pin(stream::iter([
        Ok(ModelEvent::Start {
            model_call_id: "model-call".into(),
        }),
        Ok(ModelEvent::ProviderReplayState(ProviderReplayState {
            provider_kind: "openai_chat".into(),
            value: json!({"reasoning_content":"first"}),
        })),
        Ok(ModelEvent::ProviderReplayState(ProviderReplayState {
            provider_kind: "openai_chat".into(),
            value: json!({"reasoning_content":"second"}),
        })),
        Ok(ModelEvent::Done(FinishReason::Stop)),
    ]));
    let (sender, _receiver) = tokio::sync::mpsc::channel(16);
    let result = consume_model_cycle(
        stream,
        &sender,
        &CancellationToken::new(),
        &Default::default(),
    )
    .await
    .expect("duplicate replay states must not fail the model cycle");

    assert_eq!(
        result.replay_state.unwrap().value,
        json!({"reasoning_content":"firstsecond"})
    );
}

#[test]
fn chat_details_from_one_route_are_kept_in_sequence_without_crossing_routes() {
    let state = |route, label| ProviderReplayState {
        provider_kind: "openai_chat".into(),
        value: json!({"route":route, "reasoning_content":label,
            "reasoning_details":[{"type":"reasoning.text", "text":label, "signature":label}]}),
    };
    let merged = merge_replay_states([state("same", "first"), state("same", "second")]).unwrap();
    assert_eq!(merged.provider_kind, "openai_chat");
    assert_eq!(merged.value["route"], "same");
    assert_eq!(merged.value["reasoning_content"], "firstsecond");
    assert_eq!(merged.value["reasoning_details"][0]["signature"], "first");
    assert_eq!(merged.value["reasoning_details"][1]["signature"], "second");
    let mixed = merge_replay_states([merged, state("different", "third")]).unwrap();
    assert_eq!(mixed.provider_kind, "cursor_byok_sequence");
}

#[test]
fn anthropic_replay_blocks_are_concatenated_without_reordering() {
    let merged = merge_replay_states([
        ProviderReplayState {
            provider_kind: "anthropic".into(),
            value: json!({"blocks":[{"type":"thinking","signature":"sig-1"}]}),
        },
        ProviderReplayState {
            provider_kind: "anthropic".into(),
            value: json!({"blocks":[{"type":"thinking","signature":"sig-2"}]}),
        },
    ])
    .expect("replay state");

    assert_eq!(
        merged.value["blocks"],
        json!([
            {"type":"thinking","signature":"sig-1"},
            {"type":"thinking","signature":"sig-2"}
        ])
    );
}
