import type { JsonValue, PluginContext } from "../plugin.ts";
import {
  type LlmContentPart,
  type LlmReplayState,
  type LlmRequest,
  type ModelEvent,
  type ModelUsage,
  openAiToolArguments,
  openAiToolIdentity,
  type ProviderOutput,
  ProviderRefusal,
  streamError,
  streamPayloads,
} from "../provider.ts";

/** 本协议产生的回放状态种类;与宿主内置 Chat Provider 一致,可互相回放。 */
export const REPLAY_KIND = "openai_chat";

/** 上游返回非 2xx 时抛出,携带完整响应体供调用方分类。 */
export class HttpError extends Error {
  constructor(readonly status: number, readonly body: string, readonly retryAfter?: string) {
    super(`HTTP ${status}: ${body}`);
  }
}

export type OpenAiChatCall = {
  url: string;
  model: string;
  request: LlmRequest;
  headers?: Record<string, string>;
  /** 最后合并进请求体。 */
  extraBody?: Record<string, JsonValue>;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 纯文本消息保持字符串形式;混合图片时展开为分块数组。 */
function chatContent(parts: LlmContentPart[]): JsonValue {
  if (parts.every((part) => part.type === "text")) {
    return parts.map((part) => part.type === "text" ? part.text : "").join("");
  }
  return parts.map((part): JsonValue =>
    part.type === "text" ? { type: "text", text: part.text } : {
      type: "image_url",
      image_url: { url: `data:${part.mediaType};base64,${part.dataBase64}` },
    }
  );
}

function chatReasoning(state: LlmReplayState | null, model: string | null): string | null {
  if (!state) return null;
  const value = record(state.value);
  if (state.providerKind === REPLAY_KIND) return text(value?.reasoning_content);
  // DeepSeek 跨协议续写要求每一项都有完整的原生明文，不能用展示摘要补齐。
  if (state.providerKind !== "openai_responses" || !model?.split("/").at(-1)?.toLowerCase().startsWith("deepseek-")) return null;
  const items = value?.items;
  if (!Array.isArray(items) || items.length === 0) return null;
  let result = "";
  for (const raw of items) {
    const item = record(raw);
    if (item?.type !== "reasoning" || (item.status != null && item.status !== "completed")) return null;
    if (!Array.isArray(item.content) || item.content.length === 0) return null;
    for (const entry of item.content) {
      const part = record(entry);
      if (part?.type !== "reasoning_text" || typeof part.text !== "string") return null;
      result += part.text;
    }
  }
  return result;
}

export function buildChatBody(call: OpenAiChatCall): Record<string, JsonValue> {
  const messages: JsonValue[] = [];
  const model = call.extraBody?.model === undefined ? call.model : text(call.extraBody.model);
  if (call.request.instructions) {
    messages.push({ role: "system", content: call.request.instructions });
  }
  for (const message of call.request.messages) {
    if (message.role === "assistant") {
      const reasoning = chatReasoning(message.replayState, model);
      // 显式空字符串是原生回放数据，只有缺失或 null 才表示没有回放。
      if (!message.text && message.toolCalls.length === 0 && reasoning === null) continue;
      const value: Record<string, JsonValue> = {
        role: "assistant",
        content: message.text ? message.text : null,
      };
      if (reasoning !== null) value.reasoning_content = reasoning;
      if (message.toolCalls.length > 0) {
        value.tool_calls = message.toolCalls.map((toolCall) => ({
          id: toolCall.callId,
          type: "function",
          function: { name: toolCall.name, arguments: JSON.stringify(toolCall.arguments) },
        }));
      }
      messages.push(value);
    } else if (message.role === "tool") {
      messages.push({
        role: "tool",
        content: message.parts.length === 0 ? message.content : chatContent(message.parts),
        tool_call_id: message.callId,
      });
    } else {
      messages.push({ role: message.role, content: chatContent(message.content) });
    }
  }
  const body: Record<string, JsonValue> = {
    model: call.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (call.request.tools.length > 0) {
    body.tools = call.request.tools.map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
  }
  if (call.request.maxOutputTokens !== null) {
    body.max_completion_tokens = call.request.maxOutputTokens;
  }
  if (call.request.reasoning.effort !== null) {
    body.reasoning_effort = call.request.reasoning.effort;
  }
  if (call.request.latency === "fast") body.service_tier = "fast";
  if (call.request.cacheKey !== null) body.prompt_cache_key = call.request.cacheKey;
  return { ...body, ...call.extraBody };
}

type ToolState = {
  callId: string;
  name: string;
  arguments: string;
  emitted: number;
  started: boolean;
};

/** 部分上游会重发完整片段而不是增量;去重后再拼接。 */
function mergeFragment(target: string, fragment: string): string {
  if (target === fragment || target.endsWith(fragment)) return target;
  if (fragment.startsWith(target)) return fragment;
  return target + fragment;
}

function updateTool(
  index: number,
  callId: string | null,
  name: string | null,
  argumentsDelta: string | null,
  tools: Map<number, ToolState>,
): ModelEvent[] {
  let tool = tools.get(index);
  if (!tool) {
    tool = { callId: "", name: "", arguments: "", emitted: 0, started: false };
    tools.set(index, tool);
  }
  // Header fragments can precede arguments. The host binds the ID and name at start.
  if (tool.started) {
    if ((callId && callId !== tool.callId) || (name && name !== tool.name)) {
      throw new Error("OpenAI Chat changed tool identity after start");
    }
  } else {
    if (callId !== null) tool.callId = mergeFragment(tool.callId, callId);
    if (name !== null) tool.name = mergeFragment(tool.name, name);
  }
  if (argumentsDelta !== null) tool.arguments += argumentsDelta;

  const events: ModelEvent[] = [];
  if (!tool.started && tool.callId && tool.name && tool.arguments) {
    tool.started = true;
    events.push({ type: "tool-call-start", index, callId: tool.callId, name: tool.name });
  }
  if (tool.started && tool.emitted < tool.arguments.length) {
    events.push({
      type: "tool-call-arguments-delta",
      index,
      delta: tool.arguments.slice(tool.emitted),
    });
    tool.emitted = tool.arguments.length;
  }
  return events;
}

function updateUsage(previous: ModelUsage | null, value: unknown): ModelUsage | null {
  const usage = record(value);
  if (!usage) return previous;
  const inputDetails = record(usage.prompt_tokens_details);
  const counts = {
    inputTokens: count(usage.prompt_tokens) ?? previous?.inputTokens ?? null,
    outputTokens: count(usage.completion_tokens) ?? previous?.outputTokens ?? null,
    totalTokens: count(usage.total_tokens) ?? previous?.totalTokens ?? null,
    cacheReadTokens: count(inputDetails?.cached_tokens) ?? previous?.cacheReadTokens ?? null,
    cacheWriteTokens: count(inputDetails?.cache_write_tokens) ?? previous?.cacheWriteTokens ?? null,
    reasoningTokens: count(record(usage.completion_tokens_details)?.reasoning_tokens) ?? previous?.reasoningTokens ?? null,
  };
  return Object.values(counts).some((value) => value !== null) ? counts : null;
}

function isUsageTrailer(chunk: Record<string, unknown>, choice: Record<string, unknown>): boolean {
  const delta = record(choice.delta);
  return record(chunk.usage) !== null && Array.isArray(chunk.choices) && chunk.choices.length === 1 &&
    delta !== null && Object.keys(delta).length === 0 && choice.finish_reason == null &&
    Object.keys(choice).every((key) => key === "index" || key === "delta" || key === "finish_reason");
}

function mapFinish(reason: string, hasTools: boolean): "stop" | "length" | "tool-use" {
  if (reason === "tool_calls" || reason === "function_call") return "tool-use";
  if (reason === "length") return "length";
  if (reason === "content_filter") return "stop";
  // 与内置 Chat 一致，普通 stop 不覆盖已经收到的工具调用。
  return hasTools ? "tool-use" : "stop";
}

async function readBody(lines: AsyncIterable<string>): Promise<string> {
  const collected: string[] = [];
  for await (const line of lines) collected.push(line);
  return collected.join("\n");
}

/**
 * 执行一次 Chat Completions 流式调用,发出与宿主统一事件集一致的标准化事件,
 * 包括文本/思考边界与工具参数增量。非 2xx 响应抛出 `HttpError`,
 * 流内失败抛出 `Error`,由调用方分类额度与授权问题。
 */
export async function streamOpenAiChat(
  call: OpenAiChatCall,
  output: ProviderOutput,
  context: PluginContext,
): Promise<void> {
  const response = await context.network.stream(call.url, {
    method: "POST",
    headers: {
      accept: "text/event-stream",
      "content-type": "application/json",
      ...call.headers,
    },
    body: JSON.stringify(buildChatBody(call)),
  });
  if (response.status < 200 || response.status >= 300) {
    const body = await readBody(response.lines).catch((error: unknown) => `could not read upstream error body: ${String(error)}`);
    throw new HttpError(response.status, body, response.headers["retry-after"]);
  }

  let textOpen = false;
  let thinkingOpen = false;
  let reasoning: string | null = null;
  const tools = new Map<number, ToolState>();
  let finalUsage: ModelUsage | null = null;
  let finish: "stop" | "length" | "tool-use" | null = null;
  let sawDoneMarker = false;

  for await (const data of streamPayloads(response.lines)) {
    const payload = data.trim();
    if (!payload) continue;
    if (payload === "[DONE]") {
      sawDoneMarker = true;
      break;
    }
    let value: Record<string, unknown>;
    try {
      value = record(JSON.parse(payload)) ?? {};
    } catch {
      throw new Error("OpenAI Chat SSE returned invalid JSON");
    }
    finalUsage = updateUsage(finalUsage, value.usage);
    const error = streamError("OpenAI Chat", value);
    if (error) {
      if (finalUsage !== null) output.emit({ type: "usage", usage: finalUsage });
      throw error;
    }
    const choice = Array.isArray(value.choices) ? record(value.choices[0]) : null;
    if (!choice) continue;
    const finishReason = text(choice.finish_reason);
    if (finishReason === "error") {
      if (finalUsage !== null) output.emit({ type: "usage", usage: finalUsage });
      throw streamError("OpenAI Chat", choice) ?? new Error("OpenAI Chat stream reported finish_reason=error");
    }
    if (finish === "length") continue;
    if (finish === "tool-use" && isUsageTrailer(value, choice)) continue;
    const delta = record(choice.delta) ?? {};
    if (finish !== null && (tools.size > 0 || (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0))) {
      throw new Error("OpenAI Chat received a choice after its finish reason");
    }
    const reasoningDelta = text(delta.reasoning_content) ?? text(delta.reasoning);
    if (reasoningDelta !== null) reasoning = (reasoning ?? "") + reasoningDelta;
    if (reasoningDelta) {
      if (!thinkingOpen) {
        thinkingOpen = true;
        output.emit({ type: "thinking-start" });
      }
      output.emit({ type: "thinking-delta", text: reasoningDelta });
    }
    const content = text(delta.content);
    if (content) {
      if (thinkingOpen) {
        thinkingOpen = false;
        output.emit({ type: "thinking-end" });
      }
      if (!textOpen) {
        textOpen = true;
        output.emit({ type: "text-start" });
      }
      output.emit({ type: "text-delta", text: content });
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const [position, rawTool] of delta.tool_calls.entries()) {
        const toolDelta = record(rawTool);
        if (!toolDelta) continue;
        const index = count(toolDelta.index) ?? position;
        const fn = record(toolDelta.function);
        if (toolDelta.function != null && !fn) throw new Error("OpenAI Chat tool function must be an object");
        for (
          const event of updateTool(
            index,
            openAiToolIdentity("id", toolDelta.id),
            openAiToolIdentity("name", fn?.name),
            openAiToolArguments(fn?.arguments),
            tools,
          )
        ) {
          output.emit(event);
        }
      }
    }
    if (finishReason === "content_filter" && tools.size > 0) {
      throw new ProviderRefusal("OpenAI Chat filtered a tool call");
    }
    // Blank reasons mark intermediate chunks, including partial tool arguments.
    if (finishReason?.trim()) finish = mapFinish(finishReason, tools.size > 0);
  }

  if (thinkingOpen) output.emit({ type: "thinking-end" });
  if (textOpen) output.emit({ type: "text-end" });
  for (const [index, tool] of tools) {
    if (!tool.started) {
      if (finish === "length") continue;
      if (!tool.name) throw new Error("OpenAI Chat tool call is missing name");
      if (!tool.callId) tool.callId = `call-${index}`;
      tool.started = true;
      output.emit({ type: "tool-call-start", index, callId: tool.callId, name: tool.name });
      if (tool.arguments) {
        tool.emitted = tool.arguments.length;
        output.emit({ type: "tool-call-arguments-delta", index, delta: tool.arguments });
      }
    }
    output.emit({ type: "tool-call-end", index });
  }
  if (finalUsage !== null) output.emit({ type: "usage", usage: finalUsage });
  if (reasoning !== null) {
    output.emit({
      type: "replay-state",
      providerKind: REPLAY_KIND,
      value: { reasoning_content: reasoning },
    });
  }
  const reason = finish ??
    (sawDoneMarker ? (tools.size > 0 ? "tool-use" : "stop") : null);
  if (reason === null) {
    throw new Error("OpenAI Chat stream ended without finish_reason");
  }
  output.emit({ type: "done", reason });
}
