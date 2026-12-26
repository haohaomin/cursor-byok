import {
  ProviderRefusal,
  ProviderStreamError,
  requestError,
  streamError,
  streamPayloads,
} from "cursor-byok:provider";
import type {
  LlmContentPart,
  LlmMessage,
  LlmRequest,
  ModelUsage,
  ProviderInvokeInput,
  ProviderOutput,
  ProviderResult,
  ProviderSupport,
} from "cursor-byok:provider";
import type { JsonValue, PluginContext } from "cursor-byok:plugin";
import { HttpError } from "cursor-byok:protocol/openai-chat";
import {
  ANTIGRAVITY_CLIENT_HEADERS,
  ANTIGRAVITY_ENDPOINTS,
  ANTIGRAVITY_USER_AGENT,
  antigravityModels,
} from "./models.ts";
import {
  AccountAuthenticationError,
  type AccountData,
  accountData,
  fetchAccountProjectAndTier,
  quotaExhaustedPatch,
  RESOURCE_TYPE,
} from "./resources.ts";

const QUOTA_CODES = new Set([
  "RESOURCE_EXHAUSTED",
  "QUOTA_EXCEEDED",
  "QUOTA_EXHAUSTED",
  "RATE_LIMIT_EXCEEDED",
  "MODEL_CAPACITY_EXHAUSTED",
]);

export function isQuotaError(message: string): boolean {
  return /\b(?:rate limit|too many requests|HTTP 429)\b/i.test(message) ||
    message.toUpperCase().split(/\W+/).some((word) => QUOTA_CODES.has(word));
}

function isQuotaFailure(error: HttpError | ProviderStreamError): boolean {
  if (error.status === 429) return true;
  // Validation responses can quote arbitrary input, including retry instructions.
  if (error.status === 400 || error.status === 401 || error.status === 422) return false;
  if (error instanceof ProviderStreamError) {
    const reason = error.detail.status ?? error.code ?? error.category;
    return typeof reason === "string" && QUOTA_CODES.has(reason.toUpperCase());
  }
  try {
    const detail = JSON.parse(error.body)?.error;
    const reason = detail?.status ?? detail?.code ?? detail?.type;
    if (typeof reason === "string") return QUOTA_CODES.has(reason.toUpperCase());
  } catch {
    // Some upstream errors contain plain text only.
  }
  return isQuotaError(error.body);
}

function invalidResult(message: string, stateMessage: string): ProviderResult {
  return {
    status: "resource-error",
    message,
    patch: { state: { status: "invalid", message: stateMessage } },
  };
}

async function readBody(lines: AsyncIterable<string>): Promise<string> {
  const collected: string[] = [];
  for await (const line of lines) collected.push(line);
  return collected.join("\n");
}

function randomHex(length = 8): string {
  const array = new Uint8Array(Math.ceil(length / 2));
  crypto.getRandomValues(array);
  return Array.from(array, (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, length);
}

function generateRequestId(): string {
  return `agent/${Date.now()}/${randomHex(8)}`;
}

// Keys the CloudCode v1internal Schema proto rejects with "Cannot find field"
const UNSUPPORTED_SCHEMA_KEYS: Record<string, true> = {
  "$schema": true,
  "$ref": true,
  "$defs": true,
  "$comment": true,
  "examples": true,
  "unevaluatedProperties": true,
  "unevaluatedItems": true,
  "patternProperties": true,
  "propertyNames": true,
  "exclusiveMinimum": true,
  "exclusiveMaximum": true,
  "multipleOf": true,
  "dependencies": true,
  "dependentSchemas": true,
  "dependentRequired": true,
  "deprecated": true,
  "readOnly": true,
  "writeOnly": true,
  "x-mcp-header": true,
  "const": true,
  "default": true,
  "additionalProperties": true,
  "title": true,
  "format": true,
};

function enforceUppercaseTypes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(enforceUppercaseTypes);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (Object.hasOwn(UNSUPPORTED_SCHEMA_KEYS, key)) continue;
    if (key === "properties" && child && typeof child === "object" && !Array.isArray(child)) {
      // These keys are parameter names, even when named "title", "format" or "properties".
      out[key] = Object.fromEntries(
        Object.entries(child).map(([name, schema]) => [name, enforceUppercaseTypes(schema)]),
      );
    } else if (key === "type" && typeof child === "string") {
      out[key] = child.toUpperCase();
    } else {
      out[key] = enforceUppercaseTypes(child);
    }
  }
  if (!out.type && out.properties) {
    out.type = "OBJECT";
  }
  return out;
}

function sanitizeSchema(value: unknown): unknown {
  if (!value || typeof value !== "object") {
    return { type: "OBJECT", properties: {} };
  }
  const clean = enforceUppercaseTypes(value) as Record<string, unknown>;
  if (!clean.type) clean.type = "OBJECT";
  return clean;
}

// Offsets refer to the visible assistant text. Store only the part boundaries
// and provider metadata, never another copy of the text or tool arguments.
type ReplayPart =
  | { offset: number; length: number; thoughtSignature: string }
  | { offset: number; index: number; id?: string; thoughtSignature?: string };

function assistantParts(
  msg: Extract<LlmMessage, { role: "assistant" }>,
  calls: Map<string, { index: number; id?: string }>,
) {
  const parts: Array<Record<string, unknown>> = [];
  const replay = msg.replayState?.providerKind === "antigravity"
    ? (msg.replayState.value as { parts?: ReplayPart[] } | null)?.parts
    : null;
  let cursor = 0;
  let nextCall = 0;
  const appendCall = (id?: string, thoughtSignature?: string) => {
    const call = msg.toolCalls[nextCall];
    if (!call) throw new Error("Google replay references a missing tool call");
    calls.set(call.callId, { index: nextCall++, id });
    parts.push({
      functionCall: { ...(id ? { id } : {}), name: call.name, args: call.arguments },
      ...(thoughtSignature ? { thoughtSignature } : {}),
    });
  };
  for (const part of replay ?? []) {
    if (part.offset < cursor || part.offset > msg.text.length) {
      throw new Error("Invalid Google replay position");
    }
    if (part.offset > cursor) parts.push({ text: msg.text.slice(cursor, part.offset) });
    cursor = part.offset;
    if ("index" in part) {
      if (part.index !== nextCall) throw new Error("Invalid Google tool replay order");
      appendCall(part.id, part.thoughtSignature);
    } else {
      cursor += part.length;
      if (cursor > msg.text.length) throw new Error("Incomplete Google replay text");
      parts.push({
        text: msg.text.slice(part.offset, cursor),
        thoughtSignature: part.thoughtSignature,
      });
    }
  }
  if (cursor < msg.text.length) parts.push({ text: msg.text.slice(cursor) });
  while (nextCall < msg.toolCalls.length) appendCall();
  return parts;
}

function convertToCloudCodeContents(
  instructions: string,
  messages: LlmMessage[],
): {
  contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
  systemInstruction?: { role: string; parts: Array<{ text: string }> };
} {
  const rawContents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  let systemText = instructions || "";

  const calls = new Map<string, { index: number; id?: string }>();
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === "system") {
      const txt = msg.content
        .map((p) => (p.type === "text" ? p.text : ""))
        .filter(Boolean)
        .join("\n");
      if (txt) {
        systemText += (systemText ? "\n\n" : "") + txt;
      }
      continue;
    }

    if (msg.role === "assistant") {
      calls.clear();
      const parts = assistantParts(msg, calls);
      if (parts.length > 0) {
        rawContents.push({ role: "model", parts });
      }
    } else if (msg.role === "tool") {
      const results = [msg];
      while (messages[i + 1]?.role === "tool") {
        results.push(messages[++i] as typeof msg);
      }
      results.sort((a, b) =>
        (calls.get(a.callId)?.index ?? Infinity) - (calls.get(b.callId)?.index ?? Infinity)
      );
      rawContents.push({
        role: "user",
        parts: results.map((result) => {
          const id = calls.get(result.callId)?.id;
          return {
            functionResponse: {
              ...(id ? { id } : {}),
              name: result.name || "function",
              response: { result: result.content },
            },
          };
        }),
      });
    } else if (msg.role === "user") {
      const parts: Array<Record<string, unknown>> = [];
      for (const p of msg.content) {
        if (p.type === "text") {
          if (p.text) parts.push({ text: p.text });
        } else if (p.type === "image") {
          parts.push({
            inlineData: {
              mimeType: p.mediaType,
              data: p.dataBase64,
            },
          });
        }
      }
      if (parts.length === 0) {
        parts.push({ text: " " });
      }
      rawContents.push({ role: "user", parts });
    }
  }

  // Merge consecutive same-role messages so contents strictly alternate user -> model -> user -> model
  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  for (const item of rawContents) {
    if (item.parts.length === 0) continue;
    const last = contents[contents.length - 1];
    if (last && last.role === item.role) {
      last.parts.push(...item.parts);
    } else {
      contents.push(item);
    }
  }

  if (contents.length > 0 && contents[0].role !== "user") {
    contents.unshift({ role: "user", parts: [{ text: " " }] });
  }

  return {
    contents,
    ...(systemText.trim()
      ? { systemInstruction: { role: "system", parts: [{ text: systemText.trim() }] } }
      : {}),
  };
}

function toolArguments(args: unknown): string {
  if (args === undefined) return "{}";
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      throw new Error("Google function call returned invalid JSON arguments");
    }
  }
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Google function call arguments must be an object");
  }
  return JSON.stringify(args);
}

function updateUsage(usage: ModelUsage, snapshot: Record<string, unknown>) {
  const count = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  usage.inputTokens = count(snapshot.promptTokenCount) ?? usage.inputTokens;
  usage.outputTokens = count(snapshot.candidatesTokenCount) ?? usage.outputTokens;
  usage.totalTokens = count(snapshot.totalTokenCount) ?? usage.totalTokens;
  usage.cacheReadTokens = count(snapshot.cachedContentTokenCount) ?? usage.cacheReadTokens;
  usage.reasoningTokens = count(snapshot.thoughtsTokenCount) ?? usage.reasoningTokens;
}

const REFUSALS = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_RECITATION",
]);

async function streamCloudCode(
  accessToken: string,
  projectId: string,
  input: ProviderInvokeInput,
  output: ProviderOutput,
  context: PluginContext,
): Promise<void> {
  // Discovery returns the account's own IDs. Changing one can select a
  // different model with a different output limit or quota.
  const { id } = input.model;
  const maxOutputTokens = input.model.maxOutputTokens ?? input.request.maxOutputTokens ?? 65_536;
  const { contents, systemInstruction } = convertToCloudCodeContents(
    input.request.instructions,
    input.request.messages,
  );

  const tools = input.request.tools && input.request.tools.length > 0
    ? [
      {
        functionDeclarations: input.request.tools.map((t) => ({
          name: t.name,
          description: t.description || "",
          parameters: sanitizeSchema(t.parameters),
        })),
      },
    ]
    : undefined;

  const toolConfig = tools
    ? {
      functionCallingConfig: { mode: "AUTO" },
    }
    : undefined;

  const payload = {
    project: projectId,
    model: id,
    userAgent: "antigravity",
    requestType: "agent",
    requestId: generateRequestId(),
    enabledCreditTypes: ["GOOGLE_ONE_AI"],
    request: {
      contents,
      ...(systemInstruction ? { systemInstruction } : {}),
      ...(tools ? { tools } : {}),
      ...(toolConfig ? { toolConfig } : {}),
      generationConfig: {
        maxOutputTokens: Math.min(
          input.request.maxOutputTokens ?? maxOutputTokens,
          maxOutputTokens,
        ),
      },
    },
  };

  const headers: Record<string, string> = {
    authorization: `Bearer ${accessToken}`,
    "content-type": "application/json",
    accept: "text/event-stream",
    "user-agent": ANTIGRAVITY_USER_AGENT,
    ...ANTIGRAVITY_CLIENT_HEADERS,
  };
  if (id.toLowerCase().includes("claude")) {
    headers["anthropic-beta"] =
      "claude-code-20250219,interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14";
  }

  let lastError: Error | null = null;

  for (const endpoint of ANTIGRAVITY_ENDPOINTS) {
    let receivedPayload = false;
    const usage: ModelUsage = {
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
    };
    const emitUsage = () => {
      if (Object.values(usage).some((count) => count !== null)) {
        output.emit({ type: "usage", usage });
      }
    };
    try {
      const response = await context.network.stream(
        `${endpoint}/v1internal:streamGenerateContent?alt=sse`,
        {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        },
      );

      if (response.status < 200 || response.status >= 300) {
        const errorBody = await readBody(response.lines);
        const httpError = new HttpError(
          response.status,
          errorBody,
          response.headers["retry-after"],
        );
        lastError = httpError;
        if (
          !isQuotaFailure(httpError) &&
          (response.status === 503 || response.status === 502 || response.status === 504 ||
            response.status === 404)
        ) {
          continue;
        }
        throw httpError;
      }

      let textStarted = false;
      let thinkingStarted = false;
      let finishReason: string | null = null;
      let hasTools = false;
      let toolIndex = 0;
      let textLength = 0;
      const replay: ReplayPart[] = [];

      for await (const payload of streamPayloads(response.lines)) {
        const raw = payload.trim();
        if (!raw) continue;
        receivedPayload = true;
        if (raw === "[DONE]") {
          finishReason = "STOP";
          break;
        }

        let json: Record<string, unknown>;
        try {
          json = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          throw new Error("Google SSE returned invalid JSON");
        }

        const resp = (json.response as Record<string, unknown> | undefined) ?? json;
        if (resp.usageMetadata && typeof resp.usageMetadata === "object") {
          updateUsage(usage, resp.usageMetadata as Record<string, unknown>);
        }
        const error = (json.error ?? resp.error) as Record<string, unknown> | undefined;
        if (
          typeof error?.code === "number" && Number.isInteger(error.code) && error.code >= 400 &&
          error.code <= 599
        ) {
          throw new HttpError(error.code, JSON.stringify({ error }));
        }
        const failure = streamError("Google", json) ?? streamError("Google", resp);
        if (
          failure && !(failure instanceof ProviderStreamError) && typeof error?.status === "string"
        ) {
          throw new ProviderStreamError(failure.message, undefined, error.status, undefined, error);
        }
        if (failure) throw failure;
        const feedback = resp.promptFeedback as { blockReason?: string } | undefined;
        if (feedback?.blockReason) {
          throw new ProviderRefusal("Google blocked the prompt: " + feedback.blockReason);
        }

        const candidates = resp.candidates as Array<Record<string, unknown>> | undefined;
        const candidate = candidates?.[0];
        const finish = candidate?.finishReason;
        if (typeof finish === "string" && finish && finish !== "FINISH_REASON_UNSPECIFIED") {
          if (REFUSALS.has(finish)) throw new ProviderRefusal("Google declined output: " + finish);
          if (finish !== "STOP" && finish !== "MAX_TOKENS") {
            throw new Error("Google generation failed: " + finish);
          }
          finishReason = finish;
        }
        const content = candidate?.content as Record<string, unknown> | undefined;
        const parts = content?.parts as Array<Record<string, unknown>> | undefined;

        if (parts) {
          for (const part of parts) {
            const sig = typeof part.thoughtSignature === "string"
              ? part.thoughtSignature
              : undefined;
            const isThought = part.thought === true;
            const textPart = typeof part.text === "string" ? part.text : null;
            if (!isThought && sig && !part.functionCall) {
              replay.push({
                offset: textLength,
                length: textPart?.length ?? 0,
                thoughtSignature: sig,
              });
            }

            if (isThought && textPart) {
              const cleanThought = textPart.replace(/<\/?think>/gi, "");
              if (cleanThought) {
                if (!thinkingStarted) {
                  thinkingStarted = true;
                  output.emit({ type: "thinking-start" });
                }
                output.emit({ type: "thinking-delta", text: cleanThought });
              }
            } else if (textPart) {
              if (thinkingStarted) {
                thinkingStarted = false;
                output.emit({ type: "thinking-end" });
              }
              if (!textStarted) {
                textStarted = true;
                output.emit({ type: "text-start" });
              }
              output.emit({ type: "text-delta", text: textPart });
              textLength += textPart.length;
            }

            const fnCall = part.functionCall as
              | { id?: string; name: string; args: unknown }
              | undefined;
            if (fnCall) {
              if (typeof fnCall.name !== "string" || !fnCall.name.trim()) {
                throw new Error("Google function call is missing a name");
              }
              const argsStr = toolArguments(fnCall.args);
              if (thinkingStarted) {
                thinkingStarted = false;
                output.emit({ type: "thinking-end" });
              }
              if (textStarted) {
                textStarted = false;
                output.emit({ type: "text-end" });
              }
              hasTools = true;
              const currentIdx = toolIndex++;
              const id = typeof fnCall.id === "string" && fnCall.id.trim() ? fnCall.id : undefined;
              const callId = id ?? `call_${Date.now()}_${currentIdx}`;
              replay.push({ offset: textLength, index: currentIdx, id, thoughtSignature: sig });
              output.emit({
                type: "tool-call-start",
                index: currentIdx,
                callId,
                name: fnCall.name,
              });
              output.emit({
                type: "tool-call-arguments-delta",
                index: currentIdx,
                delta: argsStr,
              });
              output.emit({
                type: "tool-call-end",
                index: currentIdx,
              });
            }
          }
        }

        if (finishReason) break;
      }

      if (!finishReason) throw new Error("Google response stream ended before completion");
      if (thinkingStarted) {
        output.emit({ type: "thinking-end" });
      }
      if (textStarted) {
        output.emit({ type: "text-end" });
      }
      if (replay.length > 0) {
        output.emit({
          type: "replay-state",
          providerKind: "antigravity",
          value: { parts: replay },
        });
      }
      emitUsage();
      const reason = finishReason === "MAX_TOKENS"
        ? "length"
        : finishReason === "STOP" && hasTools
        ? "tool-use"
        : "stop";
      output.emit({ type: "done", reason });
      return;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (receivedPayload || lastError instanceof HttpError || isQuotaError(lastError.message)) {
        emitUsage();
        throw lastError;
      }
    }
  }

  if (lastError) throw lastError;
}

async function invoke(
  input: ProviderInvokeInput,
  output: ProviderOutput,
  context: PluginContext,
): Promise<ProviderResult> {
  if (!input.resource) {
    return {
      status: "request-error",
      message: "Add a Google Antigravity account or API key before calling Antigravity",
    };
  }
  let data: AccountData;
  try {
    data = accountData(input.resource);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return invalidResult(message, message);
  }

  try {
    const projectId = data.projectId ?? (await fetchAccountProjectAndTier(
      data.accessToken,
      context.network,
      context.signal,
    )).projectId;
    context.signal.throwIfAborted();
    await streamCloudCode(data.accessToken, projectId, input, output, context);
    if (data.projectId) return { status: "completed" };
    const account = input.resource.privateData as Record<string, JsonValue>;
    return { status: "completed", patch: { privateData: { ...account, projectId } } };
  } catch (error) {
    context.signal.throwIfAborted();
    if (error instanceof AccountAuthenticationError && data.refreshToken) {
      return { status: "auth-error", message: error.message };
    }
    if (error instanceof HttpError || error instanceof ProviderStreamError) {
      if (error.status === 401 && data.refreshToken) {
        return { status: "auth-error", message: error.message };
      }
      if (isQuotaFailure(error)) {
        const body = error instanceof HttpError ? error.body : JSON.stringify(error.detail);
        return {
          status: "resource-error",
          message: error.message,
          patch: quotaExhaustedPatch(data, body),
        };
      }
      if (error instanceof ProviderStreamError) return requestError(error);
      return {
        status: "request-error",
        message: error.message,
        httpStatus: error.status,
        retryAfter: error.retryAfter,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof ProviderRefusal) && isQuotaError(message)) {
      return { status: "resource-error", message, patch: quotaExhaustedPatch(data, message) };
    }
    return requestError(error);
  }
}

export const antigravityProvider: ProviderSupport = {
  id: "antigravity",
  displayName: {
    "en-US": "Google Antigravity",
    "zh-CN": "Google Antigravity",
  },
  description: {
    "en-US": "Google Antigravity / Gemini model access with hybrid reasoning & agent tools.",
    "zh-CN": "通过 Google Antigravity / Gemini API 使用混合推理与 Agent 工具。",
  },
  providerType: "google",
  resourceType: RESOURCE_TYPE,
  models: antigravityModels,
  invoke,
};
