//! Verifies registry ownership follows the transport actor rather than output subscriptions.

#[path = "support/fake_provider.rs"]
mod fake_provider;
#[path = "support/fixtures.rs"]
mod fixtures;

use std::{sync::Arc, time::Duration};

use cursor_server::cursor::{
    conversation::TransportCommand,
    prompting::{PromptAssets, PromptCompiler},
    transport::TransportRegistry,
};

async fn registry() -> (tempfile::TempDir, TransportRegistry) {
    let (directory, store) = fixtures::temp_store().await;
    let assets = PromptAssets::load(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("prompt/cursor")
            .as_path(),
    )
    .unwrap();
    (
        directory,
        TransportRegistry::new(
            store,
            Arc::new(fake_provider::FakeProvider::default()),
            PromptCompiler::new(assets),
        ),
    )
}

#[tokio::test]
async fn actor_exit_removes_the_matching_transport_and_allows_a_new_generation() {
    let (_directory, registry) = registry().await;
    let first = registry.get_or_create("lifecycle-request").await.unwrap();
    assert!(registry.local("lifecycle-request").await.is_some());

    first.command(TransportCommand::Disconnect).await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if registry.local("lifecycle-request").await.is_none() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();

    let second = registry.get_or_create("lifecycle-request").await.unwrap();
    assert_eq!(second.request_id(), "lifecycle-request");
    assert!(registry.local("lifecycle-request").await.is_some());
    second.command(TransportCommand::Disconnect).await.unwrap();
}

#[tokio::test]
async fn dropping_an_output_subscription_does_not_remove_the_transport() {
    let (_directory, registry) = registry().await;
    let handle = registry
        .get_or_create("subscription-request")
        .await
        .unwrap();
    let subscription = handle.subscribe();
    drop(subscription);

    tokio::time::sleep(Duration::from_millis(25)).await;
    assert!(registry.local("subscription-request").await.is_some());

    handle.command(TransportCommand::Disconnect).await.unwrap();
}

#[tokio::test]
async fn a_late_official_stream_drop_cannot_clear_a_reused_request_id() {
    use cursor_server::cursor::transport::TransportRoute;
    let (_dir, registry) = registry().await;
    registry.mark_upstream("reuse").unwrap();
    let TransportRoute::Upstream(first) = registry.wait_route("reuse").await.unwrap() else {
        panic!()
    };
    registry.reject_upstream("reuse", first);
    assert!(!registry.upstream("reuse"));
    registry.mark_upstream("reuse").unwrap();
    let current = registry.wait_route("reuse").await.unwrap();
    assert_ne!(current, TransportRoute::Upstream(first));
    registry.reject_upstream("reuse", first);
    assert!(registry.upstream("reuse"));
    registry.shutdown().await;
}

#[tokio::test]
async fn a_live_request_cannot_be_bound_to_both_destinations() {
    let (_dir, registry) = registry().await;
    let _handle = registry.get_or_create("local").await.unwrap();
    assert!(registry.mark_upstream("local").is_err());
    assert!(!registry.upstream("local"));
    registry.mark_upstream("official").unwrap();
    assert!(registry.get_or_create("official").await.is_err());
    assert!(registry.local("official").await.is_none());
    registry.shutdown().await;
}

#[tokio::test]
async fn cancelling_one_retransmission_does_not_discard_another_upload() {
    let (_dir, registry) = registry().await;
    let first = registry.mark_upstream("pending").unwrap();
    let retry = registry.mark_upstream("pending").unwrap();
    assert_eq!(first, retry);
    registry.reject_upstream("pending", first);
    assert!(registry.upstream("pending"));
    registry.reject_upstream("pending", retry);
    assert!(!registry.upstream("pending"));
    registry.shutdown().await;
}
