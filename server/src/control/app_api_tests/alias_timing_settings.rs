//! Real API and SQLite coverage for independently edited model-group timings.
use super::{fixture, headers, send, Fixture};
use crate::{alias::AliasSettingsPatch, store::Store};
use axum::http::{HeaderMap, StatusCode};
use serde_json::{json, Value};

const UI: &str = "/__byok-api__/api/aliases/settings";
const APP: &str = "/byok/app/v1/aliases/settings";

fn baseline() -> Value {
    json!({
        "rate_limit_seconds":65, "transient_seconds":45, "authorization_seconds":900,
        "connect_timeout_seconds":12, "first_token_timeout_seconds":71
    })
}

async fn apply(
    fixture: &Fixture,
    method: &str,
    path: &str,
    request_headers: HeaderMap,
    body: Value,
) -> Value {
    let (status, view) = send(&fixture.router, method, path, request_headers, body).await;
    assert_eq!(status, StatusCode::OK, "{method} {path}: {view}");
    view
}

async fn saved_row(store: &Store) -> Option<(String, i64)> {
    sqlx::query_as(
        "SELECT value_json, updated_at_ms FROM service_settings WHERE setting_key = 'model_aliases'",
    )
    .fetch_optional(store.pool())
    .await
    .unwrap()
}

#[tokio::test]
async fn alias_timing_patch_merges_separate_editor_changes_in_both_orders_and_reopens() {
    let fixture = fixture().await;
    let rate = json!({"rate_limit_seconds":120});
    let connect = json!({"connect_timeout_seconds":18});
    let mut combined = baseline();
    combined["rate_limit_seconds"] = json!(120);
    combined["connect_timeout_seconds"] = json!(18);

    let (status, _) = send(
        &fixture.router,
        "PATCH",
        APP,
        HeaderMap::new(),
        rate.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    fixture.configure(json!({
        "enabled":true,"auth_required":true,"auth_method":"bearer","api_key":"timing-fixture-local-only"
    })).await;
    let (status, _) = send(
        &fixture.router,
        "PATCH",
        APP,
        HeaderMap::new(),
        connect.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let auth = headers("authorization", "Bearer timing-fixture-local-only");

    for rate_first in [true, false] {
        assert_eq!(
            apply(&fixture, "PUT", UI, HeaderMap::new(), baseline()).await,
            baseline()
        );
        assert_eq!(fixture.get(UI, HeaderMap::new()).await.1, baseline());
        assert_eq!(fixture.get(APP, auth.clone()).await.1, baseline());
        let a = apply(&fixture, "PATCH", UI, HeaderMap::new(), rate.clone());
        let b = apply(&fixture, "PATCH", APP, auth.clone(), connect.clone());
        let mut first_only = baseline();
        if rate_first {
            first_only["rate_limit_seconds"] = json!(120);
            assert_eq!(a.await, first_only);
            assert_eq!(b.await, combined);
        } else {
            first_only["connect_timeout_seconds"] = json!(18);
            assert_eq!(b.await, first_only);
            assert_eq!(a.await, combined);
        }
        assert_eq!(fixture.get(UI, HeaderMap::new()).await.1, combined);
        assert_eq!(fixture.get(APP, auth.clone()).await.1, combined);
    }
    let reopened = Store::connect(&format!(
        "sqlite://{}",
        fixture._directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    assert_eq!(
        serde_json::to_value(reopened.alias_settings().await.unwrap()).unwrap(),
        combined
    );
}

#[tokio::test]
async fn alias_timing_patch_rejects_invalid_rows_without_writing_and_keeps_legacy_put_defaults() {
    let fixture = fixture().await;
    let defaults = json!({
        "rate_limit_seconds":60,"transient_seconds":30,"authorization_seconds":600,
        "connect_timeout_seconds":10,"first_token_timeout_seconds":60
    });
    assert_eq!(
        apply(&fixture, "PATCH", UI, HeaderMap::new(), json!({})).await,
        defaults
    );
    assert!(saved_row(&fixture.store).await.is_none());

    // A settings row from an older client may only have its custom fields.
    sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES ('model_aliases', ?, 1)")
        .bind(r#"{"rate_limit_seconds":91}"#)
        .execute(fixture.store.pool())
        .await
        .unwrap();
    let mut old_view = defaults.clone();
    old_view["rate_limit_seconds"] = json!(91);
    assert_eq!(fixture.get(UI, HeaderMap::new()).await.1, old_view);

    let mut expected = baseline();
    apply(&fixture, "PUT", UI, HeaderMap::new(), expected.clone()).await;
    for rate in [120, 160] {
        expected["rate_limit_seconds"] = json!(rate);
        assert_eq!(
            apply(
                &fixture,
                "PATCH",
                UI,
                HeaderMap::new(),
                json!({"rate_limit_seconds":rate}),
            )
            .await,
            expected
        );
    }
    let before = saved_row(&fixture.store).await;
    for invalid in [
        json!({"rate_limit_seconds":122,"authorization_seconds":599}),
        json!({"connect_timeout_seconds":18,"rate_limit_seconds":null}),
        json!({"connect_timeout_seconds":"18"}),
        json!({"connect_timeout_seconds":1.5}),
        json!({"first_token_timeout_seconds":86401}),
        json!({"transient_seconds":-1}),
        json!({"rate_limit_seconds":0}),
        json!({"targets":[]}),
        json!([]),
        json!([5]),
        json!(null),
    ] {
        let (status, body) = send(&fixture.router, "PATCH", UI, HeaderMap::new(), invalid).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
        assert_eq!(body["code"], "invalid_argument");
        assert_eq!(saved_row(&fixture.store).await, before);
        assert_eq!(fixture.get(UI, HeaderMap::new()).await.1, expected);
    }
    for unchanged in [json!({}), json!({"rate_limit_seconds":160})] {
        assert_eq!(
            apply(&fixture, "PATCH", UI, HeaderMap::new(), unchanged).await,
            expected
        );
        assert_eq!(saved_row(&fixture.store).await, before);
    }

    // PUT is an existing replacement API, not an alias of PATCH.
    let mut put = defaults;
    put["connect_timeout_seconds"] = json!(24);
    assert_eq!(
        apply(
            &fixture,
            "PUT",
            UI,
            HeaderMap::new(),
            json!({"connect_timeout_seconds":24}),
        )
        .await,
        put
    );
    assert_eq!(fixture.get(UI, HeaderMap::new()).await.1, put);
}

#[tokio::test]
async fn alias_timing_patch_serializes_independent_sqlite_stores_against_the_same_row() {
    let fixture = fixture().await;
    let another = Store::connect(&format!(
        "sqlite://{}",
        fixture._directory.path().join("test.db").display()
    ))
    .await
    .unwrap();
    apply(&fixture, "PUT", UI, HeaderMap::new(), baseline()).await;
    let parse = |value: Value| serde_json::from_value::<AliasSettingsPatch>(value).unwrap();
    let (a, b) = tokio::join!(
        fixture
            .store
            .patch_alias_settings(parse(json!({"rate_limit_seconds":120}))),
        another.patch_alias_settings(parse(json!({"connect_timeout_seconds":18}))),
    );
    assert_eq!(a.unwrap().rate_limit_seconds, 120);
    assert_eq!(b.unwrap().connect_timeout_seconds, 18);
    let got = another.alias_settings().await.unwrap();
    assert_eq!(got.rate_limit_seconds, 120);
    assert_eq!(got.connect_timeout_seconds, 18);
    assert_eq!(got.authorization_seconds, 900);
}
