//! Verify the combined pricing route against the real SQLite store.
use axum::{http::StatusCode, Router};
use cursor_server::store::Store;
use serde_json::{json, Value};

use super::{send, setup};

const SNAPSHOT: &str = "/__byok-api__/api/settings/token-pricing";
const GLOBAL: &str = "/__byok-api__/api/settings/pricing";
const MODELS: &str = "/__byok-api__/api/settings/model-pricing";

fn rates(input: f64) -> Value {
    json!({
        "input_per_million": input,
        "output_per_million": 25.0,
        "cache_read_per_million": 0.5,
        "cache_write_per_million": 6.25
    })
}

fn model_rates(hash: &str, input: f64) -> Value {
    let mut prices = rates(input);
    prices["model_hash"] = json!(hash);
    prices
}

fn snapshot(input: f64, models: Vec<Value>) -> Value {
    json!({"global": rates(input), "models": models})
}

async fn read(router: Router, path: &str) -> Value {
    let (status, body) = send(router, "GET", path, None, json!({})).await;
    assert_eq!(status, StatusCode::OK, "{path}: {body}");
    serde_json::from_str(&body).unwrap()
}

async fn seed_existing_routes(router: Router, initial: &Value) {
    for (path, payload) in [(GLOBAL, &initial["global"]), (MODELS, &initial["models"])] {
        let (status, body) = send(router.clone(), "PUT", path, None, (*payload).clone()).await;
        assert_eq!(status, StatusCode::OK, "{path}: {body}");
    }
}

#[tokio::test]
async fn token_pricing_snapshot_round_trips_both_rows_and_retains_equal_rates() {
    let (router, _, _, _directory) = setup().await;
    assert_eq!(read(router.clone(), SNAPSHOT).await, snapshot(5.0, vec![]));

    let update = snapshot(
        7.0,
        vec![model_rates(" z-model ", 7.0), model_rates("a-model", 0.0)],
    );
    let expected = snapshot(
        7.0,
        vec![model_rates("a-model", 0.0), model_rates("z-model", 7.0)],
    );
    let (status, body) = send(router.clone(), "PUT", SNAPSHOT, None, update).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap(), expected);
    assert_eq!(read(router.clone(), SNAPSHOT).await, expected);
    assert_eq!(read(router.clone(), GLOBAL).await, expected["global"]);
    assert_eq!(read(router.clone(), MODELS).await, expected["models"]);

    let clear = snapshot(7.0, vec![]);
    let (status, body) = send(router.clone(), "PUT", SNAPSHOT, None, clear.clone()).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap(), clear);
    assert_eq!(read(router, SNAPSHOT).await, clear);
}

#[tokio::test]
async fn token_pricing_snapshot_rejects_an_invalid_side_without_writing_either() {
    let (router, _, _, _directory) = setup().await;
    let initial = snapshot(3.0, vec![model_rates("configured", 2.0)]);
    seed_existing_routes(router.clone(), &initial).await;
    for (invalid, reason) in [
        (
            snapshot(-1.0, vec![model_rates("valid", 8.0)]),
            "global pricing input_per_million",
        ),
        (
            snapshot(
                7.0,
                vec![
                    model_rates("duplicate", 4.0),
                    model_rates(" duplicate ", 6.0),
                ],
            ),
            "duplicate model pricing",
        ),
        (
            snapshot(7.0, vec![model_rates("invalid", -1.0)]),
            "model pricing input_per_million",
        ),
        (
            snapshot(7.0, vec![model_rates(" ", 4.0)]),
            "model pricing requires a model hash",
        ),
    ] {
        let (status, body) = send(router.clone(), "PUT", SNAPSHOT, None, invalid).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert!(body.contains(reason), "{body}");
        assert_eq!(read(router.clone(), SNAPSHOT).await, initial);
    }
}

#[tokio::test]
async fn token_pricing_snapshot_rolls_back_after_the_second_row_fails() {
    let (router, _, store, directory) = setup().await;
    let initial = snapshot(3.0, vec![model_rates("priced-peer", 2.0)]);
    seed_existing_routes(router.clone(), &initial).await;
    sqlx::query(
        "CREATE TRIGGER reject_second_price_write BEFORE UPDATE ON service_settings
         WHEN NEW.setting_key = 'model_token_pricing'
           AND (SELECT json_extract(value_json, '$.input_per_million')
                FROM service_settings WHERE setting_key = 'token_pricing') = 7.0
         BEGIN SELECT RAISE(ABORT, 'synthetic second pricing write failure'); END",
    )
    .execute(store.pool())
    .await
    .unwrap();
    let update = snapshot(7.0, vec![model_rates("priced-peer", 4.0)]);
    // The two original PUTs still work independently; a failed second call
    // cannot undo the earlier response. The combined route must do better.
    let (status, body) = send(
        router.clone(),
        "PUT",
        GLOBAL,
        None,
        update["global"].clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, body) = send(
        router.clone(),
        "PUT",
        MODELS,
        None,
        update["models"].clone(),
    )
    .await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{body}");
    assert!(body.contains("synthetic second pricing write failure"));
    assert_eq!(read(router.clone(), GLOBAL).await, update["global"]);
    assert_eq!(read(router.clone(), MODELS).await, initial["models"]);
    seed_existing_routes(router.clone(), &initial).await;

    let (status, body) = send(router.clone(), "PUT", SNAPSHOT, None, update).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR, "{body}");
    assert!(body.contains("synthetic second pricing write failure"));
    assert_eq!(read(router.clone(), SNAPSHOT).await, initial);
    assert_eq!(read(router.clone(), GLOBAL).await, initial["global"]);
    assert_eq!(read(router, MODELS).await, initial["models"]);

    store.pool().close().await;
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        json!({
            "global": reopened.pricing_settings().await.unwrap(),
            "models": reopened.model_pricing_settings().await.unwrap(),
        }),
        initial
    );
}
