//! Runs one long-lived, sandboxed Deno process per active plugin.
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin},
    sync::{mpsc, Mutex},
};
use tokio_util::sync::CancellationToken;

use super::{
    catalog::PluginEntry,
    definition::{file_url, PluginDefinitionLoader},
    protocol::{HostMessage, NetworkStage, WorkerMessage},
};
use crate::{network::NetworkClients, provider::CallRecorder, Error, Result};

mod responses;

const INVOCATION_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const MAX_NETWORK_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_STREAM_BYTES: u64 = 256 * 1024 * 1024;

#[cfg(test)]
mod network_tests;

/// 一次流式调用的输出:零或多个事件,然后恰好一个最终结果。
#[derive(Debug)]
pub enum WorkerStreamItem {
    Event(serde_json::Value),
    Result(Result<serde_json::Value>),
}

type Pending = Arc<Mutex<HashMap<String, mpsc::UnboundedSender<WorkerStreamItem>>>>;

type Streams = Arc<Mutex<HashMap<String, Arc<Mutex<StreamLines>>>>>;

struct StreamLines {
    receiver: mpsc::Receiver<Result<String>>,
    terminal_error: Option<Error>,
}

impl StreamLines {
    fn new(receiver: mpsc::Receiver<Result<String>>) -> Arc<Mutex<Self>> {
        Arc::new(Mutex::new(Self {
            receiver,
            terminal_error: None,
        }))
    }

    async fn read(&mut self) -> Result<Vec<String>> {
        if let Some(error) = self.terminal_error.take() {
            return Err(error);
        }
        let Some(first) = self.receiver.recv().await else {
            return Ok(Vec::new());
        };
        let mut lines = vec![first?];
        while lines.len() < 256 {
            match self.receiver.try_recv() {
                Ok(Ok(line)) => lines.push(line),
                Ok(Err(error)) => {
                    // Deliver the complete events first so a subsequent transport
                    // failure cannot switch models after the first output.
                    self.terminal_error = Some(error);
                    break;
                }
                Err(_) => break,
            }
        }
        Ok(lines)
    }
}

#[derive(Clone)]
pub struct PluginWorker {
    inner: Arc<PluginWorkerInner>,
}

struct PluginWorkerInner {
    plugin_id: String,
    executable: PathBuf,
    directory: PathBuf,
    entry: PathBuf,
    loader: PluginDefinitionLoader,
    host: HostContext,
    process: Mutex<Option<WorkerProcess>>,
    pending: Pending,
}

struct WorkerProcess {
    child: Child,
    stdin: Arc<Mutex<ChildStdin>>,
}

struct InvocationState {
    run: Option<Arc<crate::model::ModelRunState>>,
    scope: String,
    cancellation: CancellationToken,
    recorder: Option<CallRecorder>,
    recorder_claimed: AtomicBool,
}

impl InvocationState {
    fn claim_recorder(&self) -> Option<CallRecorder> {
        self.recorder.as_ref().and_then(|recorder| {
            self.recorder_claimed
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .ok()
                .map(|_| recorder.clone())
        })
    }
}

#[derive(Clone)]
struct HostContext {
    plugin_id: String,
    network_hosts: Arc<HashSet<String>>,
    clients: NetworkClients,
    invocations: Arc<Mutex<HashMap<String, Arc<InvocationState>>>>,
    streams: Streams,
    responses: responses::Streams,
}

impl PluginWorker {
    pub fn new(
        plugin: &PluginEntry,
        executable: PathBuf,
        loader: PluginDefinitionLoader,
        clients: NetworkClients,
    ) -> Self {
        let plugin_id = plugin.manifest.id.clone();
        Self {
            inner: Arc::new(PluginWorkerInner {
                host: HostContext {
                    plugin_id: plugin_id.clone(),
                    network_hosts: Arc::new(
                        plugin
                            .manifest
                            .permissions
                            .network
                            .iter()
                            .map(|host| host.to_ascii_lowercase())
                            .collect(),
                    ),
                    clients,
                    invocations: Arc::new(Mutex::new(HashMap::new())),
                    streams: Arc::new(Mutex::new(HashMap::new())),
                    responses: Default::default(),
                },
                plugin_id,
                executable,
                directory: plugin.directory.clone(),
                entry: plugin.entry.clone(),
                loader,
                process: Mutex::new(None),
                pending: Arc::new(Mutex::new(HashMap::new())),
            }),
        }
    }

    /// 一元调用:忽略事件,等待最终结果,受统一超时约束。
    pub async fn invoke(
        &self,
        method: &str,
        params: serde_json::Value,
        cancellation: CancellationToken,
    ) -> Result<serde_json::Value> {
        // Dropping a timed-out/cancelled unary caller must abort its host network
        // work and clear the worker's pending request, not leave it alive for reset.
        let cancellation = cancellation.child_token();
        let _cancel_on_return = cancellation.clone().drop_guard();
        let mut items = self
            .invoke_streaming(method, params, cancellation, None, None)
            .await?;
        let result = tokio::time::timeout(INVOCATION_TIMEOUT, async {
            while let Some(item) = items.recv().await {
                if let WorkerStreamItem::Result(result) = item {
                    return result;
                }
            }
            Err(Error::Provider(format!(
                "plugin '{}' worker stopped",
                self.inner.plugin_id
            )))
        })
        .await;
        match result {
            Ok(result) => result,
            Err(_) => Err(Error::Provider(format!(
                "plugin '{}' invocation timed out",
                self.inner.plugin_id
            ))),
        }
    }

    /// 流式调用:事件按序转发,最终以恰好一个 Result 收尾。
    /// 取消通过传入的令牌传播到 Worker 与其挂起的宿主网络请求。
    pub async fn invoke_streaming(
        &self,
        method: &str,
        params: serde_json::Value,
        cancellation: CancellationToken,
        recorder: Option<CallRecorder>,
        run: Option<Arc<crate::model::ModelRunState>>,
    ) -> Result<mpsc::UnboundedReceiver<WorkerStreamItem>> {
        let id = uuid::Uuid::new_v4().to_string();
        let request_cancellation = CancellationToken::new();
        self.inner.host.invocations.lock().await.insert(
            id.clone(),
            Arc::new(InvocationState {
                run,
                scope: format!(
                    "plugin:{}:{}:{}",
                    self.inner.plugin_id,
                    params["providerId"].as_str().unwrap_or_default(),
                    params["resource"]["id"].as_str().unwrap_or_default()
                ),
                cancellation: request_cancellation.clone(),
                recorder,
                recorder_claimed: AtomicBool::new(false),
            }),
        );
        let (sender, receiver) = mpsc::unbounded_channel();
        self.inner
            .pending
            .lock()
            .await
            .insert(id.clone(), sender.clone());
        let send_result = async {
            let stdin = self.stdin().await?;
            write_message(
                &stdin,
                &HostMessage::Request {
                    id: &id,
                    method,
                    params: &params,
                },
            )
            .await
        }
        .await;
        if let Err(error) = send_result {
            self.cleanup(&id).await;
            return Err(error);
        }

        // 取消监视:通知 Worker,同时中止该请求挂起的宿主网络调用。
        let inner = self.inner.clone();
        let request_id = id.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = cancellation.cancelled() => {},
                _ = sender.closed() => {},
            }
            request_cancellation.cancel();
            let was_pending = inner.pending.lock().await.remove(&request_id).is_some();
            if was_pending {
                if let Some(process) = inner.process.lock().await.as_ref() {
                    let _ = write_message(&process.stdin, &HostMessage::Cancel { id: &request_id })
                        .await;
                }
            }
            let _ = sender.send(WorkerStreamItem::Result(Err(Error::Cancelled)));
            inner.host.invocations.lock().await.remove(&request_id);
            inner.host.responses.remove_request(&request_id).await;
        });
        Ok(receiver)
    }

    pub async fn stop(&self) {
        for (_, invocation) in self.inner.host.invocations.lock().await.drain() {
            invocation.cancellation.cancel();
        }
        self.inner.host.streams.lock().await.clear();
        self.inner.host.responses.clear().await;
        if let Some(mut process) = self.inner.process.lock().await.take() {
            let _ = process.child.kill().await;
        }
        fail_pending(&self.inner.pending, "plugin worker stopped").await;
    }

    async fn cleanup(&self, id: &str) {
        self.inner.pending.lock().await.remove(id);
        self.inner.host.invocations.lock().await.remove(id);
        self.inner.host.responses.remove_request(id).await;
    }

    async fn stdin(&self) -> Result<Arc<Mutex<ChildStdin>>> {
        let mut process = self.inner.process.lock().await;
        let dead = match process.as_mut() {
            Some(current) => current
                .child
                .try_wait()
                .map_err(|error| {
                    Error::Config(format!("cannot check plugin worker status: {error}"))
                })?
                .is_some(),
            None => true,
        };
        if dead {
            *process = Some(self.spawn().await?);
        }
        Ok(process
            .as_ref()
            .expect("plugin worker was started")
            .stdin
            .clone())
    }

    async fn spawn(&self) -> Result<WorkerProcess> {
        let entry_url = file_url(&self.inner.entry)?;
        let mut command = tokio::process::Command::new(&self.inner.executable);
        super::detach_console(&mut command);
        command
            .arg("run")
            .arg("--quiet")
            .arg("--no-config")
            .arg("--no-lock")
            .arg("--no-npm")
            .arg("--no-remote")
            .arg("--no-prompt")
            .arg(format!("--allow-read={}", self.inner.directory.display()))
            .arg(format!(
                "--allow-read={}",
                self.inner.loader.sdk_dir().display()
            ))
            .arg(format!(
                "--import-map={}",
                self.inner.loader.import_map().display()
            ))
            .arg(self.inner.loader.worker_path())
            .arg(entry_url.as_str())
            .env("DENO_DIR", self.inner.loader.deno_dir())
            .env("DENO_NO_UPDATE_CHECK", "1")
            .current_dir(&self.inner.directory)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(|error| {
            Error::Config(format!(
                "cannot start plugin worker {}: {error}",
                self.inner.executable.display()
            ))
        })?;
        let stdin =
            Arc::new(Mutex::new(child.stdin.take().ok_or_else(|| {
                Error::Config("cannot open plugin worker stdin".into())
            })?));
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| Error::Config("cannot open plugin worker stdout".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| Error::Config("cannot open plugin worker stderr".into()))?;
        spawn_stdout_reader(
            self.inner.plugin_id.clone(),
            stdout,
            stdin.clone(),
            self.inner.pending.clone(),
            self.inner.host.clone(),
        );
        spawn_stderr_reader(self.inner.plugin_id.clone(), stderr);
        Ok(WorkerProcess { child, stdin })
    }
}

fn spawn_stdout_reader(
    plugin_id: String,
    stdout: tokio::process::ChildStdout,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: Pending,
    host: HostContext,
) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let message = match serde_json::from_str::<WorkerMessage>(&line) {
                Ok(message) => message,
                Err(error) => {
                    tracing::warn!(plugin = %plugin_id, %error, "plugin worker wrote an invalid message");
                    continue;
                }
            };
            match message {
                WorkerMessage::Result {
                    id,
                    result,
                    error,
                    network_error,
                } => {
                    if let Some(sender) = pending.lock().await.remove(&id) {
                        let value = match error {
                            Some(error) => {
                                let message = format!("plugin '{plugin_id}': {error}");
                                Err(match network_error {
                                    Some(stage) => stage.failure(&message),
                                    None => Error::Provider(message),
                                })
                            }
                            None => Ok(result),
                        };
                        let _ = sender.send(WorkerStreamItem::Result(value));
                    }
                }
                WorkerMessage::Event { id, event } => {
                    if let Some(sender) = pending.lock().await.get(&id) {
                        let _ = sender.send(WorkerStreamItem::Event(event));
                    }
                }
                WorkerMessage::HostCall {
                    id,
                    request_id,
                    method,
                    params,
                } => {
                    let host = host.clone();
                    let stdin = stdin.clone();
                    tokio::spawn(async move {
                        let result = host.call(&request_id, &method, params).await;
                        match result {
                            Ok(result) => {
                                let _ = write_message(
                                    &stdin,
                                    &HostMessage::HostResult {
                                        id: &id,
                                        result: &result,
                                    },
                                )
                                .await;
                            }
                            Err(error) => {
                                let text = error.to_string();
                                let _ = write_message(
                                    &stdin,
                                    &HostMessage::HostError {
                                        id: &id,
                                        error: &text,
                                        network_error: NetworkStage::for_error(&error),
                                    },
                                )
                                .await;
                            }
                        }
                    });
                }
            }
        }
        fail_pending(&pending, &format!("plugin '{plugin_id}' worker exited")).await;
    });
}

fn spawn_stderr_reader(plugin_id: String, stderr: tokio::process::ChildStderr) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            tracing::warn!(plugin = %plugin_id, message = %line, "plugin worker stderr");
        }
    });
}

async fn write_message(stdin: &Arc<Mutex<ChildStdin>>, message: &HostMessage<'_>) -> Result<()> {
    let mut bytes = serde_json::to_vec(message)?;
    bytes.push(b'\n');
    let mut stdin = stdin.lock().await;
    stdin
        .write_all(&bytes)
        .await
        .map_err(|error| Error::Config(format!("cannot write to plugin worker: {error}")))?;
    stdin
        .flush()
        .await
        .map_err(|error| Error::Config(format!("cannot flush plugin worker stdin: {error}")))?;
    Ok(())
}

async fn fail_pending(pending: &Pending, message: &str) {
    for (_, sender) in std::mem::take(&mut *pending.lock().await) {
        let _ = sender.send(WorkerStreamItem::Result(Err(Error::Provider(
            message.into(),
        ))));
    }
}

fn recorded_network_request(
    params: &serde_json::Value,
) -> Result<(serde_json::Value, serde_json::Value)> {
    let mut recorded_headers = serde_json::Map::new();
    if let Some(headers) = params.get("headers").and_then(serde_json::Value::as_object) {
        for (name, value) in headers {
            let value = value.as_str().ok_or_else(|| {
                Error::Config(format!("plugin HTTP header '{name}' must be a string"))
            })?;
            if !crate::model::is_sensitive_header(name) {
                recorded_headers.insert(name.clone(), value.into());
            }
        }
    }
    let body = params
        .get("body")
        .and_then(serde_json::Value::as_str)
        .map(|body| serde_json::from_str(body).unwrap_or_else(|_| body.into()))
        .unwrap_or(serde_json::Value::Null);
    Ok((serde_json::Value::Object(recorded_headers), body))
}

impl HostContext {
    async fn call(
        &self,
        request_id: &str,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value> {
        match method {
            "network.fetch" => self.fetch(request_id, params).await,
            "network.stream.open" => self.stream_open(request_id, params).await,
            "network.stream.read" => {
                if self.responses.contains(request_id, &params).await? {
                    self.responses.read(request_id, &params).await
                } else {
                    self.stream_read(params).await
                }
            }
            "network.stream.complete" => self.responses.complete(request_id, &params).await,
            "network.stream.close" => {
                self.responses.close(request_id, &params).await?;
                self.streams
                    .lock()
                    .await
                    .remove(required_string(&params, "streamId")?);
                Ok(serde_json::Value::Null)
            }
            _ => Err(Error::Protocol(format!(
                "unsupported plugin host method: {method}"
            ))),
        }
    }

    fn network_url(&self, params: &serde_json::Value, scheme: &str) -> Result<url::Url> {
        let raw_url = required_string(params, "url")?;
        let url = url::Url::parse(raw_url)
            .map_err(|error| Error::Config(format!("invalid plugin network URL: {error}")))?;
        if url.scheme() != scheme || !url.username().is_empty() || url.password().is_some() {
            return Err(Error::Config(format!(
                "plugin network URL must be {scheme} without credentials"
            )));
        }
        let host = url
            .host_str()
            .ok_or_else(|| Error::Config("plugin network URL has no host".into()))?
            .to_ascii_lowercase();
        if !self.network_hosts.contains(&host) {
            return Err(Error::Config(format!(
                "plugin '{}' cannot access host '{host}'",
                self.plugin_id
            )));
        }
        Ok(url)
    }

    async fn request(
        &self,
        request_id: &str,
        params: &serde_json::Value,
        record_stream: bool,
    ) -> Result<(
        reqwest::RequestBuilder,
        CancellationToken,
        Option<CallRecorder>,
    )> {
        let url = self.network_url(params, "https")?;
        let method = params
            .get("method")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("GET")
            .parse::<reqwest::Method>()
            .map_err(|error| Error::Config(format!("invalid plugin HTTP method: {error}")))?;
        let invocation = self.invocations.lock().await.get(request_id).cloned();
        // A plugin may use fetch alone. Track its connection until a model
        // stream takes ownership, but never record a buffered request or body.
        let recorder = invocation.as_ref().and_then(|state| {
            if record_stream {
                state.claim_recorder()
            } else if !state.recorder_claimed.load(Ordering::Acquire) {
                state.recorder.clone()
            } else {
                None
            }
        });
        let client = self
            .clients
            .plugin_client(recorder.as_ref().and_then(|r| r.connection.as_deref()))
            .await?;
        let mut request = client.request(method, url);
        if let Some(headers) = params.get("headers").and_then(serde_json::Value::as_object) {
            for (name, value) in headers {
                let value = value.as_str().ok_or_else(|| {
                    Error::Config(format!("plugin HTTP header '{name}' must be a string"))
                })?;
                request = request.header(name, value);
            }
        }
        if let Some(body) = params.get("body").and_then(serde_json::Value::as_str) {
            request = request.body(body.to_owned());
        }
        let cancellation = invocation
            .as_ref()
            .map(|state| state.cancellation.clone())
            .unwrap_or_default();
        if let Some(recorder) = recorder.as_ref().filter(|_| record_stream) {
            let (headers, body) = recorded_network_request(params)?;
            recorder.request(headers, &body).await?;
        }
        Ok((request, cancellation, recorder))
    }

    async fn fetch(
        &self,
        request_id: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value> {
        let (request, cancellation, recorder) = self.request(request_id, &params, false).await?;
        let request = request.timeout(Duration::from_secs(60));
        let response = tokio::select! {
            _ = cancellation.cancelled() => return Err(Error::Cancelled),
            response = CallRecorder::send(recorder.as_ref(), request.send()) => response?,
        };
        let status = response.status().as_u16();
        if response
            .content_length()
            .is_some_and(|size| size > MAX_NETWORK_RESPONSE_BYTES)
        {
            return Err(Error::Provider(
                "plugin network response is larger than allowed".into(),
            ));
        }
        let headers = header_map(&response);
        let body = tokio::select! {
            _ = cancellation.cancelled() => return Err(Error::Cancelled),
            body = response.bytes() => body?,
        };
        if body.len() as u64 > MAX_NETWORK_RESPONSE_BYTES {
            return Err(Error::Provider(
                "plugin network response is larger than allowed".into(),
            ));
        }
        Ok(
            serde_json::json!({ "status": status, "headers": headers, "body": String::from_utf8_lossy(&body) }),
        )
    }

    /// 打开流式响应:立即返回状态与响应头,响应体按行经 stream.read 拉取。
    async fn stream_open(
        &self,
        request_id: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value> {
        if crate::network::is_websocket_url(required_string(&params, "url")?) {
            return self.responses_open(request_id, params).await;
        }
        let (request, cancellation, recorder) = self.request(request_id, &params, true).await?;
        let response = tokio::select! {
            _ = cancellation.cancelled() => return Err(Error::Cancelled),
            response = CallRecorder::send(recorder.as_ref(), request.send()) => response?,
        };
        let status = response.status().as_u16();
        if let Some(recorder) = &recorder {
            recorder
                .response_headers(
                    status,
                    crate::provider::failure::retry_after(response.headers()),
                )
                .await?;
        }
        let headers = header_map(&response);
        let (sender, receiver) = mpsc::channel::<Result<String>>(256);
        tokio::spawn(async move {
            use futures_util::StreamExt;
            let mut body = response.bytes_stream();
            let mut buffered = Vec::<u8>::new();
            let mut total = 0_u64;
            loop {
                let chunk = tokio::select! {
                    _ = cancellation.cancelled() => {
                        let _ = sender.send(Err(Error::Cancelled)).await;
                        return;
                    }
                    chunk = body.next() => chunk,
                };
                let Some(chunk) = chunk else { break };
                let chunk = match chunk {
                    Ok(chunk) => chunk,
                    Err(error) => {
                        let _ = sender.send(Err(Error::from(error))).await;
                        return;
                    }
                };
                total += chunk.len() as u64;
                if total > MAX_STREAM_BYTES {
                    let _ = sender
                        .send(Err(Error::Provider(
                            "plugin network stream is larger than allowed".into(),
                        )))
                        .await;
                    return;
                }
                if let Some(recorder) = &recorder {
                    if let Err(error) = recorder.response_chunk(&chunk).await {
                        let _ = sender.send(Err(error)).await;
                        return;
                    }
                }
                buffered.extend_from_slice(&chunk);
                while let Some(position) = buffered.iter().position(|byte| *byte == b'\n') {
                    let mut line = buffered.drain(..=position).collect::<Vec<u8>>();
                    line.pop();
                    if line.last() == Some(&b'\r') {
                        line.pop();
                    }
                    if sender
                        .send(Ok(String::from_utf8_lossy(&line).into_owned()))
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            }
            if !buffered.is_empty() {
                let _ = sender
                    .send(Ok(String::from_utf8_lossy(&buffered).into_owned()))
                    .await;
            }
        });
        let stream_id = uuid::Uuid::new_v4().to_string();
        self.streams
            .lock()
            .await
            .insert(stream_id.clone(), StreamLines::new(receiver));
        Ok(serde_json::json!({
            "streamId": stream_id,
            "status": status,
            "headers": headers,
        }))
    }

    async fn stream_read(&self, params: serde_json::Value) -> Result<serde_json::Value> {
        let stream_id = required_string(&params, "streamId")?;
        let lines_handle = self
            .streams
            .lock()
            .await
            .get(stream_id)
            .cloned()
            .ok_or_else(|| Error::Protocol(format!("unknown plugin stream: {stream_id}")))?;
        let result = lines_handle.lock().await.read().await;
        if !matches!(&result, Ok(lines) if !lines.is_empty()) {
            self.streams.lock().await.remove(stream_id);
        }
        let lines = result?;
        Ok(serde_json::json!({ "lines": lines, "done": lines.is_empty() }))
    }
}

fn header_map(response: &reqwest::Response) -> std::collections::BTreeMap<String, String> {
    response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.to_string(), value.to_string()))
        })
        .collect()
}

fn required_string<'a>(params: &'a serde_json::Value, key: &str) -> Result<&'a str> {
    params
        .get(key)
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| Error::Protocol(format!("plugin host call requires string '{key}'")))
}

#[cfg(test)]
mod tests {
    use crate::{
        model::{NewLlmCall, ProviderType},
        provider::{CallRecorder, FinishReason},
        store::Store,
    };

    use super::*;

    async fn recorder(detailed: bool, call_id: &str) -> (tempfile::TempDir, Store, CallRecorder) {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("test.db").display()
        ))
        .await
        .unwrap();
        store.set_detailed_logging(detailed).await.unwrap();
        let recorder = CallRecorder::start(
            store.clone(),
            NewLlmCall {
                alias: None,
                call_id: call_id.into(),
                run_id: "run".into(),
                conversation_id: "conversation".into(),
                provider_call_index: 0,
                model_hash: "plugin:test/provider/model".into(),
                provider_type: ProviderType::Plugin,
                provider_url: "plugin://test/provider".into(),
                request_type: ProviderType::Plugin,
                request_url: "plugin://test/provider".into(),
                model_id: "model".into(),
                display_name: "Model".into(),
                reasoning_effort: None,
                fast: false,
                message_count: 1,
                tool_count: 0,
                detailed: false,
            },
        )
        .await
        .unwrap();
        (directory, store, recorder)
    }

    fn network_params() -> serde_json::Value {
        serde_json::json!({
            "url": "https://example.com/v1/responses",
            "method": "POST",
            "headers": {
                "Authorization": "Bearer secret",
                "X-Api-Key": "secret-key",
                "Cookie": "session=secret",
                "content-type": "application/json",
                "x-client-request-id": "request-1"
            },
            "body": "{\"model\":\"test\",\"stream\":true}"
        })
    }

    async fn host_with_recorder(store: Store, recorder: CallRecorder) -> HostContext {
        let invocations = Arc::new(Mutex::new(HashMap::new()));
        invocations.lock().await.insert(
            "invocation".into(),
            Arc::new(InvocationState {
                run: None,
                scope: "test".into(),
                cancellation: CancellationToken::new(),
                recorder: Some(recorder),
                recorder_claimed: AtomicBool::new(false),
            }),
        );
        HostContext {
            plugin_id: "test".into(),
            network_hosts: Arc::new(HashSet::from(["example.com".into()])),
            clients: NetworkClients::new(store),
            invocations,
            streams: Arc::new(Mutex::new(HashMap::new())),
            responses: Default::default(),
        }
    }

    #[test]
    fn recorded_plugin_request_omits_sensitive_headers() {
        let (headers, body) = recorded_network_request(&network_params()).unwrap();

        assert_eq!(
            headers,
            serde_json::json!({
                "content-type": "application/json",
                "x-client-request-id": "request-1"
            })
        );
        assert_eq!(body, serde_json::json!({ "model": "test", "stream": true }));
    }

    #[tokio::test]
    async fn auxiliary_fetch_does_not_record_token_bodies() {
        assert_auxiliary_fetch_preserves_model_recording(true).await;
    }

    #[tokio::test]
    async fn auxiliary_fetch_does_not_claim_standard_call_metrics() {
        assert_auxiliary_fetch_preserves_model_recording(false).await;
    }

    async fn assert_auxiliary_fetch_preserves_model_recording(detailed: bool) {
        use crate::store::{ProxyMode, ProxySettingsInput};

        let (_directory, store, recorder) = recorder(detailed, "auxiliary-fetch").await;
        store
            .set_proxy_settings(ProxySettingsInput {
                mode: ProxyMode::Custom,
                address: "http://127.0.0.1:9".into(),
                auth_enabled: false,
                username: String::new(),
                password: None,
            })
            .await
            .unwrap();
        let mut host = host_with_recorder(store.clone(), recorder).await;
        host.network_hosts = Arc::new(HashSet::from(["127.0.0.1".into()]));

        // Exercise real host dispatch with a loopback peer that closes during TLS.
        // Request recording happens before TLS, so this reproduces the leak without
        // a trusted certificate, external service, or real credential.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let peer = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            drop(stream);
            listener
        });
        let params = serde_json::json!({
            "url": format!("https://{address}/oauth/token"),
            "method": "POST",
            "headers": {"content-type": "application/json"},
            "body": "{\"refresh_token\":\"synthetic-refresh-token\"}"
        });
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            host.call("invocation", "network.fetch", params),
        )
        .await
        .unwrap();
        assert!(result.is_err());
        let listener = peer.await.unwrap();
        assert!(store
            .llm_call_request("auxiliary-fetch")
            .await
            .unwrap()
            .is_none());
        assert!(store
            .llm_call_chunks("auxiliary-fetch")
            .await
            .unwrap()
            .is_empty());
        let summary = store.llm_call("auxiliary-fetch").await.unwrap().unwrap();
        assert_eq!(summary.request_bytes, None);
        assert_eq!(summary.http_status, None);
        assert_eq!(summary.response_bytes, 0);

        // The following model request in the same invocation must still own the
        // recorder, even though the auxiliary request failed before producing output.
        let peer = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            drop(stream);
        });
        let mut params = network_params();
        params["url"] = format!("https://{address}/v1/responses").into();
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            host.call("invocation", "network.stream.open", params),
        )
        .await
        .unwrap();
        assert!(result.is_err());
        peer.await.unwrap();
        let request = store.llm_call_request("auxiliary-fetch").await.unwrap();
        if detailed {
            let request = request.unwrap();
            assert_eq!(
                request.body,
                serde_json::json!({"model": "test", "stream": true})
            );
            assert!(request.headers.get("Authorization").is_none());
        } else {
            assert!(request.is_none());
        }
        let summary = store.llm_call("auxiliary-fetch").await.unwrap().unwrap();
        assert_eq!(
            summary.request_bytes,
            Some(r#"{"model":"test","stream":true}"#.len() as i64)
        );
    }

    #[tokio::test]
    async fn detailed_plugin_network_recording_persists_request_and_raw_response() {
        let (_directory, store, recorder) = recorder(true, "detailed-plugin").await;
        let host = host_with_recorder(store.clone(), recorder.clone()).await;
        let params = network_params();
        let (_, _, first_recorder) = host.request("invocation", &params, true).await.unwrap();
        let (_, _, second_recorder) = host.request("invocation", &params, true).await.unwrap();
        let (_, body) = recorded_network_request(&params).unwrap();

        assert!(first_recorder.is_some());
        assert!(second_recorder.is_none());
        recorder.response_headers(200, None).await.unwrap();
        recorder
            .response_chunk(b"data: {\"type\":\"response.created\"}\n\n")
            .await
            .unwrap();
        recorder.response_chunk(b"data: [DONE]\n\n").await.unwrap();
        recorder.completed(FinishReason::Stop).await.unwrap();

        let request = store
            .llm_call_request("detailed-plugin")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            request.headers,
            serde_json::json!({
                "content-type": "application/json",
                "x-client-request-id": "request-1"
            })
        );
        assert_eq!(request.body, body);
        let chunks = store.llm_call_chunks("detailed-plugin").await.unwrap();
        let expected_response = "data: {\"type\":\"response.created\"}\n\ndata: [DONE]\n\n";
        assert_eq!(chunks.len(), 2);
        assert_eq!(
            chunks
                .iter()
                .map(|chunk| chunk.data.as_str())
                .collect::<String>(),
            expected_response
        );
        let summary = store.llm_call("detailed-plugin").await.unwrap().unwrap();
        assert_eq!(summary.http_status, Some(200));
        assert_eq!(summary.stream_event_count, 2);
        assert_eq!(summary.response_bytes, expected_response.len() as i64);
        assert!(summary.detailed);
    }

    #[tokio::test]
    async fn detailed_auth_retry_records_both_network_attempts() {
        use crate::network::{ConnectionAttempt, ConnectionPhase};
        let (_directory, store, mut recorder) = recorder(true, "auth-retry").await;
        let connection = Arc::new(ConnectionAttempt::new(Duration::from_secs(5)));
        recorder.connection = Some(connection.clone());
        let host = host_with_recorder(store.clone(), recorder.clone()).await;
        let params = network_params();
        let _ = host.request("invocation", &params, true).await.unwrap();
        recorder.response_headers(401, None).await.unwrap();
        assert!(matches!(
            connection.phase(),
            ConnectionPhase::Rejected { status: 401, .. }
        ));
        let (_, _, auxiliary) = host.request("invocation", &params, false).await.unwrap();
        assert!(auxiliary.is_none());
        recorder.response_chunk(b"unauthorized").await.unwrap();

        // A fresh provider invocation after credential rotation claims its recorder again.
        recorder
            .restart_for_auth_retry("unauthorized")
            .await
            .unwrap();
        assert!(matches!(connection.phase(), ConnectionPhase::Waiting));
        let retry_host = host_with_recorder(store.clone(), recorder.clone()).await;
        let _ = retry_host
            .request("invocation", &params, true)
            .await
            .unwrap();
        recorder.response_headers(200, None).await.unwrap();
        recorder.response_chunk(b"success").await.unwrap();
        recorder.completed(FinishReason::Stop).await.unwrap();

        let calls = store.llm_calls(10).await.unwrap();
        assert_eq!(calls.len(), 2);
        for (id, status, http_status, body) in [
            ("auth-retry", "error", 401, "unauthorized"),
            ("auth-retry:auth-retry", "completed", 200, "success"),
        ] {
            let call = store.llm_call(id).await.unwrap().unwrap();
            assert_eq!(call.status, status);
            assert_eq!(call.http_status, Some(http_status));
            let request = store.llm_call_request(id).await.unwrap().unwrap();
            assert!(request.headers.get("Authorization").is_none());
            assert_eq!(
                request.body,
                serde_json::json!({"model":"test", "stream":true})
            );
            let chunks = store.llm_call_chunks(id).await.unwrap();
            assert_eq!(
                chunks.iter().map(|c| c.data.as_str()).collect::<String>(),
                body
            );
        }
    }

    #[tokio::test]
    async fn standard_plugin_network_recording_keeps_metrics_without_payloads() {
        let (_directory, store, recorder) = recorder(false, "standard-plugin").await;
        let host = host_with_recorder(store.clone(), recorder.clone()).await;
        let params = network_params();
        let (_, body) = recorded_network_request(&params).unwrap();
        let request_bytes = serde_json::to_string(&body).unwrap().len() as i64;
        let response = b"data: [DONE]\n\n";

        let (_, _, observed) = host.request("invocation", &params, true).await.unwrap();
        assert!(observed.is_some());
        recorder.response_headers(204, None).await.unwrap();
        recorder.response_chunk(response).await.unwrap();
        recorder.completed(FinishReason::Stop).await.unwrap();

        assert!(store
            .llm_call_request("standard-plugin")
            .await
            .unwrap()
            .is_none());
        assert!(store
            .llm_call_chunks("standard-plugin")
            .await
            .unwrap()
            .is_empty());
        let summary = store.llm_call("standard-plugin").await.unwrap().unwrap();
        assert_eq!(summary.http_status, Some(204));
        assert_eq!(summary.request_bytes, Some(request_bytes));
        assert_eq!(summary.response_bytes, response.len() as i64);
        assert_eq!(summary.stream_event_count, 1);
        assert!(!summary.detailed);
    }
}
