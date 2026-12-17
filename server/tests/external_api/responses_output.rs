//! The public Responses stream and its final output must identify the same items.
use super::*;

async fn response(events: Vec<ModelEvent>, stream: bool) -> Vec<Value> {
    let (router, provider, store, _directory) = setup().await;
    store
        .set_external_api_settings(ExternalApiSettings {
            enabled: true,
            api_key: "secret".into(),
        })
        .await
        .unwrap();
    provider.push(events);
    let (status, body) = send(
        router,
        "POST",
        "/byok/v1/responses",
        Some("secret"),
        json!({"model":"work/qwen/model","input":"hello","stream":stream}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    if !stream {
        return vec![serde_json::from_str(&body).unwrap()];
    }
    body.lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[tokio::test]
async fn sparse_tool_indices_and_late_text_match_the_terminal_array() {
    for stream in [true, false] {
        let frames = response(
            vec![
                ModelEvent::ToolCallStart {
                    index: 7,
                    call_id: "first".into(),
                    name: "Read".into(),
                },
                ModelEvent::TextStart,
                ModelEvent::TextDelta("one".into()),
                ModelEvent::TextEnd,
                ModelEvent::ToolCallArgumentsDelta {
                    index: 7,
                    delta: "{}".into(),
                },
                ModelEvent::ToolCallEnd { index: 7 },
                ModelEvent::ToolCallStart {
                    index: 2,
                    call_id: "second".into(),
                    name: "Read".into(),
                },
                ModelEvent::ToolCallArgumentsDelta {
                    index: 2,
                    delta: "{}".into(),
                },
                ModelEvent::ToolCallEnd { index: 2 },
                ModelEvent::TextStart,
                ModelEvent::TextDelta("two".into()),
                ModelEvent::TextEnd,
                ModelEvent::Done(FinishReason::ToolUse),
            ],
            stream,
        )
        .await;
        let end = frames.last().unwrap();
        let body = if stream { &end["response"] } else { end };
        let items = body["output"].as_array().unwrap();
        assert_eq!(items.len(), 4, "{items:?}");
        assert_eq!(items[0]["call_id"], "first");
        assert_eq!(items[1]["content"][0]["text"], "one");
        assert_eq!(items[2]["call_id"], "second");
        assert_eq!(items[3]["content"][0]["text"], "two");
        assert_ne!(items[1]["id"], items[3]["id"]);
        assert_eq!(body["output_text"], "onetwo");
        if stream {
            let mut closed = vec![];
            for event in &frames {
                if let Some(i) = event["output_index"].as_u64() {
                    let item = &items[i as usize];
                    if event["type"] == "response.output_item.done" {
                        assert_eq!(event["item"], *item);
                        closed.push(i);
                    } else if event["type"] == "response.output_item.added" {
                        assert_eq!(event["item"]["id"], item["id"]);
                    } else {
                        assert_eq!(event["item_id"], item["id"]);
                    }
                }
            }
            assert_eq!(closed, [1, 0, 2, 3]);
        }
    }
}

#[tokio::test]
async fn length_termination_never_reports_a_completed_response() {
    for stream in [true, false] {
        let frames = response(
            vec![
                ModelEvent::TextDelta("partial".into()),
                ModelEvent::Done(FinishReason::Length),
            ],
            stream,
        )
        .await;
        let end = frames.last().unwrap();
        if stream {
            assert_eq!(end["type"], "response.incomplete");
            assert!(!frames.iter().any(|f| f["type"] == "response.completed"));
        }
        let body = if stream { &end["response"] } else { end };
        assert_eq!(body["status"], "incomplete");
        assert_eq!(body["incomplete_details"]["reason"], "max_output_tokens");
        assert_eq!(body["output_text"], "partial");
        assert_eq!(body["output"][0]["status"], "incomplete");
    }
}
