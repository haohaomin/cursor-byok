//! Responses represents one parallel tool round as separate function items.
use super::*;

#[tokio::test]
async fn parallel_calls_share_a_message_and_reversed_results_keep_their_names() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    provider.push(vec![
        ModelEvent::TextDelta("done".into()),
        ModelEvent::Done(FinishReason::Stop),
    ]);
    let call = |name: &str| {
        json!({
            "type":"function_call","id":format!("fc_{name}"),"call_id":format!("call_{name}"),
            "name":name,"arguments":"{}"
        })
    };
    let result = |name: &str| {
        json!({
            "type":"function_call_output","call_id":format!("call_{name}"),"output":"started"
        })
    };
    let body = json!({"model":"work/qwen/model","input":[
        {"role":"user","content":"start work"},
        call("Shell"),call("Task"),result("Task"),result("Shell"),
        call("Read"),result("Read"),
        {"role":"user","content":"<system_notification>done</system_notification>"}
    ]});
    let (status, _) = send(router, "POST", "/byok/v1/responses", Some("secret"), body).await;
    assert_eq!(status, StatusCode::OK);
    let requests = provider.requests();
    let history = &requests[0].history;
    assert_eq!(history.len(), 7);
    for (index, names) in [(1, &["Shell", "Task"][..]), (4, &["Read"][..])] {
        let ProjectedContent::Assistant { calls, .. } = &history[index].content else {
            panic!("expected assistant at {index}");
        };
        assert_eq!(calls.len(), names.len());
        for (position, name) in names.iter().enumerate() {
            assert_eq!(calls[position].index, position);
            assert_eq!(calls[position].call_id, format!("call_{name}"));
            assert_eq!(calls[position].name, *name);
        }
    }
    for (index, name) in [(2, "Task"), (3, "Shell"), (5, "Read")] {
        let ProjectedContent::ToolResult(result) = &history[index].content else {
            panic!("expected tool result at {index}");
        };
        assert_eq!(result.call_id, format!("call_{name}"));
        assert_eq!(result.name, name);
    }
}
