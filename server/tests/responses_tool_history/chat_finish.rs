//! Check tool dispatch at the end of Chat-compatible streams.
use super::*;
use cursor_server::run::RunFailure;

fn frame(delta: Value, reason: &str) -> Value {
    json!({"choices":[{"delta":delta,"finish_reason":reason}]})
}

fn parallel_tasks(trailer: Value) -> Vec<Value> {
    vec![
        chat_frame(
            json!({"index":0,"id":"left","function":{"name":"Task","arguments":"{\"prompt\":\"A\"}"}}),
        ),
        chat_frame(
            json!({"index":1,"id":"right","function":{"name":"Task","arguments":"{\"prompt\":\"B\"}"}}),
        ),
        frame(json!({"role":"assistant"}), "tool_calls"),
        trailer,
    ]
}

#[tokio::test]
async fn usage_with_an_empty_choice_finishes_both_multitask_calls_once() {
    for choice in [
        json!({"index":0,"delta":{},"finish_reason":null}),
        json!({"index":0,"delta":{}}),
    ] {
        let source = Endpoint::new(parallel_tasks(json!({
            "choices":[choice], "usage":{"prompt_tokens":11,"completion_tokens":7,"total_tokens":18}
        })))
        .await;
        let result = cycle(source.provider(ProviderKind::OpenAiChat).as_ref(), &[]).await;
        assert_eq!(result.finish_reason, FinishReason::ToolUse);
        assert_eq!(result.usage.unwrap().total_tokens, Some(18));
        assert_eq!(result.calls.len(), 2);
        for (call, (id, prompt)) in result.calls.iter().zip([("left", "A"), ("right", "B")]) {
            assert_eq!(call.name, "Task");
            assert_eq!(call.call_id, id);
            assert_eq!(call.arguments, json!({"prompt":prompt}));
        }
    }
}

#[tokio::test]
async fn usage_cannot_hide_a_late_tool_delta_or_another_finish() {
    for choices in [
        json!([{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]}}]),
        json!([{"delta":{"content":"late text"}}]),
        json!([{"delta":{"reasoning_content":"late reasoning"}}]),
        json!([{"delta":{},"finish_reason":"stop"}]),
        json!([{"delta":{},"error":{"code":"server_error"}}]),
        json!([{"delta":{}},{"delta":{"content":"extra"}}]),
    ] {
        let source = Endpoint::new(parallel_tasks(json!({
            "choices":choices, "usage":{"total_tokens":18}
        })))
        .await;
        let failure = try_cycle_model(
            source.provider(ProviderKind::OpenAiChat).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        assert!(matches!(failure.failure, RunFailure::Provider(message)
            if message.contains("choice after its finish reason")));
    }
}

#[tokio::test]
async fn blank_reasons_keep_reasoning_and_fragmented_tool_arguments_open() {
    let source = Endpoint::new(vec![
        frame(json!({"reasoning":"Check the file"}), ""),
        frame(json!({"tool_calls":[{"index":0,"id":CALL_ID,"function":{"name":"Read","arguments":"{\"path\":"}}]}), " "),
        frame(json!({"tool_calls":[{"index":0,"function":{"arguments":"\"test.txt\"}"}}]}), ""),
        frame(json!({}), "tool_calls"),
        json!({"choices":[],"usage":{"total_tokens":9}}),
    ])
    .await;
    let result = cycle(source.provider(ProviderKind::OpenAiChat).as_ref(), &[]).await;
    assert_eq!(result.finish_reason, FinishReason::ToolUse);
    assert_eq!(result.reasoning, "Check the file");
    assert_eq!(result.calls.len(), 1);
    assert_eq!(result.calls[0].call_id, CALL_ID);
    assert_eq!(result.calls[0].arguments, json!({"path":"test.txt"}));
    assert_eq!(result.usage.unwrap().total_tokens, Some(9));
}

#[tokio::test]
async fn a_blank_reason_alone_does_not_turn_a_broken_stream_into_success() {
    let source = Endpoint::new(vec![frame(json!({"content":"partial"}), "")]).await;
    let failure = try_cycle_model(
        source.provider(ProviderKind::OpenAiChat).as_ref(),
        &[],
        "test",
    )
    .await
    .unwrap_err();
    assert_eq!(failure.partial_text, "partial");
    assert!(matches!(failure.failure, RunFailure::Provider(message)
        if message.contains("without finish_reason")));
}

#[tokio::test]
async fn a_provider_error_finish_never_releases_tool_calls() {
    let source = Endpoint::new(vec![
        chat_frame(json!({"index":0,"id":CALL_ID,"function":{"name":"Read","arguments":"{}"}})),
        json!({"choices":[{"delta":{"content":"failed frame"},"finish_reason":"error"}],
               "usage":{"total_tokens":9}}),
    ])
    .await;
    let failure = try_cycle_model(
        source.provider(ProviderKind::OpenAiChat).as_ref(),
        &[],
        "test",
    )
    .await
    .unwrap_err();
    assert!(failure.partial_text.is_empty());
    assert_eq!(failure.usage.unwrap().total_tokens, Some(9));
    assert!(matches!(failure.failure, RunFailure::Provider(message)
        if message.contains("finish_reason=error")));
}

#[tokio::test]
async fn choice_error_codes_decide_retries_even_with_misleading_text() {
    use cursor_server::provider::failure::FailureKind::*;
    for (code, kind, retryable) in [
        ("rate_limit", RateLimit, true),
        ("server_error", Transient, true),
        ("context_length_exceeded", ContextOverflow, false),
    ] {
        let source = Endpoint::new(vec![json!({
            "choices":[{"finish_reason":"error",
                "error":{"code":code,"message":"prompt is too long"}}],
            "usage":{"total_tokens":7}
        })])
        .await;
        let result = try_cycle_model(
            source.provider(ProviderKind::OpenAiChat).as_ref(),
            &[],
            "test",
        )
        .await
        .unwrap_err();
        assert!(
            matches!(&result.failure, RunFailure::Upstream(e) if e.kind == kind),
            "{code}: {result:?}"
        );
        assert_eq!(result.retryable, retryable, "{code}");
        assert_eq!(result.usage.unwrap().total_tokens, Some(7));
    }
}

#[tokio::test]
async fn a_filtered_choice_error_ends_the_attempt_without_retrying_the_tool() {
    let source = Endpoint::new(vec![
        chat_frame(json!({"index":0,"id":CALL_ID,"function":{"name":"Read","arguments":"{}"}})),
        json!({"choices":[{"finish_reason":"error","error":{"code":"content_filter","message":"blocked"}}]}),
        frame(json!({}), "stop"),
    ])
    .await;
    let failure = try_cycle_model(
        source.provider(ProviderKind::OpenAiChat).as_ref(),
        &[],
        "test",
    )
    .await
    .unwrap_err();
    assert!(!failure.retryable);
    assert!(
        matches!(failure.failure, RunFailure::ProviderRefusal(message) if message.contains("blocked"))
    );
}
