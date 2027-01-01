//! Exercises text reconciliation through actual Responses HTTP/SSE and model cycles.
use std::{sync::Arc, time::Duration};

use axum::{http::header, routing::post, Router};
use cursor_server::{
    config::{ProviderConfig, ProviderKind},
    model::{ModelInvocation, ModelRequest, ModelSpec, PromptSpec, Usage},
    provider::{FinishReason, OpenAiResponsesProvider, Provider},
    run::{consume_model_cycle, ModelCycleResult},
};
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

async fn cycle(mut events: Vec<Value>, completed: bool) -> ModelCycleResult {
    if completed {
        events.push(json!({"type":"response.completed","response":{"usage":{"input_tokens":3,"output_tokens":2}}}));
    }
    let sse = events
        .iter()
        .map(|e| format!("event: {}\ndata: {e}\n\n", e["type"].as_str().unwrap()))
        .collect::<String>();
    stream(sse).await
}

async fn stream(sse: String) -> ModelCycleResult {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = Router::new().route(
        "/v1/responses",
        post(move || {
            let sse = sse.clone();
            async move { ([(header::CONTENT_TYPE, "text/event-stream")], sse) }
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let provider = Arc::new(OpenAiResponsesProvider::new(
        reqwest::Client::builder().no_proxy().build().unwrap(),
        ProviderConfig {
            kind: ProviderKind::OpenAiResponses,
            request_url: format!("http://{address}/v1/responses"),
            api_key: "test-only".into(),
            custom_headers: Default::default(),
            max_output_tokens: None,
            request_timeout: Duration::from_secs(5),
            allowed_body_fields: None,
        },
    ));
    let invocation = ModelInvocation {
        require_explicit_completion: false,
        call_state: Default::default(),
        call_id: "text-call".into(),
        run_id: "text-run".into(),
        conversation_id: "text-conversation".into(),
        prompt_cache_enabled: true,
        provider_call_index: 0,
        request: ModelRequest {
            prompt: PromptSpec {
                instructions: String::new(),
                tools: vec![],
            },
            model: ModelSpec::new("test-model"),
            history: vec![],
        },
    };
    let cancel = CancellationToken::new();
    let (sender, _receiver) = tokio::sync::mpsc::channel(128);
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        consume_model_cycle(
            provider.stream(invocation, cancel.clone()),
            &sender,
            &cancel,
            &Default::default(),
        ),
    )
    .await;
    server.abort();
    result.unwrap().unwrap()
}

fn delta(index: u64, content: u64, text: &str) -> Value {
    json!({"type":"response.output_text.delta","output_index":index,"content_index":content,"delta":text})
}

fn text_done(index: u64, content: u64, text: &str) -> Value {
    json!({"type":"response.output_text.done","output_index":index,"content_index":content,"text":text})
}

fn item_done(index: u64, texts: &[&str]) -> Value {
    json!({"type":"response.output_item.done","output_index":index,"item":{"type":"message","id":format!("msg_{index}"),"role":"assistant","content":texts.iter().map(|text|json!({"type":"output_text","text":text})).collect::<Vec<_>>()}})
}

#[tokio::test]
async fn blank_data_between_text_and_completion_preserves_the_response() {
    let result = stream(format!(
        "data: {}\n\ndata:\n\nevent: ping\ndata: \t\n\ndata: {}\n\ndata:  [DONE] \n\n",
        delta(0, 0, "<think>' 后文 "),
        json!({"type":"response.completed","response":{"status":"completed"}}),
    ))
    .await;
    assert_eq!(result.text, "<think>' 后文 ");
    assert_eq!(result.finish_reason, FinishReason::Stop);
}

#[tokio::test]
async fn terminal_only_items_around_a_tool_keep_all_text() {
    for completed in [true, false] {
        let result = cycle(vec![
            item_done(0, &["checking "]),
            json!({"type":"response.output_item.done","output_index":1,"item":{"type":"function_call","call_id":"call_1","name":"Read","arguments":"{\"path\":\"test.txt\"}"}}),
            item_done(2, &["looks fine"]),
        ], completed).await;
        assert_eq!(result.text, "checking looks fine");
        assert_eq!(result.finish_reason, FinishReason::ToolUse);
        assert_eq!(result.calls.len(), 1);
        assert_eq!(result.calls[0].arguments, json!({"path":"test.txt"}));
    }
}

#[tokio::test]
async fn later_item_repairs_missing_unicode_suffix_once() {
    let result = cycle(
        vec![
            item_done(0, &["开始。"]),
            delta(2, 0, "结果"),
            text_done(2, 0, "结果正确。"),
            item_done(2, &["结果正确。"]),
        ],
        true,
    )
    .await;
    assert_eq!(result.text, "开始。结果正确。");
    assert_eq!(result.finish_reason, FinishReason::Stop);
    assert_eq!(result.usage.unwrap().output_tokens, Some(2));
}

#[tokio::test]
async fn content_part_snapshots_fill_only_missing_output_text() {
    let part = |index: u64, text: &str| {
        json!({"type":"response.content_part.done","output_index":1,"content_index":index,
               "part":{"type":"output_text","text":text}})
    };
    let result = cycle(
        vec![
            delta(1, 0, "准备"),
            part(0, "准备读取文件。"),
            part(0, "准备读取文件。"),
            part(1, "<tool_call>Read</tool_call>"),
            text_done(1, 1, "<tool_call>Read</tool_call>"),
            part(2, "结束"),
            json!({"type":"response.content_part.done","output_index":2,"content_index":0,
                   "part":{"type":"reasoning_text","text":"private"}}),
        ],
        true,
    )
    .await;
    assert_eq!(result.text, "准备读取文件。<tool_call>Read</tool_call>结束");
    assert!(result.calls.is_empty());
}

#[tokio::test]
async fn repeated_terminal_reports_do_not_replay_text() {
    let result = cycle(
        vec![
            delta(0, 0, "done"),
            text_done(0, 0, "done"),
            text_done(0, 0, "done"),
            item_done(0, &["done"]),
            item_done(0, &["done"]),
        ],
        true,
    )
    .await;
    assert_eq!(result.text, "done");
}

#[tokio::test]
async fn interleaved_items_reconcile_only_their_own_suffixes() {
    let result = cycle(
        vec![
            delta(0, 0, "甲"),
            delta(1, 0, "乙"),
            text_done(0, 0, "甲尾甲"),
            text_done(1, 0, "乙尾乙"),
            item_done(0, &["甲尾甲"]),
            item_done(1, &["乙尾乙"]),
        ],
        true,
    )
    .await;
    assert_eq!(result.text, "甲乙尾甲尾乙");
}

#[tokio::test]
async fn late_terminal_report_for_an_earlier_item_is_not_replayed() {
    let result = cycle(
        vec![
            text_done(0, 0, "first"),
            item_done(1, &["second"]),
            item_done(0, &["first"]),
        ],
        true,
    )
    .await;
    assert_eq!(result.text, "firstsecond");
}

#[tokio::test]
async fn item_snapshot_repairs_multiple_content_parts() {
    let result = cycle(
        vec![
            text_done(0, 0, "part one;"),
            delta(0, 1, "part"),
            text_done(0, 1, "part two"),
            item_done(0, &["part one;", "part two"]),
        ],
        true,
    )
    .await;
    assert_eq!(result.text, "part one;part two");
}

#[tokio::test]
async fn unindexed_events_keep_the_current_scope() {
    let result = cycle(
        vec![
            delta(0, 0, "hello"),
            json!({"type":"response.output_text.done","text":"hello world"}),
            item_done(0, &["hello world"]),
        ],
        true,
    )
    .await;
    assert_eq!(result.text, "hello world");
}

#[tokio::test]
async fn empty_messages_do_not_hide_later_text() {
    let result = cycle(vec![item_done(0, &[""]), item_done(1, &["visible"])], true).await;
    assert_eq!(result.text, "visible");
}

#[tokio::test]
async fn first_explicit_index_adopts_the_unindexed_prefix() {
    let result = cycle(
        vec![
            json!({"type":"response.output_text.delta","delta":"hello"}),
            text_done(2, 0, "hello world"),
            item_done(2, &["hello world"]),
        ],
        true,
    )
    .await;
    assert_eq!(result.text, "hello world");
}

fn completed_snapshot(text: &str) -> Value {
    json!({
        "type":"response.completed",
        "response":{
            "status":"completed",
            "output":[{"type":"message","id":"msg_review","role":"assistant","status":"completed","content":[{"type":"output_text","text":text,"annotations":[]}]}],
            "usage":{"input_tokens":3,"output_tokens":2}
        }
    })
}

#[tokio::test]
async fn completed_snapshot_only_keeps_final_review_text() {
    let result = cycle(vec![completed_snapshot("Review complete.")], false).await;
    assert_eq!(result.finish_reason, FinishReason::Stop);
    assert_eq!(result.text, "Review complete.");
}

#[tokio::test]
async fn completed_response_emits_usage_only_for_reported_counts() {
    for (raw, expected) in [
        (None, None),
        (Some(Value::Null), None),
        (Some(json!({})), None),
        (
            Some(json!({"input_tokens": null, "output_tokens": null, "total_tokens": null})),
            None,
        ),
        (
            Some(json!({"input_tokens": 0, "output_tokens": 0, "total_tokens": 0})),
            Some(Usage {
                input_tokens: Some(0),
                context_input_tokens: Some(0),
                output_tokens: Some(0),
                total_tokens: Some(0),
                ..Usage::default()
            }),
        ),
        (
            Some(json!({"input_tokens": 12, "output_tokens": 3, "total_tokens": 15})),
            Some(Usage {
                input_tokens: Some(12),
                context_input_tokens: Some(12),
                output_tokens: Some(3),
                total_tokens: Some(15),
                ..Usage::default()
            }),
        ),
        (
            Some(json!({
                "input_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 7},
                "output_tokens_details": {"reasoning_tokens": 2},
            })),
            Some(Usage {
                cache_read_tokens: Some(0),
                cache_write_tokens: Some(7),
                reasoning_tokens: Some(2),
                ..Usage::default()
            }),
        ),
    ] {
        let mut snapshot = completed_snapshot("Review complete.");
        let response = snapshot["response"].as_object_mut().unwrap();
        if let Some(raw) = raw {
            response.insert("usage".into(), raw);
        } else {
            response.remove("usage");
        }
        let result = cycle(vec![snapshot], false).await;
        assert_eq!(result.finish_reason, FinishReason::Stop);
        assert_eq!(result.text, "Review complete.");
        assert_eq!(result.usage, expected);
    }
}

#[tokio::test]
async fn completed_snapshot_repairs_a_missing_review_suffix() {
    let result = cycle(
        vec![
            delta(0, 0, "Review "),
            completed_snapshot("Review complete."),
        ],
        false,
    )
    .await;
    assert_eq!(result.text, "Review complete.");
}

#[tokio::test]
async fn normal_item_events_plus_snapshot_do_not_repeat_review_text() {
    let result = cycle(
        vec![
            delta(0, 0, "Review "),
            text_done(0, 0, "Review complete."),
            item_done(0, &["Review complete."]),
            completed_snapshot("Review complete."),
        ],
        false,
    )
    .await;
    assert_eq!(result.text, "Review complete.");
}

fn completed_items(items: Vec<Value>) -> Value {
    json!({"type":"response.completed","response":{
        "output":items,"usage":{"input_tokens":3,"output_tokens":2}
    }})
}

#[tokio::test]
async fn completed_snapshot_uses_output_positions_including_non_text_items() {
    let tool = json!({"type":"function_call","call_id":"call_review","name":"Read","arguments":"{\"path\":\"review.md\"}"});
    let result = cycle(
        vec![
            delta(0, 0, "开始"),
            json!({"type":"response.output_item.done","output_index":1,"item":tool.clone()}),
            delta(2, 0, "结论"),
            completed_items(vec![
                item_done(0, &["开始审阅。"])["item"].clone(),
                tool,
                item_done(2, &["结论正确。"])["item"].clone(),
            ]),
        ],
        false,
    )
    .await;
    assert_eq!(result.text, "开始结论审阅。正确。");
    assert_eq!(result.finish_reason, FinishReason::ToolUse);
    assert_eq!(result.calls.len(), 1);
    assert_eq!(result.calls[0].call_id, "call_review");
    assert_eq!(result.calls[0].arguments, json!({"path":"review.md"}));
    assert_eq!(result.usage.unwrap().output_tokens, Some(2));
}

#[tokio::test]
async fn completed_snapshot_adopts_unindexed_prefix_after_reasoning_item() {
    let result = cycle(
        vec![
            json!({"type":"response.output_text.delta","delta":"Review "}),
            completed_items(vec![
                json!({"type":"reasoning","id":"rs_1","summary":[]}),
                item_done(1, &["Review complete."])["item"].clone(),
            ]),
        ],
        false,
    )
    .await;
    assert_eq!(result.text, "Review complete.");
    assert_eq!(result.finish_reason, FinishReason::Stop);
}

#[tokio::test]
async fn completed_snapshot_repairs_multiple_parts_and_later_messages() {
    let result = cycle(
        vec![
            delta(0, 0, "First "),
            completed_items(vec![
                item_done(0, &["First part;", "second part."])["item"].clone(),
                item_done(1, &[""])["item"].clone(),
                item_done(2, &["Final review."])["item"].clone(),
            ]),
        ],
        false,
    )
    .await;
    assert_eq!(result.text, "First part;second part.Final review.");
    assert_eq!(result.finish_reason, FinishReason::Stop);
}

#[tokio::test]
async fn completed_snapshot_does_not_replace_conflicting_streamed_text() {
    let result = cycle(
        vec![
            delta(0, 0, "Already shown."),
            completed_snapshot("Different final text."),
        ],
        false,
    )
    .await;
    assert_eq!(result.text, "Already shown.");
}

#[tokio::test]
async fn text_done_repairs_each_part_without_an_item_snapshot() {
    let result = cycle(
        vec![
            text_done(0, 0, "第一段。"),
            delta(0, 1, "审"),
            text_done(0, 1, "审阅通过。"),
            text_done(0, 1, "审阅通过。"),
        ],
        true,
    )
    .await;
    assert_eq!(result.text, "第一段。审阅通过。");
}

#[tokio::test]
async fn interleaved_content_uses_its_own_suffix_in_late_snapshots() {
    let item = item_done(0, &["甲一", "乙二"]);
    let result = cycle(
        vec![
            delta(0, 0, "甲"),
            delta(0, 1, "乙"),
            item.clone(),
            text_done(0, 0, "甲一"),
            completed_items(vec![item["item"].clone()]),
        ],
        false,
    )
    .await;
    assert_eq!(result.text, "甲乙一二");
}

#[tokio::test]
async fn repeated_identical_parts_are_distinct_but_repeated_events_are_not() {
    let result = cycle(
        vec![
            text_done(0, 0, "ok"),
            text_done(0, 1, "ok"),
            text_done(0, 1, "ok"),
        ],
        true,
    )
    .await;
    assert_eq!(result.text, "okok");
}

#[tokio::test]
async fn unindexed_text_can_span_more_than_one_part_of_a_snapshot() {
    let item = item_done(0, &["one", "two"]);
    let result = cycle(
        vec![
            json!({"type":"response.output_text.delta","delta":"onet"}),
            item.clone(),
            completed_items(vec![item["item"].clone()]),
        ],
        false,
    )
    .await;
    assert_eq!(result.text, "onetwo");
}
