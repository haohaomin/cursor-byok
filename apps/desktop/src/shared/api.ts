import type { ThemeId } from "./theme/theme";
import type { CommitPromptLocale, Locale } from "../i18n/runtime";

export type ModelType = "openai" | "anthropic";

export interface Model {
  model_hash: string;
  sort_order: number;
  display_name: string;
  group_name: string | null;
  type: ModelType;
  base_url: string;
  use_full_url: boolean;
  api_key: string;
  tooltip_data: string;
  model_id: string;
  reasoning_effort: string | null;
  openai_endpoint: string;
  openai_extra_params_enabled: boolean;
  openai_extra_params: Record<string, unknown>;
  custom_headers_enabled: boolean;
  strip_images: boolean;
  custom_headers: Record<string, string>;
  anthropic_extra_params_enabled: boolean;
  anthropic_extra_params: Record<string, unknown>;
  context_window_tokens: number | null;
  max_completion_tokens: number | null;
  anthropic_max_tokens: number | null;
  anthropic_thinking_effort: string | null;
  thinking_budget_tokens: number | null;
  system_prompt_enabled: boolean;
  system_prompt: string;
  system_prompt_position: "before" | "after";
  created_at_ms: number;
  updated_at_ms: number;
}

export interface ModelInput {
  sort_order: number;
  display_name: string;
  group_name: string | null;
  type: ModelType;
  base_url: string;
  use_full_url: boolean;
  api_key: string;
  tooltip_data: string;
  model_id: string;
  reasoning_effort: string | null;
  openai_endpoint: string;
  openai_extra_params_enabled: boolean;
  openai_extra_params: Record<string, unknown>;
  custom_headers_enabled: boolean;
  strip_images: boolean;
  custom_headers: Record<string, string>;
  anthropic_extra_params_enabled: boolean;
  anthropic_extra_params: Record<string, unknown>;
  context_window_tokens: number | null;
  max_completion_tokens: number | null;
  anthropic_max_tokens: number | null;
  anthropic_thinking_effort: string | null;
  thinking_budget_tokens: number | null;
  system_prompt_enabled: boolean;
  system_prompt: string;
  system_prompt_position: "before" | "after";
}

export interface ModelDiscoveryInput {
  type: ModelType;
  base_url: string;
  api_key: string;
  custom_headers_enabled: boolean;
  custom_headers: Record<string, string>;
}

export interface LegacyModelImportPreviewItem {
  row_id: number;
  display_name: string;
  model_id: string;
  type: ModelType;
  existing: boolean;
}

export interface LegacyModelImportPreview {
  source: string;
  preview_ticket: string;
  total: number;
  new_models: number;
  existing_models: number;
  models: LegacyModelImportPreviewItem[];
}

export interface LegacyModelImportResult {
  imported: number;
  skipped: number;
  total: number;
}

export type CursorPromptMode = "agent" | "ask" | "plan" | "debug" | "multitask" | "subagent" | "compaction";
export interface CursorPromptSettings {
  enabled: boolean;
  common_prefix: string;
  modes: Partial<Record<CursorPromptMode, string>>;
}
export interface CursorPromptView {
  settings: CursorPromptSettings;
  defaults: Record<CursorPromptMode, string>;
  max_document_bytes: number;
}

export type ModelChannelInput = Pick<ModelInput, "type" | "base_url" | "use_full_url" | "api_key" | "openai_endpoint" | "custom_headers_enabled" | "custom_headers"> & { name: string };
export type ModelChannel = ModelChannelInput & { id: string; sort_order: number; model_hashes: string[]; created_at_ms: number; updated_at_ms: number };
export type ModelChannelSelection = { mode: "all" } | { mode: "none" } | { mode: "channel"; channel_id: string };
export type ModelChannelCatalog = { channels: ModelChannel[]; selection: ModelChannelSelection };
export type ChannelDiscovery = { models: string[]; elapsed_ms: number };
export interface ModelBackup {
  format: "cursor-byok-models";
  version: 2;
  models: ModelInput[];
  channels: (ModelChannelInput & { id: string; model_hashes: string[] })[];
  selection: ModelChannelSelection;
}

export interface ModelConnectivityResult {
  duration_ms: number;
  first_valid_response_ms: number | null;
  output_tokens: number;
  tokens_per_second: number;
  tokens_estimated: boolean;
  output: string;
}

export type AliasSource =
  | { type: "api"; model_hash: string | null }
  | { type: "plugin"; model_id: string };
export interface AliasTarget {
  id: string;
  source: AliasSource;
  enabled: boolean;
}
export interface AliasInput {
  display_name: string;
  description: string;
  enabled: boolean;
  sticky: boolean;
  return_mode: "new_sessions" | "immediate";
  targets: Array<Partial<AliasTarget> & { source: AliasSource; enabled: boolean }>;
}
export interface Alias extends Omit<AliasInput, "targets"> {
  id: string;
  sort_order: number;
  created_at_ms: number;
  updated_at_ms: number;
  targets: AliasTarget[];
}
export interface AliasSettings {
  rate_limit_seconds: number;
  transient_seconds: number;
  authorization_seconds: number;
  connect_timeout_seconds: number;
  first_token_timeout_seconds: number;
}

export type AliasSettingsPatch = Partial<AliasSettings>;

export const ALIAS_TIMING_RANGES = {
  rate_limit_seconds: [1, 2_592_000],
  transient_seconds: [1, 2_592_000],
  authorization_seconds: [600, 2_592_000],
  connect_timeout_seconds: [1, 86_400],
  first_token_timeout_seconds: [1, 86_400],
} as const satisfies Record<keyof AliasSettings, readonly [number, number]>;

export function isAliasSettingsPatch(value: unknown): value is AliasSettingsPatch {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, seconds]) => {
    if (!Object.hasOwn(ALIAS_TIMING_RANGES, key) || typeof seconds !== "number" || !Number.isInteger(seconds)) return false;
    const [min, max] = ALIAS_TIMING_RANGES[key as keyof AliasSettings];
    return seconds >= min && seconds <= max;
  });
}

export type CaState = "missing" | "untrusted" | "ready" | "invalid";
export type IntegrationState = "disabled" | "enabled" | "degraded";
export interface CursorHarnessStatus {
  platform: string;
  ca: CaState;
  configured_models: number;
  enabled_models: number;
  integration: IntegrationState;
  settings_applied: boolean;
  proxy_url: string | null;
  ca_install_command: string | null;
}

export interface PortSettings {
  proxy_port: number;
  service_port: number;
}

export type AppApiAuthMethod = "bearer" | "x_api_key";

export interface McpBackend {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  has_token: boolean;
}
export interface McpBackendInput { id?: string; name: string; url: string; enabled: boolean; token?: string }
export interface McpSettings { revision: string; enabled: boolean; backends: McpBackend[] }
export interface McpSettingsInput { revision: string; enabled: boolean; rotate_token?: boolean; backends: McpBackendInput[] }
export interface McpConnectionResult { serverName: string; tools?: { name: string }[]; error?: string }

export interface AppApiSettings {
  enabled: boolean;
  auth_required: boolean;
  auth_method: AppApiAuthMethod;
  has_api_key: boolean;
}

export interface ImageGenerationSettings {
  enabled: boolean;
  output_directory: string;
  keep_originals: boolean;
}

export interface AppApiSettingsInput {
  enabled: boolean;
  auth_required: boolean;
  auth_method: AppApiAuthMethod;
  api_key?: string;
}

export interface ExternalApiSettings {
  enabled: boolean;
  api_key: string;
}

export interface ConversationStorage {
  conversation_count: number;
  checkpoint_count: number;
  content_bytes: number;
  last_checkpoint: number;
  ticket: string;
}

export interface StatisticsStorage {
  call_count: number;
  trace_count: number;
}

export type StatisticsStorageScope = "details" | "all";

export type ProxyMode = "default" | "custom";

export interface ProxySettings {
  mode: ProxyMode;
  address: string;
  auth_enabled: boolean;
  username: string;
  has_password: boolean;
}

export interface ProxySettingsInput {
  mode: ProxyMode;
  address: string;
  auth_enabled: boolean;
  username: string;
  password?: string;
}

export type TabMode = "public" | "direct" | "custom";

export interface TabSettings {
  mode: TabMode;
  address: string;
}

export type CompactionPromptFiles = { directory: string; files: string[] };

export interface CompactionSettings {
  auto_compaction_prompt_file: string;
  auto_compaction_timeout_secs: number;
  auto_compaction_output_tokens: number;
  auto_compaction_reserve_tokens: number | null;
}

export interface DesktopSettings {
  silent_start: boolean;
  show_dock_icon: boolean;
}

export type DesktopSettingsPatch = Partial<DesktopSettings>;

export interface CommitSettings {
  model_id: string;
  prompt: string;
  prompt_locale: CommitPromptLocale;
}

export type CommitSettingsPatch = Partial<CommitSettings>;

export interface CommitSettingsView extends CommitSettings {
  default_prompt: string;
}

export interface TokenPricingSettings {
  input_per_million: number;
  output_per_million: number;
  cache_read_per_million: number;
  cache_write_per_million: number;
}

export interface ModelTokenPricing extends TokenPricingSettings {
  model_hash: string;
}

export interface TokenPricingSnapshot {
  global: TokenPricingSettings;
  models: ModelTokenPricing[];
}

export type PluginRuntimeState = "uninitialized" | "initializing" | "ready" | "failed" | "unsupported";
export type PluginRuntimePhase = "checking" | "downloading" | "verifying" | "installing" | "validating";

export interface PluginRuntimeStatus {
  state: PluginRuntimeState;
  version: string;
  target: string | null;
  phase: PluginRuntimePhase | null;
  downloaded_bytes: number;
  total_bytes: number | null;
  error: string | null;
}

export type PluginInstallResult =
  | { status: "installed"; id: string; name: string; replaced: boolean }
  | { status: "exists"; id: string; name: string; ticket: string }
  | { status: "busy" };

export interface PluginDirectorySelection {
  path: string;
  ticket: string;
}

/** 插件提供的显示文本:纯字符串或 locale → 文本映射。 */
export type PluginLocalizedText = string | Record<string, string>;

export function pluginText(value: PluginLocalizedText | null | undefined, locale: string): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  const entries = Object.entries(value);
  const exact = (tag: string) =>
    value[tag] ?? entries.find(([key]) => key.toLowerCase() === tag.toLowerCase())?.[1];
  const preferred = exact(locale);
  if (preferred) return preferred;
  const language = locale.split("-")[0].toLowerCase();
  for (const [key, text] of entries) {
    const normalized = key.toLowerCase();
    if (normalized === language || normalized.startsWith(`${language}-`)) return text;
  }
  return exact("en-US") ?? exact("en") ?? entries[0]?.[1] ?? "";
}

export interface PluginResourceState {
  status: "ready" | "cooling" | "invalid";
  retryAtMs?: number | null;
  message?: string | null;
}

export interface PluginResourceMetric {
  id: string;
  label: PluginLocalizedText;
  unit: "percent" | "count";
  value: number;
  resetAtMs?: number | null;
  nextExpiryAtMs?: number | null;
}

export interface PluginResourceView {
  id: string;
  enabled: boolean;
  state: PluginResourceState;
  displayName: string;
  description: PluginLocalizedText | null;
  metrics: PluginResourceMetric[];
  createdAtMs: number;
  automations: Record<string, PluginDailyActionState>;
}

export interface PluginDailyActionState {
  enabled: boolean | null;
  lastSuccessDate: string | null;
  nextAttemptAtMs: number | null;
  lastRunAtMs: number | null;
  lastRunSucceeded: boolean | null;
}

export interface PluginAddMethod {
  type: "oauth2.0" | "oauth2.authorization-code";
  id: string;
  displayName: PluginLocalizedText;
  description: PluginLocalizedText | null;
  callback?: { port: number | null; path: string | null };
}

export interface PluginImportDescriptor {
  displayName: PluginLocalizedText;
  description: PluginLocalizedText | null;
  accept: string[];
  multiple: boolean;
}

export interface PluginResourceAction {
  id: string;
  displayName: PluginLocalizedText;
  description: PluginLocalizedText | null;
  target: "resource" | "card";
  destructive: boolean;
  automation: { kind: "daily"; defaultEnabled: boolean; hidden: boolean } | null;
}

export interface PluginResourceActionField {
  id: string;
  label: PluginLocalizedText;
  value: string;
}

export interface PluginResourceActionCard {
  id: string;
  title: PluginLocalizedText;
  status: PluginLocalizedText | null;
  grantedAtMs: number | null;
  expiresAtMs: number | null;
  fields: PluginResourceActionField[];
}

export interface PluginResourceActionResult {
  title: PluginLocalizedText;
  description: PluginLocalizedText | null;
  cards: PluginResourceActionCard[];
}

export interface PluginResourceDescriptor {
  type: string;
  displayName: PluginLocalizedText;
  add: PluginAddMethod[];
  import: PluginImportDescriptor | null;
  canRefresh: boolean;
  canExport: boolean;
  canRemove: boolean;
  selection: { resourceId: string | null; autoSwitch: boolean } | null;
  actions: PluginResourceAction[];
  resources: PluginResourceView[];
}

export interface PluginModelDescriptor {
  id: string;
  pluginId: string;
  pluginName: string;
  providerId: string;
  modelId: string;
  displayName: string;
  description: string | null;
  icon: string;
  providerType: string;
  maxOutputTokens: number | null;
  images: boolean;
  enabled: boolean;
}

export interface PluginProviderDescriptor {
  id: string;
  pluginId: string;
  displayName: PluginLocalizedText;
  description: PluginLocalizedText | null;
  providerType: string;
  resourceType: string | null;
  hasModels: boolean;
  configured: boolean;
  models: PluginModelDescriptor[];
}

export interface PluginDescriptor {
  id: string;
  name: string;
  version: string;
  author: string | null;
  icon: string;
  providers: PluginProviderDescriptor[];
  resources: PluginResourceDescriptor[];
}

export interface PluginOAuthBegin {
  sessionId: string;
  userCode: string | null;
  verificationUrl: string;
  verificationUrlComplete: string | null;
  expiresAtMs: number;
  pollIntervalMs: number;
}

export type PluginOAuthPoll =
  | { status: "pending"; pollIntervalMs: number }
  | { status: "completed"; added: number; updated: number; modelSyncError: string | null }
  | { status: "denied"; message: string | null }
  | { status: "failed"; message: string };

export interface PluginImportFile {
  name: string;
  content: string;
}

export interface PluginImportResult {
  added: number;
  updated: number;
  warnings: string[];
  modelSyncError: string | null;
}

export function configuredPluginModels(plugins: PluginDescriptor[]): PluginModelDescriptor[] {
  return plugins.flatMap((plugin) =>
    plugin.providers.flatMap((provider) => provider.configured ? provider.models.filter((model) => model.enabled) : []));
}

export interface OverviewMetrics {
  llm_calls: number;
  successful_calls: number;
  failed_calls: number;
  token_usage: number;
  prompt_tokens: number;
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
}

export type TokenUsageGranularity = "minute" | "hour" | "day";

export interface OverviewTokenUsageBucket {
  bucket_start_ms: number;
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
}

export interface ModelUsage {
  model_hash: string | null;
  model_id: string;
  display_name: string;
  provider_type: string;
  provider_url: string;
  metrics: OverviewMetrics;
}

export interface Overview {
  metrics: OverviewMetrics;
  model_usage: ModelUsage[];
  token_usage_granularity: TokenUsageGranularity;
  token_usage_series: OverviewTokenUsageBucket[];
}

export interface LlmCall {
  alias: AliasCall | null;
  call_kind: "provider_llm" | "cursor_official";
  route: "local_byok" | "cursor_official";
  call_id: string;
  run_id: string;
  conversation_id: string;
  provider_call_index: number;
  model_hash: string | null;
  provider_type: string;
  provider_url: string;
  request_type: string;
  request_url: string;
  model_id: string;
  display_name: string;
  reasoning_effort: string | null;
  fast: boolean | null;
  status: string;
  finish_reason: string | null;
  created_at_ms: number;
  ttfb_ms: number | null;
  ttft_ms: number | null;
  ttfr_ms: number | null;
  duration_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  reasoning_tokens: number | null;
  message_count: number;
  tool_count: number;
  http_status: number | null;
  error_kind: string | null;
  error_message: string | null;
  detailed: boolean;
}

export interface AliasCall {
  group_call_id: string;
  alias_id: string;
  alias_name: string;
  target_id: string;
  attempt_index: number;
}

export interface AliasMetrics {
  alias_id: string;
  calls: number;
  attempts: number;
  switches: number;
  succeeded: number;
  running: number;
  failed: number;
}

export type CursorHistoryStatus = "matched" | "byok_available" | "not_found" | "unavailable";

export type CursorHistoryReason =
  | "database_missing"
  | "database_unavailable"
  | "query_timeout"
  | "request_id_missing"
  | "conversation_not_found"
  | "request_id_not_found"
  | "call_mapping_ambiguous";

export interface CursorHistoryMessage {
  role: string;
  id?: string;
  content: unknown;
}

export interface CursorHistoryRequest {
  request_id: string;
  model_name: string | null;
  reconstructed_from: "conversation_state" | "user_bubble";
  messages: CursorHistoryMessage[];
}

export type CursorHistoryPart =
  | { type: "thinking"; text: string }
  | { type: "text"; text: string }
  | { type: "tool_call"; id?: string; name?: string; arguments: unknown };

export interface CursorHistoryResponse {
  provider_call_index: number;
  reconstructed_from: "conversation_state" | "assistant_bubbles";
  truncated: boolean;
  parts: CursorHistoryPart[];
}

export interface CursorHistoryLookup {
  status: CursorHistoryStatus;
  reason: CursorHistoryReason | null;
  match_kind: "request_id" | null;
  request: CursorHistoryRequest | null;
  response: CursorHistoryResponse | null;
}

export interface CallDetail {
  call: LlmCall;
  request: { headers: unknown; body: unknown; byte_count: number } | null;
  response_chunks: Array<{ seq: number; received_offset_ms: number; data: string; byte_count: number }>;
  cursor_trace: {
    trace: {
      request_id: string;
      conversation_id: string | null;
      route: "local_byok" | "cursor_official";
      model_id: string | null;
      status: string;
      request_bytes: number;
      response_bytes: number;
      response_event_count: number;
      http_status: number | null;
      received_at_ms: number;
      first_response_at_ms: number | null;
      finished_at_ms: number | null;
      error_message: string | null;
    };
    artifacts: Array<{
      seq: number;
      artifact_type: string;
      source: string;
      metadata: unknown;
      created_at_ms: number;
      byte_count: number;
      encoding: "utf8" | "base64";
      data: string;
    }>;
  } | null;
}

export const packagedDesktop = "__TAURI_INTERNALS__" in window
  || window.location.protocol === "tauri:"
  || window.location.hostname === "tauri.localhost";
const API_ROOT = "/__byok-api__/api";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestResponse(path: string, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${API_ROOT}${path}`, {
      ...init,
      headers: init?.body ? { "content-type": "application/json", ...init.headers } : init?.headers,
    });
  } catch (cause) {
    throw new Error(t("无法连接本地管理服务"), { cause });
  }
  if (!response.ok) {
    const body = await response.text();
    let message = body;
    let code: string | undefined;
    try {
      const parsed = JSON.parse(body) as { message?: unknown; code?: unknown } | null;
      if (typeof parsed?.message === "string") message = parsed.message;
      if (typeof parsed?.code === "string") code = parsed.code;
    } catch {
      // Plain-text errors are already suitable for display.
    }
    throw new ApiRequestError(message || `${response.status} ${response.statusText}`, response.status, code);
  }
  return response;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await requestResponse(path, init);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export const api = {
  mcpSettings: () => request<McpSettings>("/mcp"),
  setMcpSettings: (settings: McpSettingsInput) => request<McpSettings>("/mcp", { method: "PUT", body: JSON.stringify(settings) }),
  testMcpBackend: (backend: McpBackendInput) => request<McpConnectionResult>("/mcp/test", { method: "POST", body: JSON.stringify(backend) }),
  mcpConfiguration: () => request<Record<string, unknown>>("/mcp/config"),
  models: () => request<Model[]>("/models"),
  aliases: () => request<Alias[]>("/aliases"),
  aliasMetrics: () => request<AliasMetrics[]>("/aliases/metrics"),
  createAlias: (input: AliasInput) => request<Alias>("/aliases", { method: "POST", body: JSON.stringify(input) }),
  updateAlias: (id: string, input: AliasInput) => request<Alias>(`/aliases/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteAlias: (id: string) => request<void>(`/aliases/${encodeURIComponent(id)}`, { method: "DELETE" }),
  reorderAliases: (ids: string[]) => request<Alias[]>("/aliases/order", { method: "PUT", body: JSON.stringify({ ids }) }),
  aliasSettings: () => request<AliasSettings>("/aliases/settings"),
  setAliasSettings: (settings: AliasSettings) => request<AliasSettings>("/aliases/settings", { method: "PUT", body: JSON.stringify(settings) }),
  patchAliasSettings: (settings: AliasSettingsPatch) => request<AliasSettings>("/aliases/settings", { method: "PATCH", body: JSON.stringify(settings) }),
  createModels: (models: ModelInput[]) => request<Model[]>("/models", { method: "POST", body: JSON.stringify({ models }) }),
  channels: () => request<ModelChannelCatalog>("/channels"),
  createChannel: (input: ModelChannelInput) => request<ModelChannel>("/channels", { method: "POST", body: JSON.stringify(input) }),
  updateChannel: (id: string, input: ModelChannelInput) => request<ModelChannel>(`/channels/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(input) }),
  deleteChannel: ({ id, model_hashes }: Pick<ModelChannel, "id" | "model_hashes">) =>
    request<void>(`/channels/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ model_hashes }) }),
  selectChannel: (selection: ModelChannelSelection) => request<ModelChannelCatalog>("/channels/selection", { method: "PUT", body: JSON.stringify(selection) }),
  reorderChannels: (ids: string[]) => request<ModelChannelCatalog>("/channels/order", { method: "PUT", body: JSON.stringify({ ids }) }),
  createChannelModels: (id: string, models: ModelInput[]) => request<Model[]>(`/channels/${encodeURIComponent(id)}/models`, { method: "POST", body: JSON.stringify({ models }) }),
  moveChannelModels: (channel_id: string | null, model_hashes: string[]) => request<Model[]>("/channels/move-models", { method: "POST", body: JSON.stringify({ channel_id, model_hashes }) }),
  channelReasoning: (id: string, effort: string | null) => request<ModelChannel>(`/channels/${encodeURIComponent(id)}/reasoning`, { method: "PUT", body: JSON.stringify({ effort }) }),
  discoverChannel: (id: string, signal?: AbortSignal) => request<ChannelDiscovery>(`/channels/${encodeURIComponent(id)}/discover`, { method: "POST", signal }),
  exportModelBackup: () => request<ModelBackup>("/models/backup"),
  importModelBackup: (backup: ModelBackup) => request<LegacyModelImportResult>("/models/backup/import", { method: "POST", body: JSON.stringify(backup) }),
  reorderModels: (modelHashes: string[]) => request<Model[]>("/models/order", { method: "PUT", body: JSON.stringify({ model_hashes: modelHashes }) }),
  discoverModels: (input: ModelDiscoveryInput, signal?: AbortSignal) => request<{ models: string[] }>("/models/discover", { method: "POST", signal, body: JSON.stringify(input) }),
  previewV0049Models: () => request<LegacyModelImportPreview>("/models/import-v0049", { cache: "no-store" }),
  confirmV0049Models: (previewTicket: string) => request<LegacyModelImportResult>("/models/import-v0049/confirm", { method: "POST", body: JSON.stringify({ preview_ticket: previewTicket }) }),
  updateModel: (hash: string, model: ModelInput) => request<Model>(`/models/${hash}`, { method: "PUT", body: JSON.stringify(model) }),
  deleteModel: (hash: string) => request<void>(`/models/${hash}`, { method: "DELETE" }),
  testModel: (hash: string, testId: string, signal?: AbortSignal) => request<ModelConnectivityResult>(`/models/${encodeURIComponent(hash)}/test/${encodeURIComponent(testId)}`, { method: "POST", signal }),
  cancelModelTest: (hash: string, testId: string, signal?: AbortSignal) => request<void>(`/models/${encodeURIComponent(hash)}/test/${encodeURIComponent(testId)}`, { method: "DELETE", signal }),
  overview: (filter?: { startMs: number; endMs: number; modelHashes?: string[]; bucketMs?: number }) => {
    const params = new URLSearchParams();
    if (filter) {
      params.set("start_ms", String(filter.startMs));
      params.set("end_ms", String(filter.endMs));
      if (filter.modelHashes?.length) params.set("model_hashes", JSON.stringify(filter.modelHashes));
      if (filter.bucketMs) params.set("bucket_ms", String(filter.bucketMs));
    }
    const query = params.toString();
    return request<Overview>(`/overview${query ? `?${query}` : ""}`);
  },
  cursorHarness: () => request<CursorHarnessStatus>("/harness/cursor/status"),
  initializeCursorCa: () => request<CursorHarnessStatus>("/harness/cursor/ca/initialize", { method: "POST" }),
  plugins: () => request<PluginDescriptor[]>("/plugins"),
  installPlugin: (selection: PluginDirectorySelection, replacePluginId?: string) => request<PluginInstallResult>("/plugins/install", { method: "POST", body: JSON.stringify({ path: selection.path, ticket: selection.ticket, replacePluginId }) }),
  pickPluginDirectory: async (): Promise<PluginDirectorySelection | null> => {
    if (!packagedDesktop) throw new Error(t("请在桌面应用中选择插件目录"));
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<PluginDirectorySelection | null>("pick_plugin_directory", { title: t("选择插件目录") });
  },
  pluginOAuthBegin: (pluginId: string, resourceType: string, methodId: string) => request<PluginOAuthBegin>(`/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/add/${encodeURIComponent(methodId)}/begin`, { method: "POST" }),
  pluginOAuthPoll: (sessionId: string, signal?: AbortSignal) => request<PluginOAuthPoll>(`/plugins/oauth/${encodeURIComponent(sessionId)}/poll`, { method: "POST", signal }),
  importPluginResources: (pluginId: string, resourceType: string, files: PluginImportFile[]) => request<PluginImportResult>(`/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/import`, { method: "POST", body: JSON.stringify(files) }),
  refreshPluginResource: (pluginId: string, resourceType: string, resourceId: string) => request<void>(`/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/${encodeURIComponent(resourceId)}/refresh`, { method: "POST" }),
  setPluginResourceEnabled: (pluginId: string, resourceType: string, resourceId: string, enabled: boolean) => request<void>(`/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/${encodeURIComponent(resourceId)}/enabled`, { method: "PUT", body: JSON.stringify({ enabled }) }),
  selectPluginResource: (pluginId: string, resourceType: string, resourceId: string) => request<void>(`/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/selection`, { method: "PUT", body: JSON.stringify({ resourceId }) }),
  setPluginResourceAutoSwitch: (pluginId: string, resourceType: string, enabled: boolean) => request<void>(`/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/auto-switch`, { method: "PUT", body: JSON.stringify({ enabled }) }),
  pluginResourceAction: (pluginId: string, resourceType: string, resourceId: string, actionId: string, input: unknown = {}) => request<PluginResourceActionResult>(`/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/${encodeURIComponent(resourceId)}/actions/${encodeURIComponent(actionId)}`, { method: "POST", body: JSON.stringify(input) }),
  setPluginDailyActionEnabled: (pluginId: string, resourceType: string, resourceId: string, actionId: string, enabled: boolean) => request<PluginDailyActionState>(`/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/${encodeURIComponent(resourceId)}/actions/${encodeURIComponent(actionId)}/automation`, { method: "PUT", body: JSON.stringify({ enabled }) }),
  deletePluginResource: (pluginId: string, resourceType: string, resourceId: string) => request<void>(`/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/${encodeURIComponent(resourceId)}`, { method: "DELETE" }),
  syncPluginModels: (pluginId: string, providerId: string) => request<{ models: number }>(`/plugins/${encodeURIComponent(pluginId)}/providers/${encodeURIComponent(providerId)}/models/sync`, { method: "POST" }),
  setPluginModelEnabled: (pluginId: string, providerId: string, modelId: string, enabled: boolean) => request<void>(`/plugins/${encodeURIComponent(pluginId)}/providers/${encodeURIComponent(providerId)}/models/enabled`, { method: "PUT", body: JSON.stringify({ modelId, enabled }) }),
  pluginResourceExportUrl: (pluginId: string, resourceType: string) => new URL(`${API_ROOT}/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/export`, window.location.origin).href,
  downloadPluginResources: async (pluginId: string, resourceType: string) => {
    const response = await requestResponse(
      `/plugins/${encodeURIComponent(pluginId)}/resources/${encodeURIComponent(resourceType)}/export`,
      { cache: "no-store", redirect: "error" },
    );
    // Preserve the attachment bytes instead of parsing arbitrary account JSON.
    return response.blob();
  },
  removePluginConfiguration: (pluginId: string) => request<void>(`/plugins/${encodeURIComponent(pluginId)}`, { method: "DELETE" }),
  pluginRuntime: () => request<PluginRuntimeStatus>("/plugins/runtime"),
  resetPlugins: () => request<PluginRuntimeStatus>("/plugins", { method: "DELETE" }),
  initializePluginRuntime: () => request<PluginRuntimeStatus>("/plugins/runtime", { method: "POST" }),
  cancelPluginRuntimeInitialization: () => request<PluginRuntimeStatus>("/plugins/runtime", { method: "DELETE" }),
  openCursorCaInstallTerminal: async (command: string) => {
    if (!packagedDesktop) throw new Error(t("请在桌面应用中打开终端安装 CA"));
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_terminal_with_command", { command });
  },
  copyCursorText: async (text: string) => {
    if (!packagedDesktop) throw new Error(t("请在桌面应用中复制到系统剪贴板"));
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(text);
  },
  setCursorEnabled: (enabled: boolean) => request<CursorHarnessStatus>("/harness/cursor/enabled", { method: "PUT", body: JSON.stringify({ enabled }) }),
  calls: () => request<LlmCall[]>("/llm-calls?limit=200"),
  generatedImages: (id: string) => request<number[]>(`/llm-calls/${encodeURIComponent(id)}/images`),
  generatedImageUrl: (id: string, image: number) => `${API_ROOT}/llm-calls/${encodeURIComponent(id)}/images/${image}`,
  generatedArchiveUrl: (id: string) => `${API_ROOT}/llm-calls/${encodeURIComponent(id)}/images.zip`,
  call: (id: string) => request<CallDetail>(`/llm-calls/${encodeURIComponent(id)}`),
  callCursorHistory: (id: string) => request<CursorHistoryLookup>(`/llm-calls/${encodeURIComponent(id)}/cursor-history`, { method: "POST" }),
  openCallDetails: async (id: string) => {
    const url = new URL(window.location.href);
    url.hash = `/calls/${encodeURIComponent(id)}`;
    if (!packagedDesktop) {
      window.location.hash = url.hash;
      return;
    }
    await request<void>("/desktop/open-external-url", { method: "POST", body: JSON.stringify({ url: url.toString() }) });
  },
  openExternalUrl: (url: string) => request<void>("/desktop/open-external-url", { method: "POST", body: JSON.stringify({ url }) }),
  observability: () => request<{ detailed: boolean }>("/settings/observability"),
  setObservability: (detailed: boolean) => request<{ detailed: boolean }>("/settings/observability", { method: "PUT", body: JSON.stringify({ detailed }) }),
  ports: () => request<PortSettings>("/settings/ports"),
  setPorts: (settings: PortSettings) => request<PortSettings>("/settings/ports", { method: "PUT", body: JSON.stringify(settings) }),
  appApiSettings: () => request<AppApiSettings>("/settings/app-api"),
  imageGenerationSettings: () => request<ImageGenerationSettings>("/settings/image-generation"),
  setImageGenerationSettings: (settings: ImageGenerationSettings) => request<ImageGenerationSettings>("/settings/image-generation", { method: "PUT", body: JSON.stringify(settings) }),
  setAppApiSettings: (settings: AppApiSettingsInput) => request<AppApiSettings>("/settings/app-api", { method: "PUT", body: JSON.stringify(settings) }),
  externalApiSettings: () => request<ExternalApiSettings>("/settings/external-api"),
  setExternalApiSettings: (settings: ExternalApiSettings) => request<ExternalApiSettings>("/settings/external-api", { method: "PUT", body: JSON.stringify(settings) }),
  conversationStorage: () => request<ConversationStorage>("/settings/storage/conversations", { cache: "no-store" }),
  clearConversations: (preview: ConversationStorage) => request<void>("/settings/storage/conversations", { method: "DELETE", body: JSON.stringify(preview) }),
  statisticsStorage: () => request<StatisticsStorage>("/settings/storage/statistics"),
  clearStatisticsStorage: (scope: StatisticsStorageScope) => request<StatisticsStorage>("/settings/storage/statistics", { method: "DELETE", body: JSON.stringify({ scope }) }),
  proxySettings: () => request<ProxySettings>("/settings/proxy"),
  setProxySettings: (settings: ProxySettingsInput) => request<ProxySettings>("/settings/proxy", { method: "PUT", body: JSON.stringify(settings) }),
  tabSettings: () => request<TabSettings>("/settings/tab"),
  setTabSettings: (settings: TabSettings) => request<TabSettings>("/settings/tab", { method: "PUT", body: JSON.stringify(settings) }),
  cursorPrompts: () => request<CursorPromptView>("/settings/cursor-prompts"),
  setCursorPrompts: (settings: CursorPromptSettings) => request<CursorPromptView>("/settings/cursor-prompts", { method: "PUT", body: JSON.stringify(settings) }),
  compactionPromptFiles: () => request<CompactionPromptFiles>("/settings/compaction/prompt-files"),
  openCompactionPrompts: () => request<void>("/desktop/compaction-prompts/open", { method: "POST" }),
  compactionSettings: () => request<CompactionSettings>("/settings/compaction"),
  setCompactionSettings: (settings: Partial<CompactionSettings>) => request<CompactionSettings>("/settings/compaction", { method: "PATCH", body: JSON.stringify(settings) }),
  claimUpdateNotice: (version: string) => request<boolean>("/settings/update-notice", { method: "POST", body: JSON.stringify({ version }) }),
  setThemePreference: (theme: ThemeId) => request<ThemeId>("/settings/theme", { method: "PUT", body: JSON.stringify(theme) }),
  desktopSettings: () => request<DesktopSettings>("/settings/desktop"),
  setDesktopSettings: (settings: DesktopSettings) => request<DesktopSettings>("/settings/desktop", { method: "PUT", body: JSON.stringify(settings) }),
  patchDesktopSettings: (patch: DesktopSettingsPatch) => request<DesktopSettings>("/settings/desktop", { method: "PATCH", body: JSON.stringify(patch) }),
  commitSettings: (locale: Locale) => request<CommitSettingsView>("/settings/commit", { headers: { "accept-language": locale } }),
  setCommitSettings: (settings: CommitSettings) => request<CommitSettingsView>("/settings/commit", { method: "PUT", body: JSON.stringify(settings) }),
  patchCommitSettings: (patch: CommitSettingsPatch, locale: Locale) => request<CommitSettingsView>("/settings/commit", {
    method: "PATCH",
    headers: { "accept-language": locale },
    body: JSON.stringify(patch),
  }),
  cheaperExplore: () => request<boolean>("/settings/cheaper-explore"),
  setCheaperExplore: (enabled: boolean) => request<boolean>("/settings/cheaper-explore", { method: "PUT", body: JSON.stringify(enabled) }),
  tokenPricing: () => request<TokenPricingSnapshot>("/settings/token-pricing"),
  setTokenPricing: (settings: TokenPricingSnapshot) => request<TokenPricingSnapshot>("/settings/token-pricing", { method: "PUT", body: JSON.stringify(settings) }),
};
