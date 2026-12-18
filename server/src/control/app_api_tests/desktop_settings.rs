//! Verify the same field-level operation on the local UI and authenticated App API.
use super::{fixture, headers, send, Fixture};
use axum::http::{HeaderMap, StatusCode};
use serde_json::{json, Value};

const UI: &str = "/__byok-api__/api/settings/desktop";
const APP: &str = "/byok/app/v1/settings/desktop";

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

#[tokio::test]
async fn desktop_patch_two_clients_can_save_separate_fields_in_either_order() {
    let fixture = fixture().await;
    let auth = headers("authorization", "Bearer fixture-only-key");
    fixture
        .configure(json!({
            "enabled":true,
            "auth_required":true,
            "auth_method":"bearer",
            "api_key":"fixture-only-key"
        }))
        .await;
    let initial = json!({"silent_start":false, "show_dock_icon":true});
    let both = json!({"silent_start":true, "show_dock_icon":false});

    for dock_client_last in [true, false] {
        apply(&fixture, "PUT", UI, HeaderMap::new(), initial.clone()).await;
        assert_eq!(fixture.get(UI, HeaderMap::new()).await.1, initial);
        assert_eq!(fixture.get(APP, auth.clone()).await.1, initial);
        let native_dock = apply(
            &fixture,
            "PATCH",
            UI,
            HeaderMap::new(),
            json!({"show_dock_icon":false}),
        );
        let authorized_startup = apply(
            &fixture,
            "PATCH",
            APP,
            auth.clone(),
            json!({"silent_start":true}),
        );
        if dock_client_last {
            assert_eq!(
                authorized_startup.await,
                json!({"silent_start":true, "show_dock_icon":true})
            );
            assert_eq!(native_dock.await, both);
        } else {
            assert_eq!(
                native_dock.await,
                json!({"silent_start":false, "show_dock_icon":false})
            );
            assert_eq!(authorized_startup.await, both);
        }
        assert_eq!(fixture.get(UI, HeaderMap::new()).await.1, both);
        assert_eq!(fixture.get(APP, auth.clone()).await.1, both);
    }
}

#[tokio::test]
async fn desktop_patch_retains_legacy_put_and_does_not_default_invalid_or_missing_fields() {
    let fixture = fixture().await;
    let saved = apply(
        &fixture,
        "PATCH",
        UI,
        HeaderMap::new(),
        json!({
            "silent_start":true, "show_dock_icon":false
        }),
    )
    .await;

    for invalid in [
        json!({"show_dock_icon":null, "silent_start":false}),
        json!({"silent_start":null}),
        json!({"silent_start":"true"}),
        json!({"silent_start":1}),
        json!({"show_dock_icon":true, "another_flag":false}),
        json!([false, true]),
        json!(null),
    ] {
        let (status, body) = send(
            &fixture.router,
            "PATCH",
            UI,
            HeaderMap::new(),
            invalid.clone(),
        )
        .await;
        assert!(status.is_client_error(), "{invalid} {status}: {body}");
        assert_eq!(fixture.get(UI, HeaderMap::new()).await.1, saved);
    }
    assert_eq!(
        apply(&fixture, "PATCH", UI, HeaderMap::new(), json!({})).await,
        saved
    );
    // A legacy full replacement still defaults omitted flags as before.
    let old = apply(
        &fixture,
        "PUT",
        UI,
        HeaderMap::new(),
        json!({"silent_start":false}),
    )
    .await;
    assert_eq!(old, json!({"silent_start":false, "show_dock_icon":true}));
}

#[tokio::test]
async fn desktop_patch_respects_the_existing_app_api_enable_and_authorization() {
    let fixture = fixture().await;
    let (status, _) = send(
        &fixture.router,
        "PATCH",
        APP,
        HeaderMap::new(),
        json!({"silent_start":true}),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    fixture.configure(json!({
        "enabled":true, "auth_required":true, "auth_method":"bearer", "api_key":"fixture-only-key"
    })).await;
    let (status, _) = send(
        &fixture.router,
        "PATCH",
        APP,
        HeaderMap::new(),
        json!({"show_dock_icon":false}),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        fixture.get(UI, HeaderMap::new()).await.1,
        json!({"silent_start":false, "show_dock_icon":true})
    );
    let saved = apply(
        &fixture,
        "PATCH",
        APP,
        headers("authorization", "Bearer fixture-only-key"),
        json!({"show_dock_icon":false}),
    )
    .await;
    assert_eq!(saved, json!({"silent_start":false, "show_dock_icon":false}));
}
