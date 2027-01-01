//! Verifies that Cursor trace persistence is ordered and detached from producers.

#[path = "support/fixtures.rs"]
mod fixtures;

use std::time::{Duration, Instant};

use bytes::Bytes;
use cursor_server::{cursor::services::observability::CursorTraceService, store::Store};
use sqlx::{Connection, SqliteConnection};

#[tokio::test]
async fn trace_producers_do_not_wait_for_sqlite_and_artifacts_stay_ordered() {
    let directory = tempfile::tempdir().unwrap();
    let url = format!("sqlite://{}", directory.path().join("test.db").display());
    let store = Store::connect(&url).await.unwrap();
    store.set_detailed_logging(true).await.unwrap();
    let traces = CursorTraceService::new(store.clone());
    let recorder = traces.recorder("trace-queue-order");
    recorder.begin(Some("conversation-1"), "local_byok", Some("model-1"));

    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if store
                .cursor_trace("trace-queue-order")
                .await
                .unwrap()
                .is_some()
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();

    let mut write_lock = SqliteConnection::connect(&url).await.unwrap();
    sqlx::query("BEGIN IMMEDIATE")
        .execute(&mut write_lock)
        .await
        .unwrap();
    recorder.request(
        "bidi_request",
        Bytes::from_static(b"request-0"),
        serde_json::json!({
            "append_seqno": 0,
            "accepted": true,
            "route_outcome": "local"
        }),
    );
    tokio::time::sleep(Duration::from_millis(25)).await;

    let started = Instant::now();
    let mut seqnos = (1..64).collect::<Vec<_>>();
    for pair in seqnos.chunks_mut(2) {
        pair.reverse();
    }
    for seqno in seqnos {
        recorder.request(
            "bidi_request",
            Bytes::from(format!("request-{seqno}")),
            serde_json::json!({
                "append_seqno": seqno,
                "accepted": true,
                "route_outcome": "local"
            }),
        );
    }
    recorder.finish(None);
    assert!(started.elapsed() < Duration::from_millis(100));
    sqlx::query("ROLLBACK")
        .execute(&mut write_lock)
        .await
        .unwrap();

    let artifacts = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let artifacts = store
                .cursor_trace_artifacts("trace-queue-order")
                .await
                .unwrap();
            if artifacts.len() == 64
                && store
                    .cursor_trace("trace-queue-order")
                    .await
                    .unwrap()
                    .unwrap()
                    .finished_at_ms
                    .is_some()
            {
                break artifacts;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();

    for (expected, artifact) in artifacts.iter().enumerate() {
        assert_eq!(artifact.seq, expected as i64);
        assert_eq!(artifact.metadata["append_seqno"], expected as i64);
    }
    let trace = store
        .cursor_trace("trace-queue-order")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(trace.status, "completed");
    assert_eq!(
        trace.request_bytes,
        (0..64)
            .map(|seqno| format!("request-{seqno}").len() as i64)
            .sum::<i64>()
    );
}

#[tokio::test]
async fn events_for_disabled_detailed_logging_are_discarded_off_path() {
    let (_directory, store) = fixtures::temp_store().await;
    let traces = CursorTraceService::new(store.clone());
    let recorder = traces.recorder("trace-disabled");

    recorder.begin(None, "local_byok", Some("model-1"));
    recorder.request(
        "bidi_request",
        Bytes::from_static(b"body"),
        serde_json::json!({"append_seqno": 0}),
    );

    recorder.finish(None);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(store
        .cursor_trace("trace-disabled")
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn saturated_trace_queue_still_finishes_after_accepted_chunks() {
    let (_directory, store) = fixtures::temp_store().await;
    store.set_detailed_logging(true).await.unwrap();
    let traces = CursorTraceService::new(store.clone());
    for (id, error) in [
        ("saturated-ok", None),
        ("saturated-error", Some("cancelled")),
    ] {
        let recorder = traces.recorder(id);
        recorder.begin(None, "cursor_official", Some("model"));
        // No await on this current-thread runtime. The worker cannot drain
        // the queue until after both attempts to finish the same trace.
        for index in 0..1024_u32 {
            recorder.response_chunk("cursor_official", Bytes::from(index.to_be_bytes().to_vec()));
        }
        std::thread::scope(|scope| {
            scope.spawn(|| recorder.finish(error)).join().unwrap();
        });
        recorder.clone().finish(Some("second finish"));
        recorder.response_chunk("cursor_official", Bytes::from_static(b"late"));
        let trace = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(trace) = store.cursor_trace(id).await.unwrap() {
                    if trace.finished_at_ms.is_some() {
                        break trace;
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("{id} never finished"));
        assert_eq!(
            trace.status,
            if error.is_some() {
                "error"
            } else {
                "completed"
            }
        );
        assert_eq!(trace.error_message.as_deref(), error);
        let chunks = store.cursor_trace_artifacts(id).await.unwrap();
        assert!(!chunks.is_empty() && chunks.len() < 1024);
        assert_eq!(trace.response_event_count, chunks.len() as i64);
        for (index, chunk) in chunks.iter().enumerate() {
            assert_eq!(chunk.data, (index as u32).to_be_bytes());
        }
    }
}

#[tokio::test]
async fn late_stream_events_cannot_reopen_or_overwrite_a_finished_trace() {
    let (_directory, store) = fixtures::temp_store().await;
    store.set_detailed_logging(true).await.unwrap();
    let id = "finished";
    store
        .start_cursor_trace_if_detailed(id, None, "local_byok", None)
        .await
        .unwrap();
    store
        .finish_cursor_trace(id, Some("original"))
        .await
        .unwrap();
    let before = store.cursor_trace(id).await.unwrap().unwrap();
    store.start_cursor_trace_response(id, 200).await.unwrap();
    store
        .append_cursor_trace_request(
            id,
            "bidi_request",
            "cursor_client",
            b"late",
            &serde_json::json!({}),
        )
        .await
        .unwrap();
    store
        .add_cursor_trace_response_chunk(id, "byok_server", b"late")
        .await
        .unwrap();
    store.finish_cursor_trace(id, None).await.unwrap();
    let after = store.cursor_trace(id).await.unwrap().unwrap();
    assert_eq!(after.error_message.as_deref(), Some("original"));
    assert_eq!(after.finished_at_ms, before.finished_at_ms);
    assert_eq!(after.http_status, None);
    assert_eq!((after.request_bytes, after.response_event_count), (0, 0));
    assert!(store.cursor_trace_artifacts(id).await.unwrap().is_empty());
}

#[tokio::test]
async fn first_accepted_run_owns_the_summary_even_after_detail_cleanup() {
    let (_directory, store) = fixtures::temp_store().await;
    store.set_detailed_logging(true).await.unwrap();
    let id = "prewarm";
    store
        .start_cursor_trace_if_detailed(id, None, "local_byok", Some("warm"))
        .await
        .unwrap();
    for (model, accepted, fast) in [
        ("rejected", false, true),
        ("first", true, false),
        ("later", true, true),
    ] {
        let metadata = serde_json::json!({
            "message_type": "run_request",
            "accepted": accepted,
            "model_id": model,
            "conversation_id": "chat",
            "fast": fast,
            "reasoning_effort": if fast { "high" } else { "none" },
        });
        store
            .append_cursor_trace_request(id, "bidi_request", "cursor_client", b"data", &metadata)
            .await
            .unwrap();
        let trace = store.cursor_trace(id).await.unwrap().unwrap();
        if !accepted {
            assert_eq!(trace.fast, None);
            assert_eq!(trace.model_id.as_deref(), Some("warm"));
            continue;
        }
        assert_eq!(trace.model_id.as_deref(), Some("first"));
        assert_eq!(trace.conversation_id.as_deref(), Some("chat"));
        assert_eq!(trace.reasoning_effort.as_deref(), Some("none"));
        assert_eq!(trace.fast, Some(false));
        store.clear_statistics_storage().await.unwrap();
    }
}

#[tokio::test]
async fn trace_counts_only_committed_data_across_detail_cleanup() {
    let (_directory, store) = fixtures::temp_store().await;
    store.set_detailed_logging(true).await.unwrap();
    let id = "active";
    store
        .start_cursor_trace_if_detailed(id, None, "local_byok", None)
        .await
        .unwrap();
    let meta = serde_json::json!({});
    store
        .append_cursor_trace_request(id, "bidi_request", "cursor_client", b"body", &meta)
        .await
        .unwrap();
    store.clear_statistics_storage().await.unwrap();
    assert!(store.cursor_trace_artifacts(id).await.unwrap().is_empty());
    // Source validation fails after the summary update. Both writes must roll back.
    assert!(store
        .append_cursor_trace_request(id, "bidi_request", "invalid", b"bad", &meta)
        .await
        .is_err());
    assert!(store
        .add_cursor_trace_response_chunk(id, "invalid", b"bad")
        .await
        .is_err());
    let summary = store.cursor_trace(id).await.unwrap().unwrap();
    assert_eq!(summary.first_response_at_ms, None);
    assert!(store
        .get_blob(&cursor_server::store::BlobId::digest(b"bad"))
        .await
        .unwrap()
        .is_none());
    store
        .add_cursor_trace_response_chunk(id, "byok_server", b"ok")
        .await
        .unwrap();
    let summary = store.cursor_trace(id).await.unwrap().unwrap();
    assert_eq!(
        (
            summary.request_bytes,
            summary.response_bytes,
            summary.response_event_count
        ),
        (4, 2, 1)
    );
    assert_eq!(store.cursor_trace_artifacts(id).await.unwrap().len(), 1);
}

#[tokio::test]
async fn reusing_a_closed_request_id_cannot_append_to_the_previous_trace() {
    let (_directory, store) = fixtures::temp_store().await;
    store.set_detailed_logging(true).await.unwrap();
    let sentinel = "drain";
    store
        .start_cursor_trace_if_detailed(sentinel, None, "local_byok", None)
        .await
        .unwrap();
    let id = "reused";
    store
        .start_cursor_trace_if_detailed(id, Some("first"), "local_byok", None)
        .await
        .unwrap();
    store
        .finish_cursor_trace(id, Some("original"))
        .await
        .unwrap();
    let traces = CursorTraceService::new(store.clone());
    store.set_detailed_logging(false).await.unwrap();
    let upload = traces.recorder(id);
    upload.begin(Some("second"), "local_byok", Some("model"));
    upload.request(
        "bidi_request",
        Bytes::from_static(b"private"),
        serde_json::json!({}),
    );
    let stream = traces.recorder(id);
    stream.resume();
    stream.response_started(200);
    stream.response_chunk("byok_server", Bytes::from_static(b"private"));
    stream.finish(None);
    // A late follow-up has its own recorder after the worker forgets this ID.
    let late = traces.recorder(id);
    late.resume();
    late.response_chunk("byok_server", Bytes::from_static(b"late"));
    late.finish(None);
    // Drain the worker in order without relying on a sleep or re-enabling logs.
    traces.recorder(sentinel).finish(None);
    tokio::time::timeout(Duration::from_secs(3), async {
        while store
            .cursor_trace(sentinel)
            .await
            .unwrap()
            .unwrap()
            .finished_at_ms
            .is_none()
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let original = store.cursor_trace(id).await.unwrap().unwrap();
    assert_eq!(original.error_message.as_deref(), Some("original"));
    assert_eq!(original.response_event_count, 0);
    assert!(store.cursor_trace_artifacts(id).await.unwrap().is_empty());
}

#[tokio::test]
async fn closing_trace_service_drains_accepted_requests_with_sequence_gaps() {
    let (_directory, store) = fixtures::temp_store().await;
    store.set_detailed_logging(true).await.unwrap();
    {
        let traces = CursorTraceService::new(store.clone());
        // Each accepted request above a missing sequence number remains buffered.
        // Dropping the final sender must drain those records without inventing a Finish.
        for id in ["closing-a", "closing-b"] {
            let recorder = traces.recorder(id);
            recorder.begin(None, "local_byok", None);
            for seqno in [3, 1] {
                recorder.request(
                    "bidi_request",
                    Bytes::from_static(b"sample"),
                    serde_json::json!({
                        "append_seqno": seqno,
                        "accepted": true,
                        "route_outcome": "local"
                    }),
                );
            }
        }
    }

    for id in ["closing-a", "closing-b"] {
        let artifacts = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let artifacts = store.cursor_trace_artifacts(id).await.unwrap();
                if artifacts.len() >= 2 {
                    break artifacts;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("worker closed without flushing accepted requests");
        let order: Vec<_> = artifacts
            .iter()
            .map(|a| a.metadata["append_seqno"].as_i64().unwrap())
            .collect();
        assert_eq!(order, [1, 3]);
        let trace = store.cursor_trace(id).await.unwrap().unwrap();
        assert_eq!(trace.request_bytes, 12);
        assert_eq!(
            trace.status, "running",
            "queue shutdown is not a protocol Finish"
        );
    }
}
