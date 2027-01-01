import type { ThemeId } from "../shared/theme/theme";
import { aliasResponse } from "./aliases";
import type {
  AppApiSettings,
  ImageGenerationSettings,
  AppApiSettingsInput,
  CallDetail,
  CompactionSettings,
  CommitSettings,
  CommitSettingsPatch,
  CursorHarnessStatus,
  CursorPromptSettings,
  DesktopSettings,
  DesktopSettingsPatch,
  ExternalApiSettings,
  LlmCall,
  Model,
  ModelTokenPricing,
  Overview,
  OverviewTokenUsageBucket,
  ProxySettings,
  StatisticsStorage,
  StatisticsStorageScope,
  TabSettings,
  TokenPricingSettings,
  TokenPricingSnapshot,
} from "../shared/api";

const API_ROOT = "/__byok-api__/api";
const FIXED_NOW = Date.UTC(2026, 7, 27, 8, 0, 0);

const models: Model[] = [
  createModel({ hash: "mock-claude-sonnet", order: 1, name: "Claude Sonnet 4", type: "anthropic", url: "https://api.anthropic.com", modelId: "claude-sonnet-4-20250514" }),
  createModel({ hash: "mock-claude-opus", order: 2, name: "Claude Opus 4", type: "anthropic", url: "https://api.anthropic.com", modelId: "claude-opus-4-20250514" }),
  createModel({ hash: "mock-gpt", order: 3, name: "GPT-5.2", type: "openai", url: "https://api.openai.com", modelId: "gpt-5.2" }),
  createModel({ hash: "mock-o3", order: 4, name: "o3", type: "openai", url: "https://api.openai.com", modelId: "o3" }),
  createModel({ hash: "mock-deepseek-v3", order: 5, name: "DeepSeek V3.2", type: "openai", url: "https://api.deepseek.com", modelId: "deepseek-chat", endpoint: "/v1/chat/completions" }),
  createModel({ hash: "mock-deepseek-r1", order: 6, name: "DeepSeek R1", type: "openai", url: "https://api.deepseek.com", modelId: "deepseek-reasoner", endpoint: "/v1/chat/completions" }),
  createModel({ hash: "mock-gemini-pro", order: 7, name: "Gemini 2.5 Pro", type: "openai", url: "https://generativelanguage.googleapis.com", modelId: "gemini-2.5-pro", endpoint: "/v1beta/openai/chat/completions" }),
  createModel({ hash: "mock-gemini-flash", order: 8, name: "Gemini 2.5 Flash", type: "openai", url: "https://generativelanguage.googleapis.com", modelId: "gemini-2.5-flash", endpoint: "/v1beta/openai/chat/completions" }),
  createModel({ hash: "mock-qwen-max", order: 9, name: "Qwen3 Max", type: "openai", url: "https://dashscope.aliyuncs.com/compatible-mode", modelId: "qwen3-max", endpoint: "/v1/chat/completions" }),
  createModel({ hash: "mock-qwen-plus", order: 10, name: "Qwen Plus", type: "openai", url: "https://dashscope.aliyuncs.com/compatible-mode", modelId: "qwen-plus", endpoint: "/v1/chat/completions" }),
  createModel({ hash: "mock-kimi-k2", order: 11, name: "Kimi K2", type: "openai", url: "https://api.moonshot.cn", modelId: "kimi-k2-0711-preview", endpoint: "/v1/chat/completions" }),
  createModel({ hash: "mock-kimi-128k", order: 12, name: "Moonshot V1 128K", type: "openai", url: "https://api.moonshot.cn", modelId: "moonshot-v1-128k", endpoint: "/v1/chat/completions" }),
  createModel({ hash: "mock-glm-45", order: 13, name: "GLM-4.5", type: "openai", url: "https://open.bigmodel.cn", modelId: "glm-4.5", endpoint: "/api/paas/v4/chat/completions" }),
  createModel({ hash: "mock-glm-air", order: 14, name: "GLM-4.5-Air", type: "openai", url: "https://open.bigmodel.cn", modelId: "glm-4.5-air", endpoint: "/api/paas/v4/chat/completions" }),
  createModel({ hash: "mock-mistral-large", order: 15, name: "Mistral Large", type: "openai", url: "https://api.mistral.ai", modelId: "mistral-large-latest", endpoint: "/v1/chat/completions" }),
  createModel({ hash: "mock-mistral-small", order: 16, name: "Mistral Small", type: "openai", url: "https://api.mistral.ai", modelId: "mistral-small-latest", endpoint: "/v1/chat/completions" }),
];

const calls: LlmCall[] = Array.from({ length: 24 }, (_, index) => {
  const model = models[index % models.length];
  const protocol = model.type === "anthropic" ? "anthropic"
    : model.openai_endpoint === "/v1/responses" ? "openai-responses" : "openai-chat";
  const failed = index === 7 || index === 19;
  return {
    alias: null,
    call_kind: "provider_llm",
    route: "local_byok",
    call_id: `mock-call-${String(index + 1).padStart(3, "0")}`,
    run_id: `mock-run-${Math.floor(index / 3) + 1}`,
    conversation_id: `mock-conversation-${Math.floor(index / 4) + 1}`,
    provider_call_index: index + 1,
    model_hash: model.model_hash,
    provider_type: protocol,
    provider_url: model.base_url,
    request_type: protocol,
    request_url: model.type === "anthropic" ? `${model.base_url}/v1/messages` : `${model.base_url}${model.openai_endpoint}`,
    model_id: model.model_id,
    display_name: model.display_name,
    reasoning_effort: index % 2 === 0 ? "high" : null,
    fast: index % 3 === 0,
    status: failed ? "failed" : "completed",
    finish_reason: failed ? null : "stop",
    created_at_ms: FIXED_NOW - index * 3 * 60_000,
    ttfb_ms: 210 + index * 13,
    ttfr_ms: 290 + index * 15,
    ttft_ms: 370 + index * 17,
    duration_ms: failed ? 812 : 1_420 + index * 71,
    input_tokens: 4_800 + index * 337,
    output_tokens: failed ? 0 : 820 + index * 43,
    total_tokens: failed ? 4_800 + index * 337 : 5_620 + index * 380,
    cache_read_tokens: 3_100 + index * 251,
    cache_write_tokens: 320 + index * 19,
    reasoning_tokens: index % 2 === 0 ? 420 + index * 11 : null,
    message_count: 14 + (index % 8),
    tool_count: 3 + (index % 5),
    http_status: failed ? 429 : 200,
    error_kind: failed ? "provider_rate_limit" : null,
    error_message: failed ? "Mock provider rate limit" : null,
    detailed: true,
  };
});

let harnessStatus: CursorHarnessStatus = {
  platform: "macos",
  ca: "ready",
  configured_models: models.length,
  enabled_models: models.length,
  integration: "enabled",
  settings_applied: true,
  proxy_url: "http://127.0.0.1:54321",
  ca_install_command: null,
};

// Reordering the configured catalog must not move the seeded historical usage between models.
let orderedModels = models;
let detailed = true;
let themePreference: ThemeId = "system";
let portSettings = { proxy_port: 0, service_port: 0 };
let cheaperExplore = false;
let commitSettings: CommitSettings = { model_id: "", prompt: "", prompt_locale: "en-US" };
let pricing: TokenPricingSettings = {
  input_per_million: 5,
  output_per_million: 25,
  cache_read_per_million: 0.5,
  cache_write_per_million: 6.25,
};
let imageGenerationSettings: ImageGenerationSettings = { enabled: false, output_directory: "assets", keep_originals: false };
let appApiSettings: AppApiSettings = { enabled: false, auth_required: false, auth_method: "bearer", has_api_key: false };
let externalApiSettings: ExternalApiSettings = { enabled: false, api_key: "" };
let proxySettings: ProxySettings = {
  mode: "default",
  address: "",
  auth_enabled: false,
  username: "",
  has_password: false,
};
let tabSettings: TabSettings = { mode: "public", address: "" };
let cursorPrompts: CursorPromptSettings = { enabled: false, common_prefix: "", modes: {} };
const promptDefaults = Object.fromEntries(["agent", "ask", "plan", "debug", "multitask", "subagent", "compaction"].map(mode => [mode, `Demo ${mode} instructions {{FAKE_MODEL_NAME}}`]));
let compactionSettings: CompactionSettings = { auto_compaction_prompt_file: "", auto_compaction_timeout_secs: 180, auto_compaction_output_tokens: 16384, auto_compaction_reserve_tokens: null };
let modelPricing: ModelTokenPricing[] = [{
  model_hash: "mock-gpt",
  input_per_million: 1.5,
  output_per_million: 8,
  cache_read_per_million: 0.15,
  cache_write_per_million: 1.5,
}];
let demoLegacyPreviewTicket: string | null = null;
// One snapshot for the whole demo session, matching the two cleanup scopes.
let statisticsCleared: StatisticsStorageScope | null = null;

function statisticsStorage(): StatisticsStorage {
  const count = statisticsCleared === "all" ? 0 : calls.length;
  return { call_count: count, trace_count: count };
}

export function installDemoApi() {
  let conversationsCleared = false;
  let desktopSettings: DesktopSettings = { silent_start: false, show_dock_icon: true };
  const nativeFetch = window.fetch.bind(window);

  window.fetch = async (input, init) => {
    const requestUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    const url = new URL(requestUrl, window.location.href);
    if (!url.pathname.startsWith(API_ROOT)) return nativeFetch(input, init);

    const path = url.pathname.slice(API_ROOT.length) || "/";
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const body = await readBody(input, init);
    const alias = aliasResponse(path, method, body);
    if (alias) return alias;

    if (path === "/channels" && method === "GET") return json({ channels: [], selection: { mode: "all" } });
    if (path === "/models" && (method === "GET" || method === "POST")) return json(orderedModels);
    if (path === "/models/backup/import" && method === "POST") {
      const total = body && typeof body === "object" && Array.isArray((body as { models?: unknown }).models)
        ? (body as { models: unknown[] }).models.length
        : 0;
      return json({ imported: 0, skipped: total, total });
    }
    if (path === "/models/order") {
      if (method === "PUT") {
        const ids = (body as { model_hashes?: unknown } | null)?.model_hashes;
        const byHash = new Map(orderedModels.map(model => [model.model_hash, model]));
        if (!Array.isArray(ids) || ids.length !== byHash.size || new Set(ids).size !== byHash.size
          || !ids.every(id => typeof id === "string" && byHash.has(id))) {
          return json({ message: "model configuration changed; refresh and try sorting again" }, 400);
        }
        const now = Date.now();
        orderedModels = ids.map((id, i) => ({ ...byHash.get(id)!, sort_order: i + 1, updated_at_ms: now }));
      }
      return json(orderedModels);
    }
    if (path === "/models/discover") return json({ models: models.map((model) => model.model_id) });
    if (path === "/models/import-v0049" && method === "GET") {
      demoLegacyPreviewTicket = crypto.randomUUID();
      return json({ source: "demo", preview_ticket: demoLegacyPreviewTicket, total: 0, new_models: 0, existing_models: 0, models: [] });
    }
    if (path === "/models/import-v0049/confirm" && method === "POST") {
      const ticket = (body as { preview_ticket?: unknown } | null)?.preview_ticket;
      if (!demoLegacyPreviewTicket || ticket !== demoLegacyPreviewTicket) {
        return json({ code: "legacy_import_preview_stale", message: "Refresh the demo import preview before confirming." }, 409);
      }
      demoLegacyPreviewTicket = null;
      return json({ imported: 0, skipped: 0, total: 0 });
    }
    if (path === "/models/import-v0049") return json({ imported: 0, skipped: 0, total: 0 });
    if (/^\/models\/[^/]+\/test\/[^/]+$/.test(path) && method === "POST") {
      return json({ duration_ms: 1_284, first_valid_response_ms: 418, output_tokens: 42, tokens_per_second: 38.6, tokens_estimated: false, output: "Mock connectivity test passed." });
    }
    if (/^\/models\/[^/]+\/test\/[^/]+$/.test(path) || /^\/models\/[^/]+$/.test(path)) {
      return method === "DELETE" ? empty() : json(models[0]);
    }
    if (statisticsCleared === "all" && path.startsWith("/llm-calls/") && !path.endsWith("/images")) {
      return json({ message: "Call not found" }, 404);
    }
    if (path === "/overview") return json(createOverview(url.searchParams));
    if (/^\/llm-calls\/[^/]+\/cursor-history$/.test(path)) {
      return json({ status: "not_found", reason: "request_id_missing", match_kind: null, request: null, response: null });
    }
    if (path === "/llm-calls") return json(statisticsCleared === "all" ? [] : calls);
    if (path.startsWith("/llm-calls/") && path.endsWith("/images")) return json([]);
    if (path.startsWith("/llm-calls/")) {
      const detail = createCallDetail(path.slice("/llm-calls/".length));
      return detail ? json(detail) : json({ message: "Call not found" }, 404);
    }
    if (path === "/harness/cursor/status") return json(harnessStatus);
    if (path === "/harness/cursor/ca/initialize") return json(harnessStatus);
    if (path === "/harness/cursor/enabled") {
      const enabled = Boolean((body as { enabled?: unknown } | null)?.enabled);
      harnessStatus = {
        ...harnessStatus,
        integration: enabled ? "enabled" : "disabled",
        settings_applied: enabled,
        proxy_url: enabled ? "http://127.0.0.1:54321" : null,
      };
      return json(harnessStatus);
    }
    if (path === "/settings/observability" && method === "GET") return json({ detailed });
    if (path === "/settings/observability") {
      detailed = Boolean((body as { detailed?: unknown } | null)?.detailed);
      return json({ detailed });
    }
    if (path === "/settings/ports" && method === "GET") return json(portSettings);
    if (path === "/settings/ports") {
      portSettings = body as typeof portSettings;
      return json(portSettings);
    }
    if (path === "/settings/cheaper-explore") {
      if (method === "PUT") cheaperExplore = body === true;
      return json(cheaperExplore);
    }
    if (path === "/settings/token-pricing" && method === "GET") return json({ global: pricing, models: modelPricing });
    if (path === "/settings/token-pricing" && method === "PUT") {
      const next = body as TokenPricingSnapshot;
      const models = next.models.map(entry => ({ ...entry, model_hash: entry.model_hash.trim() }))
        .sort((left, right) => left.model_hash.localeCompare(right.model_hash));
      pricing = next.global;
      modelPricing = models;
      return json({ global: pricing, models: modelPricing });
    }
    if (path === "/settings/pricing" && method === "GET") return json(pricing);
    if (path === "/settings/pricing") {
      pricing = body as TokenPricingSettings;
      return json(pricing);
    }
    if (path === "/settings/image-generation" && method === "GET") return json(imageGenerationSettings);
    if (path === "/settings/image-generation" && method === "PUT") {
      imageGenerationSettings = body as ImageGenerationSettings;
      return json(imageGenerationSettings);
    }
    if (path === "/settings/app-api" && method === "GET") return json(appApiSettings);
    if (path === "/settings/app-api" && method === "PUT") {
      const next = body as AppApiSettingsInput;
      const hasKey = next.api_key === undefined ? appApiSettings.has_api_key : next.api_key.length > 0;
      if (next.enabled && next.auth_required && !hasKey) return json({ message: "App API authentication requires a key" }, 400);
      appApiSettings = { enabled: next.enabled, auth_required: next.auth_required, auth_method: next.auth_method, has_api_key: hasKey };
      return json(appApiSettings);
    }
    if (path === "/settings/external-api" && method === "GET") return json(externalApiSettings);
    if (path === "/settings/external-api") {
      externalApiSettings = body as ExternalApiSettings;
      return json(externalApiSettings);
    }
    if (path === "/settings/storage/conversations" && method === "GET") {
      const count = conversationsCleared ? 0 : 3;
      return json({ conversation_count: count, checkpoint_count: count * 5, content_bytes: count * 1048576, last_checkpoint: count * 5, ticket: "demo" });
    }
    if (path === "/settings/storage/conversations" && method === "DELETE") {
      if (conversationsCleared || (body as { ticket?: string })?.ticket !== "demo") return json({}, 409);
      conversationsCleared = true;
      return new Response(null, { status: 204 });
    }
    if (path === "/settings/storage/statistics" && method === "GET") return json(statisticsStorage());
    if (path === "/settings/storage/statistics" && method === "DELETE") {
      const scope = (body as { scope?: StatisticsStorageScope } | null)?.scope;
      statisticsCleared = scope === "all" ? "all" : statisticsCleared ?? "details";
      return json(statisticsStorage());
    }
    if (path === "/settings/proxy" && method === "GET") return json(proxySettings);
    if (path === "/settings/proxy") {
      const next = body as Partial<ProxySettings>;
      proxySettings = { ...proxySettings, ...next, has_password: Boolean(next.has_password) };
      return json(proxySettings);
    }
    if (path === "/settings/tab" && method === "GET") return json(tabSettings);
    if (path === "/settings/tab") {
      tabSettings = body as TabSettings;
      return json(tabSettings);
    }
    if (path === "/settings/cursor-prompts") {
      if (method === "PUT") cursorPrompts = body as CursorPromptSettings;
      return json({ settings: cursorPrompts, defaults: promptDefaults, max_document_bytes: 65536 });
    }
    if (path === "/settings/compaction/prompt-files") return json({ directory: "~/.cursor-byok-v3/prompts", files: ["brief.md", "debug.md", "tasks.md"] });
    if (path === "/desktop/compaction-prompts/open") return new Response(null, { status: 204 });
    if (path === "/settings/compaction" && method === "GET") return json(compactionSettings);
    if (path === "/settings/compaction" && method === "PATCH") {
      compactionSettings = { ...compactionSettings, ...body as Partial<CompactionSettings> };
      return json(compactionSettings);
    }
    if (path === "/settings/model-pricing" && method === "GET") return json(modelPricing);
    if (path === "/settings/model-pricing") {
      modelPricing = [...(body as ModelTokenPricing[])].sort((left, right) => left.model_hash.localeCompare(right.model_hash));
      return json(modelPricing);
    }
    if (path === "/settings/commit" && (method === "GET" || method === "PATCH")) {
      if (method === "PATCH") {
        const patch = body as CommitSettingsPatch;
        commitSettings = {
          model_id: patch.model_id ?? commitSettings.model_id,
          prompt: patch.prompt ?? commitSettings.prompt,
          prompt_locale: patch.prompt_locale && (patch.prompt !== undefined || !commitSettings.prompt.trim())
            ? patch.prompt_locale
            : commitSettings.prompt_locale,
        };
      }
      const language = new Headers(init?.headers).get("accept-language");
      const default_prompt = language === "zh-CN" ? "编写简洁的提交说明。" : "Write a concise commit message.";
      return json({ ...commitSettings, default_prompt });
    }
    if (path === "/settings/theme" && method === "GET") return json(themePreference);
    if (path === "/settings/theme" && method === "PUT") {
      themePreference = body as ThemeId;
      return json(themePreference);
    }
    if (path === "/settings/desktop") {
      if (method === "PUT") desktopSettings = body as DesktopSettings;
      if (method === "PATCH") desktopSettings = { ...desktopSettings, ...(body as DesktopSettingsPatch) };
      return json(desktopSettings);
    }
    if (path === "/desktop/open-external-url") {
      const target = (body as { url?: string } | null)?.url;
      if (target) {
        const next = new URL(target, window.location.href);
        if (next.origin === window.location.origin && next.hash) window.location.hash = next.hash;
      }
      return empty();
    }
    if (path.endsWith("/dismissals")) return empty();
    if (path === "/plugins" && method === "GET") return json([]);
    if (path === "/plugins/runtime" && method === "GET") {
      return json({ state: "unsupported", version: "demo", target: null, phase: null, downloaded_bytes: 0, total_bytes: null, error: null });
    }

    return json({ message: `Unhandled demo endpoint: ${method} ${path}` }, 404);
  };
}

function createModel({ hash, order, name, type, url, modelId, endpoint = "/v1/responses" }: {
  hash: string;
  order: number;
  name: string;
  type: Model["type"];
  url: string;
  modelId: string;
  endpoint?: string;
}): Model {
  return {
    model_hash: hash,
    sort_order: order,
    display_name: name,
    group_name: null,
    type,
    base_url: url,
    use_full_url: false,
    api_key: "demo-key",
    tooltip_data: `${name} Mock 通道`,
    model_id: modelId,
    reasoning_effort: type === "openai" ? "high" : null,
    openai_endpoint: type === "openai" ? endpoint : "",
    openai_extra_params_enabled: false,
    openai_extra_params: {},
    custom_headers_enabled: false,
    strip_images: false,
    custom_headers: {},
    anthropic_extra_params_enabled: false,
    anthropic_extra_params: {},
    context_window_tokens: 200_000,
    max_completion_tokens: type === "openai" ? 32_000 : null,
    anthropic_max_tokens: type === "anthropic" ? 32_000 : null,
    anthropic_thinking_effort: type === "anthropic" ? "high" : null,
    thinking_budget_tokens: null,
    system_prompt_enabled: false,
    system_prompt: "",
    system_prompt_position: "after",
    created_at_ms: FIXED_NOW - order * 86_400_000,
    updated_at_ms: FIXED_NOW,
  };
}

function createOverview(params: URLSearchParams): Overview {
  const start = Number(params.get("start_ms"));
  const end = Number(params.get("end_ms"));
  if (!params.has("bucket_ms") && params.has("start_ms") && params.has("end_ms")
    && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start < end) {
    const minute = 60_000, hour = 60 * minute, day = 24 * hour;
    const duration = end - start;
    let step = duration <= hour ? minute : duration <= 60 * hour ? hour : day;
    // Match the control API: include each UTC bucket touching [start, end), once.
    // Coarsen long custom ranges rather than clipping off their oldest history.
    const count = () => Math.floor((end - 1) / step) - Math.floor(start / step) + 1;
    while (count() > 1440) step *= 2;
    const size = count();
    const series = createSeries(size, step, (Math.floor((end - 1) / step) + 1) * step);
    return summarizeOverview(params, step < hour ? "minute" : step < day ? "hour" : "day", series,
      Math.max(12, Math.round(size * 5.4)));
  }
  // Keep the demo's default snapshot and explicit calendar requests unchanged.
  const duration = Number.isFinite(start) && Number.isFinite(end) && end > start ? end - start : 365 * 86_400_000;
  const granularity = duration <= 2 * 60 * 60_000 ? "minute" : duration <= 2 * 86_400_000 ? "hour" : "day";
  const step = granularity === "minute" ? 60_000 : granularity === "hour" ? 3_600_000 : 86_400_000;
  const count = granularity === "minute" ? Math.min(60, Math.max(10, Math.ceil(duration / step))) : granularity === "hour" ? Math.min(24, Math.max(8, Math.ceil(duration / step))) : Math.min(365, Math.max(7, Math.ceil(duration / step)));
  const requestedEnd = Number.isFinite(end) && end > 0 ? end : FIXED_NOW;
  // Match the server's aligned UTC buckets for the separate annual calendar request.
  const bucketEnd = step === 86_400_000 && params.get("bucket_ms") === String(step)
    ? Math.ceil(requestedEnd / step) * step
    : requestedEnd;
  const series = createSeries(count, step, bucketEnd);
  const llmCalls = Math.max(12, Math.round(count * 5.4));
  return summarizeOverview(params, granularity, series, llmCalls);
}

function summarizeOverview(
  params: URLSearchParams, granularity: Overview["token_usage_granularity"],
  series: OverviewTokenUsageBucket[], llmCalls: number,
): Overview {

  const split = (value: number, index: number) => Math.floor(value / models.length) + (index < value % models.length ? 1 : 0);
  const selected = params.get("model_hashes");
  const hashes: string[] | null = selected ? JSON.parse(selected) : null;
  const selectedIndexes = statisticsCleared === "all" ? [] : models
    .map((model, index) => ({ model, index }))
    .filter(({ model }) => !hashes || hashes.includes(model.model_hash));
  const modelUsage = selectedIndexes.map(({ model, index }) => {
    const total = series.reduce((sum, bucket) => ({
      input: sum.input + split(bucket.input_tokens, index),
      output: sum.output + split(bucket.output_tokens, index),
      read: sum.read + split(bucket.cache_read_tokens, index),
      write: sum.write + split(bucket.cache_write_tokens, index),
    }), { input: 0, output: 0, read: 0, write: 0 });
    const failed = split(Math.max(1, Math.floor(llmCalls * 0.008)), index);
    const successful = split(llmCalls - Math.max(1, Math.floor(llmCalls * 0.008)), index);
    return {
      model_hash: model.model_hash, model_id: model.model_id, display_name: model.display_name,
      provider_type: model.type, provider_url: model.base_url,
      metrics: {
        llm_calls: successful + failed, successful_calls: successful, failed_calls: failed,
        input_tokens: total.input, output_tokens: total.output, cache_read_tokens: total.read, cache_write_tokens: total.write,
        prompt_tokens: total.input + total.read + total.write,
        token_usage: total.input + total.read + total.write + total.output,
      },
    };
  });
  const metrics = { llm_calls: 0, successful_calls: 0, failed_calls: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, prompt_tokens: 0, token_usage: 0 };
  for (const row of modelUsage) for (const key of Object.keys(metrics) as (keyof typeof metrics)[]) metrics[key] += row.metrics[key];
  return {
    metrics,
    model_usage: modelUsage.sort((a, b) => b.metrics.token_usage - a.metrics.token_usage),
    token_usage_granularity: granularity,
    token_usage_series: series.map((bucket) => ({
      bucket_start_ms: bucket.bucket_start_ms,
      input_tokens: selectedIndexes.reduce((sum, { index }) => sum + split(bucket.input_tokens, index), 0),
      output_tokens: selectedIndexes.reduce((sum, { index }) => sum + split(bucket.output_tokens, index), 0),
      cache_read_tokens: selectedIndexes.reduce((sum, { index }) => sum + split(bucket.cache_read_tokens, index), 0),
      cache_write_tokens: selectedIndexes.reduce((sum, { index }) => sum + split(bucket.cache_write_tokens, index), 0),
    })),
  };
}

function createSeries(count: number, step: number, end: number): OverviewTokenUsageBucket[] {
  return Array.from({ length: count }, (_, index) => {
    const wave = 0.72 + ((index * 17) % 31) / 50;
    return {
      bucket_start_ms: end - (count - index) * step,
      // input : cache_read = 1 : 99，使默认口径缓存命中率恰为 99%
      input_tokens: Math.round(800 * wave),
      cache_read_tokens: Math.round(79_200 * wave),
      cache_write_tokens: Math.round(7_500 * wave),
      output_tokens: Math.round(12_500 * wave),
    };
  });
}

function createCallDetail(id: string): CallDetail | null {
  const callId = decodeURIComponent(id);
  const call = calls.find((item) => item.call_id === callId);
  if (!call) return null;
  return {
    call,
    request: statisticsCleared ? null : {
      headers: { authorization: "Bearer sk-demo-••••", "content-type": "application/json" },
      body: { model: call.model_id, stream: true, messages: [{ role: "user", content: "Mock Agent request" }] },
      byte_count: 8_426,
    },
    response_chunks: statisticsCleared ? [] : [
      { seq: 1, received_offset_ms: 418, data: "event: response.created", byte_count: 128 },
      { seq: 2, received_offset_ms: 512, data: "event: response.output_text.delta", byte_count: 256 },
    ],
    cursor_trace: null,
  };
}

async function readBody(input: RequestInfo | URL, init?: RequestInit): Promise<unknown> {
  const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : null);
  if (typeof raw !== "string" || raw.length === 0) return null;
  try { return JSON.parse(raw) as unknown; }
  catch { return raw; }
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function empty() {
  return new Response(null, { status: 204 });
}
