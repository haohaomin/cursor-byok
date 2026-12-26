import type {
  JsonValue,
  NetworkEventStream,
  NetworkResponse,
  PluginContext,
} from "cursor-byok:plugin";
import type { LlmRequest, ModelEvent } from "cursor-byok:provider";
import type { ResourceSnapshot } from "cursor-byok:resource";
import { codexDeviceOAuth } from "./oauth.ts";
import { parseOfficialModels } from "./models.ts";
import { buildResponsesBody } from "cursor-byok:protocol/openai-responses";
import { codexProvider, isQuotaError } from "./provider.ts";
import {
  accountIdentity,
  credentialDraft,
  parseCodexUsage,
  parseCredentialFiles,
  presentAccount,
  quotaExhaustedPatch,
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
    key: "codex:acct-1",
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
    maxOutputTokens: 128_000,
    cacheKey: "conversation-1",
  };
}

Deno.test("account identity prioritizes ChatGPT account ID and drafts keep tokens private-side", async () => {
  const token = jwt({
    "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" },
    sub: "subject-1",
    email: "person@example.com",
  });
  assertEquals(await accountIdentity(token), {
    key: "codex:acct-1",
    displayName: "person@example.com",
  });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  assertEquals(draft.key, "codex:acct-1");
  const view = presentAccount(snapshot(draft.privateData));
  assert(!JSON.stringify(view).includes(token), "resource view exposed an access token");
  assertEquals(view.displayName, "person@example.com");
});

Deno.test("credential import accepts Codex auth JSON files", () => {
  const { credentials, warnings } = parseCredentialFiles([
    {
      name: "auth.json",
      content: JSON.stringify({
        tokens: {
          access_token: "access-secret",
          refresh_token: "refresh-secret",
          id_token: jwt({ email: "person@example.com" }),
        },
      }),
    },
    { name: "broken.json", content: "{not json" },
  ]);
  assertEquals(credentials, [{
    accessToken: "access-secret",
    refreshToken: "refresh-secret",
    displayName: "person@example.com",
  }]);
  assertEquals(warnings, ["broken.json: not valid JSON"]);
});

Deno.test("usage maps secondary to weekly and primary to five-hour quota", () => {
  const quota = parseCodexUsage({
    plan_type: "plus",
    rate_limit: {
      primary_window: { used_percent: 80, reset_at: 1_800_000_000 },
      secondary_window: { used_percent: 25, reset_at: 1_900_000_000 },
    },
    rate_limit_reset_credits: { available_count: 2 },
  }, 1_700_000_000_000);
  assertEquals(quota.planLabel, "ChatGPT Plus");
  assertEquals(quota.weekly?.remainingPercent, 75);
  assertEquals(quota.fiveHour?.remainingPercent, 20);
  assertEquals(quota.weekly?.resetAtMs, 1_900_000_000_000);
  assertEquals(quota.resetCreditsAvailable, 2);
  assertEquals(quotaState(quota, 1_700_000_000_000), { status: "ready" });
});

Deno.test("quota reset times cross the host boundary as valid integer milliseconds", () => {
  const now = 1_700_000_000_000;
  const quota = parseCodexUsage({
    primary_window: { used_percent: 100, reset_at: 1_800_000_000.1235 },
    secondary_window: { used_percent: 25, reset_after_seconds: 12.3456 },
  }, now);
  assertEquals(quota.fiveHour?.resetAtMs, 1_800_000_000_123);
  assertEquals(quota.weekly?.resetAtMs, now + 12345);
  for (const key of ["reset_at", "reset_after_seconds"]) {
    const invalid = parseCodexUsage({ primary_window: { [key]: 1e300 } }, now);
    assertEquals(invalid.weekly?.resetAtMs, null);
  }
});

Deno.test("exhausted quota projects a cooling state until the latest reset", () => {
  const quota = parseCodexUsage({
    rate_limit: {
      primary_window: { used_percent: 100, reset_at: 1_800_000_000 },
      secondary_window: { used_percent: 100, reset_at: 1_900_000_000 },
    },
  }, 1_700_000_000_000);
  assertEquals(quotaState(quota, 1_700_000_000_000), {
    status: "cooling",
    retryAtMs: 1_900_000_000_000,
    message: "ChatGPT quota is exhausted",
  });
  assertEquals(quotaState(quota, 1_900_000_000_000), { status: "ready" });
});

Deno.test("quota windows use reported durations even when alone or reversed", () => {
  const five = { used_percent: 75, limit_window_seconds: 18_000, reset_at: 1_800_000_000 };
  const week = { usedPercent: 45, limitWindowSeconds: 604_800, resetAt: 1_900_000_000 };
  for (
    const rate_limit of [
      { primary_window: five },
      { secondary_window: five },
      { primary_window: week, secondary_window: five },
      { primaryWindow: five, secondaryWindow: week },
    ]
  ) {
    const quota = parseCodexUsage({ rate_limit });
    assertEquals(quota.fiveHour?.remainingPercent, 25);
    assertEquals(quota.fiveHour?.resetAtMs, 1_800_000_000_000);
    assertEquals(
      quota.weekly?.remainingPercent,
      Object.keys(rate_limit).length === 2 ? 55 : undefined,
    );
  }
  const quota = parseCodexUsage({
    primary_window: { used_percent: 40, limit_window_seconds: 300 },
    secondary_window: { used_percent: 60, limit_window_seconds: 3600 },
  });
  const view = presentAccount(snapshot({ accessToken: "test", quota }));
  assertEquals(view.metrics?.map(({ value }) => value), [60, 40]);
  assert(view.metrics?.every((metric) => !["weekly", "five-hour"].includes(metric.id)));
  assert(!JSON.stringify(view.metrics).includes("Weekly"));
});

Deno.test("quota uses the reported permission even when the percentage suggests otherwise", () => {
  const now = 1_700_000_000_000;
  const rate = (allowed: boolean, used_percent: number) =>
    parseCodexUsage({
      rate_limit: {
        allowed,
        primary_window: { used_percent, limit_window_seconds: 300, reset_after_seconds: 60 },
      },
    }, now);
  assertEquals(quotaState(rate(true, 100), now), { status: "ready" });
  const denied = rate(false, 0);
  const state = quotaState(denied, now);
  assert(state.status === "cooling");
  assertEquals(state.retryAtMs, now + 60_000);
  assertEquals(quotaState(denied, now + 60_000), { status: "ready" });
  assertEquals(
    quotaState(
      parseCodexUsage({
        rate_limit: { limit_reached: false, primary_window: { used_percent: 100 } },
      }, now),
      now,
    ),
    { status: "ready" },
  );
});

Deno.test("quota cooldown with no deadline is anchored to the observation", () => {
  const now = 1_700_000_000_000;
  const quota = parseCodexUsage({ primary_window: { used_percent: 100 } }, now);
  const state = quotaState(quota, now + 1000);
  assert(state.status === "cooling");
  assertEquals(state.retryAtMs, now + 18_000_000);
  assertEquals(quotaState(quota, now + 18_000_000), { status: "ready" });
});

Deno.test("a fresh quota rejection ignores stale absolute retry dates and keeps other metrics", () => {
  const now = 1_700_000_000_000;
  const quota = parseCodexUsage({
    primary_window: { used_percent: 40, limit_window_seconds: 300 },
    rate_limit_reset_credits: { available_count: 2 },
  }, now);
  quota.resetCreditsNextExpiryAtMs = now + 9_000;
  const data = {
    accessToken: "test",
    refreshToken: null,
    accountId: null,
    displayName: "test",
    quota,
  };
  for (
    const [error, delay] of [
      ['{"reset_at":1699999999,"reset_after_seconds":30}', 30_000],
      ['{"reset_at":1699999999}', 18_000_000],
    ] as const
  ) {
    const patch = quotaExhaustedPatch(data, error, now);
    assert(patch.state?.status === "cooling");
    assertEquals(patch.state.retryAtMs, now + delay);
    const view = presentAccount(snapshot(patch.privateData!));
    assertEquals(view.metrics?.find((m) => m.id === "reset-credits")?.nextExpiryAtMs, now + 9_000);
    assertEquals(view.metrics?.find((m) => m.id === "window-300-0")?.value, 60);
  }
});

Deno.test("official model discovery excludes hidden models and puts the default first", () => {
  const models = parseOfficialModels({
    default_model: "gpt-second",
    models: [
      {
        slug: "gpt-first",
        display_name: "GPT First",
        supported_in_api: true,
        visibility: "list",
        supported_reasoning_levels: [
          { effort: "low", description: "Fast responses" },
          { effort: "medium", description: "Balanced" },
        ],
      },
      { slug: "gpt-second", supported_in_api: true, visibility: "list" },
      { slug: "gpt-hidden", supported_in_api: true, visibility: "hidden" },
      { slug: "gpt-internal", supported_in_api: false, visibility: "list" },
    ],
  });
  assertEquals(models.map((model) => model.id), ["gpt-second", "gpt-first"]);
  assertEquals(models[1].capabilities, { images: true });
  assertEquals(models[1].privateData, { reasoningEfforts: ["low", "medium"] });
});

Deno.test("device OAuth begins with a host-held session and completes with a resource draft", async () => {
  const accessToken = jwt({
    "https://api.openai.com/auth": { chatgpt_account_id: "acct-oauth" },
    email: "oauth@example.com",
  });
  let requestNumber = 0;
  const flowContext = context({
    fetch: (url, init) => {
      requestNumber += 1;
      if (requestNumber === 1) {
        assertEquals(url, "https://auth.openai.com/api/accounts/deviceauth/usercode");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            device_auth_id: "private-device-id",
            user_code: "ABCD-EFGH",
            expires_in: 900,
            interval: 5,
          }),
        };
      }
      if (requestNumber === 2) {
        assertEquals(url, "https://auth.openai.com/api/accounts/deviceauth/token");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            authorization_code: "authorization-code",
            code_verifier: "pkce-verifier",
          }),
        };
      }
      assertEquals(url, "https://auth.openai.com/oauth/token");
      assert(init?.body?.includes("grant_type=authorization_code"));
      assert(init?.body?.includes("code_verifier=pkce-verifier"));
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          access_token: accessToken,
          refresh_token: "refresh-secret",
          expires_in: "3600",
        }),
      };
    },
  });

  const begun = await codexDeviceOAuth.begin(flowContext);
  assertEquals(begun.userCode, "ABCD-EFGH");
  assertEquals(begun.pollIntervalMs, 5000);

  const polled = await codexDeviceOAuth.poll(begun.session, flowContext);
  assert(polled.status === "completed", `expected completed, received ${polled.status}`);
  assertEquals(polled.resources[0].key, "codex:acct-oauth");
  assert(
    typeof (polled.resources[0].privateData as Record<string, unknown>).expiresAtMs === "number",
    "OAuth expiry should be retained for proactive refresh",
  );
  assertEquals(requestNumber, 3);
});

Deno.test("invoke streams normalized events from the Codex Responses API", async () => {
  const token = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  let requestBody = "";
  let requestHeaders: Record<string, string> = {};
  const events: ModelEvent[] = [];
  const result = await codexProvider.invoke(
    {
      model: {
        id: "gpt-test",
        displayName: "GPT Test",
        privateData: { reasoningEfforts: ["medium"] },
      },
      resource: snapshot(draft.privateData),
      request: request(),
    },
    { emit: (event) => events.push(event) },
    context({
      stream: (url, init) => {
        assertEquals(url, "https://chatgpt.com/backend-api/codex/responses");
        requestBody = init?.body ?? "";
        requestHeaders = init?.headers ?? {};
        return {
          status: 200,
          headers: {},
          lines: sse([
            'data: {"type":"response.output_text.delta","delta":"Hel"}',
            'data: {"type":"response.output_text.delta","delta":"lo"}',
            'data: {"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":2,"input_tokens_details":{"cached_tokens":4}}}}',
          ]),
        };
      },
    }),
  );
  assertEquals(result, { status: "completed" });
  const body = JSON.parse(requestBody) as Record<string, unknown>;
  assertEquals(body.model, "gpt-test");
  assertEquals(body.store, false);
  assertEquals(body.reasoning, { summary: "auto", effort: "medium" });
  assertEquals(body.instructions, "You are a coding assistant.");
  assertEquals(body.include, ["reasoning.encrypted_content"]);
  assert(!("max_output_tokens" in body), "Codex endpoint rejects max_output_tokens");
  assertEquals(body.service_tier, "priority");
  assertEquals(body.prompt_cache_key, "conversation-1");
  // 缓存亲和头与 prompt_cache_key 同源。
  assertEquals(requestHeaders["session-id"], "conversation-1");
  assertEquals(requestHeaders["thread-id"], "conversation-1");
  assertEquals(requestHeaders["x-client-request-id"], "conversation-1");
  assertEquals(events, [
    { type: "text-start" },
    { type: "text-delta", text: "Hel" },
    { type: "text-delta", text: "lo" },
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
    { type: "text-end" },
    { type: "done", reason: "stop" },
  ]);
});

Deno.test("reasoning replay projects response items to valid input items", () => {
  const replayRequest = request();
  replayRequest.messages = [{
    role: "assistant",
    text: "",
    thinking: "",
    replayState: {
      providerKind: "openai_responses",
      value: {
        items: [{
          type: "reasoning",
          id: "item-1",
          status: "completed",
          summary: [{ type: "summary_text", text: "why" }],
          content: [],
          encrypted_content: "opaque",
          output_only: true,
        }],
      },
    },
    toolCalls: [],
  }];

  const body = buildResponsesBody({
    url: "https://example.com/responses",
    model: "gpt-test",
    request: replayRequest,
  });
  assertEquals(body.input, [{
    type: "reasoning",
    id: "item-1",
    summary: [{ type: "summary_text", text: "why" }],
    content: [],
    encrypted_content: "opaque",
  }]);
});

Deno.test("invoke streams incremental tool calls and replays reasoning items", async () => {
  const token = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  const events: ModelEvent[] = [];
  const result = await codexProvider.invoke(
    {
      model: { id: "gpt-test", displayName: "GPT Test" },
      resource: snapshot(draft.privateData),
      request: request(),
    },
    { emit: (event) => events.push(event) },
    context({
      stream: () => ({
        status: 200,
        headers: {},
        lines: sse([
          'data: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","call_id":"call-1","name":"read_file"}}',
          'data: {"type":"response.function_call_arguments.delta","output_index":0,"delta":"{\\"path\\":"}',
          'data: {"type":"response.function_call_arguments.delta","output_index":0,"delta":"\\"a.ts\\"}"}',
          'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","call_id":"call-1","name":"read_file","arguments":"{\\"path\\":\\"a.ts\\"}"}}',
          'data: {"type":"response.output_item.done","output_index":1,"item":{"type":"reasoning","encrypted_content":"opaque"}}',
          'data: {"type":"response.completed","response":{}}',
        ]),
      }),
    }),
  );
  assertEquals(result, { status: "completed" });
  assertEquals(events, [
    { type: "tool-call-start", index: 0, callId: "call-1", name: "read_file" },
    { type: "tool-call-arguments-delta", index: 0, delta: '{"path":' },
    { type: "tool-call-arguments-delta", index: 0, delta: '"a.ts"}' },
    { type: "tool-call-end", index: 0 },
    {
      type: "replay-state",
      providerKind: "openai_responses",
      value: { items: [{ type: "reasoning", encrypted_content: "opaque" }] },
    },
    { type: "done", reason: "tool-use" },
  ]);
});

Deno.test("invoke maps quota failures to a cooling resource error", async () => {
  assert(!isQuotaError("429 rate_limit_reached"));
  assert(isQuotaError("429 usage_limit_reached: 5-hour limit"));
  const token = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  const result = await codexProvider.invoke(
    {
      model: { id: "gpt-test", displayName: "GPT Test" },
      resource: snapshot(draft.privateData),
      request: request(),
    },
    { emit: () => {} },
    context({
      stream: () => ({
        status: 429,
        headers: {},
        lines: sse(['{"detail":"usage_limit_reached","reset_after_seconds":600.0005}']),
      }),
    }),
  );
  assert(result.status === "resource-error", `expected resource-error, received ${result.status}`);
  assert(result.patch.state?.status === "cooling", "quota failure should cool the resource");
  assert(Number.isSafeInteger(result.patch.state.retryAtMs));
  assert(
    result.patch.state.retryAtMs !== undefined && result.patch.state.retryAtMs > Date.now(),
    "cooling should carry the parsed reset time",
  );
});

Deno.test("structured stream rejection cannot cool the account based on message text", async () => {
  const event = {
    type: "response.failed",
    response: {
      instructions: "PRIVATE_FIXTURE",
      error: { code: "invalid_prompt", message: "5-hour usage_limit_reached" },
    },
  };
  const result = await codexProvider.invoke(
    {
      model: { id: "gpt-test", displayName: "Test" },
      resource: snapshot({
        accessToken: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } }),
      }),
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

Deno.test("structured quota reset survives a failed response without exposing the rest of it", async () => {
  const now = Date.now();
  const result = await codexProvider.invoke(
    {
      model: { id: "gpt-test", displayName: "Test" },
      resource: snapshot({
        accessToken: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } }),
      }),
      request: request(),
    },
    { emit: () => {} },
    context({
      stream: () => ({
        status: 200,
        headers: {},
        lines: sse([
          'data: {"type":"response.failed","response":{"instructions":"PRIVATE_FIXTURE","error":{"code":"usage_limit_reached","reset_after_seconds":600,"message":"limit"}}}',
        ]),
      }),
    }),
  );
  assert(result.status === "resource-error", result.status);
  assert(!result.message.includes("PRIVATE_FIXTURE"));
  assert(result.patch.state?.status === "cooling");
  const retry = result.patch.state.retryAtMs;
  assert(retry !== undefined && retry >= now + 600000 && retry <= Date.now() + 600000);
});

Deno.test("request validation must not cool the account for quota words in rejected input", async () => {
  const token = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } });
  const draft = await credentialDraft({
    accessToken: token,
    refreshToken: null,
    displayName: null,
  });
  for (const status of [400, 422]) {
    const result = await codexProvider.invoke(
      {
        model: { id: "gpt-test", displayName: "Test" },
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
