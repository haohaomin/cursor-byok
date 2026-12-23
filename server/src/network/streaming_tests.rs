//! Verifies the Cursor relay's TLS negotiation and concurrent request/response flow.
use std::convert::Infallible;

use axum::{
    body::Body,
    extract::Extension,
    http::{Request, Response, Version},
};
use futures_util::StreamExt;
use hudsucker::{
    hyper::service::service_fn,
    hyper_util::{
        rt::{TokioExecutor, TokioIo},
        server::conn::auto::Builder,
    },
    rustls::{crypto::aws_lc_rs, pki_types::PrivateKeyDer, ServerConfig},
};
use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, KeyPair, KeyUsagePurpose};
use tokio_stream::wrappers::ReceiverStream;

use super::*;

enum ResponseLifetime {
    Complete,
    DropBeforeRead,
    DropAfterRead,
}

enum ClientKind {
    Cursor,
    OfficialRun,
    PrewarmedRun,
    Shared,
    CustomTab,
}

async fn relay_router(
    store: Store,
    proxy: crate::api::cursor::proxy::CursorProxy,
    base: Option<String>,
    root: &std::path::Path,
) -> axum::Router {
    use crate::{
        cursor::{
            prompting::{PromptAssets, PromptCompiler},
            services::knowledge::KnowledgeService,
            transport::TransportRegistry,
        },
        model::ModelInvocation,
        provider::{Provider, ProviderStream},
        store::{TabMode, TabSettings},
    };

    struct NoProvider;
    impl Provider for NoProvider {
        fn stream(
            &self,
            _: ModelInvocation,
            _: tokio_util::sync::CancellationToken,
        ) -> ProviderStream {
            panic!("relayed calls must not invoke an Agent model")
        }
    }
    if let Some(base) = base {
        store
            .set_tab_settings(TabSettings {
                mode: TabMode::Custom,
                address: base,
            })
            .await
            .unwrap();
    }
    let assets =
        PromptAssets::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompt/cursor"))
            .unwrap();
    let registry = TransportRegistry::new(store, Arc::new(NoProvider), PromptCompiler::new(assets));
    crate::api::cursor::router_with_proxy(
        registry,
        proxy,
        KnowledgeService::with_root(root.join("rules")).unwrap(),
    )
}

async fn relay_exchange(protocol: &[u8], lifetime: ResponseLifetime, kind: ClientKind) -> Version {
    let tab = matches!(kind, ClientKind::CustomTab);
    let prewarm = matches!(kind, ClientKind::PrewarmedRun);
    let run = prewarm || matches!(kind, ClientKind::OfficialRun);
    let host = if tab {
        "tab.example.test"
    } else {
        "api2.cursor.sh"
    };
    let ca_key = KeyPair::generate().unwrap();
    let mut ca_params = CertificateParams::new(Vec::<String>::new()).unwrap();
    ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    ca_params
        .distinguished_name
        .push(DnType::CommonName, "Cursor relay test CA");
    ca_params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    let ca = ca_params.self_signed(&ca_key).unwrap();
    let issuer = rcgen::Issuer::from_ca_cert_pem(&ca.pem(), ca_key).unwrap();
    let leaf_key = KeyPair::generate().unwrap();
    let mut leaf_params = CertificateParams::new(vec![host.into()]).unwrap();
    leaf_params
        .distinguished_name
        .push(DnType::CommonName, host);
    leaf_params.use_authority_key_identifier_extension = true;
    let leaf = leaf_params.signed_by(&leaf_key, &issuer).unwrap();
    let mut tls = ServerConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![leaf.der().clone()],
            PrivateKeyDer::try_from(leaf_key.serialize_der()).unwrap(),
        )
        .unwrap();
    // Supporting both protocols lets the server expose the actual negotiated version.
    tls.alpn_protocols = if protocol == b"h2" {
        vec![b"h2".to_vec(), b"http/1.1".to_vec()]
    } else {
        vec![b"http/1.1".to_vec()]
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (versions, mut observed) = tokio::sync::mpsc::unbounded_channel();
    let server = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let tls = tokio_rustls::TlsAcceptor::from(Arc::new(tls))
            .accept(tcp)
            .await
            .unwrap();
        let service = service_fn(move |request: Request<hudsucker::hyper::body::Incoming>| {
            versions
                .send((
                    request.version(),
                    request.uri().clone(),
                    request.headers().clone(),
                ))
                .unwrap();
            async move {
                Ok::<_, Infallible>(Response::new(Body::from_stream(
                    Body::new(request.into_body()).into_data_stream(),
                )))
            }
        });
        let _ = Builder::new(TokioExecutor::new())
            .serve_connection(TokioIo::new(tls), service)
            .await;
    });
    let directory = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        directory.path().join("network.db").display()
    ))
    .await
    .unwrap();
    let clients = NetworkClients::new(store.clone());
    clients.refresh_proxy_config().await;
    // Use the production builder. Only trust and DNS are isolated to this test endpoint.
    let builder = match kind {
        ClientKind::Cursor
        | ClientKind::CustomTab
        | ClientKind::OfficialRun
        | ClientKind::PrewarmedRun => clients.cache.write().await.builder(&store).await.unwrap(),
        ClientKind::Shared => client_builder(&store).await.unwrap(),
    };
    let client = builder
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .add_root_certificate(reqwest::Certificate::from_pem(ca.pem().as_bytes()).unwrap())
        .resolve(host, address)
        .build()
        .unwrap();
    clients.cache.write().await.cursor = Some(client);
    let proxy = crate::api::cursor::proxy::CursorProxy::cursor(clients);
    let (upload, chunks) =
        tokio::sync::mpsc::channel::<std::result::Result<bytes::Bytes, std::io::Error>>(2);
    let mut second = bytes::Bytes::from_static(b"second");
    let first = if run {
        use crate::cursor::protocol::{connect, proto::agent::v1 as pb};
        let msg = pb::AgentClientMessage {
            message: Some(pb::agent_client_message::Message::RunRequest(
                pb::AgentRunRequest {
                    conversation_id: Some("real-turn".into()),
                    requested_model: Some(pb::RequestedModel {
                        model_id: "official-model".into(),
                        parameters: vec![pb::requested_model::ModelParameterValue {
                            id: "fast".into(),
                            value: "false".into(),
                        }],
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            )),
        };
        let mut raw = connect::encode_message(&msg).unwrap().to_vec();
        // Unknown field in the initial message plus read-ahead in the same HTTP chunk.
        raw.extend_from_slice(&[0x98, 0x06, 0x01]);
        let size = (raw.len() - 5) as u32;
        raw[1..5].copy_from_slice(&size.to_be_bytes());
        if prewarm {
            store.set_detailed_logging(true).await.unwrap();
            let warm = pb::AgentClientMessage {
                message: Some(pb::agent_client_message::Message::PrewarmRequest(
                    pb::PrewarmRequest {
                        requested_model: Some(pb::RequestedModel {
                            model_id: "warm-model".into(),
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                )),
            };
            let mut first = connect::encode_message(&warm).unwrap().to_vec();
            first.extend_from_slice(&raw[..3]);
            second = bytes::Bytes::from(raw.split_off(3));
            bytes::Bytes::from(first)
        } else {
            raw.extend_from_slice(b"read-ahead");
            bytes::Bytes::from(raw)
        }
    } else {
        bytes::Bytes::from_static(b"first")
    };
    upload.send(Ok(first.clone())).await.unwrap();
    let request = Request::builder()
        .method("POST")
        .uri(if tab {
            "/aiserver.v1.AiService/StreamCpp?cursor=a%2Fb"
        } else if run {
            "/agent.v1.AgentService/Run"
        } else {
            "/duplex-probe"
        })
        .header("content-type", "application/connect+proto")
        .header("authorization", "Bearer synthetic-tab-token")
        .header(
            crate::api::cursor::proxy::UPSTREAM_URL_HEADER,
            if tab {
                "http://127.0.0.1:1/unused".into()
            } else if run {
                format!(
                    "https://api2.cursor.sh:{}/agent.v1.AgentService/Run",
                    address.port()
                )
            } else {
                format!("https://api2.cursor.sh:{}/duplex-probe", address.port())
            },
        )
        .body(Body::from_stream(ReceiverStream::new(chunks)))
        .unwrap();
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        let response = if tab || run {
            use tower::ServiceExt;
            let base = format!("https://{host}:{}/custom/tab/", address.port());
            relay_router(store.clone(), proxy, tab.then_some(base), directory.path())
                .await
                .oneshot(request)
                .await
                .unwrap()
        } else {
            crate::api::cursor::proxy::forward(Extension(proxy), request)
                .await
                .unwrap()
        };
        assert_eq!(response.status(), 200);
        if matches!(lifetime, ResponseLifetime::DropBeforeRead) {
            drop(response);
            upload.closed().await;
            return;
        }
        let mut response = response.into_body().into_data_stream();
        let mut received = Vec::new();
        while received.len() < first.len() {
            received.extend_from_slice(&response.next().await.unwrap().unwrap());
        }
        assert_eq!(received, first);
        if matches!(lifetime, ResponseLifetime::DropAfterRead) {
            drop(response);
            upload.closed().await;
            return;
        }
        if prewarm {
            assert!(store.official_cursor_traces(1).await.unwrap().is_empty());
        }
        upload.send(Ok(second.clone())).await.unwrap();
        assert_eq!(response.next().await.unwrap().unwrap(), second);
        drop(upload);
        while let Some(chunk) = response.next().await {
            assert!(chunk.unwrap().is_empty());
        }
    })
    .await;
    server.abort();
    assert!(result.is_ok(), "Cursor relay stopped duplex progress");
    let (version, uri, headers) = observed.try_recv().unwrap();
    if run {
        assert_eq!(uri.path(), "/agent.v1.AgentService/Run");
        assert_eq!(headers["authorization"], "Bearer synthetic-tab-token");
        assert!(!headers.contains_key(crate::api::cursor::proxy::UPSTREAM_URL_HEADER));
    }
    if prewarm {
        if matches!(lifetime, ResponseLifetime::DropAfterRead) {
            assert!(store.official_cursor_traces(1).await.unwrap().is_empty());
        } else {
            tokio::time::timeout(Duration::from_secs(3), async {
                loop {
                    if let Some(trace) = store.official_cursor_traces(1).await.unwrap().first() {
                        if trace.finished_at_ms.is_some() {
                            assert_eq!(trace.status, "completed");
                            assert_eq!(trace.http_status, Some(200));
                            assert!(trace.duplex);
                            assert_eq!(trace.conversation_id.as_deref(), Some("real-turn"));
                            assert_eq!(trace.model_id.as_deref(), Some("official-model"));
                            assert_eq!(trace.fast, Some(false));
                            assert_eq!(trace.request_bytes, second.len() as i64 + 3);
                            assert_eq!(trace.response_bytes, second.len() as i64);
                            break;
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("missing official Run following prewarm");
        }
    }
    if tab {
        assert_eq!(
            uri.path_and_query().unwrap().as_str(),
            "/custom/tab/aiserver.v1.AiService/StreamCpp?cursor=a%2Fb"
        );
        assert_eq!(headers["authorization"], "Bearer synthetic-tab-token");
        assert!(!headers.contains_key(crate::api::cursor::proxy::UPSTREAM_URL_HEADER));
        if version == Version::HTTP_2 {
            assert_eq!(uri.host(), Some(host));
        } else {
            assert_eq!(headers["host"], format!("{host}:{}", address.port()));
        }
    }
    version
}

#[tokio::test]
async fn official_agent_run_preserves_initial_bytes_and_live_upload_over_http2() {
    for lifetime in [ResponseLifetime::Complete, ResponseLifetime::DropAfterRead] {
        assert_eq!(
            relay_exchange(b"h2", lifetime, ClientKind::OfficialRun).await,
            Version::HTTP_2
        );
    }
}

#[tokio::test]
async fn official_prewarm_forwards_partial_frames_before_tracing_the_first_turn() {
    for lifetime in [ResponseLifetime::DropAfterRead, ResponseLifetime::Complete] {
        assert_eq!(
            relay_exchange(b"h2", lifetime, ClientKind::PrewarmedRun).await,
            Version::HTTP_2
        );
    }
}

#[tokio::test]
async fn cursor_relay_negotiates_http2_for_bidirectional_streaming() {
    assert_eq!(
        relay_exchange(b"h2", ResponseLifetime::Complete, ClientKind::Cursor).await,
        Version::HTTP_2
    );
}

#[tokio::test]
async fn cursor_relay_still_accepts_http1_only_upstreams() {
    assert_eq!(
        relay_exchange(b"http/1.1", ResponseLifetime::Complete, ClientKind::Cursor).await,
        Version::HTTP_11
    );
}

#[tokio::test]
async fn cursor_relay_cancels_upload_when_response_is_dropped() {
    assert_eq!(
        relay_exchange(b"h2", ResponseLifetime::DropAfterRead, ClientKind::Cursor).await,
        Version::HTTP_2
    );
}

#[tokio::test]
async fn cursor_relay_cancels_upload_when_unpolled_response_is_dropped() {
    assert_eq!(
        relay_exchange(b"h2", ResponseLifetime::DropBeforeRead, ClientKind::Cursor).await,
        Version::HTTP_2
    );
}

#[tokio::test]
async fn non_cursor_shared_clients_keep_http1_even_when_upstream_advertises_http2() {
    assert_eq!(
        relay_exchange(b"h2", ResponseLifetime::Complete, ClientKind::Shared).await,
        Version::HTTP_11
    );
}

#[tokio::test]
async fn custom_tab_https_preserves_streaming_and_the_saved_base_path() {
    for (alpn, version) in [
        (b"h2".as_slice(), Version::HTTP_2),
        (b"http/1.1", Version::HTTP_11),
    ] {
        assert_eq!(
            relay_exchange(alpn, ResponseLifetime::Complete, ClientKind::CustomTab).await,
            version
        );
    }
}

#[tokio::test]
async fn custom_tab_https_releases_an_unfinished_upload_on_disconnect() {
    assert_eq!(
        relay_exchange(
            b"h2",
            ResponseLifetime::DropAfterRead,
            ClientKind::CustomTab
        )
        .await,
        Version::HTTP_2
    );
}
