//! Creation time is part of the external Chat/Responses wire contract.
use super::*;
use axum::body::to_bytes;
use std::time::{SystemTime, UNIX_EPOCH};

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn upstream() -> ProviderStream {
    let events = [
        ModelEvent::TextStart,
        ModelEvent::TextDelta("hi".into()),
        ModelEvent::TextEnd,
        ModelEvent::ToolCallStart {
            index: 0,
            call_id: "c".into(),
            name: "lookup".into(),
        },
        ModelEvent::ToolCallArgumentsDelta {
            index: 0,
            delta: "{}".into(),
        },
        ModelEvent::ToolCallEnd { index: 0 },
        ModelEvent::Usage(Usage {
            output_tokens: Some(1),
            ..Default::default()
        }),
        ModelEvent::Done(FinishReason::ToolUse),
    ];
    Box::pin(futures_util::stream::iter(events.map(Ok)))
}

async fn frames(protocol: Protocol, provider: ProviderStream) -> Vec<Value> {
    let reply = streamed(
        protocol,
        provider,
        CancellationToken::new(),
        "id".into(),
        "model".into(),
    );
    let bytes = to_bytes(reply.into_body(), 64 * 1024).await.unwrap();
    std::str::from_utf8(&bytes)
        .unwrap()
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .filter(|data| *data != "[DONE]")
        .map(|data| serde_json::from_str(data).unwrap())
        .collect()
}

#[tokio::test]
async fn complete_chat_and_responses_use_current_unix_seconds() {
    let before = now();
    let mut times = Vec::new();
    for (protocol, field) in [
        (Protocol::Chat, "created"),
        (Protocol::Responses, "created_at"),
    ] {
        let Json(reply) = complete(protocol, upstream(), "id", "model").await.unwrap();
        times.push(reply[field].as_u64().unwrap());
    }
    let interval = before..=now();
    assert!(
        times.iter().all(|time| interval.contains(time)),
        "{times:?} not in {interval:?}"
    );
}

#[tokio::test]
async fn chat_stream_shares_creation_time_across_all_chunks() {
    let before = now();
    // Force the initial role frame and the later data/usage frames across
    // a real Unix-second boundary. Re-reading the clock per chunk is wrong.
    let delayed = futures_util::stream::once(async {
        tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
        upstream()
    })
    .flatten();
    let chunks = frames(Protocol::Chat, Box::pin(delayed)).await;
    let times: Vec<_> = chunks
        .iter()
        .map(|chunk| chunk["created"].as_u64().unwrap())
        .collect();
    assert!(chunks.len() >= 6);
    assert_eq!(chunks.last().unwrap()["usage"]["completion_tokens"], 1);
    assert!((before..=now()).contains(&times[0]), "{times:?}");
    assert!(times.iter().all(|time| *time == times[0]), "{times:?}");
}

#[tokio::test]
async fn responses_stream_shares_creation_time_across_lifecycle() {
    let before = now();
    let events = frames(Protocol::Responses, upstream()).await;
    let lifecycle: Vec<_> = events
        .iter()
        .filter(|event| event.get("response").is_some())
        .collect();
    assert_eq!(
        lifecycle
            .iter()
            .map(|event| event["type"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "response.created",
            "response.in_progress",
            "response.completed"
        ]
    );
    let times: Vec<_> = lifecycle
        .iter()
        .map(|event| event["response"]["created_at"].as_u64())
        .collect();
    let first = times[0].expect("response.created must include created_at");
    assert!((before..=now()).contains(&first), "{times:?}");
    assert!(times.iter().all(|time| *time == Some(first)), "{times:?}");
}

#[tokio::test]
async fn incomplete_responses_keep_the_original_creation_time() {
    let before = now();
    let limited = Box::pin(futures_util::stream::iter([Ok(ModelEvent::Done(
        FinishReason::Length,
    ))]));
    let events = frames(Protocol::Responses, limited).await;
    let first = &events.first().unwrap()["response"]["created_at"];
    let last = events.last().unwrap();
    assert_eq!(last["type"], "response.incomplete");
    assert_eq!(last["response"]["created_at"], *first);
    assert!((before..=now()).contains(&first.as_u64().unwrap()));
}
