import type { JsonValue, PluginContext } from "../plugin.ts";
import { type LlmContentPart, type LlmRequest, type ModelEvent, openAiToolArguments, openAiToolIdentity, type ProviderOutput, streamError, streamPayloads } from "../provider.ts";

/** 本协议产生的回放状态种类;与宿主内置 Responses Provider 一致,可互相回放。 */
export const REPLAY_KIND = "openai_responses";

/** 上游返回非 2xx 时抛出,携带完整响应体供调用方分类。 */
export class HttpError extends Error {
  constructor(readonly status: number, readonly body: string, readonly retryAfter?: string) {
    super(`HTTP ${status}: ${body}`);
  }
}

export type OpenAiResponsesCall = {
  url: string;
  model: string;
  request: LlmRequest;
  headers?: Record<string, string>;
  /** 最后合并进请求体,如 { store: false }。 */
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

function contentParts(parts: LlmContentPart[], textType: "input_text" | "output_text"): JsonValue[] {
  const content: JsonValue[] = [];
  for (const part of parts) {
    if (part.type === "text") {
      if (part.text) content.push({ type: textType, text: part.text });
    } else {
      content.push({
        type: "input_image",
        detail: "auto",
        image_url: `data:${part.mediaType};base64,${part.dataBase64}`,
      });
    }
  }
  return content;
}

function replayItems(value: JsonValue): JsonValue[] {
  const items = record(value)?.items;
  if (!Array.isArray(items)) {
    throw new Error("OpenAI Responses replay state is missing items");
  }
  return items.map((item) => {
    const source = record(item);
    if (source?.type !== "reasoning") {
      throw new Error("OpenAI Responses replay state contains a non-reasoning item");
    }
    const projected: Record<string, JsonValue> = { type: "reasoning" };
    for (const field of ["id", "summary", "content", "encrypted_content"] as const) {
      if (field in source) projected[field] = source[field] as JsonValue;
    }
    return projected;
  });
}

export function buildResponsesBody(call: OpenAiResponsesCall): Record<string, JsonValue> {
  const input: JsonValue[] = [];
  for (const message of call.request.messages) {
    if (message.role === "assistant") {
      if (message.replayState?.providerKind === REPLAY_KIND) {
        input.push(...replayItems(message.replayState.value));
      }
      if (message.text) {
        input.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: message.text }],
        });
      }
      for (const toolCall of message.toolCalls) {
        input.push({
          type: "function_call",
          call_id: toolCall.callId,
          name: toolCall.name,
          arguments: JSON.stringify(toolCall.arguments),
        });
      }
    } else if (message.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: message.callId,
        output: message.parts.length === 0 ? message.content : contentParts(message.parts, "input_text"),
      });
    } else {
      const content = contentParts(message.content, "input_text");
      if (content.length > 0) input.push({ type: "message", role: message.role, content });
    }
  }
  const body: Record<string, JsonValue> = {
    model: call.model,
    input,
    stream: true,
    instructions: call.request.instructions,
    include: ["reasoning.encrypted_content"],
  };
  if (call.request.tools.length > 0) {
    body.tools = call.request.tools.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      strict: false,
    }));
  }
  if (call.request.maxOutputTokens !== null) body.max_output_tokens = call.request.maxOutputTokens;
  const reasoning = call.request.reasoning;
  if (reasoning.enabled || reasoning.effort !== null) {
    body.reasoning = {
      summary: "auto",
      ...(reasoning.effort !== null ? { effort: reasoning.effort } : {}),
    };
  }
  // OpenAI 的规范 tier 值是 priority;"fast" 只是客户端别名,上游不接受。
  if (call.request.latency === "fast") body.service_tier = "priority";
  // 会话级缓存键把请求钉到同一缓存分片,前缀缓存才能稳定命中。
  if (call.request.cacheKey !== null) body.prompt_cache_key = call.request.cacheKey;
  return { ...body, ...call.extraBody };
}

type ToolState = {
  itemId: string | null;
  callId: string | null;
  name: string | null;
  arguments: string;
  emitted: number;
  argumentsDone: boolean;
  started: boolean;
  ended: boolean;
};

function unfinishedItem(value: unknown): boolean {
  const item = record(value);
  if (item?.status == null || item.status === "completed") return false;
  return item.status === "incomplete" || item.type === "message" ||
    item.type === "reasoning" || item.type === "function_call";
}

function validateCompletion(tool: ToolState) {
  if (!tool.started) {
    throw new Error("OpenAI Responses completed with incomplete tool metadata");
  }
  if (!tool.arguments.trim()) {
    throw new Error("OpenAI Responses function call is missing arguments");
  }
}

class ResponseTools {
  readonly calls = new Map<number, ToolState>();
  readonly itemIndices = new Map<string, number>();
  readonly nonTools = new Set<number>();
  readonly nonToolIds = new Set<string>();

  nonTool(index: number | null, id: string | null) {
    if (id !== null) {
      if (this.itemIndices.has(id)) throw new Error("OpenAI Responses changed output item type");
      this.nonToolIds.add(id);
    }
    if (index === null) return;
    if (this.calls.has(index)) throw new Error("OpenAI Responses changed output item type");
    this.nonTools.add(index);
  }
}

type ToolArguments =
  | { kind: "none" }
  | { kind: "delta"; delta: string }
  | { kind: "snapshot"; snapshot: string };

// LM Studio compacts the final object. Check syntax first, then keep string
// contents, number literals and duplicate keys exactly as streamed.
function sameArgumentTokens(streamed: string, snapshot: string): boolean {
  try {
    if (!record(JSON.parse(streamed)) || !record(JSON.parse(snapshot))) return false;
  } catch {
    return false;
  }
  let i = 0, j = 0, quoted = false;
  while (i < streamed.length || j < snapshot.length) {
    if (!quoted) {
      while (i < streamed.length && streamed.charCodeAt(i) <= 32) i++;
      while (j < snapshot.length && snapshot.charCodeAt(j) <= 32) j++;
    }
    const char = streamed[i++];
    if (char !== snapshot[j++]) return false;
    if (char === '"') quoted = !quoted;
    if (quoted && char === "\\" && streamed[i++] !== snapshot[j++]) return false;
  }
  return true;
}

function updateTool(
  index: number,
  source: Record<string, unknown>,
  args: ToolArguments,
  done: boolean,
  tools: ResponseTools,
): ModelEvent[] {
  if (tools.nonTools.has(index)) throw new Error("OpenAI Responses changed output item type");
  let tool = tools.calls.get(index);
  if (!tool) {
    tool = {
      itemId: null,
      callId: null,
      name: null,
      arguments: "",
      emitted: 0,
      argumentsDone: false,
      started: false,
      ended: false,
    };
    tools.calls.set(index, tool);
  }
  const item = source.type === "function_call" ? source : null;
  const itemId = openAiToolIdentity("item_id", item ? item.id : source.item_id);
  if (itemId !== null && (!itemId.trim() || (tool.itemId !== null && tool.itemId !== itemId))) {
    throw new Error("OpenAI Responses invalid or conflicting tool item_id");
  }
  if (itemId !== null && tool.itemId === null) {
    if (tools.nonToolIds.has(itemId)) throw new Error("OpenAI Responses changed output item type");
    const previous = tools.itemIndices.get(itemId);
    if (previous !== undefined && previous !== index) throw new Error("OpenAI Responses conflicting tool item_id across output indices");
    tools.itemIndices.set(itemId, index);
  }
  tool.itemId ??= itemId;
  const callId = openAiToolIdentity("call_id", item?.call_id);
  const name = openAiToolIdentity("name", item?.name);
  if (callId !== null && (!callId.trim() || (tool.callId !== null && tool.callId !== callId))) {
    throw new Error("OpenAI Responses invalid or conflicting tool call_id");
  }
  if (name !== null && (!name.trim() || (tool.name !== null && tool.name !== name))) {
    throw new Error("OpenAI Responses invalid or conflicting tool name");
  }
  tool.callId ??= callId;
  tool.name ??= name;
  if (args.kind === "delta") {
    if (tool.argumentsDone && args.delta) {
      throw new Error("OpenAI Responses tool arguments changed after completion");
    }
    tool.arguments += args.delta;
  } else if (args.kind === "snapshot" && args.snapshot !== tool.arguments) {
    if (!tool.argumentsDone && args.snapshot.startsWith(tool.arguments)) {
      tool.arguments += args.snapshot.slice(tool.arguments.length);
    } else if (!sameArgumentTokens(tool.arguments, args.snapshot)) {
      throw new Error("OpenAI Responses final tool arguments do not match streamed arguments");
    }
  }

  const events: ModelEvent[] = [];
  if (!tool.started && tool.callId !== null && tool.name !== null) {
    tool.started = true;
    events.push({ type: "tool-call-start", index, callId: tool.callId, name: tool.name });
  }
  if (tool.started && tool.emitted < tool.arguments.length) {
    events.push({ type: "tool-call-arguments-delta", index, delta: tool.arguments.slice(tool.emitted) });
    tool.emitted = tool.arguments.length;
  }
  // An arguments.done event can precede the item carrying the call ID and name.
  tool.argumentsDone ||= done;
  if (done && !tool.ended && (tool.started || item !== null)) {
    validateCompletion(tool);
    tool.ended = true;
    events.push({ type: "tool-call-end", index });
  }
  return events;
}

// Output items and content parts each have their own current index.
class IndexedText<T> {
  private current: number | null = null;
  readonly values = new Map<number | null, T>();

  constructor(private readonly create: () => T) {}

  select(index: number | null): T {
    if (index !== null) {
      if (this.current === null && this.values.has(null)) {
        this.values.set(index, this.values.get(null)!);
        this.values.delete(null);
      }
      this.current = index;
    }
    if (!this.values.has(this.current)) this.values.set(this.current, this.create());
    return this.values.get(this.current)!;
  }
}

function requiredIndex(value: Record<string, unknown>): number {
  const index = count(value.output_index);
  if (index === null) throw new Error("OpenAI Responses event is missing output_index");
  return index;
}

function usageEvent(value: unknown): ModelEvent | null {
  const usage = record(value);
  if (!usage) return null;
  const inputDetails = record(usage.input_tokens_details);
  const counts = {
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
    totalTokens: count(usage.total_tokens),
    cacheReadTokens: count(inputDetails?.cached_tokens),
    cacheWriteTokens: count(inputDetails?.cache_write_tokens),
    reasoningTokens: count(record(usage.output_tokens_details)?.reasoning_tokens),
  };
  return Object.values(counts).some((value) => value !== null) ? { type: "usage", usage: counts } : null;
}

async function readBody(lines: AsyncIterable<string>): Promise<string> {
  const collected: string[] = [];
  for await (const line of lines) collected.push(line);
  return collected.join("\n");
}

/**
 * 执行一次 Responses API 流式调用,发出与宿主统一事件集一致的标准化事件,
 * 包括文本/思考边界、工具参数增量与加密推理回放状态。非 2xx 响应抛出
 * `HttpError`,流内失败抛出 `Error`,由调用方分类额度与授权问题。
 */
export async function streamOpenAiResponses(
  call: OpenAiResponsesCall,
  output: ProviderOutput,
  context: PluginContext,
): Promise<void> {
  const websocket = new URL(call.url).protocol === "wss:";
  const response = await context.network.stream(call.url, {
    method: "POST",
    headers: {
      accept: websocket ? "application/json" : "text/event-stream",
      "content-type": "application/json",
      ...call.headers,
    },
    body: JSON.stringify(buildResponsesBody(call)),
  });
  if (websocket ? response.status !== 101 : response.status < 200 || response.status >= 300) {
    const body = await readBody(response.lines).catch((error: unknown) => `could not read upstream error body: ${String(error)}`);
    throw new HttpError(response.status, body, response.headers["retry-after"]);
  }

  let textOpen = false;
  const texts = new IndexedText(() => new IndexedText(() => ({ value: "" })));
  const selectText = (event: Record<string, unknown>) => texts.select(count(event.output_index)).select(count(event.content_index));
  let thinkingOpen = false;
  const tools = new ResponseTools();
  const reasoningItems: JsonValue[] = [];
  let incompleteItem = false;
  let sawCompletedItem = false;
  let terminal = false;
  const completeTransport = async () => {
    if (websocket) {
      if (!response.complete) throw new Error("Responses WebSocket transport has no completion acknowledgment");
      await response.complete();
    }
  };

  const closeThinking = () => {
    if (thinkingOpen) {
      thinkingOpen = false;
      output.emit({ type: "thinking-end" });
    }
  };
  const closeText = () => {
    if (textOpen) {
      textOpen = false;
      output.emit({ type: "text-end" });
    }
  };
  // 流式增量可能落后于最终文本;补发缺失的后缀。
  const reconcileText = (part: { value: string }, finalText: string) => {
    const streamedText = part.value;
    if (finalText.startsWith(streamedText) && finalText.length > streamedText.length) {
      if (!textOpen) {
        textOpen = true;
        output.emit({ type: "text-start" });
      }
      output.emit({ type: "text-delta", text: finalText.slice(streamedText.length) });
      part.value = finalText;
    }
  };
  const reconcileItem = (index: number | null, item: Record<string, unknown>) => {
    if (!Array.isArray(item.content)) return;
    const parts = texts.select(index);
    const snapshot: [number, string][] = [];
    for (const [position, value] of item.content.entries()) {
      const part = record(value);
      if (part?.type === "output_text" && typeof part.text === "string") {
        snapshot.push([position, part.text]);
      }
    }
    // Without content indices, deltas may have spanned multiple parts.
    const prefix = parts.values.get(null);
    if (prefix) {
      const joined = snapshot.map(([, value]) => value).join("");
      reconcileText(prefix, joined);
      if (prefix.value !== joined) return;
      parts.values.delete(null);
      for (const [position, value] of snapshot) parts.select(position).value = value;
      return;
    }
    for (const [position, value] of snapshot) reconcileText(parts.select(position), value);
  };
  const finishTool = (index: number, item: Record<string, unknown>) => {
    const snapshot = openAiToolArguments(item.arguments);
    const args: ToolArguments = snapshot === null ? { kind: "none" } : { kind: "snapshot", snapshot };
    return updateTool(index, item, args, true, tools);
  };
  const endStartedTools = () => {
    for (const [index, tool] of tools.calls) {
      if (tool.started && !tool.ended) {
        tool.ended = true;
        output.emit({ type: "tool-call-end", index });
      }
    }
  };
  const emitReplayState = () => {
    if (reasoningItems.length > 0) {
      output.emit({ type: "replay-state", providerKind: REPLAY_KIND, value: { items: reasoningItems.slice() } });
      reasoningItems.length = 0;
    }
  };

  for await (const data of streamPayloads(response.lines, websocket ? "message" : "sse")) {
    const payload = data.trim();
    if (!payload) continue;
    if (payload === "[DONE]") break;
    let value: Record<string, unknown>;
    try {
      value = record(JSON.parse(payload)) ?? {};
    } catch {
      throw new Error("OpenAI Responses SSE returned invalid JSON");
    }
    // A status inside the stream can follow model output. Only the initial
    // transport response may enter a plugin's pre-output HTTP retry loop.
    const error = streamError("OpenAI Responses", value);
    if (error) {
      const reportedUsage = usageEvent(record(value.response)?.usage);
      if (reportedUsage) output.emit(reportedUsage);
      throw error;
    }
    if (
      value.type === "response.output_text.delta" || value.type === "response.output_text.done" ||
      value.type === "response.reasoning_text.delta" || value.type === "response.reasoning_text.done" ||
      value.type === "response.reasoning_summary_text.delta" || value.type === "response.reasoning_summary_text.done" ||
      value.type === "response.content_part.added" || value.type === "response.content_part.done"
    ) {
      tools.nonTool(count(value.output_index), text(value.item_id));
    } else if (value.type === "response.output_item.added" || value.type === "response.output_item.done") {
      const item = record(value.item);
      if (typeof item?.type === "string" && item.type !== "function_call") {
        tools.nonTool(count(value.output_index), text(item.id));
      }
    }
    switch (value.type) {
      case "response.output_text.delta": {
        closeThinking();
        if (!textOpen) {
          textOpen = true;
          output.emit({ type: "text-start" });
        }
        const delta = text(value.delta);
        if (delta !== null) {
          selectText(value).value += delta;
          output.emit({ type: "text-delta", text: delta });
        }
        break;
      }
      case "response.output_text.done":
      case "response.content_part.done": {
        let snapshot = value;
        if (value.type === "response.content_part.done") {
          const part = record(value.part);
          if (part?.type !== "output_text") break;
          snapshot = part;
        }
        const finalText = text(snapshot.text);
        if (finalText !== null) reconcileText(selectText(value), finalText);
        closeText();
        break;
      }
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_text.delta": {
        if (!thinkingOpen) {
          thinkingOpen = true;
          output.emit({ type: "thinking-start" });
        }
        const delta = text(value.delta);
        if (delta !== null) output.emit({ type: "thinking-delta", text: delta });
        break;
      }
      case "response.reasoning_summary_text.done":
      case "response.reasoning_text.done":
        closeThinking();
        break;
      case "response.output_item.added": {
        const item = record(value.item);
        if (item?.type !== "function_call") break;
        const snapshot = openAiToolArguments(item.arguments);
        const args: ToolArguments = snapshot ? { kind: "snapshot", snapshot } : { kind: "none" };
        for (const event of updateTool(requiredIndex(value), item, args, false, tools)) {
          output.emit(event);
        }
        break;
      }
      case "response.output_item.done": {
        const item = record(value.item);
        if (unfinishedItem(item)) {
          incompleteItem = true;
          if (item?.type === "function_call") break;
        }
        if (item?.type === "reasoning") {
          closeThinking();
          reasoningItems.push(item as JsonValue);
        } else if (item?.type === "message") {
          sawCompletedItem = true;
          reconcileItem(count(value.output_index), item);
          closeText();
        } else if (item?.type === "function_call") {
          sawCompletedItem = true;
          for (const event of finishTool(requiredIndex(value), item)) output.emit(event);
        }
        break;
      }
      case "response.function_call_arguments.delta": {
        const delta = text(value.delta);
        if (delta === null) throw new Error("OpenAI Responses tool arguments delta must be a string");
        for (const event of updateTool(requiredIndex(value), value, { kind: "delta", delta }, false, tools)) {
          output.emit(event);
        }
        break;
      }
      case "response.function_call_arguments.done": {
        const snapshot = text(value.arguments);
        const index = requiredIndex(value);
        if (!snapshot?.trim()) throw new Error("OpenAI Responses function call is missing arguments");
        for (const event of updateTool(index, value, { kind: "snapshot", snapshot }, true, tools)) {
          output.emit(event);
        }
        break;
      }
      case "response.completed": {
        const { usage, output: items, status } = record(value.response) ?? {};
        if (status != null && status !== "completed") {
          throw new Error("OpenAI Responses completion has conflicting response status");
        }
        const reportedUsage = usageEvent(usage);
        if (reportedUsage) output.emit(reportedUsage);
        if (incompleteItem || (Array.isArray(items) && items.some(unfinishedItem))) {
          throw new Error("OpenAI Responses completed with an incomplete item");
        }
        closeThinking();
        if (Array.isArray(items)) {
          const reasoning = items.filter((item) => record(item)?.type === "reasoning");
          if (reasoning.length) reasoningItems.splice(0, reasoningItems.length, ...reasoning);
          // Reject conflicting items before any text or calls escape the snapshot.
          const events = items.map((value, index) => {
            const item = record(value);
            if (item?.type === "function_call") return finishTool(index, item);
            if (typeof item?.type === "string") tools.nonTool(index, text(item.id));
            return [];
          });
          for (const [index, value] of items.entries()) {
            const item = record(value);
            for (const event of events[index]) output.emit(event);
            if (item?.type === "message") {
              reconcileItem(index, item);
              closeText();
            }
          }
        }
        closeText();
        for (const tool of tools.calls.values()) {
          if (!tool.ended) validateCompletion(tool);
        }
        endStartedTools();
        await completeTransport();
        terminal = true;
        emitReplayState();
        output.emit({ type: "done", reason: tools.calls.size ? "tool-use" : "stop" });
        break;
      }
      case "response.incomplete": {
        closeThinking();
        closeText();
        endStartedTools();
        const reportedUsage = usageEvent(record(value.response)?.usage);
        if (reportedUsage) output.emit(reportedUsage);
        await completeTransport();
        terminal = true;
        output.emit({ type: "done", reason: "length" });
        break;
      }
    }
    if (terminal) break;
  }

  if (!websocket && !terminal && sawCompletedItem && !incompleteItem) {
    closeThinking();
    closeText();
    for (const tool of tools.calls.values()) {
      if (!tool.ended) {
        throw new Error("OpenAI Responses stream ended with an incomplete tool call");
      }
    }
    terminal = true;
    emitReplayState();
    output.emit({ type: "done", reason: tools.calls.size ? "tool-use" : "stop" });
  }
  if (!terminal) {
    throw new Error("OpenAI Responses stream ended without response.completed or response.incomplete");
  }
}
