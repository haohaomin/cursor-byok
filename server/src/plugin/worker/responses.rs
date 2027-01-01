//! Plugin Responses exchanges: permission checks, invocation ownership and parser acknowledgment.
use super::*;
use crate::{
    config::{ProviderConfig, ProviderKind},
    provider::openai_responses::websocket::{Lease, OpenResult},
};
use serde_json::{json, Value};

#[cfg(test)]
mod tests;

type Key = (String, String);
type ExchangeHandle = Arc<Mutex<Exchange>>;

#[derive(Clone, Default)]
pub(super) struct Streams(Arc<Mutex<HashMap<Key, ExchangeHandle>>>);

struct Exchange {
    lease: Box<Lease>,
    terminal: Option<Terminal>,
    cancellation: CancellationToken,
    deadline: tokio::time::Instant,
    bytes: u64,
}

enum Terminal {
    Completed(Value),
    Incomplete,
}

fn key(request_id: &str, params: &Value) -> Result<Key> {
    Ok((
        request_id.into(),
        required_string(params, "streamId")?.into(),
    ))
}

impl Streams {
    pub async fn contains(&self, request_id: &str, params: &Value) -> Result<bool> {
        Ok(self.0.lock().await.contains_key(&key(request_id, params)?))
    }

    async fn get(&self, request_id: &str, params: &Value) -> Result<ExchangeHandle> {
        self.0
            .lock()
            .await
            .get(&key(request_id, params)?)
            .cloned()
            .ok_or_else(|| Error::Protocol("unknown plugin Responses stream".into()))
    }

    pub async fn read(&self, request_id: &str, params: &Value) -> Result<Value> {
        let handle = self.get(request_id, params).await?;
        let mut exchange = handle.lock().await;
        if exchange.terminal.is_some() {
            return Ok(json!({"lines": [], "done": true}));
        }
        let cancellation = exchange.cancellation.clone();
        let deadline = exchange.deadline;
        let event = tokio::select! {
            biased;
            _ = cancellation.cancelled() => Err(Error::Cancelled),
            result = tokio::time::timeout_at(deadline, exchange.lease.next()) => {
                result.map_err(|_| Error::Provider("plugin Responses WebSocket timed out".into())).and_then(|result|result)
            }
        };
        let event = match event {
            Ok(Some(event)) => event,
            result => {
                self.0.lock().await.remove(&key(request_id, params)?);
                return Err(result.err().unwrap_or_else(|| {
                    Error::Provider("plugin Responses stream ended before completion".into())
                }));
            }
        };
        exchange.bytes += event.data.len() as u64;
        if exchange.bytes > MAX_STREAM_BYTES {
            self.0.lock().await.remove(&key(request_id, params)?);
            return Err(Error::Provider(
                "plugin Responses stream is larger than allowed".into(),
            ));
        }
        match event.event.as_str() {
            "response.completed" => {
                let value: Value = serde_json::from_str(&event.data)?;
                exchange.terminal = value.get("response").cloned().map(Terminal::Completed);
            }
            "response.incomplete" => exchange.terminal = Some(Terminal::Incomplete),
            _ => {}
        }
        Ok(json!({"lines": [format!("data: {}", event.data)], "done": false}))
    }

    pub async fn complete(&self, request_id: &str, params: &Value) -> Result<Value> {
        let handle = self.get(request_id, params).await?;
        let mut exchange = handle.lock().await;
        if exchange.cancellation.is_cancelled() {
            return Err(Error::Cancelled);
        }
        let terminal = exchange.terminal.take().ok_or_else(|| {
            Error::Protocol("plugin Responses completion requires a terminal response".into())
        })?;
        exchange.lease.complete(match &terminal {
            Terminal::Completed(response) => Some(response),
            Terminal::Incomplete => None,
        });
        self.0.lock().await.remove(&key(request_id, params)?);
        Ok(Value::Null)
    }

    pub async fn close(&self, request_id: &str, params: &Value) -> Result<()> {
        self.0.lock().await.remove(&key(request_id, params)?);
        Ok(())
    }

    pub async fn remove_request(&self, request_id: &str) {
        self.0
            .lock()
            .await
            .retain(|(owner, _), _| owner != request_id);
    }

    pub async fn clear(&self) {
        self.0.lock().await.clear();
    }
}

impl HostContext {
    pub(super) async fn responses_open(&self, request_id: &str, params: Value) -> Result<Value> {
        let url = self.network_url(&params, "wss")?;
        let invocation = self
            .invocations
            .lock()
            .await
            .get(request_id)
            .cloned()
            .ok_or_else(|| {
                Error::Protocol("Responses WebSocket requires an active model invocation".into())
            })?;
        let run = invocation
            .run
            .as_ref()
            .ok_or_else(|| Error::Protocol("Responses WebSocket requires a model Run".into()))?;
        let mut headers = reqwest::header::HeaderMap::new();
        if let Some(values) = params.get("headers").and_then(Value::as_object) {
            for (name, value) in values {
                let name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
                    .map_err(|error| Error::Config(format!("invalid plugin header: {error}")))?;
                let value = value
                    .as_str()
                    .ok_or_else(|| Error::Config("plugin header must be a string".into()))?
                    .parse()
                    .map_err(|error| {
                        Error::Config(format!("invalid plugin header value: {error}"))
                    })?;
                headers.insert(name, value);
            }
        }
        let config = ProviderConfig {
            kind: ProviderKind::OpenAiResponses,
            request_url: url.into(),
            api_key: String::new(),
            custom_headers: headers,
            max_output_tokens: None,
            request_timeout: INVOCATION_TIMEOUT,
            allowed_body_fields: None,
        };
        let body: Value = serde_json::from_str(required_string(&params, "body")?)?;
        if !body.is_object() {
            return Err(Error::Protocol("Responses body must be an object".into()));
        }
        let recorder = invocation.claim_recorder();
        let (client, generation) = self
            .clients
            .websocket_client(
                INVOCATION_TIMEOUT,
                Some(
                    recorder
                        .as_ref()
                        .and_then(|r| r.connection.as_deref())
                        .unwrap_or(&crate::network::ConnectionAttempt::new(
                            Duration::from_secs(30),
                        )),
                ),
            )
            .await?;
        let deadline = tokio::time::Instant::now() + INVOCATION_TIMEOUT;
        let opened = tokio::select! {
            biased;
            _ = invocation.cancellation.cancelled() => return Err(Error::Cancelled),
            result = tokio::time::timeout_at(deadline, Lease::open(&client, &config, generation, run, body, recorder, &invocation.scope)) => {
                result.map_err(|_| Error::Provider("plugin Responses WebSocket timed out".into()))??
            }
        };
        match opened {
            OpenResult::Connected(lease) => {
                // Cleanup removes the invocation before its streams. Holding this
                // guard makes a concurrent cancellation either reject registration
                // here or remove the newly registered lease afterwards.
                let invocations = self.invocations.lock().await;
                if invocation.cancellation.is_cancelled() || !invocations.contains_key(request_id) {
                    return Err(Error::Cancelled);
                }
                let id = uuid::Uuid::new_v4().to_string();
                self.responses.0.lock().await.insert(
                    (request_id.into(), id.clone()),
                    Arc::new(Mutex::new(Exchange {
                        lease,
                        terminal: None,
                        cancellation: invocation.cancellation.clone(),
                        deadline,
                        bytes: 0,
                    })),
                );
                drop(invocations);
                Ok(json!({"streamId": id, "status": 101, "headers": {}, "websocket": true}))
            }
            OpenResult::Rejected {
                status,
                headers,
                body,
            } => {
                let headers: std::collections::BTreeMap<_, _> = headers
                    .iter()
                    .filter_map(|(name, value)| {
                        value.to_str().ok().map(|value| (name.as_str(), value))
                    })
                    .collect();
                Ok(json!({"streamId": null, "status": status, "headers": headers, "body": body}))
            }
        }
    }
}
