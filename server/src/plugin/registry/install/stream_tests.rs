use super::tests::{fixture, install, name};
use super::*;
use crate::plugin::user_install::tests::plugin;
use futures_util::StreamExt;
use serde_json::json;

async fn held_model_stream(registry: &PluginRegistry) -> (ProviderStream, CancellationToken) {
    use crate::model::{ModelRequest, ModelSpec, NewLlmCall, PromptSpec, ProviderType};
    registry
        .inner
        .state
        .replace_models(
            "dev.install",
            "test",
            &[StoredModel::from_definition(&json!({"id":"model","displayName":"model"})).unwrap()],
        )
        .await
        .unwrap();
    let recorder = CallRecorder::start(
        registry.inner.store.clone(),
        NewLlmCall {
            alias: None,
            call_id: "install-stream".into(),
            run_id: "run".into(),
            conversation_id: "conversation".into(),
            provider_call_index: 0,
            model_hash: "test".into(),
            provider_type: ProviderType::OpenAiChat,
            provider_url: "plugin://dev.install/test".into(),
            request_type: ProviderType::OpenAiChat,
            request_url: "plugin://dev.install/test".into(),
            model_id: "model".into(),
            display_name: "model".into(),
            reasoning_effort: None,
            fast: false,
            message_count: 0,
            tool_count: 0,
            detailed: false,
        },
    )
    .await
    .unwrap();
    let cancellation = CancellationToken::new();
    let stream = registry.stream_model(
        ModelInvocation {
            require_explicit_completion: false,
            call_state: Default::default(),
            call_id: "install-stream".into(),
            run_id: "run".into(),
            conversation_id: "conversation".into(),
            prompt_cache_enabled: true,
            provider_call_index: 0,
            request: ModelRequest {
                prompt: PromptSpec {
                    instructions: "test".into(),
                    tools: vec![],
                },
                model: ModelSpec::new("plugin:dev.install/test/model"),
                history: vec![],
            },
        },
        cancellation.clone(),
        recorder,
    );
    (stream, cancellation)
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn active_model_stream_blocks_replacement_before_and_after_first_content() {
    let (_root, registry, source) = fixture().await;
    let path = source.join("main.ts");
    let code = std::fs::read_to_string(&path).unwrap().replace("async invoke() { return", "async invoke(input, output, context) { output.emit({type:'text-delta',text:'held'}); await new Promise(resolve => context.signal.addEventListener('abort',resolve)); return");
    std::fs::write(path, code).unwrap();
    install(&registry, &source, false).await;
    let (mut stream, cancellation) = held_model_stream(&registry).await;
    assert!(matches!(
        stream.next().await.unwrap().unwrap(),
        ModelEvent::Start { .. }
    ));
    plugin(&source, "dev.install", "Replacement");
    assert!(
        matches!(
            install(&registry, &source, true).await,
            InstallPluginResponse::Busy
        ),
        "a paused stream must retain its loaded code even before invoking the worker"
    );
    assert!(
        matches!(stream.next().await.unwrap().unwrap(), ModelEvent::TextDelta(text) if text == "held")
    );
    assert!(
        matches!(
            install(&registry, &source, true).await,
            InstallPluginResponse::Busy
        ),
        "streaming content must prevent replacing its worker"
    );
    cancellation.cancel();
    drop(stream);
    assert!(matches!(
        install(&registry, &source, true).await,
        InstallPluginResponse::Installed { replaced: true, .. }
    ));
    assert_eq!(name(&registry).await, "Replacement");
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn reset_does_not_wait_for_a_paused_model_stream() {
    let (_root, registry, source) = fixture().await;
    install(&registry, &source, false).await;
    let (mut stream, _) = held_model_stream(&registry).await;
    assert!(matches!(
        stream.next().await.unwrap().unwrap(),
        ModelEvent::Start { .. }
    ));
    tokio::time::timeout(Duration::from_secs(3), registry.reset())
        .await
        .unwrap()
        .unwrap();
    assert!(!registry.inner.root.exists());
    // The cancelled stream still holds the previous generation, but new work is free.
    assert!(registry.inner.model_streams.read().try_write().is_ok());
    assert!(matches!(stream.next().await, Some(Err(Error::Cancelled))));
    drop(stream);
}

async fn chat_tool_cycle(
    reason: &str,
    name: &str,
) -> Result<crate::run::ModelCycleResult, Box<crate::run::ModelCycleFailure>> {
    let (_root, registry, source) = fixture().await;
    std::fs::write(
        source.join("main.ts"),
        r#"import { defineProviderPlugin } from "cursor-byok:plugin";
import { requestError } from "cursor-byok:provider";
import { streamOpenAiChat } from "cursor-byok:protocol/openai-chat";

export default defineProviderPlugin({ providers: [{
  id: "test", displayName: "Chat", providerType: "openai",
  async invoke(input, output, context) {
    async function* lines() {
      const tool = { index: 0, id: "call_bg", function: { name: "TOOL_NAME", arguments: "{}" } };
      yield "data: " + JSON.stringify({ choices: [{ delta: { reasoning_content: "", tool_calls: [tool] } }] });
      yield "";
      const finish_reason = "FINISH";
      yield "data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason }] });
      yield "";
      if (finish_reason !== "stop" && finish_reason !== "tool_calls") {
        yield 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}';
        yield "";
      }
      yield finish_reason === "tool_calls"
        ? 'data: {"choices":[{"index":0,"delta":{},"finish_reason":null}],"usage":{"total_tokens":18}}'
        : 'data: {"choices":[],"usage":{"total_tokens":9}}';
      yield "";
      yield "data: [DONE]";
    }
    const network = { stream: async () => ({ status: 200, headers: {}, lines: lines() }) };
    try {
      await streamOpenAiChat({ url: "https://example.invalid", model: input.model.id,
        request: input.request }, output, { ...context, network });
      return { status: "completed" };
    } catch (error) {
      return requestError(error);
    }
  },
}] });
"#
        .replace("FINISH", reason)
        .replace("TOOL_NAME", name),
    )
    .unwrap();
    install(&registry, &source, false).await;
    let (stream, cancellation) = held_model_stream(&registry).await;
    let (sender, _receiver) = tokio::sync::mpsc::channel(16);
    let cycle =
        crate::run::consume_model_cycle(stream, &sender, &cancellation, &Default::default()).await;
    registry.reset().await.unwrap();
    cycle
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn chat_plugin_tool_errors_do_not_retry_or_revive_filtered_or_truncated_calls() {
    for (reason, name) in [
        ("content_filter", "Task"),
        ("length", "Task"),
        ("length", ""),
    ] {
        let failure = chat_tool_cycle(reason, name).await.unwrap_err();
        assert!(!failure.retryable, "{reason}: {failure:?}");
        if reason == "length" {
            assert_eq!(
                failure.finish_reason,
                Some(crate::provider::FinishReason::Length)
            );
            assert_eq!(failure.usage.unwrap().total_tokens, Some(9));
        } else {
            assert!(matches!(
                failure.failure,
                crate::run::RunFailure::ProviderRefusal(_)
            ));
        }
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn chat_plugin_accepts_an_empty_choice_on_the_tool_usage_trailer() {
    let cycle = chat_tool_cycle("tool_calls", "Task").await.unwrap();
    assert_eq!(cycle.finish_reason, crate::provider::FinishReason::ToolUse);
    assert_eq!(cycle.calls.len(), 1);
    assert_eq!(cycle.calls[0].name, "Task");
    assert_eq!(cycle.usage.unwrap().total_tokens, Some(18));
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn chat_plugin_tool_followed_by_stop_reaches_the_host_model_cycle() {
    let cycle = chat_tool_cycle("stop", "Task").await.unwrap();
    assert_eq!(cycle.finish_reason, crate::provider::FinishReason::ToolUse);
    assert_eq!(cycle.usage.unwrap().total_tokens, Some(9));
    assert_eq!(cycle.calls.len(), 1);
    assert_eq!(cycle.calls[0].call_id, "call_bg");
    assert_eq!(cycle.calls[0].name, "Task");
    assert_eq!(cycle.calls[0].arguments, json!({}));
    let replay = cycle.replay_state.unwrap();
    assert_eq!(replay.provider_kind, "openai_chat");
    assert_eq!(replay.value, json!({"reasoning_content": ""}));
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn chat_plugin_blank_finish_waits_for_stop_and_error_preserves_usage() {
    // The fixture follows a blank finish with an explicit stop.
    let cycle = chat_tool_cycle("", "Task").await.unwrap();
    assert_eq!(cycle.finish_reason, crate::provider::FinishReason::ToolUse);
    assert_eq!(cycle.calls.len(), 1);
    assert_eq!(cycle.usage.unwrap().total_tokens, Some(9));

    let event = json!({"choices":[{"delta":{"content":"failed frame"},"finish_reason":"error"}],
                       "usage":{"total_tokens":7}});
    let failure = sdk_stream_failure("chat", event).await;
    assert!(failure.partial_text.is_empty());
    assert_eq!(failure.usage.unwrap().total_tokens, Some(7));
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn chat_plugin_keeps_the_structured_choice_error_code() {
    use crate::{provider::failure::FailureKind, run::RunFailure};
    for code in ["rate_limit", "content_filter"] {
        let event = json!({"choices":[{"finish_reason":"error",
            "error":{"code":code,"message":"prompt is too long"}}]});
        let failure = sdk_stream_failure("chat", event).await;
        assert_eq!(failure.retryable, code == "rate_limit");
        match code {
            "rate_limit" => assert!(
                matches!(failure.failure, RunFailure::Upstream(e) if e.kind == FailureKind::RateLimit)
            ),
            _ => assert!(matches!(failure.failure, RunFailure::ProviderRefusal(_))),
        }
    }
}

async fn sdk_stream_failure(
    protocol: &str,
    event: serde_json::Value,
) -> Box<crate::run::ModelCycleFailure> {
    let (_root, registry, source) = fixture().await;
    let function = if protocol == "chat" {
        "streamOpenAiChat"
    } else {
        "streamOpenAiResponses"
    };
    std::fs::write(
        source.join("main.ts"),
        r#"import { defineProviderPlugin } from "cursor-byok:plugin";
import { requestError } from "cursor-byok:provider";
import { FUNCTION } from "cursor-byok:protocol/openai-PROTOCOL";
export default defineProviderPlugin({ providers: [{
  id: "test", displayName: "Stream", providerType: "openai",
  async invoke(input, output, context) {
    async function* lines() {
      yield "data: " + JSON.stringify(EVENT);
      yield "";
      yield 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}';
      yield "";
      yield "data: [DONE]";
    }
    const network = { stream: async () => ({ status: 200, headers: {}, lines: lines() }) };
    try {
      await FUNCTION({ url: "https://example.invalid", model: input.model.id,
        request: input.request }, output, { ...context, network });
      return { status: "completed" };
    } catch (error) { return requestError(error); }
  },
}] });
"#
        .replace("FUNCTION", function)
        .replace("PROTOCOL", protocol)
        .replace("EVENT", &event.to_string()),
    )
    .unwrap();
    install(&registry, &source, false).await;
    let (stream, cancellation) = held_model_stream(&registry).await;
    let (sender, _receiver) = tokio::sync::mpsc::channel(16);
    let cycle =
        crate::run::consume_model_cycle(stream, &sender, &cancellation, &Default::default()).await;
    registry.reset().await.unwrap();
    cycle.unwrap_err()
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn structured_stream_error_keeps_reported_usage_on_plugin_failure() {
    let error = json!({"code":"rate_limit_exceeded","message":"busy"});
    for (protocol, event) in [
        (
            "chat",
            json!({"error":error,"usage":{"prompt_tokens":31,"completion_tokens":0}}),
        ),
        (
            "responses",
            json!({"type":"response.failed","response":{"error":error,
            "usage":{"input_tokens":31,"output_tokens":0}}}),
        ),
    ] {
        let failure = sdk_stream_failure(protocol, event).await;
        assert!(failure.retryable, "{failure:?}");
        let usage = failure.usage.expect(protocol);
        assert_eq!(usage.input_tokens, Some(31));
        assert_eq!(usage.output_tokens, Some(0));
        assert_eq!(usage.total_tokens, None);
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn structured_stream_error_chat_rejects_invalid_request_even_before_stop() {
    for event in [
        json!({"type":"error","status":400,"code":"server_error","message":"503 busy"}),
        json!({"type":"error","code":"invalid_request_error","message":"503 busy"}),
        json!({"error":{"type":"invalid_request_error","code":null,"message":"503 busy"}}),
    ] {
        let failure = sdk_stream_failure("chat", event).await;
        assert!(!failure.retryable, "{failure:?}");
        assert!(
            matches!(failure.failure, crate::run::RunFailure::Upstream(ref f) if f.kind == crate::provider::failure::FailureKind::Request)
        );
    }
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn structured_stream_error_responses_keeps_failover_category_without_raw_response() {
    let event = json!({"type":"response.failed","response":{"instructions":"PRIVATE_FIXTURE","error":{"code":"rate_limit_exceeded","message":"try later"}}});
    let failure = sdk_stream_failure("responses", event).await;
    assert!(failure.retryable);
    assert!(!format!("{failure:?}").contains("PRIVATE_FIXTURE"));
    assert!(
        matches!(failure.failure, crate::run::RunFailure::Upstream(ref f) if f.kind == crate::provider::failure::FailureKind::RateLimit && f.message.contains("try later"))
    );
}

#[tokio::test]
#[ignore = "requires DENO_TEST_EXECUTABLE"]
async fn structured_stream_error_retains_context_overflow_without_echoing_the_envelope() {
    use crate::provider::failure::FailureKind;
    for (protocol, event) in [
        (
            "chat",
            json!({"status":400,"error":{"code":"context_length_exceeded", "type":"invalid_request_error","message":"rejected"}}),
        ),
        (
            "responses",
            json!({"type":"response.failed","response":{"instructions":"PRIVATE_FIXTURE","error":{"code":"context_length_exceeded","message":"rejected"}}}),
        ),
        (
            "responses",
            json!({"type":"error","status":400,"code":"context_length_exceeded","error":{"message":"rejected","input":"PRIVATE_FIXTURE"}}),
        ),
    ] {
        let failure = sdk_stream_failure(protocol, event).await;
        assert!(!failure.retryable, "{failure:?}");
        assert!(!format!("{failure:?}").contains("PRIVATE_FIXTURE"));
        assert!(
            matches!(failure.failure, crate::run::RunFailure::Upstream(ref f)
            if f.kind == FailureKind::ContextOverflow && f.message.contains("rejected"))
        );
    }
}
