//! Cancelling one connectivity check must not affect the others.
use super::{
    fixture, fixture_with_provider, json, send, Arc, HeaderMap, ModelInvocation, Provider,
    ProviderStream, StatusCode,
};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

struct WaitingProvider(mpsc::UnboundedSender<CancellationToken>);

impl Provider for WaitingProvider {
    fn stream(&self, _: ModelInvocation, stop: CancellationToken) -> ProviderStream {
        self.0.send(stop.clone()).unwrap();
        Box::pin(futures_util::stream::once(async move {
            stop.cancelled().await;
            Err(crate::Error::Cancelled)
        }))
    }
}

#[tokio::test]
async fn model_tests_respect_individual_cancellation_and_shutdown() {
    let (tx, mut active) = mpsc::unbounded_channel();
    let fixture = fixture_with_provider(None, Arc::new(WaitingProvider(tx))).await;
    let model = fixture
        .store
        .create_model(
            &serde_json::from_value(json!({
                "display_name":"Test","type":"openai","base_url":"https://example.invalid",
                "api_key":"fake","tooltip_data":"fixture","model_id":"test"
            }))
            .unwrap(),
        )
        .await
        .unwrap();
    let path = format!("/__byok-api__/api/models/{}/test", model.model_hash);
    let request = async |method, id| {
        send(
            &fixture.router,
            method,
            &format!("{path}/{id}"),
            HeaderMap::new(),
            json!({}),
        )
        .await
        .0
    };
    assert_eq!(request("DELETE", "early").await, StatusCode::NO_CONTENT);
    assert_eq!(request("POST", "early").await, StatusCode::CONFLICT);
    assert!(
        active.is_empty(),
        "a pre-cancelled test reached the provider"
    );

    let checks = async {
        let one = active.recv().await.unwrap();
        let two = active.recv().await.unwrap();
        assert_eq!(request("DELETE", "one").await, StatusCode::NO_CONTENT);
        assert_ne!(one.is_cancelled(), two.is_cancelled());
        fixture.service.stop_model_checks();
        assert!(one.is_cancelled() && two.is_cancelled());
        assert_eq!(request("POST", "late").await, StatusCode::CONFLICT);
        assert!(active.is_empty());
    };
    let (one, two, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(request("POST", "one"), request("POST", "two"), checks)
    })
    .await
    .unwrap();
    assert_eq!(one, StatusCode::CONFLICT);
    assert_eq!(two, StatusCode::CONFLICT);
}

#[tokio::test]
async fn shutdown_interrupts_a_stalled_model_catalog() {
    let fixture = fixture().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let catalog = send(
        &fixture.router,
        "POST",
        "/__byok-api__/api/models/discover",
        HeaderMap::new(),
        json!({"type":"openai","base_url":format!("http://{}", listener.local_addr().unwrap()),"api_key":"fixture"}),
    );
    let stop = async {
        let (peer, _) = listener.accept().await.unwrap();
        fixture.service.stop_model_checks();
        peer
    };
    let ((status, _), _peer) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(catalog, stop)
    })
    .await
    .unwrap();
    assert_eq!(status, StatusCode::CONFLICT);
}
