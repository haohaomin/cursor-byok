//! Only the local desktop can preview and confirm a reset of BYOK history.
use super::*;
use crate::cursor::{
    prompting::{PromptAssets, PromptCompiler},
    transport::TransportRegistry,
};

const PATH: &str = "/__byok-api__/api/settings/storage/conversations";

async fn setup() -> (Fixture, TransportRegistry) {
    let mut f = fixture().await;
    let registry = TransportRegistry::new(
        f.store.clone(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    f.router = f
        .router
        .layer(axum::Extension(registry.conversations().clone()));
    f.store.ensure_conversation(&"first".into()).await.unwrap();
    (f, registry)
}

async fn preview(f: &Fixture) -> Value {
    let (status, body) = f.get(PATH, HeaderMap::new()).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

async fn clear(f: &Fixture, confirmation: Value) -> StatusCode {
    send(&f.router, "DELETE", PATH, HeaderMap::new(), confirmation)
        .await
        .0
}

#[tokio::test]
async fn conversation_storage_requires_fresh_local_confirmation() {
    let (f, _registry) = setup().await;
    f.configure(json!({"enabled":true,"auth_required":false,"auth_method":"bearer","api_key":""}))
        .await;
    let first = preview(&f).await;
    assert_eq!(first["conversation_count"], 1);
    assert_eq!(first["checkpoint_count"], 1);
    for method in ["GET", "DELETE"] {
        assert_eq!(
            send(
                &f.router,
                method,
                &format!("{APP}/settings/storage/conversations"),
                HeaderMap::new(),
                first.clone()
            )
            .await
            .0,
            StatusCode::NOT_FOUND
        );
    }
    assert!(clear(&f, json!({})).await.is_client_error());
    f.store.ensure_conversation(&"second".into()).await.unwrap();
    assert_eq!(clear(&f, first).await, StatusCode::CONFLICT);
    let second = preview(&f).await;
    assert_eq!(second["conversation_count"], 2);
    assert_eq!(clear(&f, second.clone()).await, StatusCode::NO_CONTENT);
    f.store.ensure_conversation(&"third".into()).await.unwrap();
    assert_eq!(clear(&f, second).await, StatusCode::CONFLICT);
    assert!(f
        .store
        .conversation(&"third".into())
        .await
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn conversation_storage_protects_connected_and_persisted_runs() {
    let (f, registry) = setup().await;
    let before = preview(&f).await;
    let handle = registry.get_or_create("preflight").await.unwrap();
    assert_eq!(clear(&f, before).await, StatusCode::CONFLICT);
    drop(handle);
    registry.shutdown().await;
    let before = preview(&f).await;
    sqlx::query("UPDATE conversations SET active_run_id='other'")
        .execute(f.store.pool())
        .await
        .unwrap();
    assert_eq!(clear(&f, before).await, StatusCode::CONFLICT);
    assert!(f
        .store
        .conversation(&"first".into())
        .await
        .unwrap()
        .is_some());
}
