//! Exercise the real takeover listener and local router on an open Agent Run.
use super::*;
use crate::{
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        protocol::{connect, proto::agent::v1 as pb},
        transport::TransportRegistry,
    },
    model::ModelInvocation,
    network::NetworkClients,
    provider::{FinishReason, ModelEvent, Provider, ProviderStream},
    store::Store,
};
use futures_util::TryStreamExt;
use prost::Message;
use tokio_util::io::StreamReader;

struct Reply;
impl Provider for Reply {
    fn stream(&self, invocation: ModelInvocation, _: CancellationToken) -> ProviderStream {
        assert_eq!(
            invocation.request.model.model_id,
            "plugin:test/provider/duplex"
        );
        Box::pin(futures_util::stream::iter([
            Ok(ModelEvent::Start {
                model_call_id: "duplex".into(),
            }),
            Ok(ModelEvent::TextStart),
            Ok(ModelEvent::TextDelta("HTTP/2 回复".into())),
            Ok(ModelEvent::TextEnd),
            Ok(ModelEvent::Done(FinishReason::Stop)),
        ]))
    }
}

#[tokio::test]
async fn agent_run_delivers_local_reply_through_takeover_while_upload_remains_open() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::connect(&format!(
        "sqlite://{}",
        temp.path().join("direct.db").display()
    ))
    .await
    .unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(Reply),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let router = crate::api::cursor::router(registry.clone(), NetworkClients::new(store))
        .unwrap()
        .layer(axum::middleware::map_request(
            |mut req: axum::extract::Request| async move {
                // A regression must never contact an external server.
                assert_eq!(
                    req.headers()[UPSTREAM_URL_HEADER],
                    "https://api2.cursor.sh/agent.v1.AgentService/Run"
                );
                req.headers_mut().insert(
                    UPSTREAM_URL_HEADER,
                    "http://invalid.example".parse().unwrap(),
                );
                req
            },
        ));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let backend = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let (ca, roots) = test_ca();
    let mut proxy = ProxyRuntime::default();
    let (_, port) = proxy
        .start(address, ca, 0, Arc::new(RwLock::new(TabMode::Direct)))
        .await
        .unwrap();
    let result = tokio::time::timeout(Duration::from_secs(15), exchange(port, roots)).await;
    proxy.stop().await;
    registry.shutdown().await;
    backend.abort();
    result.expect("HTTP/2 transport stalled during bidirectional Agent Run");
}

async fn exchange(port: u16, roots: RootCertStore) {
    let mut client = connect_h2(port, roots).await;
    let (tx, rx) = tokio::sync::mpsc::channel::<std::io::Result<Bytes>>(4);
    let run = pb::AgentRunRequest {
        conversation_id: Some("h2-direct".into()),
        model_details: Some(pb::ModelDetails {
            model_id: "plugin:test/provider/duplex".into(),
            ..Default::default()
        }),
        action: Some(pb::ConversationAction {
            action: Some(pb::conversation_action::Action::UserMessageAction(
                pb::UserMessageAction {
                    user_message: Some(pb::UserMessage {
                        text: "local".into(),
                        message_id: "test".into(),
                        mode: pb::AgentMode::Agent as i32,
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            )),
            ..Default::default()
        }),
        ..Default::default()
    };
    let frame = connect::encode_message(&pb::AgentClientMessage {
        message: Some(pb::agent_client_message::Message::RunRequest(run)),
    })
    .unwrap();
    tx.send(Ok(frame.slice(..3))).await.unwrap();
    tx.send(Ok(frame.slice(3..))).await.unwrap();
    let request = Request::post("https://api2.cursor.sh/agent.v1.AgentService/Run")
        .version(Version::HTTP_2)
        .header("content-type", "application/connect+proto")
        .body(Body::from_stream(ReceiverStream::new(rx)))
        .unwrap();
    let response = client.send_request(request).await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.version(), Version::HTTP_2);
    assert_eq!(
        response.headers()["content-type"],
        "application/connect+proto"
    );
    let mut reader = StreamReader::new(
        response
            .into_body()
            .into_data_stream()
            .map_err(std::io::Error::other),
    );
    let mut text = String::new();
    let mut acks = 0;
    loop {
        let flags = reader.read_u8().await.unwrap();
        let size = reader.read_u32().await.unwrap();
        assert!(size < 1024 * 1024);
        let mut data = vec![0; size as usize];
        reader.read_exact(&mut data).await.unwrap();
        if flags == connect::END_STREAM_FLAG {
            assert_eq!(data, b"{}");
            break;
        }
        match pb::AgentServerMessage::decode(data.as_slice())
            .unwrap()
            .message
        {
            Some(pb::agent_server_message::Message::InteractionUpdate(update)) => {
                if let Some(pb::interaction_update::Message::TextDelta(delta)) = update.message {
                    text.push_str(&delta.text);
                }
            }
            Some(pb::agent_server_message::Message::KvServerMessage(kv)) => {
                let ack = pb::KvClientMessage {
                    id: kv.id,
                    message: Some(pb::kv_client_message::Message::SetBlobResult(
                        pb::SetBlobResult { error: None },
                    )),
                };
                tx.send(Ok(connect::encode_message(&pb::AgentClientMessage {
                    message: Some(pb::agent_client_message::Message::KvClientMessage(ack)),
                })
                .unwrap()))
                    .await
                    .unwrap();
                acks += 1;
            }
            _ => {}
        }
    }
    assert!(acks > 0);
    assert_eq!(text, "HTTP/2 回复");
    drop(tx);
}
