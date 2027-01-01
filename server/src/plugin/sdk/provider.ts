import type { JsonValue, LocalizedText, PluginContext } from "./plugin.ts";
import { NetworkError } from "./plugin.ts";
import type { ModelSnapshot, ModelSupport } from "./model.ts";
import type { ResourcePatch, ResourceSnapshot } from "./resource.ts";

/**
 * LLM 请求契约。宿主把它的规范会话(ProjectedMessage)投影成这个形状;
 * 插件负责把它适配成上游 Provider 的协议。
 */
export type LlmContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; dataBase64: string };

/** 不透明的 Provider 回放状态(如加密推理项);回放时按 providerKind 过滤。 */
export type LlmReplayState = {
  providerKind: string;
  value: JsonValue;
};

export type LlmToolCall = {
  /** 同一轮内的稳定序号。 */
  index: number;
  callId: string;
  name: string;
  /** 已解析的 JSON 参数。 */
  arguments: JsonValue;
};

export type LlmMessage =
  | { role: "system" | "user"; content: LlmContentPart[] }
  | {
    role: "assistant";
    text: string;
    thinking: string;
    replayState: LlmReplayState | null;
    toolCalls: LlmToolCall[];
  }
  | {
    role: "tool";
    callId: string;
    name: string;
    content: string;
    isError: boolean;
    /** 非空时优先于 content,承载图片等富工具结果。 */
    parts: LlmContentPart[];
  };

export type LlmTool = {
  name: string;
  description: string;
  /** 工具参数的 JSON Schema。 */
  parameters: JsonValue;
};

export type LlmRequest = {
  /** 系统指令;空字符串表示没有。 */
  instructions: string;
  messages: LlmMessage[];
  tools: LlmTool[];
  reasoning: { enabled: boolean; effort: string | null };
  latency: "fast" | "standard";
  maxOutputTokens: number | null;
  /** 会话级稳定缓存键,用于上游前缀缓存的路由亲和(如 prompt_cache_key)。 */
  cacheKey: string | null;
};

export type ModelUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
};

/**
 * 标准化输出契约,与宿主统一流事件一一对应。插件边接收上游数据边发出事件;
 * 文本、思考和每个工具调用都有显式的开始/结束边界,工具参数以增量交付。
 * 回放状态在流结束前发出一次,宿主存入 assistant 消息供下一轮回放。
 */
export type ModelEvent =
  | { type: "text-start" }
  | { type: "text-delta"; text: string }
  | { type: "text-end" }
  | { type: "thinking-start" }
  | { type: "thinking-delta"; text: string }
  | { type: "thinking-end" }
  | { type: "tool-call-start"; index: number; callId: string; name: string }
  | { type: "tool-call-arguments-delta"; index: number; delta: string }
  | { type: "tool-call-end"; index: number }
  | { type: "replay-state"; providerKind: string; value: JsonValue }
  | { type: "usage"; usage: ModelUsage }
  | { type: "done"; reason: "stop" | "length" | "tool-use" };

export type ProviderOutput = {
  emit(event: ModelEvent): void;
};

export type ProviderInvokeInput = {
  model: ModelSnapshot;
  /** 宿主为本次调用选中的资源;无资源 Provider 为 null。 */
  resource: ResourceSnapshot | null;
  request: LlmRequest;
};

/**
 * `resource-error` 把失败归因到选中的资源,宿主据此更新资源状态,
 * 并可在尚未发出任何事件时(未来)换一个资源重试。`patch` 同时用于
 * 持久化成功调用的副作用,例如刷新后的 access token。
 */
export type ProviderResult =
  | { status: "completed"; patch?: ResourcePatch }
  | { status: "auth-error"; message: string }
  | { status: "resource-error"; message: string; patch: ResourcePatch }
  | {
    status: "request-error";
    message: string;
    patch?: ResourcePatch;
    /** Explicit HTTP status from the transport or error event, never inferred from text. */
    httpStatus?: number;
    /** Keep the protocol fields separate from HTTP status and display text. */
    streamCode?: string;
    streamType?: string;
    /** Original Retry-After header (delta seconds or HTTP date). */
    retryAfter?: string;
    /** Preserve host transport classification without parsing message text. */
    networkError?: NetworkError["stage"];
    /** The provider declined this turn. Retrying cannot complete its tool calls. */
    refusal?: boolean;
  };

export class ProviderRefusal extends Error {}

export class ProviderStreamError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly code: string | undefined,
    readonly category: string | undefined,
    readonly detail: Record<string, unknown>,
  ) {
    super(message);
  }

  get quotaExhausted(): boolean {
    if (this.status !== undefined && this.status !== 429) return false;
    const reason = this.code || this.category;
    return reason === "insufficient_quota" || reason === "quota_exceeded" || reason === "usage_limit_reached";
  }
}

/** Assemble an HTTP SSE event, or read one already-framed WebSocket host message. */
export async function* streamPayloads(
  lines: AsyncIterable<string>,
  framing: "sse" | "message" = "sse",
): AsyncGenerator<string> {
  if (framing === "message") {
    for await (const line of lines) {
      if (line.startsWith("data:")) yield line.slice(5);
    }
    return;
  }

  let firstLine = true;
  let data: string[] = [];
  for await (let line of lines) {
    if (firstLine) {
      firstLine = false;
      if (line.startsWith("\ufeff")) line = line.slice(1);
    }
    if (line === "") {
      if (data.length > 0) {
        const payload = data.join("\n");
        data = [];
        yield payload;
      }
      continue;
    }
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    if (field !== "data") continue;
    const value = colon < 0 ? "" : line.slice(colon + 1);
    data.push(value.startsWith(" ") ? value.slice(1) : value);
  }
  // A clean EOF may omit the final empty line. The caller still validates the
  // payload; a transport error never reaches this flush.
  if (data.length > 0) yield data.join("\n");
}

/** Omitted fields and null placeholders in a delta carry no new identity. */
export function openAiToolIdentity(field: string, value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw new Error(`OpenAI tool ${field} must be a string`);
  return value;
}

/** Missing fields carry no new arguments. Malformed fields invalidate the whole call. */
export function openAiToolArguments(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string") throw new Error("OpenAI tool arguments must be a JSON string");
  return value;
}

/** Parse Retry-After as seconds or an HTTP date and reject invalid dates and mismatched weekdays. */
export function retryAfterDelayMs(header: string | undefined, nowMs = Date.now()): number | null {
  const value = header?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1_000;
  const normalized = value.replace(
    /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}:\d{2}:\d{2} GMT)$/,
    (_, weekday, day, month, shortYear, clock) => {
      const year = Number(shortYear);
      return `${weekday.slice(0, 3)}, ${day} ${month} ${year < 70 ? 2000 + year : 1900 + year} ${clock}`;
    },
  ).replace(
    /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) {1,2}(\d{1,2}) (\d{2}:\d{2}:\d{2}) (\d{4})$/,
    (_, weekday, month, day, clock, year) => `${weekday}, ${day.padStart(2, "0")} ${month} ${year} ${clock} GMT`,
  ).replace(/ [+-]0000$/, " GMT");
  const comparison = normalized.replace(/:60 GMT$/, ":59 GMT");
  const timestamp = Date.parse(comparison);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toUTCString() !== comparison) return null;
  const leapSecond = comparison === normalized ? 0 : 1_000;
  return Math.max(0, timestamp + leapSecond - nowMs);
}

/** Extract only the error. A failed Responses envelope may contain the whole conversation. */
export function streamError(label: string, event: Record<string, unknown>): Error | null {
  const failed = event.type === "response.failed";
  const response = typeof event.type === "string" && event.type.startsWith("response.") ? event.response as Record<string, unknown> | undefined : undefined;
  const raw = event.error ?? response?.error;
  if (!failed && event.type !== "error" && raw == null) return null;
  const detail = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const message = [event.message, detail.message, raw].find((item) => typeof item === "string") ?? "provider returned an error event without a message";
  const code = typeof detail.code === "string" ? detail.code : typeof event.code === "string" ? event.code : undefined;
  const category = typeof detail.type === "string" ? detail.type : undefined;
  const description = label + " error: " + message;
  const status = typeof event.status === "number" && Number.isInteger(event.status) && event.status >= 400 && event.status <= 599 ? event.status : undefined;
  return status || code || category ? new ProviderStreamError(description, status, code, category, detail) : new Error(description);
}

export function requestError(error: unknown): Extract<ProviderResult, { status: "request-error" }> {
  if (error instanceof ProviderStreamError) {
    return { status: "request-error", message: error.message, httpStatus: error.status, streamCode: error.code, streamType: error.category };
  }
  if (error instanceof ProviderRefusal) return { status: "request-error", message: error.message, refusal: true };
  return { status: "request-error", message: error instanceof Error ? error.message : String(error), networkError: error instanceof NetworkError ? error.stage : undefined };
}

export type ProviderSupport = {
  id: string;
  displayName: LocalizedText;
  description?: LocalizedText;
  /** 产品身份,用于归类与图标,如 "openai"。 */
  providerType: string;
  /** 每次调用消费的资源类型;无资源 Provider 可省略。 */
  resourceType?: string;
  models?: ModelSupport;
  invoke(
    input: ProviderInvokeInput,
    output: ProviderOutput,
    context: PluginContext,
  ): Promise<ProviderResult>;
};
