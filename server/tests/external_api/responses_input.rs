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
    let call = |id: &str, name: &str| {
        json!({
            "type":"function_call","id":format!("fc_{name}"),"call_id":format!("call_{id}"),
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
        call("Shell","Shell"),call("Task","Task"),result("Task"),result("Shell"),
        call("Shell","Read"),result("Shell"),
        {"role":"user","content":"<system_notification>done</system_notification>"}
    ]});
    let (status, _) = send(router, "POST", "/byok/v1/responses", Some("secret"), body).await;
    assert_eq!(status, StatusCode::OK);
    let requests = provider.requests();
    let history = &requests[0].history;
    assert_eq!(history.len(), 7);
    for (index, expected) in [
        (1, &[("Shell", "Shell"), ("Task", "Task")][..]),
        (4, &[("Shell", "Read")][..]),
    ] {
        let ProjectedContent::Assistant { calls, .. } = &history[index].content else {
            panic!("expected assistant at {index}");
        };
        assert_eq!(calls.len(), expected.len());
        for (position, &(id, name)) in expected.iter().enumerate() {
            assert_eq!(calls[position].index, position);
            assert_eq!(calls[position].call_id, format!("call_{id}"));
            assert_eq!(calls[position].name, name);
        }
    }
    for (index, id, name) in [
        (2, "Task", "Task"),
        (3, "Shell", "Shell"),
        (5, "Shell", "Read"),
    ] {
        let ProjectedContent::ToolResult(result) = &history[index].content else {
            panic!("expected tool result at {index}");
        };
        assert_eq!(result.call_id, format!("call_{id}"));
        assert_eq!(result.name, name);
    }
}

#[tokio::test]
async fn converted_history_needs_one_matching_result_per_call_before_the_next_message() {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    let call =
        |id: &str| json!({"type":"function_call","call_id":id,"name":"Read","arguments":"{}"});
    let result = |id: &str| json!({"type":"function_call_output","call_id":id,"output":"done"});
    let next = json!({"role":"user","content":"continue"});
    for input in [
        json!([call(" "), result(" ")]),
        json!([call("a"), call("a"), result("a")]),
        json!([call("a"), result("a"), result("a")]),
        json!([result("a")]),
        json!([call("a"), call("b"), result("b")]),
        json!([call("a"), next, result("a")]),
        json!([call("a"), result("a"), call("b"), result("a")]),
    ] {
        provider.push(vec![ModelEvent::Done(FinishReason::Stop)]);
        let body = json!({"model":"work/qwen/model","input":input});
        let (status, reply) = send(
            router.clone(),
            "POST",
            "/byok/v1/responses",
            Some("secret"),
            body,
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{input} -> {reply}");
        assert!(provider.requests().is_empty());
    }
}
