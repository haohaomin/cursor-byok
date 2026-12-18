//! Implements control API routing and shared state.
mod aliases;
mod channels;
pub use channels::ChannelDiscovery;
mod discovery;

use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::{
    local_app::{
        lookup_cursor_history, CursorHarness, CursorHistoryCache, CursorHistoryLookup,
        CursorHistoryTarget,
    },
    model::{
        ContentPart, CursorRunTraceArtifact, CursorRunTraceSummary, LlmCallRequest,
        LlmCallResponseChunk, LlmCallSummary, ModelConfig, ModelConfigInput, ModelInvocation,
        ModelRequest, ModelSpec, ModelType, Overview, ProjectedContent, ProjectedMessage,
        PromptSpec, ProviderType, Role,
    },
    plugin::{PluginDescriptor, PluginRegistry, PluginRuntime, PluginRuntimeStatus},
    provider::{is_valid_response_event, ModelEvent, Provider},
    store::{
        CommitSettings, CompactionSettings, CompactionSettingsUpdate, DesktopSettings,
        ExternalApiSettings, ModelTokenPricing, PortSettings, ProxySettings, ProxySettingsInput,
        StatisticsStorage, Store, TabSettings, TokenPricingSettings,
    },
    Error, Result,
};

#[derive(Clone)]
pub struct ControlService {
    store: Store,
    cursor_harness: CursorHarness,
    provider: Arc<dyn Provider>,
    plugin_runtime: PluginRuntime,
    plugins: PluginRegistry,
    clients: crate::network::NetworkClients,
    model_tests: Arc<Mutex<BTreeMap<String, CancellationToken>>>,
    plugin_install_authorizer: PluginInstallAuthorizer,
    cursor_state_db: Option<PathBuf>,
    cursor_history_cache: Arc<Mutex<CursorHistoryCache>>,
}

/// One short-lived capability is issued by the native folder picker and is
/// consumed by the matching HTTP install request. The ticket is retained for
/// an `exists` response so the explicit replacement confirmation can reuse it.
#[derive(Clone, Default)]
pub struct PluginInstallAuthorizer {
    tickets: Arc<Mutex<HashMap<String, (PathBuf, Instant)>>>,
}

impl PluginInstallAuthorizer {
    const TTL: std::time::Duration = std::time::Duration::from_secs(300);

    pub fn issue(&self, path: &Path) -> Result<String> {
        let path = path.canonicalize()?;
        let ticket = uuid::Uuid::new_v4().simple().to_string();
        let mut tickets = self
            .tickets
            .lock()
            .map_err(|_| Error::Config("plugin install authorization lock poisoned".into()))?;
        let now = Instant::now();
        tickets.retain(|_, (_, issued)| now.duration_since(*issued) <= Self::TTL);
        tickets.insert(ticket.clone(), (path, now));
        Ok(ticket)
    }

    pub(crate) fn take(&self, path: &Path, ticket: &str) -> bool {
        let Ok(path) = path.canonicalize() else {
            return false;
        };
        let Ok(mut tickets) = self.tickets.lock() else {
            return false;
        };
        let Some((expected, issued)) = tickets.remove(ticket) else {
            return false;
        };
        issued.elapsed() <= Self::TTL && expected == path
    }

    pub(crate) fn restore(&self, path: &Path, ticket: String) {
        if let Ok(path) = path.canonicalize() {
            if let Ok(mut tickets) = self.tickets.lock() {
                tickets.insert(ticket, (path, Instant::now()));
            }
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct DiscoveredModels {
    pub models: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct LegacyModelImportResult {
    pub imported: usize,
    pub skipped: usize,
    pub total: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct LegacyModelImportPreview {
    pub source: String,
    pub total: usize,
    pub new_models: usize,
    pub existing_models: usize,
    pub models: Vec<LegacyModelImportPreviewItem>,
}

#[derive(Clone, Debug, Serialize)]
pub struct LegacyModelImportPreviewItem {
    pub model_hash: String,
    pub display_name: String,
    pub model_id: String,
    #[serde(rename = "type")]
    pub model_type: ModelType,
    pub existing: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ModelDiscoveryInput {
    #[serde(rename = "type")]
    pub model_type: ModelType,
    pub base_url: String,
    pub api_key: String,
    #[serde(default)]
    pub custom_headers_enabled: bool,
    #[serde(default = "empty_json_object")]
    pub custom_headers: serde_json::Value,
}

fn empty_json_object() -> serde_json::Value {
    serde_json::json!({})
}

fn empty_json_object_ref() -> &'static serde_json::Value {
    static EMPTY: std::sync::OnceLock<serde_json::Value> = std::sync::OnceLock::new();
    EMPTY.get_or_init(empty_json_object)
}

#[derive(Clone, Debug, Serialize)]
pub struct ModelConnectivityResult {
    pub duration_ms: u64,
    pub first_valid_response_ms: Option<u64>,
    pub output_tokens: u64,
    pub tokens_per_second: f64,
    pub tokens_estimated: bool,
    pub output: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct CallDetail {
    pub call: CallSummary,
    pub request: Option<LlmCallRequest>,
    pub response_chunks: Vec<LlmCallResponseChunk>,
    pub cursor_trace: Option<CursorTraceDetail>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CallSummary {
    #[serde(flatten)]
    pub call: LlmCallSummary,
    pub alias: Option<crate::model::ModelAliasCall>,
    pub call_kind: &'static str,
    pub route: &'static str,
}

#[derive(Clone, Debug, Serialize)]
pub struct CursorTraceDetail {
    pub trace: CursorRunTraceSummary,
    pub artifacts: Vec<CursorTraceArtifactDetail>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CursorTraceArtifactDetail {
    pub seq: i64,
    pub artifact_type: String,
    pub source: String,
    pub metadata: serde_json::Value,
    pub created_at_ms: i64,
    pub byte_count: usize,
    pub encoding: &'static str,
    pub data: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub struct ObservabilitySettings {
    pub detailed: bool,
}

impl ControlService {
    pub fn new(
        store: Store,
        provider: Arc<dyn Provider>,
        plugin_runtime: PluginRuntime,
        plugins: PluginRegistry,
        clients: crate::network::NetworkClients,
    ) -> Result<Self> {
        Ok(Self {
            cursor_harness: CursorHarness::new(store.clone())?,
            store,
            provider,
            plugin_runtime,
            plugins,
            clients,
            model_tests: Arc::new(Mutex::new(BTreeMap::new())),
            plugin_install_authorizer: PluginInstallAuthorizer::default(),
            cursor_state_db: None,
            cursor_history_cache: Arc::new(Mutex::new(CursorHistoryCache::default())),
        })
    }

    pub fn with_cursor_state_db(mut self, path: PathBuf) -> Self {
        self.cursor_state_db = Some(path);
        self
    }

    fn cursor_state_db_path(&self) -> Result<PathBuf> {
        match &self.cursor_state_db {
            Some(path) => Ok(path.clone()),
            None => crate::local_app::cursor_state_db_path(),
        }
    }

    pub fn cursor_harness(&self) -> &CursorHarness {
        &self.cursor_harness
    }

    pub fn plugin_install_authorizer(&self) -> PluginInstallAuthorizer {
        self.plugin_install_authorizer.clone()
    }

    pub async fn install_plugin(
        &self,
        path: std::path::PathBuf,
        replacement_id: Option<String>,
    ) -> Result<crate::plugin::InstallPluginResponse> {
        self.plugins.install_plugin(path, replacement_id).await
    }

    pub async fn plugins(&self) -> Vec<PluginDescriptor> {
        self.plugins.plugins().await
    }

    pub async fn plugin_oauth_begin(
        &self,
        plugin_id: &str,
        resource_type: &str,
        method_id: &str,
    ) -> Result<crate::plugin::OAuthBeginResponse> {
        self.plugins
            .oauth_begin(plugin_id, resource_type, method_id)
            .await
    }

    pub async fn plugin_oauth_poll(
        &self,
        session_id: &str,
    ) -> Result<crate::plugin::OAuthPollResponse> {
        self.plugins.oauth_poll(session_id).await
    }

    pub async fn plugin_import(
        &self,
        plugin_id: &str,
        resource_type: &str,
        files: serde_json::Value,
    ) -> Result<crate::plugin::ImportResponse> {
        self.plugins
            .import_resources(plugin_id, resource_type, files)
            .await
    }

    pub async fn plugin_export_resources(
        &self,
        plugin_id: &str,
        resource_type: &str,
    ) -> Result<serde_json::Value> {
        self.plugins
            .export_resources(plugin_id, resource_type)
            .await
    }

    pub async fn plugin_set_resource_enabled(
        &self,
        plugin_id: &str,
        resource_type: &str,
        resource_id: &str,
        enabled: bool,
    ) -> Result<()> {
        self.plugins
            .set_resource_enabled(plugin_id, resource_type, resource_id, enabled)
            .await
    }

    pub async fn plugin_set_resource_selection(
        &self,
        plugin: &str,
        kind: &str,
        id: &str,
    ) -> Result<()> {
        self.plugins.set_resource_selection(plugin, kind, id).await
    }

    pub async fn plugin_set_resource_auto_switch(
        &self,
        plugin: &str,
        kind: &str,
        enabled: bool,
    ) -> Result<()> {
        self.plugins
            .set_resource_auto_switch(plugin, kind, enabled)
            .await
    }

    pub async fn plugin_refresh_resource(
        &self,
        plugin_id: &str,
        resource_type: &str,
        resource_id: &str,
    ) -> Result<()> {
        self.plugins
            .refresh_resource(plugin_id, resource_type, resource_id)
            .await
    }

    pub async fn plugin_resource_action(
        &self,
        plugin_id: &str,
        resource_type: &str,
        resource_id: &str,
        action_id: &str,
        input: serde_json::Value,
    ) -> Result<serde_json::Value> {
        self.plugins
            .resource_action(plugin_id, resource_type, resource_id, action_id, input)
            .await
    }

    pub async fn plugin_set_daily_action_enabled(
        &self,
        plugin: &str,
        kind: &str,
        id: &str,
        action: &str,
        enabled: bool,
    ) -> Result<serde_json::Value> {
        Ok(serde_json::to_value(
            self.plugins
                .set_daily_action_enabled(plugin, kind, id, action, enabled)
                .await?,
        )?)
    }

    pub async fn plugin_delete_resource(
        &self,
        plugin_id: &str,
        resource_type: &str,
        resource_id: &str,
    ) -> Result<()> {
        self.plugins
            .delete_resource(plugin_id, resource_type, resource_id)
            .await
    }

    pub async fn plugin_sync_models(&self, plugin_id: &str, provider_id: &str) -> Result<usize> {
        self.plugins.sync_models(plugin_id, provider_id).await
    }

    pub async fn plugin_set_model_enabled(
        &self,
        plugin_id: &str,
        provider_id: &str,
        model_id: &str,
        enabled: bool,
    ) -> Result<()> {
        self.plugins
            .set_model_enabled(plugin_id, provider_id, model_id, enabled)
            .await
    }

    pub async fn remove_plugin_configuration(&self, plugin_id: &str) -> Result<()> {
        self.plugins.remove(plugin_id).await
    }

    pub fn plugin_runtime_status(&self) -> PluginRuntimeStatus {
        self.plugin_runtime.status()
    }

    pub async fn initialize_plugin_runtime(&self) -> Result<PluginRuntimeStatus> {
        self.plugins.initialize_runtime().await
    }

    pub async fn reset_plugins(&self) -> Result<PluginRuntimeStatus> {
        self.plugins.reset().await
    }

    pub fn cancel_plugin_runtime_initialization(&self) -> PluginRuntimeStatus {
        self.plugin_runtime.cancel_initialization()
    }

    pub async fn models(&self) -> Result<Vec<ModelConfig>> {
        self.store.models().await
    }

    pub async fn overview(
        &self,
        start_ms: Option<i64>,
        end_ms: Option<i64>,
        model_hashes: Option<&str>,
        bucket_ms: Option<i64>,
    ) -> Result<Overview> {
        self.store
            .overview(start_ms, end_ms, model_hashes, bucket_ms)
            .await
    }

    pub async fn create_models(&self, models: &[ModelConfigInput]) -> Result<Vec<ModelConfig>> {
        self.store.create_models(models).await
    }

    pub async fn reorder_models(&self, model_hashes: &[String]) -> Result<Vec<ModelConfig>> {
        self.store.reorder_models(model_hashes).await
    }

    pub async fn delete_model(&self, model_hash: &str) -> Result<()> {
        self.store.delete_model(model_hash).await
    }

    pub async fn update_model(
        &self,
        model_hash: &str,
        input: &ModelConfigInput,
    ) -> Result<ModelConfig> {
        self.store.update_model(model_hash, input).await
    }

    pub async fn test_model(
        &self,
        model_hash: &str,
        test_id: &str,
    ) -> Result<ModelConnectivityResult> {
        let cancellation = CancellationToken::new();
        let cancellation = {
            let mut tests = self
                .model_tests
                .lock()
                .expect("model test registry mutex poisoned");
            tests
                .entry(test_id.to_owned())
                .or_insert_with(|| cancellation.clone())
                .clone()
        };
        let result = self.run_model_test(model_hash, cancellation).await;
        self.model_tests
            .lock()
            .expect("model test registry mutex poisoned")
            .remove(test_id);
        result
    }

    pub fn cancel_model_test(&self, test_id: &str) {
        let cancellation = {
            let mut tests = self
                .model_tests
                .lock()
                .expect("model test registry mutex poisoned");
            tests.entry(test_id.to_owned()).or_default().clone()
        };
        cancellation.cancel();
    }

    async fn run_model_test(
        &self,
        model_hash: &str,
        cancellation: CancellationToken,
    ) -> Result<ModelConnectivityResult> {
        const TEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(45);
        const TEST_PROMPT: &str = "Output the numbers 1 through 120 separated by a single space. No commas, no newlines, no explanation.";

        let call_state = Arc::new(crate::model::ModelCallState::default());
        let mut model = ModelSpec::new(model_hash);
        let mut test_timeout = TEST_TIMEOUT;
        if model_hash.starts_with(crate::alias::ALIAS_ID_PREFIX) {
            model = self
                .provider
                .resolve_model(model, "model-test", &call_state.run)
                .await?;
            let settings = self.store.alias_settings().await?;
            let candidates = call_state
                .run
                .group
                .get()
                .map_or(0, |group| group.targets.len());
            // Allow every candidate's configured first-response deadline, then
            // the ordinary time budget to finish the successful test response.
            test_timeout = test_timeout.saturating_add(std::time::Duration::from_secs(
                settings
                    .first_token_timeout_seconds
                    .saturating_mul(candidates as u64),
            ));
        } else if model_hash.starts_with(crate::plugin::ADAPTER_ID_PREFIX) {
            let descriptor = self.plugins.model_descriptor(model_hash).await?;
            model.display_name = Some(descriptor.display_name);
            model.max_output_tokens = Some(descriptor.max_output_tokens.unwrap_or(65_536));
        } else {
            let configured = self
                .store
                .model(model_hash)
                .await?
                .ok_or_else(|| Error::RunNotFound(format!("model {model_hash}")))?;
            configured.configure(&mut model);
            model.max_output_tokens = Some(configured.max_output_tokens().unwrap_or(65_536));
        }
        let call_id = format!("model-test-{}", uuid::Uuid::new_v4());
        let invocation = ModelInvocation {
            require_explicit_completion: false,
            call_state,
            call_id: call_id.clone(),
            run_id: call_id.clone(),
            conversation_id: call_id.clone(),
            prompt_cache_enabled: false,
            provider_call_index: 0,
            request: ModelRequest {
                prompt: PromptSpec {
                    instructions: "Follow the user's output format exactly.".into(),
                    tools: Vec::new(),
                },
                model,
                history: vec![ProjectedMessage {
                    message_id: "connectivity-test".into(),
                    role: Role::User,
                    content: ProjectedContent::Parts(vec![ContentPart::Text {
                        text: TEST_PROMPT.into(),
                    }]),
                }],
            },
        };
        let started = Instant::now();
        let mut first_valid_response_at = None;
        let mut output_tokens = None;
        let mut output = String::new();
        let stream = self.provider.stream(invocation, cancellation.clone());
        let completed = tokio::time::timeout(test_timeout, async {
            futures_util::pin_mut!(stream);
            let mut finished = false;
            while let Some(event) = stream.next().await {
                let event = event?;
                if first_valid_response_at.is_none() && is_valid_response_event(&event) {
                    first_valid_response_at = Some(Instant::now());
                }
                match event {
                    ModelEvent::TextDelta(delta) => {
                        output.push_str(&delta);
                    }
                    ModelEvent::Usage(usage) => {
                        if let Some(tokens) = usage.output_tokens.filter(|tokens| *tokens > 0) {
                            output_tokens = Some(
                                output_tokens.map_or(tokens, |current: u64| current.max(tokens)),
                            );
                        }
                    }
                    ModelEvent::Done(_) => finished = true,
                    _ => {}
                }
            }
            if cancellation.is_cancelled() {
                return Err(Error::Cancelled);
            }
            if !finished {
                return Err(Error::Protocol(
                    "provider stream ended without Done during connectivity test".into(),
                ));
            }
            Ok(())
        })
        .await;
        match completed {
            Ok(result) => result?,
            Err(_) => {
                cancellation.cancel();
                let message = format!(
                    "model connectivity test timed out after {} seconds",
                    test_timeout.as_secs()
                );
                self.store
                    .finish_llm_call(
                        &call_id,
                        "error",
                        None,
                        started.elapsed().as_millis().min(i64::MAX as u128) as i64,
                        Some("timeout"),
                        Some(&message),
                    )
                    .await?;
                return Err(Error::Provider(message));
            }
        }
        let elapsed = started.elapsed();
        let output = output.trim().to_string();
        if first_valid_response_at.is_none() {
            return Err(Error::Provider(
                "model connectivity test received no valid response".into(),
            ));
        }
        let tokens_estimated = output_tokens.is_none();
        let output_tokens = output_tokens.unwrap_or_else(|| estimate_output_tokens(&output));
        Ok(ModelConnectivityResult {
            duration_ms: elapsed.as_millis().min(u128::from(u64::MAX)) as u64,
            first_valid_response_ms: first_valid_response_at.map(|first| {
                first
                    .duration_since(started)
                    .as_millis()
                    .min(u128::from(u64::MAX)) as u64
            }),
            output_tokens,
            tokens_per_second: if elapsed.is_zero() {
                0.0
            } else {
                output_tokens as f64 / elapsed.as_secs_f64()
            },
            tokens_estimated,
            output,
        })
    }

    pub async fn discover_models(&self, input: &ModelDiscoveryInput) -> Result<DiscoveredModels> {
        // Discovery may carry provider-specific credential headers. Never forward
        // those to a redirect target; reuse this client across this catalog's pages.
        let client = crate::network::client_builder(&self.store)
            .await?
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        let base_url = crate::model::normalize_request_url(&input.base_url)?;
        discovery::discover_models_from_endpoint(
            &client,
            match input.model_type {
                ModelType::OpenAi => ProviderType::OpenAiResponses,
                ModelType::Anthropic => ProviderType::Anthropic,
            },
            &base_url,
            &input.api_key,
            if input.custom_headers_enabled {
                &input.custom_headers
            } else {
                empty_json_object_ref()
            },
        )
        .await
    }

    pub async fn import_v0049_models(&self) -> Result<LegacyModelImportResult> {
        let path = crate::config::v0049_config_path()?;
        let outcome = self.store.import_v0049_model_config(&path).await?;
        Ok(LegacyModelImportResult {
            imported: outcome.imported,
            skipped: outcome.skipped,
            total: outcome.total,
        })
    }

    pub async fn import_model_backup(&self, backup: &crate::model::ModelBackup) -> Result<usize> {
        self.store.import_model_backup(backup).await
    }

    pub async fn export_model_backup(&self) -> Result<crate::model::ModelBackup> {
        self.store.export_model_backup().await
    }

    pub async fn preview_v0049_models(&self) -> Result<LegacyModelImportPreview> {
        let path = crate::config::v0049_config_path()?;
        let plan = self.store.preview_v0049_model_config(&path).await?;
        let total = plan.models.len();
        let existing_models = plan.models.iter().filter(|model| model.existing).count();
        Ok(LegacyModelImportPreview {
            source: path.display().to_string(),
            total,
            new_models: total - existing_models,
            existing_models,
            models: plan
                .models
                .into_iter()
                .map(|model| LegacyModelImportPreviewItem {
                    model_hash: model.model_hash,
                    display_name: model.input.display_name,
                    model_id: model.input.model_id,
                    model_type: model.input.model_type,
                    existing: model.existing,
                })
                .collect(),
        })
    }

    pub async fn calls(&self, limit: i64) -> Result<Vec<CallSummary>> {
        let records = self.store.llm_calls(limit).await?;
        let mut aliases = self
            .store
            .alias_calls(
                &records
                    .iter()
                    .map(|call| call.call_id.as_str())
                    .collect::<Vec<_>>(),
            )
            .await?;
        let mut calls = records
            .into_iter()
            .map(|call| {
                let route = call_route(&call.run_id);
                CallSummary {
                    alias: aliases.remove(&call.call_id),
                    call,
                    call_kind: "provider_llm",
                    route,
                }
            })
            .collect::<Vec<_>>();
        calls.extend(
            self.store
                .official_cursor_traces(limit)
                .await?
                .into_iter()
                .map(official_call),
        );
        calls.sort_by_key(|call| std::cmp::Reverse(call.call.created_at_ms));
        calls.truncate(limit.clamp(1, 500) as usize);
        Ok(calls)
    }

    pub async fn call(&self, call_id: &str) -> Result<CallDetail> {
        if let Some(call) = self.store.llm_call(call_id).await? {
            let cursor_trace = self.cursor_trace_detail(&call.run_id).await?;
            let route = call_route(&call.run_id);
            return Ok(CallDetail {
                request: self.store.llm_call_request(call_id).await?,
                response_chunks: self.store.llm_call_chunks(call_id).await?,
                call: CallSummary {
                    alias: self.store.alias_calls(&[call_id]).await?.remove(call_id),
                    call,
                    call_kind: "provider_llm",
                    route,
                },
                cursor_trace,
            });
        }
        let request_id = call_id.strip_prefix("cursor:").unwrap_or(call_id);
        let trace = self
            .store
            .cursor_trace(request_id)
            .await?
            .filter(|trace| trace.route == "cursor_official")
            .ok_or_else(|| Error::RunNotFound(format!("call {call_id}")))?;
        Ok(CallDetail {
            call: official_call(trace.clone()),
            request: None,
            response_chunks: Vec::new(),
            cursor_trace: Some(self.cursor_trace_detail_from(trace).await?),
        })
    }

    pub(crate) async fn cursor_history(&self, call_id: &str) -> Result<CursorHistoryLookup> {
        let call = self
            .store
            .llm_call(call_id)
            .await?
            .ok_or_else(|| Error::RunNotFound(format!("call {call_id}")))?;
        let (has_request, has_response) = self.store.llm_call_detail_presence(call_id).await?;
        let request_missing = !has_request;
        let response_missing = !has_response;
        if !request_missing && !response_missing {
            return Ok(CursorHistoryLookup::byok_available());
        }

        let lookup_started = Instant::now();
        let cached = self
            .cursor_history_cache
            .lock()
            .ok()
            .and_then(|mut cache| cache.get(call_id));
        let mut lookup = match cached {
            Some(value) => value,
            None => {
                let cursor_request_id = self.store.run_cursor_request_id(&call.run_id).await?;
                let sibling_call_starts_ms = self
                    .store
                    .llm_run_calls(&call.run_id)
                    .await?
                    .into_iter()
                    .map(|call| call.created_at_ms)
                    .collect();
                let target = CursorHistoryTarget {
                    conversation_id: call.conversation_id.clone(),
                    cursor_request_id,
                    provider_call_index: call.provider_call_index,
                    call_created_at_ms: call.created_at_ms,
                    sibling_call_starts_ms,
                };
                let value = match self.cursor_state_db_path() {
                    Ok(path) => lookup_cursor_history(&path, target).await,
                    Err(_) => CursorHistoryLookup::unavailable(
                        crate::local_app::CursorHistoryReason::DatabaseMissing,
                    ),
                };
                if let Ok(mut cache) = self.cursor_history_cache.lock() {
                    cache.insert(call_id.to_owned(), lookup_started, value.clone());
                }
                value
            }
        };
        if !request_missing {
            lookup.request = None;
        }
        if !response_missing {
            lookup.response = None;
        }
        Ok(lookup)
    }

    async fn cursor_trace_detail(&self, request_id: &str) -> Result<Option<CursorTraceDetail>> {
        let Some(trace) = self.store.cursor_trace(request_id).await? else {
            return Ok(None);
        };
        Ok(Some(self.cursor_trace_detail_from(trace).await?))
    }

    async fn cursor_trace_detail_from(
        &self,
        trace: CursorRunTraceSummary,
    ) -> Result<CursorTraceDetail> {
        let artifacts = self
            .store
            .cursor_trace_artifacts(&trace.request_id)
            .await?
            .into_iter()
            .map(cursor_artifact)
            .collect();
        Ok(CursorTraceDetail { trace, artifacts })
    }

    pub async fn observability(&self) -> Result<ObservabilitySettings> {
        Ok(ObservabilitySettings {
            detailed: self.store.detailed_logging().await?,
        })
    }

    pub async fn set_observability(
        &self,
        settings: ObservabilitySettings,
    ) -> Result<ObservabilitySettings> {
        self.store.set_detailed_logging(settings.detailed).await?;
        Ok(settings)
    }

    pub async fn ports(&self) -> Result<PortSettings> {
        self.store.port_settings().await
    }

    pub(crate) async fn app_api_config(&self) -> Result<crate::store::AppApiConfig> {
        self.store.app_api_config().await
    }

    pub async fn app_api_settings(&self) -> Result<crate::store::AppApiSettings> {
        self.store.app_api_settings().await
    }

    pub async fn set_app_api_settings(
        &self,
        settings: crate::store::AppApiSettingsInput,
    ) -> Result<crate::store::AppApiSettings> {
        self.store.set_app_api_settings(settings).await
    }

    pub async fn external_api_settings(&self) -> Result<ExternalApiSettings> {
        self.store.external_api_settings().await
    }

    pub async fn set_external_api_settings(
        &self,
        settings: ExternalApiSettings,
    ) -> Result<ExternalApiSettings> {
        self.store.set_external_api_settings(settings).await
    }

    pub async fn set_ports(&self, settings: PortSettings) -> Result<PortSettings> {
        self.store.set_port_settings(settings).await?;
        Ok(settings)
    }

    pub async fn statistics_storage(&self) -> Result<StatisticsStorage> {
        self.store.statistics_storage().await
    }

    pub async fn clear_statistics_storage(&self) -> Result<StatisticsStorage> {
        self.store.clear_statistics_storage().await
    }

    pub async fn clear_all_statistics_storage(&self) -> Result<StatisticsStorage> {
        self.store.clear_all_statistics_storage().await
    }

    pub async fn proxy_settings(&self) -> Result<ProxySettings> {
        self.store.proxy_settings().await
    }

    pub async fn set_proxy_settings(&self, settings: ProxySettingsInput) -> Result<ProxySettings> {
        if settings.mode.is_custom() {
            let local_proxy_port = match self.cursor_harness.proxy_port().await {
                Some(port) => port,
                None => self.store.port_settings().await?.proxy_port,
            };
            crate::network::reject_self_proxy(&settings.address, local_proxy_port)?;
        }
        let settings = self.store.set_proxy_settings(settings).await?;
        self.clients.invalidate().await;
        Ok(settings)
    }

    pub async fn tab_settings(&self) -> Result<TabSettings> {
        self.store.tab_settings().await
    }

    pub async fn set_tab_settings(&self, settings: TabSettings) -> Result<TabSettings> {
        self.cursor_harness.set_tab_settings(settings).await
    }

    pub async fn cursor_prompt_settings(
        &self,
    ) -> Result<crate::cursor::prompting::CursorPromptSettings> {
        self.store.cursor_prompt_settings().await
    }

    pub async fn set_cursor_prompt_settings(
        &self,
        settings: crate::cursor::prompting::CursorPromptSettings,
    ) -> Result<crate::cursor::prompting::CursorPromptSettings> {
        self.store.set_cursor_prompt_settings(settings).await
    }

    pub async fn compaction_settings(&self) -> Result<CompactionSettings> {
        self.store.compaction_settings().await
    }

    pub async fn image_generation_settings(&self) -> Result<crate::store::ImageGenerationSettings> {
        self.store.image_generation_settings().await
    }

    pub async fn set_image_generation_settings(
        &self,
        settings: crate::store::ImageGenerationSettings,
    ) -> Result<crate::store::ImageGenerationSettings> {
        self.store.set_image_generation_settings(settings).await
    }

    pub async fn set_compaction_settings(
        &self,
        settings: CompactionSettingsUpdate,
    ) -> Result<CompactionSettings> {
        self.store.set_compaction_settings(settings).await
    }

    pub async fn claim_update_notice(&self, version: &str) -> Result<bool> {
        self.store.claim_update_notice(version).await
    }

    pub async fn theme_preference(&self) -> Result<crate::store::ThemePreference> {
        self.store.theme_preference().await
    }

    pub async fn set_theme_preference(
        &self,
        theme: crate::store::ThemePreference,
    ) -> Result<crate::store::ThemePreference> {
        self.store.set_theme_preference(theme).await
    }

    pub async fn desktop_settings(&self) -> Result<DesktopSettings> {
        self.store.desktop_settings().await
    }

    pub async fn set_desktop_settings(&self, settings: DesktopSettings) -> Result<()> {
        self.store.set_desktop_settings(settings).await
    }

    pub async fn commit_settings(&self) -> Result<CommitSettings> {
        self.store.commit_settings().await
    }

    pub async fn set_commit_settings(&self, settings: CommitSettings) -> Result<CommitSettings> {
        self.store.set_commit_settings(settings).await
    }

    pub async fn pricing_settings(&self) -> Result<TokenPricingSettings> {
        self.store.pricing_settings().await
    }

    pub async fn set_pricing_settings(
        &self,
        settings: TokenPricingSettings,
    ) -> Result<TokenPricingSettings> {
        self.store.set_pricing_settings(settings).await
    }

    pub async fn model_pricing_settings(&self) -> Result<Vec<ModelTokenPricing>> {
        self.store.model_pricing_settings().await
    }

    pub async fn set_model_pricing_settings(
        &self,
        settings: Vec<ModelTokenPricing>,
    ) -> Result<Vec<ModelTokenPricing>> {
        self.store.set_model_pricing_settings(settings).await
    }
}

fn call_route(run_id: &str) -> &'static str {
    if run_id.starts_with("external-api:") {
        "external_api"
    } else {
        "local_byok"
    }
}

fn official_call(trace: CursorRunTraceSummary) -> CallSummary {
    let model_id = trace.model_id.clone().unwrap_or_else(|| "Cursor".into());
    let ttfb = trace
        .first_response_at_ms
        .map(|value| (value - trace.received_at_ms).max(0));
    let duration = trace
        .finished_at_ms
        .map(|value| (value - trace.received_at_ms).max(0));
    let error = trace.error_message.clone();
    CallSummary {
        alias: None,
        call: LlmCallSummary {
            call_id: format!("cursor:{}", trace.request_id),
            run_id: trace.request_id.clone(),
            conversation_id: trace
                .conversation_id
                .clone()
                .unwrap_or_else(|| trace.request_id.clone()),
            provider_call_index: 0,
            model_hash: None,
            provider_type: "cursor-official".into(),
            provider_url: "https://api2.cursor.sh".into(),
            request_type: "cursor-run-sse".into(),
            request_url: "https://api2.cursor.sh/agent.v1.AgentService/RunSSE".into(),
            model_id: model_id.clone(),
            display_name: model_id,
            reasoning_effort: None,
            fast: None,
            status: trace.status.clone(),
            finish_reason: None,
            created_at_ms: trace.received_at_ms,
            request_started_at_ms: Some(trace.received_at_ms),
            response_headers_at_ms: trace.first_response_at_ms,
            first_event_at_ms: trace.first_response_at_ms,
            first_text_at_ms: None,
            first_valid_response_at_ms: None,
            finished_at_ms: trace.finished_at_ms,
            queue_ms: None,
            ttfb_ms: ttfb,
            ttft_ms: None,
            ttfr_ms: None,
            duration_ms: duration,
            input_tokens: None,
            output_tokens: None,
            total_tokens: None,
            cache_read_tokens: None,
            cache_write_tokens: None,
            reasoning_tokens: None,
            usage: None,
            message_count: 0,
            tool_count: 0,
            request_bytes: Some(trace.request_bytes),
            response_bytes: trace.response_bytes,
            stream_event_count: trace.response_event_count,
            http_status: trace.http_status,
            error_kind: error.as_ref().map(|_| "cursor_official".into()),
            error_message: error,
            detailed: true,
        },
        call_kind: "cursor_official",
        route: "cursor_official",
    }
}

fn cursor_artifact(artifact: CursorRunTraceArtifact) -> CursorTraceArtifactDetail {
    let byte_count = artifact.data.len();
    let (encoding, data) = match readable_utf8(&artifact.data) {
        Some(value) => ("utf8", value.into()),
        None => ("base64", STANDARD.encode(&artifact.data)),
    };
    CursorTraceArtifactDetail {
        seq: artifact.seq,
        artifact_type: artifact.artifact_type,
        source: artifact.source,
        metadata: artifact.metadata,
        created_at_ms: artifact.created_at_ms,
        byte_count,
        encoding,
        data,
    }
}

fn readable_utf8(data: &[u8]) -> Option<&str> {
    let value = std::str::from_utf8(data).ok()?;
    value
        .chars()
        .all(|character| !character.is_control() || matches!(character, '\n' | '\r' | '\t'))
        .then_some(value)
}

fn estimate_output_tokens(output: &str) -> u64 {
    let words = output.split_whitespace().count() as u64;
    if words > 0 {
        words
    } else if output.is_empty() {
        0
    } else {
        (output.chars().count() as u64).div_ceil(4)
    }
}
