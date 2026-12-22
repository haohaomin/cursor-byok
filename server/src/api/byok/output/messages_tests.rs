//! Messages content block indices must address the same blocks as the buffered response.
use super::*;
use axum::body::to_bytes;

fn mixed_blocks() -> ProviderStream {
    use ModelEvent::*;
    let events = [
        ToolCallStart {
            index: 7,
            call_id: "a".into(),
            name: "lookup".into(),
        },
        TextDelta("前".into()),
        TextEnd,
        ToolCallArgumentsDelta {
            index: 7,
            delta: r#"{"n":1}"#.into(),
        },
        ToolCallEnd { index: 7 },
        ToolCallStart {
            index: 2,
            call_id: "b".into(),
            name: "lookup".into(),
        },
        ToolCallArgumentsDelta {
            index: 2,
            delta: "{}".into(),
        },
        ToolCallEnd { index: 2 },
        TextStart,
        TextDelta("後".into()),
        // Some upstreams rely on completion to close their final text block.
        Done(FinishReason::ToolUse),
    ];
    Box::pin(futures_util::stream::iter(events.into_iter().map(Ok)))
}

#[tokio::test]
async fn messages_stream_uses_stable_dense_positions_and_closes_each_block_once() {
    let res = streamed(
        Protocol::Messages,
        mixed_blocks(),
        CancellationToken::new(),
        "m".into(),
        "example".into(),
    );
    let body = to_bytes(res.into_body(), 64 * 1024).await.unwrap();
    let frames: Vec<Value> = std::str::from_utf8(&body)
        .unwrap()
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let mut blocks = Vec::new();
    for f in &frames {
        match f["type"].as_str().unwrap() {
            "content_block_start" => {
                let i = f["index"].as_u64().unwrap() as usize;
                assert_eq!(i, blocks.len(), "non-dense block start: {f}");
                blocks.push((
                    f["content_block"]["type"].as_str().unwrap(),
                    String::new(),
                    false,
                ));
            }
            "content_block_delta" => {
                let i = f["index"].as_u64().unwrap() as usize;
                let (kind, data, closed) = &mut blocks[i];
                assert!(!*closed, "delta after block close: {f}");
                let (name, field) = if *kind == "text" {
                    ("text_delta", "text")
                } else {
                    ("input_json_delta", "partial_json")
                };
                assert_eq!(f["delta"]["type"], name);
                data.push_str(f["delta"][field].as_str().unwrap());
            }
            "content_block_stop" => {
                let i = f["index"].as_u64().unwrap() as usize;
                assert!(!blocks[i].2, "duplicate block close: {f}");
                blocks[i].2 = true;
            }
            _ => {}
        }
    }
    assert_eq!(
        blocks,
        [
            ("tool_use", r#"{"n":1}"#.into(), true),
            ("text", "前".into(), true),
            ("tool_use", "{}".into(), true),
            ("text", "後".into(), true)
        ]
    );
}

#[tokio::test]
async fn buffered_messages_preserve_text_and_tool_block_order() {
    let body = complete(Protocol::Messages, mixed_blocks(), "m", "example")
        .await
        .unwrap()
        .0;
    assert_eq!(
        body["content"],
        json!([
            {"type":"tool_use","id":"a","name":"lookup","input":{"n":1}},
            {"type":"text","text":"前"},
            {"type":"tool_use","id":"b","name":"lookup","input":{}},
            {"type":"text","text":"後"}
        ])
    );
}
