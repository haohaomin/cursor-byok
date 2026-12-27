use super::*;
mod conversation;
use crate::{
    api::cursor::proxy::CursorProxy,
    cursor::{
        prompting::{PromptAssets, PromptCompiler},
        transport::TransportRegistry,
    },
    model::{ModelInvocation, ToolCall},
    network::NetworkClients,
    provider::{Provider, ProviderStream},
    store::Store,
};
use axum::{
    body::Bytes,
    http::{header, HeaderMap},
    Router,
};
use prost::Message;
use tokio::time::{timeout, Duration};

struct NoProvider;
impl Provider for NoProvider {
    fn stream(&self, _: ModelInvocation, _: tokio_util::sync::CancellationToken) -> ProviderStream {
        panic!("No real model in image protocol tests")
    }
}

fn png() -> Vec<u8> {
    png_with_width(32)
}

fn png_with_width(width: u32) -> Vec<u8> {
    let image = image::DynamicImage::new_rgba8(width, 24);
    let mut out = std::io::Cursor::new(Vec::new());
    image.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

type ObservedRpc = (String, HeaderMap, Vec<u8>);

struct Harness {
    executor: ImageExecutor,
    store: Store,
    handle: crate::cursor::transport::TransportHandle,
    proxy: CursorProxy,
    hits: Arc<tokio::sync::Mutex<Vec<ObservedRpc>>>,
    server: tokio::task::JoinHandle<()>,
}
impl Drop for Harness {
    fn drop(&mut self) {
        self.server.abort();
    }
}

async fn harness() -> Harness {
    harness_with_first_model("official-parent-model").await
}

async fn harness_with_first_model(first_model: &'static str) -> Harness {
    let store = Store::connect("sqlite::memory:").await.unwrap();
    let registry = TransportRegistry::new(
        store.clone(),
        Arc::new(NoProvider),
        PromptCompiler::new(PromptAssets::embedded().unwrap()),
    );
    let handle = registry.get_or_create("image-test").await.unwrap();
    let blobs = BlobSynchronizer::new("image-test".into(), store.clone(), handle.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let hits = Arc::new(tokio::sync::Mutex::new(Vec::new()));
    let record = hits.clone();
    let app = Router::new().fallback(
        move |uri: axum::http::Uri, headers: HeaderMap, body: Bytes| {
            let record = record.clone();
            async move {
                let mut record = record.lock().await;
                let first = record.is_empty();
                record.push((uri.path().into(), headers, body.to_vec()));
                drop(record);
                let data = if uri.path().ends_with("GetDefaultModel") {
                    ai::GetDefaultModelResponse {
                        model: if first {
                            first_model
                        } else {
                            "official-parent-model"
                        }
                        .into(),
                        max_mode: true,
                        ..Default::default()
                    }
                    .encode_to_vec()
                } else {
                    assert!(uri.path().ends_with("RunGenerateImage"));
                    let request = ai::RunGenerateImageRequest::decode(body).unwrap();
                    let (data, mime_type) = if request.description == "approved wide icon" {
                        (png_with_width(48), "Image/PNG; source=fixture")
                    } else {
                        (png(), "image/png")
                    };
                    ai::RunGenerateImageResponse {
                        result: Some(ai::run_generate_image_response::Result::Success(
                            ai::RunGenerateImageSuccess {
                                image_data: STANDARD.encode(data),
                                mime_type: mime_type.into(),
                            },
                        )),
                    }
                    .encode_to_vec()
                };
                ([("content-type", "application/proto")], data)
            }
        },
    );
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        "Bearer fixture-official-user-A".parse().unwrap(),
    );
    headers.insert("x-cursor-client-version", "3.31.15".parse().unwrap());
    headers.insert("cookie", "must-not-forward".parse().unwrap());
    headers.insert(
        "x-server-upstream-url",
        "http://127.0.0.1:1".parse().unwrap(),
    );
    let proxy = CursorProxy::test_upstream(NetworkClients::new(store.clone()), address);
    let service = OfficialImages::from_request(
        proxy.clone(),
        &headers,
        crate::store::ImageGenerationSettings {
            enabled: true,
            ..Default::default()
        },
    )
    .unwrap();
    Harness {
        store,
        handle,
        proxy,
        executor: ImageExecutor { service, blobs },
        hits,
        server,
    }
}

async fn pending(runtime: &CursorToolRuntime, id: &str, reference: bool) -> PendingInteraction {
    let arguments = serde_json::json!({"description":"original prompt", "filename":"icon.png", "aspect_ratio":"4:3", "reference_image_paths":if reference {vec!["C:\\project\\reference.png"]} else {vec![]}});
    let value = PendingInteraction {
        work: None,
        call: ToolCall {
            index: 0,
            call_id: id.into(),
            model_call_id: format!("model-{id}"),
            name: "GenerateImage".into(),
            arguments_text: arguments.to_string(),
            arguments,
            argument_error: None,
        },
        context: super::super::runtime::ExecContext {
            image_directory: Some("C:\\project".into()),
            conversation_id: "images".into(),
            ..Default::default()
        },
        conversation_id: "images".into(),
        started_at_ms: 1,
    };
    let id = runtime
        .reserve_interaction(&value.call, &value.context)
        .await
        .unwrap();
    runtime.take_interaction(id).await.unwrap()
}

async fn next(runtime: &CursorToolRuntime) -> pb::ExecServerMessage {
    let message = timeout(Duration::from_secs(5), runtime.next_message())
        .await
        .unwrap();
    let Some(pb::agent_server_message::Message::ExecServerMessage(exec)) = message.message else {
        panic!("exec")
    };
    assert_ne!(exec.accept_hook_additional_contexts, Some(true));
    exec
}

async fn reply(runtime: &CursorToolRuntime, id: u32, result: pb::exec_client_message::Message) {
    let message = pb::ExecClientMessage {
        id,
        message: Some(result),
        ..Default::default()
    };
    assert!(matches!(
        codec::client_event(&message, runtime).await.unwrap(),
        codec::ClientExecEvent::Pending
    ));
    // A duplicate native response cannot resolve another image operation.
    assert!(matches!(
        codec::client_event(&message, runtime).await.unwrap(),
        codec::ClientExecEvent::Pending
    ));
}

#[tokio::test]
async fn image_model_lookup_only_caches_a_usable_model_without_retrying_generation() {
    let h = harness_with_first_model("  ").await;
    let generate = |description: &str| {
        h.executor
            .service
            .generate(description.into(), vec![], None)
    };
    assert!(
        matches!(generate("first").await, Err(Error::Provider(message)) if message.contains("default model"))
    );
    assert_eq!(h.hits.lock().await.len(), 1);
    for description in ["second", "third"] {
        assert_eq!(generate(description).await.unwrap().data, png());
    }
    let hits = h.hits.lock().await;
    assert_eq!(hits.len(), 4);
    assert!(hits[..2]
        .iter()
        .all(|(path, _, _)| path.ends_with("GetDefaultModel")));
    for ((path, headers, body), description) in hits[2..].iter().zip(["second", "third"]) {
        assert!(path.ends_with("RunGenerateImage"));
        assert_eq!(
            headers[header::AUTHORIZATION],
            "Bearer fixture-official-user-A"
        );
        let request = ai::RunGenerateImageRequest::decode(body.as_slice()).unwrap();
        assert_eq!(request.model_id, "official-parent-model");
        assert_eq!(request.description, description);
    }
}

#[tokio::test]
async fn official_image_reads_reference_before_cloud_and_completes_only_after_client_write() {
    let h = harness().await;
    let runtime = CursorToolRuntime::default();
    let (sender, mut results) = super::super::tool_call_result::tool_result_channel();
    h.executor
        .start(
            &runtime,
            &sender,
            pending(&runtime, "a", true).await,
            "user approved edited prompt".into(),
        )
        .await;
    let read = next(&runtime).await;
    let Some(pb::exec_server_message::Message::ReadArgs(args)) = read.message else {
        panic!("reference read")
    };
    assert_eq!(args.path, "C:\\project\\reference.png");
    assert!(h.hits.lock().await.is_empty());
    reply(
        &runtime,
        read.id,
        pb::exec_client_message::Message::ReadResult(pb::ReadResult {
            result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                path: args.path,
                output: Some(pb::read_success::Output::Data(png())),
                ..Default::default()
            })),
        }),
    )
    .await;
    let write = next(&runtime).await;
    let Some(pb::exec_server_message::Message::WriteArgs(args)) = write.message else {
        panic!("image write")
    };
    assert!(args.path.starts_with("C:\\project\\assets\\icon-"));
    assert!(args.path.ends_with(".png"));
    assert!(args.confine_to_workspace);
    assert_eq!(args.file_bytes, png());
    assert!(args.file_text.is_empty());
    assert!(
        results.try_recv().is_none(),
        "success requires native WriteSuccess"
    );
    let hits = h.hits.lock().await;
    assert_eq!(hits.len(), 2);
    for (_, headers, _) in hits.iter() {
        assert_eq!(
            headers[header::AUTHORIZATION],
            "Bearer fixture-official-user-A"
        );
        assert!(!headers.contains_key("cookie"));
        assert!(!headers.contains_key("x-server-upstream-url"));
    }
    let request = ai::RunGenerateImageRequest::decode(hits[1].2.as_slice()).unwrap();
    assert_eq!(request.model_id, "official-parent-model");
    assert!(request.max_mode);
    assert_eq!(request.description, "user approved edited prompt");
    assert_eq!(request.aspect_ratio.as_deref(), Some("4:3"));
    assert_eq!(request.reference_images[0].data, STANDARD.encode(png()));
    drop(hits);
    reply(
        &runtime,
        write.id,
        pb::exec_client_message::Message::WriteResult(pb::WriteResult {
            result: Some(pb::write_result::Result::Success(pb::WriteSuccess {
                path: args.path.clone(),
                ..Default::default()
            })),
        }),
    )
    .await;
    let mut completion = timeout(Duration::from_secs(5), results.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(!completion.result().is_error);
    let image = completion.take_image().unwrap();
    assert!(image.original.is_none());
    assert_eq!(image.path, args.path);
    completion
        .persist_image(&BlobId::from_bytes(&[7; 32]).unwrap(), &image)
        .unwrap();
    assert!(completion.result().image.is_some());
    assert!(!completion.result().content.contains("base64"));
    let Some(pb::tool_call::Tool::GenerateImageToolCall(card)) = &completion.tool_call().tool
    else {
        panic!("image card")
    };
    let Some(pb::generate_image_result::Result::Success(success)) =
        &card.result.as_ref().unwrap().result
    else {
        panic!("success")
    };
    assert!(files::decode(
        &STANDARD.decode(&success.image_data).unwrap(),
        Some("image/png")
    )
    .is_ok());
}

#[tokio::test]
async fn image_write_rejection_is_a_tool_error_and_concurrent_files_are_independent() {
    let h = harness().await;
    let runtime = CursorToolRuntime::default();
    let (sender, mut results) = super::super::tool_call_result::tool_result_channel();
    for id in ["a", "b"] {
        h.executor
            .start(
                &runtime,
                &sender,
                pending(&runtime, id, false).await,
                "approved".into(),
            )
            .await;
    }
    let first = next(&runtime).await;
    let second = next(&runtime).await;
    let Some(pb::exec_server_message::Message::WriteArgs(a)) = first.message else {
        panic!("write")
    };
    let Some(pb::exec_server_message::Message::WriteArgs(b)) = second.message else {
        panic!("write")
    };
    assert_ne!(a.path, b.path);
    assert_ne!(a.tool_call_id, b.tool_call_id);
    reply(
        &runtime,
        second.id,
        pb::exec_client_message::Message::WriteResult(pb::WriteResult {
            result: Some(pb::write_result::Result::Rejected(pb::WriteRejected {
                path: b.path,
                reason: "denied".into(),
            })),
        }),
    )
    .await;
    reply(
        &runtime,
        first.id,
        pb::exec_client_message::Message::WriteResult(pb::WriteResult {
            result: Some(pb::write_result::Result::Success(pb::WriteSuccess {
                path: a.path,
                ..Default::default()
            })),
        }),
    )
    .await;
    let mut seen = std::collections::HashMap::new();
    for _ in 0..2 {
        let completion = timeout(Duration::from_secs(5), results.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        seen.insert(
            completion.result().call_id.clone(),
            completion.result().is_error,
        );
    }
    assert_eq!(seen.get(&a.tool_call_id), Some(&false));
    assert_eq!(seen.get(&b.tool_call_id), Some(&true));
    assert_eq!(
        h.hits
            .lock()
            .await
            .iter()
            .filter(|(path, _, _)| path.ends_with("GetDefaultModel"))
            .count(),
        1
    );
}

#[tokio::test]
async fn cancelled_reference_read_never_calls_cloud_or_writes() {
    let h = harness().await;
    let runtime = CursorToolRuntime::default();
    let (sender, mut results) = super::super::tool_call_result::tool_result_channel();
    h.executor
        .start(
            &runtime,
            &sender,
            pending(&runtime, "cancel", true).await,
            "approved".into(),
        )
        .await;
    let read = next(&runtime).await;
    runtime.interrupt_for_message().await;
    reply(
        &runtime,
        read.id,
        pb::exec_client_message::Message::ReadResult(pb::ReadResult {
            result: Some(pb::read_result::Result::Success(pb::ReadSuccess {
                output: Some(pb::read_success::Output::Data(png())),
                ..Default::default()
            })),
        }),
    )
    .await;
    assert!(timeout(Duration::from_millis(50), runtime.next_message())
        .await
        .is_err());
    assert!(results.try_recv().is_none());
    assert!(h.hits.lock().await.is_empty());
}

#[test]
fn image_paths_are_client_owned_and_bytes_must_match_the_mime() {
    for path in [
        "/client/project",
        "C:\\client\\project",
        "file:///client/project",
    ] {
        let output = files::destination(path, "assets", "icon", "png").unwrap();
        assert!(output.contains("assets"));
        assert!(output.starts_with(path));
    }
    for path in [
        "relative",
        "C:relative",
        "https://example.com/project",
        "vscode-remote:///project",
        "vscode-remote://ssh-remote+host/home%2Fproject",
        "vscode-remote://ssh-remote+host/%FF",
        "vscode-remote://ssh-remote+host/%00",
        "vscode-remote://ssh-remote+host/home%5Cproject",
    ] {
        assert!(files::destination(path, "assets", "icon", "png").is_err());
    }
    for name in [
        "../icon.png",
        "nested/icon.png",
        "a\\b.png",
        "a:b.png",
        "CON.demo.png",
        "lpt1.dark.jpg",
        ".",
        "",
        "a\n.png",
    ] {
        assert!(files::filename(Some(name)).is_err(), "{name:?}");
    }
    assert_eq!(files::filename(Some("图标.dark.png")).unwrap(), "图标.dark");
    for advertised in [
        "Image/PNG",
        "image/png; source=fixture",
        " IMAGE/png ; a=b ",
    ] {
        let (_, mime, extension) = files::decode(&png(), Some(advertised)).unwrap();
        assert_eq!((mime, extension), ("image/png", "png"));
    }
    for advertised in [
        "",
        "image/pngx",
        "image/jpeg; actual=image/png",
        "text/html",
    ] {
        assert!(files::decode(&png(), Some(advertised)).is_err());
    }
    assert!(files::decode(&png(), Some("image/jpeg")).is_err());
    assert!(files::decode(b"not an image", Some("image/png")).is_err());
}

#[tokio::test]
async fn approval_taken_before_interrupt_cannot_start_a_new_image_worker_after_interrupt() {
    let h = harness().await;
    let runtime = CursorToolRuntime::default();
    let approved = pending(&runtime, "interrupted-approval", false).await;
    runtime.interrupt_for_message().await;
    let (sender, mut results) = super::super::tool_call_result::tool_result_channel();
    h.executor
        .start(&runtime, &sender, approved, "approved".into())
        .await;
    assert!(timeout(Duration::from_millis(50), runtime.next_message())
        .await
        .is_err());
    assert!(h.hits.lock().await.is_empty());
    assert!(results.try_recv().is_none());
}

#[tokio::test]
async fn image_identity_and_opt_in_are_bound_once_per_transport() {
    let h = harness().await;
    for value in ["", "Bearer ", "Basic credentials"] {
        let mut headers = HeaderMap::new();
        headers.insert(header::AUTHORIZATION, value.parse().unwrap());
        assert!(OfficialImages::from_request(
            h.proxy.clone(),
            &headers,
            crate::store::ImageGenerationSettings {
                enabled: true,
                ..Default::default()
            }
        )
        .is_none());
    }
    let headers = HeaderMap::from_iter([(
        header::AUTHORIZATION,
        "Bearer fixture-official-user-A".parse().unwrap(),
    )]);
    let client = |images| crate::cursor::transport::RunClient {
        images,
        is_cli: false,
    };
    let disabled =
        OfficialImages::from_request(h.proxy.clone(), &headers, Default::default()).unwrap();
    h.handle
        .bind_append(None, None, Some(client(Some(disabled.clone()))))
        .unwrap();
    assert!(h.handle.official_images().is_none());
    h.handle
        .bind_append(None, None, Some(client(Some(h.executor.service.clone()))))
        .unwrap();
    assert!(
        h.handle.official_images().is_none(),
        "a retry must retain the initial opt-in snapshot"
    );
    assert!(disabled
        .generate("never send".into(), vec![], None)
        .await
        .is_err());
    let headers = HeaderMap::from_iter([(
        header::AUTHORIZATION,
        "Bearer fixture-official-user-B".parse().unwrap(),
    )]);
    let other = OfficialImages::from_request(
        h.proxy.clone(),
        &headers,
        crate::store::ImageGenerationSettings {
            enabled: true,
            ..Default::default()
        },
    )
    .unwrap();
    let parent = crate::cursor::TransportParent {
        request_id: Some("parent".into()),
        tool_call_id: Some("task".into()),
    };
    assert!(h
        .handle
        .bind_append(Some("rejected"), Some(parent), Some(client(Some(other))))
        .is_err());
    assert!(h.handle.conversation_id().is_none());
    assert!(h.handle.parent().is_none());
    assert!(h
        .handle
        .bind_append(None, None, Some(client(None)))
        .is_err());
    assert!(h.hits.lock().await.is_empty());
}

#[tokio::test]
async fn dispatcher_approval_is_once_and_rejection_never_reaches_cloud() {
    use super::super::{ClientToolEvent, ToolDispatcher};
    let h = harness().await;
    let runtime = CursorToolRuntime::default();
    let (sender, mut results) = super::super::tool_call_result::tool_result_channel();
    let dispatcher = ToolDispatcher::with_results(
        runtime.clone(),
        sender,
        h.store.clone(),
        crate::search::WebCache::default(),
    )
    .with_image_generation(Some(h.executor.service.clone()), h.executor.blobs.clone());
    let fixture = pending(&runtime, "approved", false).await;
    let id = runtime
        .reserve_interaction(&fixture.call, &fixture.context)
        .await
        .unwrap();
    let response = pb::InteractionResponse {
        id,
        result: Some(
            pb::interaction_response::Result::GenerateImageRequestResponse(
                pb::GenerateImageRequestResponse {
                    result: Some(pb::generate_image_request_response::Result::Approved(
                        pb::generate_image_request_response::Approved {
                            description: "approved".into(),
                        },
                    )),
                },
            ),
        ),
    };
    for _ in 0..2 {
        assert!(matches!(
            dispatcher.interaction_response(&response).await.unwrap(),
            ClientToolEvent::Pending
        ));
    }
    let write = next(&runtime).await;
    let Some(pb::exec_server_message::Message::WriteArgs(args)) = write.message else {
        panic!("write")
    };
    reply(
        &runtime,
        write.id,
        pb::exec_client_message::Message::WriteResult(pb::WriteResult {
            result: Some(pb::write_result::Result::Success(pb::WriteSuccess {
                path: args.path,
                ..Default::default()
            })),
        }),
    )
    .await;
    assert!(
        !timeout(Duration::from_secs(5), results.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .result()
            .is_error
    );
    let mut fixture = fixture;
    fixture.call.call_id = "rejected".into();
    let id = runtime
        .reserve_interaction(&fixture.call, &fixture.context)
        .await
        .unwrap();
    let result = dispatcher
        .interaction_response(&pb::InteractionResponse {
            id,
            result: Some(
                pb::interaction_response::Result::GenerateImageRequestResponse(
                    pb::GenerateImageRequestResponse {
                        result: Some(pb::generate_image_request_response::Result::Rejected(
                            pb::generate_image_request_response::Rejected {
                                reason: "user declined".into(),
                            },
                        )),
                    },
                ),
            ),
        })
        .await
        .unwrap();
    let ClientToolEvent::Completed(result) = result else {
        panic!("rejection result")
    };
    assert!(result.result().is_error);
    assert_eq!(result.result().content, "user declined");
    assert_eq!(
        h.hits.lock().await.len(),
        2,
        "one default-model lookup and one image request"
    );
}

#[tokio::test]
async fn invalid_destinations_and_read_only_modes_do_not_call_official_images() {
    let env = pb::RequestContextEnv {
        project_folder: "/client".into(),
        ..Default::default()
    };
    for mode in [
        pb::AgentMode::Ask,
        pb::AgentMode::Plan,
        pb::AgentMode::Debug,
    ] {
        assert!(workspace(Some(&env), mode as i32).is_none());
    }
    assert_eq!(
        workspace(Some(&env), pb::AgentMode::Agent as i32).as_deref(),
        Some("/client")
    );
    assert!(workspace(None, pb::AgentMode::Agent as i32).is_none());
    let h = harness().await;
    let runtime = CursorToolRuntime::default();
    let (sender, mut results) = super::super::tool_call_result::tool_result_channel();
    let mut missing = pending(&runtime, "no-workspace", false).await;
    missing.context.image_directory = None;
    let mut reserved = pending(&runtime, "reserved", true).await;
    reserved.call.arguments["filename"] = serde_json::json!("CON.demo.png");
    for call in [missing, reserved] {
        h.executor
            .start(&runtime, &sender, call, "approved".into())
            .await;
        assert!(
            timeout(Duration::from_secs(5), results.recv())
                .await
                .unwrap()
                .unwrap()
                .unwrap()
                .result()
                .is_error
        );
    }
    assert!(h.hits.lock().await.is_empty());
}

#[test]
fn custom_image_directory_keeps_the_client_root_and_separator() {
    for (root, prefix) in [
        ("/client/project", "/client/project/design/合集 1/icon-"),
        (
            r"C:\client\project",
            r"C:\client\project\design\合集 1\icon-",
        ),
        (
            "file:///client/my%20project/",
            "file:///client/my%20project/design/%E5%90%88%E9%9B%86%201/icon-",
        ),
        (
            "vscode-remote://ssh-remote+host/home/my%20project",
            "/home/my project/design/合集 1/icon-",
        ),
        (
            "vscode-remote://ssh-remote+host/C%3A/my%20project",
            r"C:\my project\design\合集 1\icon-",
        ),
    ] {
        let path = files::destination(root, "design/合集 1", "icon", "png").unwrap();
        assert!(path.starts_with(prefix), "{path}");
    }
}
