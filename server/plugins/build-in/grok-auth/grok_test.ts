import type {
  JsonValue,
  NetworkEventStream,
  NetworkResponse,
  PluginContext,
} from "cursor-byok:plugin";
import type { LlmRequest, ModelEvent } from "cursor-byok:provider";
import type { ResourceSnapshot } from "cursor-byok:resource";
import { grokDeviceOAuth } from "./oauth.ts";
import { FALLBACK_MODELS, grokModels, parseGrokModels } from "./models.ts";
import { grokProvider, isQuotaError } from "./provider.ts";
import {
  accountIdentity,
  credentialDraft,
  parseCredentialFiles,
  parseGrokUsage,
  presentAccount,
  quotaState,
  RESOURCE_TYPE,
} from "./resources.ts";

function assert(condition: unknown, message = "assertion failed"): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals(actual: unknown, expected: unknown): void {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) throw new Error(`expected ${right}, received ${left}`);
}

function jwt(payload: Record<string, unknown>): string {
  const encoded = btoa(JSON.stringify(payload)).replace(/=/g, "").replace(/\+/g, "-").replace(
    /\//g,
    "_",
  );
  return `header.${encoded}.signature`;
}

type RequestInit = { body?: string; headers?: Record<string, string> };
type FetchHandler = (url: string, init?: RequestInit) => NetworkResponse;
type StreamHandler = (url: string, init?: RequestInit) => NetworkEventStream;

function context(handlers: { fetch?: FetchHandler; stream?: StreamHandler }): PluginContext {
  return {
    network: {
      fetch: (url, init) => {
        if (!handlers.fetch) throw new Error("fetch was not expected");
        return Promise.resolve(handlers.fetch(url, init));
      },
      stream: (url, init) => {
        if (!handlers.stream) throw new Error("stream was not expected");
        return Promise.resolve(handlers.stream(url, init));
      },
    },
    signal: new AbortController().signal,
  };
}

function snapshot(privateData: JsonValue): ResourceSnapshot {
  return {
    id: "resource-1",
    type: RESOURCE_TYPE,
    key: "grok:user-1",
    privateData,
    state: { status: "ready" },
  };
}

async function* sse(lines: string[]): AsyncGenerator<string> {
  for (const line of lines) {
    yield line;
    if (line.startsWith("data:")) yield "";
  }
}

function request(): LlmRequest {
  return {
    instructions: "You are a coding assistant.",
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    reasoning: { enabled: true, effort: "medium" },
    latency: "fast",
    maxOutputTokens: 32_000,
    cacheKey: "conversation-1",
  };
}

Deno.test("account identity uses the JWT subject and drafts keep tokens private-side", async () => {
  const token = jwt({ sub: "user-1", email: "person@x.ai" });
  assertEquals(await accountIdentity(token), {
    key: "grok:user-1",
    displayName: "person@x.ai",
  });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  assertEquals(draft.key, "grok:user-1");
  const view = presentAccount(snapshot(draft.privateData));
  assert(!JSON.stringify(view).includes(token), "resource view exposed an access token");
  assertEquals(view.displayName, "person@x.ai");
});

Deno.test("credential import accepts Grok credential JSON files", () => {
  const { credentials, warnings } = parseCredentialFiles([
    {
      name: "accounts.json",
      content: JSON.stringify({
        accounts: [
          { access_token: "token-1", refresh_token: "refresh-1", email: "a@x.ai" },
          { access_token: "token-2", disabled: true },
        ],
      }),
    },
    { name: "broken.json", content: "{not json" },
  ]);
  assertEquals(credentials, [{
    accessToken: "token-1",
    refreshToken: "refresh-1",
    displayName: "a@x.ai",
  }]);
  assertEquals(warnings, ["broken.json: not valid JSON"]);
});

Deno.test("credit usage percent is inverted to remaining and drives cooling", () => {
  const quota = parseGrokUsage({
    config: {
      creditUsagePercent: 34,
      subscriptionTierDisplay: "SuperGrok",
      currentPeriod: { end: "2026-09-01T00:00:00Z" },
    },
  }, 1_700_000_000_000);
  assertEquals(quota.planLabel, "SuperGrok");
  assertEquals(quota.remainingPercent, 66);
  assertEquals(quota.resetAtMs, Date.parse("2026-09-01T00:00:00Z"));
  assertEquals(quotaState(quota, 1_700_000_000_000), { status: "ready" });

  const exhausted = parseGrokUsage({
    config: { creditUsagePercent: 100, currentPeriod: { end: 1_900_000_000.0005 } },
  }, 1_700_000_000_000);
  assertEquals(quotaState(exhausted, 1_700_000_000_000), {
    status: "cooling",
    retryAtMs: 1_900_000_000_000,
    message: "Grok credits are exhausted",
  });
  assertEquals(parseGrokUsage({ billingPeriodEnd: 1e300 }).resetAtMs, null);
});

Deno.test("missing usage with a billing period counts as unused", () => {
  const quota = parseGrokUsage({ config: { currentPeriod: { end: 1_900_000_000 } } });
  assertEquals(quota.remainingPercent, 100);
  assertEquals(quota.limitReached, false);
});

Deno.test("model discovery parses both language-models and standard list shapes", () => {
  const richModels = parseGrokModels({
    models: [
      { id: "grok-4", input_modalities: ["text", "image"], context_window: 256_000 },
      { id: "grok-3-mini", input_modalities: ["text"] },
      { id: "grok-4" },
    ],
  });
  assertEquals(richModels.map((model) => model.id), ["grok-4", "grok-3-mini"]);
  assertEquals(richModels[0].displayName, "Grok 4");
  assertEquals(richModels[0].capabilities, { images: true });
  assertEquals(richModels[1].capabilities, { images: false });

  const plainModels = parseGrokModels({ data: [{ id: "grok-4-fast" }] });
  assertEquals(plainModels.map((model) => model.id), ["grok-4-fast"]);
  assertEquals(plainModels[0].displayName, "Grok 4 Fast");
});

Deno.test("model discovery falls back to known models when the account cannot list", async () => {
  const token = jwt({ sub: "user-1" });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  const models = await grokModels.list(
    { resource: snapshot(draft.privateData) },
    context({
      fetch: () => ({
        status: 403,
        headers: {},
        body: JSON.stringify({ code: "personal-team-blocked:spending-limit" }),
      }),
    }),
  );
  assertEquals(models, FALLBACK_MODELS);
});

Deno.test("device OAuth begins with a host-held session and completes with a resource draft", async () => {
  const accessToken = jwt({ sub: "user-oauth", email: "oauth@x.ai" });
  let requestNumber = 0;
  const flowContext = context({
    fetch: (url, init) => {
      requestNumber += 1;
      if (requestNumber === 1) {
        assertEquals(url, "https://auth.x.ai/oauth2/device/code");
        assert(init?.body?.includes("scope="), "device code request must carry the scope");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            device_code: "private-device-code",
            user_code: "ABCD-EFGH",
            verification_uri: "https://accounts.x.ai/activate",
            verification_uri_complete: "https://accounts.x.ai/activate?code=ABCD-EFGH",
            expires_in: 900,
            interval: 5,
          }),
        };
      }
      assertEquals(url, "https://auth.x.ai/oauth2/token");
      assert(init?.body?.includes("device_code=private-device-code"));
      if (requestNumber === 2) {
        return {
          status: 400,
          headers: {},
          body: JSON.stringify({ error: "authorization_pending" }),
        };
      }
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({ access_token: accessToken, refresh_token: "refresh-secret" }),
      };
    },
  });

  const begun = await grokDeviceOAuth.begin(flowContext);
  assertEquals(begun.userCode, "ABCD-EFGH");
  assertEquals(begun.pollIntervalMs, 5000);

  const pending = await grokDeviceOAuth.poll(begun.session, flowContext);
  assertEquals(pending.status, "pending");

  const polled = await grokDeviceOAuth.poll(begun.session, flowContext);
  assert(polled.status === "completed", `expected completed, received ${polled.status}`);
  assertEquals(polled.resources[0].key, "grok:user-oauth");
  assertEquals(requestNumber, 3);
});

Deno.test("invoke streams normalized events from the xAI Chat Completions API", async () => {
  const token = jwt({ sub: "user-1" });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  let requestBody = "";
  let requestHeaders: Record<string, string> = {};
  const events: ModelEvent[] = [];
  const result = await grokProvider.invoke(
    {
      model: { id: "grok-4", displayName: "Grok 4" },
      resource: snapshot(draft.privateData),
      request: request(),
    },
    { emit: (event) => events.push(event) },
    context({
      stream: (url, init) => {
        assertEquals(url, "https://api.x.ai/v1/chat/completions");
        requestBody = init?.body ?? "";
        requestHeaders = init?.headers ?? {};
        return {
          status: 200,
          headers: {},
          lines: sse([
            'data: {"choices":[{"delta":{"content":"Hel"}}]}',
            'data: {"choices":[{"delta":{"content":"lo"}}]}',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":4}}}',
            "data: [DONE]",
          ]),
        };
      },
    }),
  );
  assertEquals(result, { status: "completed" });
  const body = JSON.parse(requestBody) as Record<string, unknown>;
  assertEquals(body.model, "grok-4");
  assertEquals(body.stream, true);
  assertEquals(body.prompt_cache_key, "conversation-1");
  assert(!("reasoning_effort" in body), "xAI endpoint rejects reasoning_effort");
  assert(!("service_tier" in body), "xAI endpoint rejects service_tier");
  assertEquals(requestHeaders["authorization"], `Bearer ${token}`);
  assertEquals(events, [
    { type: "text-start" },
    { type: "text-delta", text: "Hel" },
    { type: "text-delta", text: "lo" },
    { type: "text-end" },
    {
      type: "usage",
      usage: {
        inputTokens: 10,
        outputTokens: 2,
        totalTokens: null,
        cacheReadTokens: 4,
        cacheWriteTokens: null,
        reasoningTokens: null,
      },
    },
    { type: "done", reason: "stop" },
  ]);
});

Deno.test("invoke streams incremental tool calls and reasoning replay state", async () => {
  const token = jwt({ sub: "user-1" });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  const events: ModelEvent[] = [];
  const result = await grokProvider.invoke(
    {
      model: { id: "grok-4", displayName: "Grok 4" },
      resource: snapshot(draft.privateData),
      request: request(),
    },
    { emit: (event) => events.push(event) },
    context({
      stream: () => ({
        status: 200,
        headers: {},
        lines: sse([
          'data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"read_file","arguments":"{\\"path\\":"}}]}}]}',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.ts\\"}"}}]}}]}',
          'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
          "data: [DONE]",
        ]),
      }),
    }),
  );
  assertEquals(result, { status: "completed" });
  assertEquals(events, [
    { type: "thinking-start" },
    { type: "thinking-delta", text: "thinking" },
    { type: "tool-call-start", index: 0, callId: "call-1", name: "read_file" },
    { type: "tool-call-arguments-delta", index: 0, delta: '{"path":' },
    { type: "tool-call-arguments-delta", index: 0, delta: '"a.ts"}' },
    { type: "thinking-end" },
    { type: "tool-call-end", index: 0 },
    {
      type: "replay-state",
      providerKind: "openai_chat",
      value: { reasoning_content: "thinking" },
    },
    { type: "done", reason: "tool-use" },
  ]);
});

Deno.test("invoke maps quota failures to a cooling resource error", async () => {
  assert(!isQuotaError("400 invalid request"));
  assert(isQuotaError("429 credits exhausted"));
  const token = jwt({ sub: "user-1" });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  const result = await grokProvider.invoke(
    {
      model: { id: "grok-4", displayName: "Grok 4" },
      resource: snapshot(draft.privateData),
      request: request(),
    },
    { emit: () => {} },
    context({
      stream: () => ({
        status: 429,
        headers: {},
        lines: sse(['{"error":"credits exhausted"}']),
      }),
    }),
  );
  assert(result.status === "resource-error", `expected resource-error, received ${result.status}`);
  assert(result.patch.state?.status === "cooling", "quota failure should cool the resource");
});

Deno.test("background notifications preserve exactly one Grok Chat tool result per call", async () => {
  const input = request();
  for (const name of ["Shell", "Task"]) {
    const callId = name + "-background";
    input.messages.push(
      {
        role: "assistant",
        text: "",
        thinking: "",
        replayState: null,
        toolCalls: [{ name, callId, index: 0, arguments: { description: "Background work" } }],
      },
      { role: "tool", name, callId, content: "Started", isError: false, parts: [] },
      {
        role: "user",
        content: [{ type: "text", text: "<system_notification>Done</system_notification>" }],
      },
    );
  }
  let payload = "";
  const result = await grokProvider.invoke(
    {
      model: { id: "grok-4", displayName: "Grok 4" },
      resource: snapshot({ accessToken: jwt({ sub: "synthetic" }) }),
      request: input,
    },
    { emit: () => {} },
    context({
      stream: (url, init) => {
        assertEquals(url, "https://api.x.ai/v1/chat/completions");
        payload = init?.body ?? "";
        return {
          status: 200,
          headers: {},
          lines: sse([
            'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}',
            "data: [DONE]",
          ]),
        };
      },
    }),
  );
  assertEquals(result.status, "completed");
  const messages = JSON.parse(payload).messages as Array<Record<string, unknown>>;
  const calls = messages.flatMap((m) => (m.tool_calls ?? []) as Array<{ id: string }>);
  const expected = ["Shell-background", "Task-background"];
  assertEquals(calls.map((c) => c.id), expected);
  assertEquals(messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id), expected);
  const notifications = messages.filter((m) => JSON.stringify(m).includes("system_notification"));
  assertEquals(notifications.map((m) => m.role), ["user", "user"]);
});

function chatWithTool(...finishes: string[]) {
  return chatWithDeltas(
    [{ index: 0, id: "call_bg", function: { name: "Task", arguments: "{}" } }],
    ...finishes,
  );
}

async function chatWithDeltas(deltas: object[], ...finishes: string[]) {
  const events: ModelEvent[] = [];
  const result = await grokProvider.invoke(
    {
      model: { id: "grok-4", displayName: "Grok 4" },
      resource: snapshot({ accessToken: jwt({ sub: "synthetic" }) }),
      request: request(),
    },
    { emit: (event) => events.push(event) },
    context({
      stream: () => ({
        status: 200,
        headers: {},
        lines: sse([
          ...deltas.map((tool) =>
            "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [tool] } }] })
          ),
          ...finishes.map((finish_reason) =>
            "data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason }] })
          ),
          "data: [DONE]",
        ]),
      }),
    }),
  );
  return { result, events };
}

Deno.test("Chat preserves tools on ordinary stop but never promotes truncation or filtering", async () => {
  const cases = { length: "length", stop: "tool-use" };
  for (const [reason, expected] of Object.entries(cases)) {
    const { result, events } = await chatWithTool(reason);
    assertEquals(result, { status: "completed" });
    assertEquals(events, [
      { type: "tool-call-start", index: 0, callId: "call_bg", name: "Task" },
      { type: "tool-call-arguments-delta", index: 0, delta: "{}" },
      { type: "tool-call-end", index: 0 },
      { type: "done", reason: expected },
    ]);
  }
});

Deno.test("Chat preserves tools only when the finish reason is unambiguous", async () => {
  for (const reasons of [["content_filter"], ["content_filter", "stop"]]) {
    const { result, events } = await chatWithTool(...reasons);
    assert(result.status === "request-error" && result.refusal === true);
    assert(!events.some((event) => event.type === "done"));
  }
  const truncated = await chatWithTool("length", "stop");
  assertEquals(truncated.events.at(-1), { type: "done", reason: "length" });
  const conflict = await chatWithTool("stop", "tool_calls");
  assert(conflict.result.status === "request-error");
  assert(!conflict.events.some((event) => event.type === "done"));
});

Deno.test("Chat assembles fragmented IDs and names before starting a Task", async () => {
  for (const [id, name] of [["bg", "sk"], ["call_bg", "Task"]]) {
    const { result, events } = await chatWithDeltas([
      { index: 0, id: "call_", function: { name: "Ta", arguments: "" } },
      { index: 0, id, function: { name, arguments: "{" } },
      { index: 0, id: "call_bg", function: { name: "Task", arguments: "}" } },
    ], "tool_calls");
    assertEquals(result.status, "completed");
    assertEquals(events, [
      { type: "tool-call-start", index: 0, callId: "call_bg", name: "Task" },
      { type: "tool-call-arguments-delta", index: 0, delta: "{" },
      { type: "tool-call-arguments-delta", index: 0, delta: "}" },
      { type: "tool-call-end", index: 0 },
      { type: "done", reason: "tool-use" },
    ]);
  }
});

Deno.test("Chat rejects identity changes after a Task has started", async () => {
  for (const change of [{ id: "other" }, { function: { name: "Read" } }]) {
    const { result, events } = await chatWithDeltas([
      { index: 0, id: "call_bg", function: { name: "Task", arguments: "{}" } },
      { index: 0, ...change },
    ], "tool_calls");
    assertEquals(result.status, "request-error");
    assert(!events.some((event) => event.type === "tool-call-end" || event.type === "done"));
  }
});

Deno.test("Chat keeps an argumentless tool beside a parallel call with the same ID prefix", async () => {
  const { result, events } = await chatWithDeltas([
    { index: 0, id: "call_", function: { name: "Li", arguments: "" } },
    { index: 1, id: "call_", function: { name: "Re" } },
    { index: 1, id: "read", function: { name: "ad", arguments: "{}" } },
    { index: 0, id: "list", function: { name: "st" } },
  ], "tool_calls");
  assertEquals(result.status, "completed");
  assertEquals(
    events.filter((e) => e.type === "tool-call-start").sort((a, b) => a.index - b.index),
    [
      { type: "tool-call-start", index: 0, callId: "call_list", name: "List" },
      { type: "tool-call-start", index: 1, callId: "call_read", name: "Read" },
    ],
  );
  assertEquals(events.filter((e) => e.type === "tool-call-end").length, 2);
});

Deno.test("structured stream rejection cannot cool the account based on message text", async () => {
  const event = {
    error: { type: "invalid_request_error", code: null, message: "429 credits exhausted" },
  };
  const result = await grokProvider.invoke(
    {
      model: { id: "grok-4", displayName: "Test" },
      resource: snapshot({ accessToken: jwt({ sub: "test" }) }),
      request: request(),
    },
    { emit: () => {} },
    context({
      stream: () => ({
        status: 200,
        headers: {},
        lines: sse(["data: " + JSON.stringify(event), "data: [DONE]"]),
      }),
    }),
  );
  assert(result.status === "request-error", result.status);
  assert(!result.message.includes("PRIVATE_FIXTURE"));
  assert(!result.patch);
});

Deno.test("request validation must not cool the account for quota words in rejected input", async () => {
  const token = jwt({ sub: "user-1" });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  for (const status of [400, 422]) {
    const result = await grokProvider.invoke(
      {
        model: { id: "grok-4", displayName: "Test" },
        resource: snapshot(draft.privateData),
        request: request(),
      },
      { emit: () => {} },
      context({
        stream: () => ({
          status,
          headers: {},
          lines: sse([
            '{"error":{"type":"invalid_request_error","message":"rejected input: insufficient_quota 429"}}',
          ]),
        }),
      }),
    );
    assert(result.status === "request-error", result.status);
    assertEquals(result.httpStatus, status);
    assert(!result.patch);
  }
});
