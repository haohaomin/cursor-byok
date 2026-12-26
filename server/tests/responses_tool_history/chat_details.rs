//! #505: a Chat gateway can stream signed reasoning blocks before a tool call.
use super::*;

#[tokio::test]
async fn signed_chat_details_survive_tool_history_only_on_the_originating_route() {
    let details = json!([
        {"type":"reasoning.text","id":"a","index":0,"text":"first","signature":"signed-a"},
        {"type":"reasoning.encrypted","id":"b","index":1,"data":"opaque-b"},
        {"type":"reasoning.text","id":"c","index":2,"text":"second","signature":"signed-c"}
    ]);
    let events = vec![
        json!({"choices":[{"delta":{"reasoning":"first","reasoning_details":[
            {"type":"reasoning.text","id":"a","index":0,"text":"fir","signature":null}
        ]}}]}),
        json!({"choices":[{"delta":{"reasoning_details":[
            {"type":"reasoning.text","index":0,"text":"st","signature":"signed-"},
            details[1]
        ]}}]}),
        json!({"choices":[{"delta":{"reasoning":"second","reasoning_details":[
            details[2], {"type":"reasoning.text","index":0,"signature":"a"}
        ]}}]}),
        json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":CALL_ID,"type":"function",
            "function":{"name":"Read","arguments":"{\"path\":\"test.txt\"}"}}]},"finish_reason":"tool_calls"}]}),
    ];
    let mut original = Endpoint::new(events.clone()).await;
    let provider = original.provider(ProviderKind::OpenAiChat);
    let result = cycle(provider.as_ref(), &[]).await;
    original.requests.try_recv().unwrap();
    assert_eq!(result.reasoning, "firstsecond");
    let mut history = Vec::new();
    append_cycle(&mut history, "assistant", result);
    let recovered = persist_roundtrip(&history, "gpt-test").await;
    cycle(provider.as_ref(), &recovered).await;
    let body = original.requests.try_recv().unwrap();
    let assistant = &body["messages"][1];
    assert_eq!(assistant["reasoning_details"], details);
    assert!(assistant.get("reasoning_content").is_none());
    assert_eq!(assistant["tool_calls"][0]["id"], CALL_ID);
    assert_eq!(body["messages"][2]["tool_call_id"], CALL_ID);

    cycle_model(provider.as_ref(), &recovered, "another-model").await;
    let changed_model = original.requests.try_recv().unwrap();
    let mut other = Endpoint::new(events).await;
    cycle(
        other.provider(ProviderKind::OpenAiChat).as_ref(),
        &recovered,
    )
    .await;
    for request in [changed_model, other.requests.try_recv().unwrap()] {
        assert!(request["messages"][1].get("reasoning_details").is_none());
        assert!(!request.to_string().contains("opaque-b"));
        assert_eq!(request["messages"][1]["tool_calls"][0]["id"], CALL_ID);
    }
}
