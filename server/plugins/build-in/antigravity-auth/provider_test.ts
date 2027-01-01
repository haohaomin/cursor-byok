import type {
  JsonValue,
  NetworkEventStream,
  NetworkResponse,
  PluginContext,
} from "cursor-byok:plugin";
import type { LlmRequest, ModelEvent } from "cursor-byok:provider";
import type { ResourceSnapshot } from "cursor-byok:resource";
import cursorTools from "../../../prompt/cursor/tools.json" with { type: "json" };
import { parseAntigravityModels } from "./models.ts";
import { antigravityProvider, isQuotaError } from "./provider.ts";
import { RESOURCE_TYPE } from "./resources.ts";

function assert(condition: unknown, message = "assertion failed"): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals(actual: unknown, expected: unknown): void {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) throw new Error(`expected ${right}, received ${left}`);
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
    key: "antigravity:user-1",
    privateData,
    state: { status: "ready" },
  };
}

async function* sse(lines: string[]): AsyncGenerator<string> {
  for (const line of lines) yield line;
}

function request(): LlmRequest {
  return {
    instructions: "You are an AI coding assistant.",
    messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
    tools: [],
    reasoning: { enabled: true, effort: "medium" },
    latency: "standard",
    maxOutputTokens: 65536,
    cacheKey: "conv-1",
  };
}

Deno.test("provider parses usage metadata including cachedContentTokenCount as cacheReadTokens", async () => {
  let requestBody = "";
  let requestHeaders: Record<string, string> = {};
  const events: ModelEvent[] = [];

  const result = await antigravityProvider.invoke(
    {
      model: {
        id: "gemini-3.7-flash-medium",
        displayName: "Gemini 3.7 Flash Medium",
        privateData: {},
      },
      resource: snapshot({
        accessToken: "mock-access-token",
        refreshToken: "mock-refresh-token",
        expiresAt: Date.now() + 3600_000,
        projectId: "test-project-123",
      }),
      request: request(),
    },
    { emit: (event) => events.push(event) },
    context({
      stream: (url, init) => {
        assert(url.includes("/v1internal:streamGenerateContent?alt=sse"));
        requestBody = init?.body ?? "";
        requestHeaders = init?.headers ?? {};
        return {
          status: 200,
          headers: {},
          lines: sse([
            'data: {"response":{"candidates":[{"content":{"parts":[{"thought":true,"text":"Thinking..."}]}}]}}',
            "",
            'data: {"response":{"candidates":[{"content":{"parts":[{"text":"Hello world"}]}}]}}',
            "",
            'data: {"response":{"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":120,"candidatesTokenCount":15,"totalTokenCount":135,"cachedContentTokenCount":80}}}',
          ]),
        };
      },
    }),
  );

  assertEquals(result, { status: "completed" });
  assertEquals(requestHeaders["authorization"], "Bearer mock-access-token");
  assertEquals(requestHeaders.accept, "text/event-stream");
  assert(!("session-id" in requestHeaders), "Codex-only session-id header was sent");
  assert(!("thread-id" in requestHeaders), "Codex-only thread-id header was sent");
  assert(!("x-client-request-id" in requestHeaders), "request-id header was reused as cache key");
  const body = JSON.parse(requestBody) as Record<string, unknown>;
  assertEquals(body.project, "test-project-123");
  assertEquals(body.model, "gemini-3.7-flash-medium");
  assert(!("sessionId" in body), "unsupported sessionId field was sent");
  assert(!("conversationId" in body), "unsupported conversationId field was sent");

  assertEquals(events, [
    { type: "thinking-start" },
    { type: "thinking-delta", text: "Thinking..." },
    { type: "thinking-end" },
    { type: "text-start" },
    { type: "text-delta", text: "Hello world" },
    { type: "text-end" },
    {
      type: "usage",
      usage: {
        inputTokens: 120,
        outputTokens: 15,
        totalTokens: 135,
        cacheReadTokens: 80,
        cacheWriteTokens: null,
        reasoningTokens: null,
      },
    },
    { type: "done", reason: "stop" },
  ]);
});

Deno.test("isQuotaError identifies rate limits and quota exhaustion", () => {
  assert(isQuotaError("RESOURCE_EXHAUSTED: quota exceeded"));
  assert(isQuotaError("Rate limit exceeded for model"));
  assert(isQuotaError("HTTP 429 Too Many Requests"));
  assert(!isQuotaError("Invalid authorization header"));
  assert(!isQuotaError("invalid declaration on line 4291"));
});

Deno.test("HTTP 401 asks the host to refresh Google credentials before retry", async () => {
  const events: ModelEvent[] = [];
  const result = await antigravityProvider.invoke(
    {
      model: { id: "gemini-3.7-flash", displayName: "Gemini 3.7 Flash", privateData: {} },
      resource: snapshot({
        accessToken: "expired-access",
        refreshToken: "refresh-token",
        expiresAtMs: Date.now() + 60_000,
        projectId: "test-project",
        displayName: "test",
      }),
      request: request(),
    },
    { emit: (event) => events.push(event) },
    context({
      stream: () => ({
        status: 401,
        headers: {},
        lines: sse(["unauthorized"]),
      }),
    }),
  );
  assertEquals(result.status, "auth-error");
  assert(events.length === 0, "the host may retry only before model output");
});

Deno.test("HTTP 429 preserves Google RetryInfo without an immediate endpoint retry", async () => {
  const events: ModelEvent[] = [];
  let requests = 0;
  const before = Date.now();
  const result = await antigravityProvider.invoke(
    {
      model: { id: "gemini-3.7-flash", displayName: "Gemini", privateData: {} },
      resource: snapshot({
        accessToken: "synthetic-access",
        refreshToken: "synthetic-refresh",
        projectId: "synthetic-project",
        displayName: "test",
      }),
      request: request(),
    },
    { emit: (event) => events.push(event) },
    context({
      stream: () => {
        requests++;
        return {
          status: 429,
          headers: {},
          lines: sse([JSON.stringify({
            error: {
              status: "RESOURCE_EXHAUSTED",
              details: [{
                "@type": "type.googleapis.com/google.rpc.RetryInfo",
                retryDelay: "7200s",
              }],
            },
          })]),
        };
      },
    }),
  );
  assert(result.status === "resource-error");
  assert(result.patch?.state?.status === "cooling");
  const retryAt = result.patch.state.retryAtMs!;
  assert(retryAt >= before + 7_200_000 && retryAt <= Date.now() + 7_200_000);
  assertEquals(requests, 1);
  assertEquals(events, []);
});

async function rejectedStream(status: number, lines: AsyncIterable<string>, retryAfter: string) {
  let attempts = 0;
  const result = await antigravityProvider.invoke(
    {
      model: { id: "gemini-3.1-pro-high", displayName: "Gemini" },
      resource: snapshot({
        accessToken: "synthetic",
        refreshToken: "fixture",
        projectId: "test",
      }),
      request: request(),
    },
    { emit: () => {} },
    context({
      stream: (): NetworkEventStream => {
        attempts++;
        return attempts === 1
          ? { status, headers: { "retry-after": retryAfter }, lines }
          : { status: 200, headers: {}, lines: sse(["data: [DONE]"]) };
      },
    }),
  );
  return { result, attempts };
}

Deno.test("Google preserves HTTP rejection when reading the error body fails", async () => {
  async function* truncated() {
    yield "incomplete";
    throw new Error("body ended early");
  }
  for (const status of [400, 401, 403, 422, 429, 503]) {
    const before = Date.now();
    const { result, attempts } = await rejectedStream(status, truncated(), "120");
    assertEquals(attempts, status === 503 ? 2 : 1);
    if (status === 503) assertEquals(result.status, "completed");
    else if (status === 401) assertEquals(result.status, "auth-error");
    else if (status === 429) {
      assert(result.status === "resource-error" && result.patch?.state?.status === "cooling");
      assert(result.patch.state.retryAtMs! >= before + 120_000);
    } else {
      assert(result.status === "request-error" && result.httpStatus === status);
      assertEquals(result.retryAfter, "120");
      assert(!result.message.includes("incomplete"));
    }
  }
});

Deno.test("Google quota cooldown respects the later of Retry-After and the reset", async () => {
  const date = new Date(Date.now() + 600_000).toUTCString();
  for (const [header, seconds] of [["120", 120], ["10", 90], [date, null]] as const) {
    const before = Date.now();
    const { result, attempts } = await rejectedStream(429, sse(["retry after 90s"]), header);
    assertEquals(attempts, 1);
    assert(result.status === "resource-error" && result.patch?.state?.status === "cooling");
    const retryAt = result.patch.state.retryAtMs!;
    if (seconds === null) assertEquals(retryAt, Date.parse(date));
    else assert(retryAt >= before + seconds * 1000 && retryAt <= Date.now() + seconds * 1000);
  }
});

Deno.test("quota errors stop endpoint switching while temporary endpoint failures can recover", async () => {
  for (
    const [status, body, expected, attempts] of [
      [
        503,
        JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED", message: "retry after 7200s" } }),
        "resource-error",
        1,
      ],
      [400, "bad request", "request-error", 1],
      [401, "unauthorized", "auth-error", 1],
      [503, "temporary unavailable", "completed", 2],
    ] as const
  ) {
    let calls = 0;
    const result = await antigravityProvider.invoke(
      {
        model: { id: "gemini-3.7-flash", displayName: "Gemini", privateData: {} },
        resource: snapshot({
          accessToken: "synthetic-access",
          refreshToken: "synthetic-refresh",
          projectId: "synthetic-project",
        }),
        request: request(),
      },
      { emit: () => {} },
      context({
        stream: () => {
          calls++;
          return calls === 1
            ? { status, headers: {}, lines: sse([body]) }
            : { status: 200, headers: {}, lines: sse(["data: [DONE]"]) };
        },
      }),
    );
    assertEquals(result.status, expected);
    assertEquals(calls, attempts);
  }
});

async function capturedInvocation(
  id: string,
  limit: number,
  budget: number | null,
  missingLimit = false,
) {
  const [model] = parseAntigravityModels({
    models: { [id]: { displayName: "Selected model", maxOutputTokens: limit } },
  });
  // StoredModel serializes a missing Rust Option as JSON null.
  if (missingLimit) Object.assign(model, { maxOutputTokens: null });
  const calls: Array<{ model: string; tokens: number; claude: boolean }> = [];
  const result = await antigravityProvider.invoke(
    {
      model,
      resource: snapshot({ accessToken: "synthetic-access", projectId: "test-project" }),
      request: { ...request(), maxOutputTokens: budget },
    },
    { emit: () => {} },
    context({
      stream: (_url, init) => {
        const body = JSON.parse(init?.body ?? "");
        calls.push({
          model: body.model,
          tokens: body.request.generationConfig.maxOutputTokens,
          claude: Boolean(init?.headers?.["anthropic-beta"]),
        });
        return {
          status: 200,
          headers: {},
          lines: sse([
            'data: {"response":{"candidates":[{"content":{"parts":[{"text":"OK"}]},"finishReason":"STOP"}]}}',
          ]),
        };
      },
    }),
  );
  assertEquals(result.status, "completed");
  assertEquals(calls.length, 1);
  return calls[0];
}

Deno.test("discovered Google models keep their exact IDs during inference", async () => {
  for (
    const id of [
      "gemini-3.1-pro-low",
      "gemini-3.1-pro-high",
      "gemini-pro-agent",
      "gemini-3.1-pro",
      "claude-opus-4-6-thinking",
      "claude-sonnet-4-5",
      "claude-3-5-haiku",
      "gpt-4o-mini",
    ]
  ) {
    const call = await capturedInvocation(id, 65_536, 65_536);
    assertEquals(call.model, id);
    assertEquals(call.claude, id.startsWith("claude"));
  }
});

Deno.test("Google inference respects catalog and per-call output limits", async () => {
  for (
    const [id, limit, budget, expected] of [
      ["claude-opus-4-6-thinking", 8192, 8192, 8192],
      ["gemini-3.1-pro-low", 32768, 512, 512],
      ["gemini-3.1-pro-high", 16384, null, 16384],
      ["gemini-pro-agent", 4096, 8192, 4096],
      ["synthetic-large", 100000, 90000, 90000],
    ] as const
  ) {
    const call = await capturedInvocation(id, limit, budget);
    assertEquals(call.tokens, expected);
  }
});

Deno.test("missing Google project is resolved from the selected account before streaming", async () => {
  for (const status of [200, 401, 403, 503]) {
    const projects: string[] = [];
    let lookups = 0;
    const result = await antigravityProvider.invoke(
      {
        model: { id: "gemini-3.1-pro-high", displayName: "Gemini" },
        resource: snapshot({ accessToken: "synthetic-access", refreshToken: "synthetic-refresh" }),
        request: request(),
      },
      { emit: () => {} },
      context({
        fetch: (url, init) => {
          lookups++;
          assert(url.endsWith(":loadCodeAssist"));
          assertEquals(init?.headers?.authorization, "Bearer synthetic-access");
          return {
            status,
            headers: {},
            body: JSON.stringify({ cloudaicompanionProject: "account-project" }),
          };
        },
        stream: (_url, init) => {
          projects.push(JSON.parse(init?.body ?? "").project);
          return { status: 200, headers: {}, lines: sse(["data: [DONE]"]) };
        },
      }),
    );
    assertEquals(projects, status === 200 ? ["account-project"] : []);
    assertEquals(lookups, status === 503 ? 3 : 1);
    if (status === 200) {
      assert(result.status === "completed");
      const account = result.patch?.privateData as Record<string, unknown>;
      assertEquals(account.projectId, "account-project");
      assertEquals(account.refreshToken, "synthetic-refresh");
    } else {
      assertEquals(result.status, status === 401 ? "auth-error" : "request-error");
    }
  }
});

Deno.test("an unset catalog limit from the host does not become a zero token limit", async () => {
  const call = await capturedInvocation("gemini-pro-agent", 8192, 128, true);
  assertEquals(call.tokens, 128);
});

async function invokeLines(lines: string[], input = request()) {
  const events: ModelEvent[] = [];
  let body = "";
  let attempts = 0;
  const result = await antigravityProvider.invoke(
    {
      model: { id: "gemini-3.1-pro-high", displayName: "Gemini" },
      resource: snapshot({ accessToken: "test-access", projectId: "test-project" }),
      request: input,
    },
    { emit: (event) => events.push(event) },
    context({
      stream: (_url, init) => {
        body = init?.body ?? "";
        attempts++;
        return { status: 200, headers: {}, lines: sse(lines) };
      },
    }),
  );
  return { result, events, attempts, contents: JSON.parse(body).request.contents };
}

function data(value: unknown): string[] {
  return ["data: " + JSON.stringify(value), ""];
}

function candidate(parts: unknown[], finishReason?: string): string[] {
  return data({ response: { candidates: [{ content: { parts }, finishReason }] } });
}

Deno.test("Google replays parallel calls with their own signatures, IDs and ordered results", async () => {
  for (const ids of [true, false]) {
    const parts = ["A", "B"].map((key, index) => ({
      functionCall: { ...(ids ? { id: "native_" + key } : {}), name: "Read", args: { path: key } },
      ...(index === 0 ? { thoughtSignature: "first-only" } : {}),
    }));
    const { events, result } = await invokeLines(candidate(parts, "STOP"));
    assertEquals(result.status, "completed");
    const replayState = events.find((e) => e.type === "replay-state");
    assert(replayState);
    const calls = events.filter((e) => e.type === "tool-call-start");
    assertEquals(calls.length, 2);
    if (ids) assertEquals(calls.map((c) => c.callId), ["native_A", "native_B"]);
    assert(calls[0].callId !== calls[1].callId);
    const input = request();
    input.messages.push({
      role: "assistant",
      text: "",
      thinking: "",
      replayState,
      toolCalls: calls.map(({ index, callId, name }) => ({
        index,
        callId,
        name,
        arguments: parts[index].functionCall.args,
      })),
    });
    for (const { index, callId, name } of calls.toReversed()) {
      input.messages.push({
        role: "tool",
        callId,
        name,
        content: "result-" + index,
        parts: [],
        isError: false,
      });
    }
    const replay = await invokeLines(candidate([{ text: "ok" }], "STOP"), input);
    assertEquals(replay.contents[1], { role: "model", parts });
    assertEquals(replay.contents[2], {
      role: "user",
      parts: parts.map(({ functionCall }, index) => ({
        functionResponse: {
          ...(ids ? { id: functionCall.id } : {}),
          name: "Read",
          response: { result: "result-" + index },
        },
      })),
    });
  }
});

Deno.test("Google preserves signed text boundaries without moving signatures onto calls", async () => {
  const parts = [
    { text: "开始" },
    { text: "🌏", thoughtSignature: "text-only" },
    { text: "", thoughtSignature: "empty-part" },
    { functionCall: { name: "Read", args: {} }, thoughtSignature: "call-only" },
    { text: "尾", thoughtSignature: "tail-only" },
  ];
  const { events } = await invokeLines(candidate(parts, "STOP"));
  const replayState = events.find((e) => e.type === "replay-state");
  const call = events.find((e) => e.type === "tool-call-start");
  assert(replayState && call);
  const input = request();
  input.messages.push({
    role: "assistant",
    text: "开始🌏尾",
    thinking: "display only",
    replayState,
    toolCalls: [{ index: 0, callId: call.callId, name: call.name, arguments: {} }],
  }, {
    role: "tool",
    callId: call.callId,
    name: call.name,
    content: "ok",
    parts: [],
    isError: false,
  });
  const replay = await invokeLines(candidate([{ text: "ok" }], "STOP"), input);
  assertEquals(replay.contents[1], { role: "model", parts });
});

Deno.test("Google never changes malformed MCP arguments into empty calls", async () => {
  for (const args of [false, 0, null, [], "", "null", "[]", "{"]) {
    const part = { functionCall: { name: "mcp__test__lookup", args } };
    const { result, events, attempts } = await invokeLines(candidate([part], "STOP"));
    assertEquals(result.status, "request-error");
    assertEquals(attempts, 1);
    assert(!events.some((e) => e.type === "tool-call-start" || e.type === "done"));
  }
  for (const args of [undefined, {}, { q: "hello" }, '{"q":"hello"}']) {
    const part = { functionCall: { name: "mcp__test__lookup", args } };
    const { result, events } = await invokeLines(candidate([part], "STOP"));
    assertEquals(result.status, "completed");
    const delta = events.find((e) => e.type === "tool-call-arguments-delta");
    assert(delta);
    assertEquals(JSON.parse(delta.delta), typeof args === "string" ? JSON.parse(args) : args ?? {});
    assertEquals(events.at(-1), { type: "done", reason: "tool-use" });
  }
});

Deno.test("Google blocks, invalid tools and stream errors never complete a pending call", async () => {
  const tool = { functionCall: { name: "Read", args: { path: "x" } } };
  for (
    const reason of [
      "SAFETY",
      "RECITATION",
      "MALFORMED_FUNCTION_CALL",
      "UNEXPECTED_TOOL_CALL",
      "OTHER",
    ]
  ) {
    const { result, events, attempts } = await invokeLines([
      ...candidate([tool]),
      ...candidate([], reason),
      "data: [DONE]",
    ]);
    assert(result.status === "request-error" && result.message.includes(reason), reason);
    assertEquals(!!result.refusal, reason === "SAFETY" || reason === "RECITATION");
    assertEquals(attempts, 1);
    assert(!events.some((e) => e.type === "done"));
  }
  const blocked = await invokeLines(
    data({ response: { promptFeedback: { blockReason: "SAFETY" } } }),
  );
  assert(blocked.result.status === "request-error" && blocked.result.refusal);
  assertEquals(blocked.attempts, 1);
});

Deno.test("Google keeps upstream errors and rejects damaged SSE before DONE", async () => {
  const error = { code: 400, status: "INVALID_ARGUMENT", message: "bad tool schema" };
  for (const event of [{ error }, { response: { error } }]) {
    const { result, events, attempts } = await invokeLines([...data(event), "data: [DONE]"]);
    assert(result.status === "request-error" && result.message.includes(error.message));
    assertEquals(result.httpStatus, 400);
    assertEquals(attempts, 1);
    assertEquals(events, []);
  }
  const broken = await invokeLines([
    ...candidate([{ text: "partial" }]),
    "data: {",
    "",
    "data: [DONE]",
  ]);
  assertEquals(broken.attempts, 1);
  assertEquals(broken.result.status, "request-error");
  assert(!broken.events.some((e) => e.type === "done"));
});

Deno.test("Google validation and permission errors cannot cool or rotate an account via echoed input", async () => {
  for (
    const [code, status] of [[400, "INVALID_ARGUMENT"], [422, "INVALID_ARGUMENT"], [
      403,
      "PERMISSION_DENIED",
    ]] as const
  ) {
    const error = { code, status, message: "invalid argument: rate limit retry after 86400s" };
    for (const id of ["gemini-3.1-pro-high", "claude-opus-4-6-thinking"]) {
      const result = await antigravityProvider.invoke(
        {
          model: { id, displayName: id },
          resource: snapshot({
            accessToken: "synthetic",
            refreshToken: "fixture",
            projectId: "test",
          }),
          request: request(),
        },
        {
          emit: () => {
            throw new Error("unexpected output");
          },
        },
        context({
          stream: () => ({ status: code, headers: {}, lines: sse([JSON.stringify({ error })]) }),
        }),
      );
      assert(result.status === "request-error" && result.httpStatus === code, result.status);
      assert(!result.patch);
    }
    for (
      const frame of [{ error }, { response: { error } }, {
        status: code,
        error: { code: status, message: error.message },
      }]
    ) {
      const { result, attempts, events } = await invokeLines(data(frame));
      assert(result.status === "request-error" && result.httpStatus === code, result.status);
      assert(!result.patch);
      assertEquals([attempts, events], [1, []]);
    }
  }
});

Deno.test("Google stream quota codes take precedence over arbitrary message text", async () => {
  for (
    const error of [
      { code: "invalid_request_error", message: "rejected input: quota_exceeded" },
      { message: "invalid field on line 4291" },
    ]
  ) {
    const { result } = await invokeLines(data({ error }));
    assert(result.status === "request-error" && !result.patch);
  }
  for (
    const error of [
      { code: "RESOURCE_EXHAUSTED" },
      { status: "RESOURCE_EXHAUSTED" },
      { code: 429 },
    ]
  ) {
    const before = Date.now();
    const { result } = await invokeLines(data({
      error: {
        ...error,
        message: "busy",
        details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "120s" }],
      },
    }));
    assert(result.status === "resource-error" && result.patch.state?.status === "cooling");
    const time = result.patch.state.retryAtMs!;
    assert(time >= before + 120_000 && time <= Date.now() + 120_000);
  }
});

Deno.test("Google honors HTTP status on the outer stream event", async () => {
  for (
    const [status, error, expected] of [
      [401, { code: "UNAUTHENTICATED" }, "auth-error"],
      [503, { code: "RESOURCE_EXHAUSTED" }, "resource-error"],
      [503, { status: "RESOURCE_EXHAUSTED" }, "resource-error"],
      [503, { code: "UNAVAILABLE" }, "request-error"],
      [400, { code: "RESOURCE_EXHAUSTED" }, "request-error"],
    ] as const
  ) {
    const result = await antigravityProvider.invoke(
      {
        model: { id: "gemini-3.1-pro-high", displayName: "Gemini" },
        resource: snapshot({
          accessToken: "synthetic",
          refreshToken: "fixture",
          projectId: "test",
        }),
        request: request(),
      },
      { emit: () => {} },
      context({
        stream: () => ({
          status: 200,
          headers: {},
          lines: sse(data({ status, error: { ...error, message: "retry after 12s" } })),
        }),
      }),
    );
    assertEquals(result.status, expected);
  }
});

Deno.test("Google accepts multiline SSE and preserves literal think tags in user-visible text", async () => {
  const { result, events } = await invokeLines([
    '\ufeffdata: {"response":{"candidates":[',
    ": comment",
    'data: {"content":{"parts":[{"text":"<think>literal</think>"}]},"finishReason":"STOP"}]}}',
    "",
  ]);
  assertEquals(result.status, "completed");
  assertEquals(events.filter((e) => e.type === "text-delta"), [
    { type: "text-delta", text: "<think>literal</think>" },
  ]);
});

Deno.test("Google keeps split usage snapshots, explicit zeros and billed refusals", async () => {
  const first = data({
    response: {
      usageMetadata: {
        promptTokenCount: 31,
        cachedContentTokenCount: 11,
        candidatesTokenCount: 5,
      },
    },
  });
  for (const finishReason of ["STOP", "SAFETY", "MAX_TOKENS"]) {
    for (const count of [0, 7]) {
      const { events } = await invokeLines([
        ...first,
        ...data({
          usageMetadata: {
            candidatesTokenCount: count,
            thoughtsTokenCount: 3,
            totalTokenCount: 34 + count,
          },
        }),
        ...data({
          response: {
            candidates: [{ finishReason }],
            usageMetadata: {
              promptTokenCount: -1,
              cachedContentTokenCount: null,
              thoughtsTokenCount: 2.5,
            },
          },
        }),
      ]);
      assertEquals(events.filter((e) => e.type === "usage"), [{
        type: "usage",
        usage: {
          inputTokens: 31,
          outputTokens: count,
          totalTokens: 34 + count,
          cacheReadTokens: 11,
          cacheWriteTokens: null,
          reasoningTokens: 3,
        },
      }]);
    }
  }
  const empty = await invokeLines([...data({ usageMetadata: {} }), ...candidate([], "STOP")]);
  assert(!empty.events.some((e) => e.type === "usage"));
});

Deno.test("Google token limits take precedence over partial text and tool calls", async () => {
  for (const part of [{ text: "partial" }, { functionCall: { name: "Read", args: {} } }]) {
    for (const finishReason of ["MAX_TOKENS", "STOP"]) {
      const candidate = { content: { parts: [part] }, finishReason };
      const { result, events, attempts } = await invokeLines([
        "data: " + JSON.stringify({ response: { candidates: [candidate] } }),
      ]);
      assertEquals(attempts, 1);
      assertEquals(result.status, "completed");
      const reason = finishReason === "MAX_TOKENS"
        ? "length"
        : "text" in part
        ? "stop"
        : "tool-use";
      assertEquals(events.filter((e) => e.type === "done"), [{ type: "done", reason }]);
    }
  }
});

Deno.test("a partial Google response without a terminal event cannot report success", async () => {
  const text = 'data: {"response":{"candidates":[{"content":{"parts":[{"text":"partial"}]}}]}}';
  const { result, events, attempts } = await invokeLines([text]);
  assertEquals(attempts, 1);
  assertEquals(result.status, "request-error");
  assert(events.some((e) => e.type === "text-delta"));
  assert(!events.some((e) => e.type === "done"));
  const complete = await invokeLines([text, "", "data: [DONE]"]);
  assertEquals(complete.result.status, "completed");
  assertEquals(complete.events.at(-1), { type: "done", reason: "stop" });
});

async function toolParameters(name: string, parameters: JsonValue) {
  let body = "";
  const result = await antigravityProvider.invoke(
    {
      model: { id: "gemini-3.1-pro-high", displayName: "Gemini" },
      resource: snapshot({ accessToken: "test-access", projectId: "test-project" }),
      request: { ...request(), tools: [{ name, description: "Test tool", parameters }] },
    },
    { emit: () => {} },
    context({
      stream: (_url, init) => {
        body = init?.body ?? "";
        return { status: 200, headers: {}, lines: sse(["data: [DONE]"]) };
      },
    }),
  );
  assertEquals(result.status, "completed");
  const fn = JSON.parse(body).request.tools[0].functionDeclarations[0];
  assertEquals(fn.name, name);
  return fn.parameters;
}

Deno.test("Google preserves the built-in AskQuestion title parameter", async () => {
  const ask = cursorTools.tools.find((tool) => tool.function.name === "AskQuestion")!.function;
  const parameters = await toolParameters(ask.name, ask.parameters as unknown as JsonValue);
  assertEquals(parameters.properties.title?.type, "STRING");
  assertEquals(parameters.properties.questions.items.type, "OBJECT");
  assertEquals(parameters.required, ["questions"]);
});

Deno.test("Google retains types and descriptions for all subagent progress fields", async () => {
  const tool = cursorTools.tools.find((t) => t.function.name === "UpdateCurrentStep")!.function;
  const source = tool.parameters as unknown as JsonValue;
  const original = JSON.stringify(source);
  const parameters = await toolParameters(tool.name, source);
  for (const [name, schema] of Object.entries(tool.parameters.properties)) {
    const field = parameters.properties[name];
    assertEquals(field.type, "STRING");
    assertEquals(field.minLength, 1);
    assertEquals(field.description, schema.description);
    assert(!("$ref" in field));
  }
  assertEquals(await toolParameters(tool.name, source), parameters);
  assertEquals(JSON.stringify(source), original);
});

Deno.test("Google resolves named local MCP definitions without confusing parameter names", async () => {
  const parameters = await toolParameters("mcp__test__read", {
    type: "object",
    $defs: {
      "entry/key~": { type: "string", minLength: 2, description: "entry" },
      Node: { type: "object", properties: { next: { $ref: "#/$defs/Node" } } },
    },
    properties: {
      $ref: { $ref: "#/$defs/entry~1key~0", description: "selected key" },
      $defs: { type: "array", items: { $ref: "#/$defs/entry~1key~0" } },
      node: { $ref: "#/$defs/Node" },
    },
    required: ["$ref", "$defs"],
  });
  assert(!("$defs" in parameters));
  assertEquals(parameters.required, ["$ref", "$defs"]);
  const fields = parameters.properties;
  assertEquals(fields.$ref.type, "STRING");
  assertEquals(fields.$ref.minLength, 2);
  assertEquals(fields.$ref.description, "selected key");
  assertEquals(fields.$defs.items.description, "entry");
  assertEquals(fields.node.type, "OBJECT");
  assert(!("$ref" in fields.node.properties.next));
});

Deno.test("Google sends scalar types, nullable and anyOf for MCP type arrays", async () => {
  const { properties } = await toolParameters("mcp__test__filter", {
    type: "object",
    properties: {
      type: { type: ["string", "null"], enum: ["ok", "wait", null] },
      rows: { type: ["null", "array"], items: { type: ["integer"], minimum: 0 } },
      filter: { type: ["object", "null"], properties: { format: { type: "boolean" } } },
      choice: { type: ["string", "null"], enum: ["first", "last"] },
      level: { type: ["null", "integer"], enum: [1, 2, null] },
      query: { type: ["string", "integer", "null"], description: "name or id" },
      nothing: { type: ["null"] },
    },
  });
  assertEquals(properties.type.type, "STRING");
  assertEquals(properties.type.nullable, true);
  assertEquals(properties.type.enum, ["ok", "wait"]);
  assertEquals(properties.rows.type, "ARRAY");
  assertEquals(properties.rows.nullable, true);
  assertEquals(properties.rows.items.type, "INTEGER");
  assertEquals(properties.rows.items.minimum, 0);
  assertEquals(properties.filter.type, "OBJECT");
  assertEquals(properties.filter.nullable, true);
  assertEquals(properties.filter.properties.format.type, "BOOLEAN");
  assertEquals(properties.choice.enum, ["first", "last"]);
  assert(!properties.choice.nullable);
  assertEquals(properties.level.type, "INTEGER");
  assertEquals(properties.level.enum, ["1", "2"]);
  assertEquals(properties.level.nullable, true);
  assertEquals(properties.query.description, "name or id");
  assert(!("type" in properties.query));
  assertEquals(properties.query.anyOf, [{ type: "STRING" }, { type: "INTEGER" }, { type: "NULL" }]);
  assertEquals(properties.nothing.type, "NULL");
});

Deno.test("MCP argument names are not schema keywords in Google function declarations", async () => {
  const names = ["title", "format", "default", "examples", "constructor", "properties"];
  const fields = Object.fromEntries(names.map((name) => [
    name,
    { type: "string", title: "metadata", default: "unused" },
  ]));
  const parameters = await toolParameters("mcp__test__render", {
    type: "object",
    title: "metadata",
    required: names,
    properties: {
      ...fields,
      rows: { type: "array", items: { properties: fields, required: names } },
    },
  });
  assert(!("title" in parameters));
  for (const schema of [parameters, parameters.properties.rows.items]) {
    assertEquals(schema.type, "OBJECT");
    assertEquals(schema.required, names);
    assert(!("type" in schema.properties));
    for (const name of names) assertEquals(schema.properties[name], { type: "STRING" });
  }
});
