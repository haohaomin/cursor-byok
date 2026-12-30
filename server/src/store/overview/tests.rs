use super::*;
use serde_json::{json, Value};

async fn store() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        dir.path().join("test.db").display()
    ))
    .await
    .unwrap();
    (dir, store)
}

// Deliberately no model_configs row: historical usage must survive removed configurations.
async fn call(
    store: &Store,
    id: &str,
    model: Option<&str>,
    protocol: &str,
    status: &str,
    time: i64,
) {
    sqlx::query("INSERT INTO llm_calls (call_id, run_id, conversation_id, provider_call_index, model_hash, provider_type, provider_url, request_type, request_url, model_id, display_name, status, created_at_ms, request_started_at_ms, message_count, tool_count, detailed, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens) VALUES (?, 'run', 'conversation', 0, ?, 'openai', 'https://one.example/v1', ?, 'https://one.example/v1/responses', 'same-model', 'Historical name', ?, ?, ?, 1, 0, 0, 100, 30, 10, 20)")
        .bind(id).bind(model).bind(protocol).bind(status).bind(time).bind(time)
        .execute(&store.pool).await.unwrap();
}

async fn overview(
    store: &Store,
    start: Option<i64>,
    end: Option<i64>,
    models: Option<&str>,
) -> Value {
    serde_json::to_value(store.overview(start, end, models, None).await.unwrap()).unwrap()
}

fn rows(value: &Value) -> &Vec<Value> {
    value["model_usage"]
        .as_array()
        .expect("overview must expose per-model usage")
}

#[tokio::test]
async fn model_totals_preserve_protocol_cache_and_running_call_semantics() {
    let (_dir, store) = store().await;
    call(&store, "openai", Some("a"), "openai", "completed", 1000).await;
    call(&store, "anthropic", Some("b"), "anthropic", "failed", 1100).await;
    call(&store, "running", Some("a"), "openai", "running", 1200).await;
    let value = overview(&store, None, None, None).await;
    assert_eq!(rows(&value).len(), 2);
    let a = rows(&value)
        .iter()
        .find(|r| r["model_hash"] == "a")
        .unwrap();
    let b = rows(&value)
        .iter()
        .find(|r| r["model_hash"] == "b")
        .unwrap();
    assert_eq!(
        a["metrics"],
        json!({"llm_calls":1,"successful_calls":1,"failed_calls":0,"token_usage":240,"prompt_tokens":200,"input_tokens":120,"cache_read_tokens":60,"cache_write_tokens":20,"output_tokens":40})
    );
    assert_eq!(b["metrics"]["input_tokens"], 100);
    assert_eq!(b["metrics"]["token_usage"], 160);
    assert_eq!(b["metrics"]["failed_calls"], 1);
    assert_eq!(value["metrics"]["llm_calls"], 2);
    assert_eq!(value["metrics"]["token_usage"], 400);
    for (key, total) in value["metrics"].as_object().unwrap() {
        let sum: i64 = rows(&value)
            .iter()
            .map(|r| r["metrics"][key].as_i64().unwrap())
            .sum();
        assert_eq!(total.as_i64().unwrap(), sum, "{key}");
    }
}

#[tokio::test]
async fn openai_usage_counts_reported_cache_writes_once() {
    use crate::{model::ProviderType, provider::native_usage};

    let (_dir, store) = store().await;
    for (provider, input, details, output) in [
        (
            ProviderType::OpenAiChat,
            "prompt_tokens",
            "prompt_tokens_details",
            "completion_tokens",
        ),
        (
            ProviderType::OpenAiResponses,
            "input_tokens",
            "input_tokens_details",
            "output_tokens",
        ),
    ] {
        for (case, reported, expected, fresh) in [
            ("positive", Some(json!(7_000)), Some(7_000), 1_000),
            ("zero", Some(json!(0)), Some(0), 8_000),
            ("absent", None, None, 8_000),
            ("null", Some(Value::Null), None, 8_000),
        ] {
            let mut usage = json!({"total_tokens":12_020});
            usage[input] = json!(12_000);
            usage[output] = json!(20);
            usage[details] = json!({"cached_tokens":4_000});
            if let Some(written) = reported {
                usage[details]["cache_write_tokens"] = written;
            }
            let normalized = native_usage(provider, &usage);
            assert_eq!(
                normalized.cache_write_tokens, expected,
                "{provider}: {case}"
            );
            assert_eq!(normalized.input_tokens, Some(12_000));
            assert_eq!(normalized.context_input_tokens, Some(12_000));

            let id = format!("{provider}-{case}");
            call(&store, &id, Some(&id), provider.as_str(), "completed", 1000).await;
            store.record_llm_usage(&id, normalized).await.unwrap();
            let stored: Option<i64> =
                sqlx::query_scalar("SELECT cache_write_tokens FROM llm_calls WHERE call_id = ?")
                    .bind(&id)
                    .fetch_one(&store.pool)
                    .await
                    .unwrap();
            assert_eq!(stored, expected.map(|count| count as i64));

            let filter = json!([id]).to_string();
            let value = overview(&store, None, None, Some(&filter)).await;
            let metrics = &value["metrics"];
            assert_eq!(metrics["input_tokens"], fresh);
            assert_eq!(metrics["cache_read_tokens"], 4_000);
            assert_eq!(metrics["cache_write_tokens"], expected.unwrap_or_default());
            assert_eq!(metrics["prompt_tokens"], 12_000);
            assert_eq!(metrics["token_usage"], 12_020);
        }
    }
}

#[tokio::test]
async fn model_details_share_half_open_time_and_model_filters() {
    let (_dir, store) = store().await;
    for (id, time, model) in [
        ("before", 999, "a"),
        ("start", 1000, "a"),
        ("inside", 1500, "b"),
        ("end", 2000, "a"),
    ] {
        call(&store, id, Some(model), "openai", "completed", time).await;
    }
    let value = overview(&store, Some(1000), Some(2000), Some(r#"["a"]"#)).await;
    assert_eq!(rows(&value).len(), 1);
    assert_eq!(rows(&value)[0]["model_hash"], "a");
    assert_eq!(value["metrics"]["llm_calls"], 1);
    assert_eq!(value["metrics"]["token_usage"], 120);
    assert_eq!(value["token_usage_series"][0]["input_tokens"], 60);
    let empty = overview(&store, Some(1000), Some(2000), Some("[]")).await;
    assert!(rows(&empty).is_empty());
    assert_eq!(empty["metrics"]["token_usage"], 0);
}

#[test]
fn automatic_overview_keeps_partial_edges_at_each_granularity() {
    let aligned = 20_000 * DAY_MS;
    for (bucket, granularity, span) in [
        (MINUTE_MS, TokenUsageGranularity::Minute, HOUR_MS),
        (HOUR_MS, TokenUsageGranularity::Hour, 60 * HOUR_MS),
        (DAY_MS, TokenUsageGranularity::Day, 365 * DAY_MS),
    ] {
        let start = aligned + 30_250;
        assert_eq!(
            token_usage_buckets(Some(start), Some(start + span), None),
            (granularity, bucket, aligned, span / bucket + 1)
        );
        assert_eq!(
            token_usage_buckets(Some(aligned), Some(aligned + span), None),
            (granularity, bucket, aligned, span / bucket)
        );
    }
    for (start, end, first, count) in [
        (1 - HOUR_MS, 1, -HOUR_MS, 61),
        (0, 1, 0, 1),
        (0, HOUR_MS, 0, 60),
        (MINUTE_MS - 1, HOUR_MS, 0, 60),
        (MINUTE_MS - 1, HOUR_MS + 1, 0, 61),
    ] {
        assert_eq!(
            token_usage_buckets(Some(start), Some(end), None),
            (TokenUsageGranularity::Minute, MINUTE_MS, first, count)
        );
    }
}

#[tokio::test]
async fn automatic_overview_counts_both_partial_edges_with_the_same_filters_as_metrics() {
    let (_dir, store) = store().await;
    let aligned = 20_000 * DAY_MS;
    let start = aligned + 30_250;
    let end = start + HOUR_MS;
    for (id, time, model) in [
        ("before-start", start - 1, "a"),
        ("at-start", start, "a"),
        ("last-in-range", end - 1, "a"),
        ("exclusive-end", end, "a"),
        ("other-model", start + 1, "b"),
    ] {
        call(&store, id, Some(model), "openai", "completed", time).await;
    }
    let value = store
        .overview(Some(start), Some(end), Some(r#"["a"]"#), None)
        .await
        .unwrap();
    let series = value.token_usage_series;
    assert_eq!(value.metrics.llm_calls, 2);
    assert_eq!(value.metrics.token_usage, 240);
    assert_eq!(series.len(), 61);
    assert_eq!(series.first().unwrap().bucket_start_ms, aligned);
    assert_eq!(series.first().unwrap().total_tokens(), 120);
    assert_eq!(series.last().unwrap().bucket_start_ms, aligned + HOUR_MS);
    assert_eq!(series.last().unwrap().total_tokens(), 120);
    assert_eq!(
        series
            .iter()
            .map(|bucket| bucket.total_tokens())
            .sum::<i64>(),
        value.metrics.token_usage,
    );
}

#[tokio::test]
async fn chart_includes_both_partial_buckets_and_all_days_of_custom_ranges() {
    let (_dir, store) = store().await;
    let start = DAY_MS + 30_000;
    call(&store, "first", Some("a"), "openai", "completed", start).await;
    call(&store, "other", Some("b"), "openai", "completed", start).await;
    for (duration, step) in [
        (HOUR_MS, MINUTE_MS),
        (60 * HOUR_MS, HOUR_MS),
        (90 * DAY_MS, DAY_MS),
    ] {
        let end = start + duration;
        let result = store
            .overview(Some(start), Some(end), Some(r#"["a"]"#), None)
            .await
            .unwrap();
        let series = &result.token_usage_series;
        assert_eq!(result.metrics.input_tokens, 60);
        assert_eq!(series.first().unwrap().input_tokens, 60);
        assert_eq!(series.last().unwrap().bucket_start_ms, end / step * step);
        assert_eq!(series.len() as i64, duration / step + 1);
    }
}

#[tokio::test]
async fn oversized_chart_coarsens_without_dropping_either_endpoint() {
    let (_dir, store) = store().await;
    let start = DAY_MS + 30_000;
    let end = start + 180 * DAY_MS;
    for (id, time) in [("start", start), ("last", end - 1), ("excluded", end)] {
        call(&store, id, Some("a"), "openai", "completed", time).await;
    }
    let result = store
        .overview(Some(start), Some(end), None, Some(HOUR_MS))
        .await
        .unwrap();
    let series = &result.token_usage_series;
    assert!(series.len() <= 1440);
    assert_eq!(series.first().unwrap().total_tokens(), 120);
    assert_eq!(series.last().unwrap().total_tokens(), 120);
    assert_eq!(result.metrics.token_usage, 240);
}

#[tokio::test]
async fn historical_models_keep_distinct_provider_and_model_identities() {
    let (_dir, store) = store().await;
    call(
        &store,
        "original",
        Some("deleted"),
        "openai",
        "completed",
        1000,
    )
    .await;
    call(
        &store,
        "renamed",
        Some("deleted"),
        "openai",
        "completed",
        1100,
    )
    .await;
    sqlx::query("UPDATE llm_calls SET display_name = 'Zeta old' WHERE call_id = 'original'")
        .execute(&store.pool)
        .await
        .unwrap();
    sqlx::query("UPDATE llm_calls SET display_name = 'Alpha latest' WHERE call_id = 'renamed'")
        .execute(&store.pool)
        .await
        .unwrap();
    call(
        &store,
        "moved",
        Some("deleted"),
        "openai",
        "completed",
        1200,
    )
    .await;
    sqlx::query(
        "UPDATE llm_calls SET provider_url = 'https://two.example/v1' WHERE call_id = 'moved'",
    )
    .execute(&store.pool)
    .await
    .unwrap();
    call(
        &store,
        "changed-model",
        Some("deleted"),
        "openai",
        "completed",
        1300,
    )
    .await;
    sqlx::query("UPDATE llm_calls SET model_id = 'other-model' WHERE call_id = 'changed-model'")
        .execute(&store.pool)
        .await
        .unwrap();
    call(
        &store,
        "plugin",
        Some("plugin:test/model"),
        "openai",
        "completed",
        1400,
    )
    .await;
    call(&store, "unknown", None, "openai", "completed", 1500).await;
    let value = overview(&store, None, None, None).await;
    assert_eq!(rows(&value).len(), 5);
    assert_eq!(rows(&value)[0]["metrics"]["llm_calls"], 2);
    assert_eq!(rows(&value)[0]["provider_url"], "https://one.example/v1");
    assert_eq!(rows(&value)[0]["display_name"], "Alpha latest");
    assert!(rows(&value).iter().any(|r| r["model_hash"].is_null()));
    assert!(rows(&value)
        .iter()
        .any(|r| r["model_hash"] == "plugin:test/model"));
    assert_eq!(value["metrics"]["token_usage"], 720);
}

#[tokio::test]
async fn empty_and_unreported_usage_return_zero_without_losing_calls() {
    let (_dir, store) = store().await;
    let empty = overview(&store, None, None, None).await;
    assert!(rows(&empty).is_empty());
    assert_eq!(empty["metrics"]["llm_calls"], 0);
    call(&store, "no-usage", Some("a"), "openai", "cancelled", 1000).await;
    sqlx::query("UPDATE llm_calls SET input_tokens = NULL, output_tokens = NULL, cache_read_tokens = NULL, cache_write_tokens = NULL").execute(&store.pool).await.unwrap();
    let value = overview(&store, None, None, None).await;
    assert_eq!(rows(&value)[0]["metrics"]["token_usage"], 0);
    assert_eq!(rows(&value)[0]["metrics"]["failed_calls"], 1);
}

fn map_fill_reference(
    rows: &[TokenUsageBucket],
    start: i64,
    step: i64,
    count: i64,
) -> Vec<TokenUsageBucket> {
    let mut old: std::collections::BTreeMap<_, _> = rows
        .iter()
        .cloned()
        .map(|bucket| (bucket.bucket_start_ms, bucket))
        .collect();
    (0..count)
        .map(|offset| start.saturating_add(offset.saturating_mul(step)))
        .map(|at| {
            old.remove(&at).unwrap_or(TokenUsageBucket {
                bucket_start_ms: at,
                ..TokenUsageBucket::default()
            })
        })
        .collect()
}

fn fixture_usage_bucket(at: i64, n: i64) -> TokenUsageBucket {
    TokenUsageBucket {
        bucket_start_ms: at,
        input_tokens: n,
        cache_read_tokens: n + 1,
        cache_write_tokens: n + 2,
        output_tokens: n + 3,
    }
}

#[test]
fn sorted_bucket_fill_matches_map_for_empty_sparse_dense_and_saturated_series() {
    let sparse = vec![
        fixture_usage_bucket(-30, 1),
        fixture_usage_bucket(0, 10),
        fixture_usage_bucket(20, 20),
        fixture_usage_bucket(60, 30),
        fixture_usage_bucket(120, 40),
    ];
    let dense = (0..1440)
        .map(|n| fixture_usage_bucket(n * 60, n))
        .collect();
    let saturated = vec![
        fixture_usage_bucket(i64::MAX - 10, 10),
        fixture_usage_bucket(i64::MAX, 20),
    ];
    for (rows, start, step, count) in [
        (vec![], 0, 10, 12),
        (sparse, 0, 10, 12),
        (dense, 0, 60, 1440),
        (saturated, i64::MAX - 10, 10, 4),
    ] {
        let expected = map_fill_reference(&rows, start, step, count);
        assert_eq!(fill_token_usage_series(rows, start, step, count), expected);
    }
    let rows = vec![fixture_usage_bucket(i64::MAX, 42)];
    let actual = fill_token_usage_series(rows, i64::MAX, 10, 3);
    assert_eq!(actual[0], fixture_usage_bucket(i64::MAX, 42));
    assert_eq!(
        actual[1],
        TokenUsageBucket {
            bucket_start_ms: i64::MAX,
            ..Default::default()
        }
    );
    assert_eq!(actual[2], actual[1]);
}

#[test]
fn sorted_bucket_fill_matches_map_for_fixed_seed_series() {
    let mut seed = 0x5eed_6172_9abc_def0_u64;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    for case in 0..256 {
        let count = 1 + (next() % 1440) as i64;
        let step = 1 + (next() % 1000) as i64;
        let start = (next() % 100_000) as i64 - 50_000;
        let mut rows = std::collections::BTreeMap::new();
        for _ in 0..(next() % (count as u64 + 100)) {
            let offset = (next() % (count as u64 + 100)) as i64 - 50;
            let at = start + offset * step;
            rows.insert(at, fixture_usage_bucket(at, (next() % 100_000) as i64));
        }
        let rows: Vec<_> = rows.into_values().collect();
        let expected = map_fill_reference(&rows, start, step, count);
        assert_eq!(
            fill_token_usage_series(rows, start, step, count),
            expected,
            "case {case}"
        );
    }
}
