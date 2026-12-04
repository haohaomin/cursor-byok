import type { NetworkEventStream, PluginContext } from "cursor-byok:plugin";
import type { LlmRequest, ModelEvent } from "cursor-byok:provider";
import { streamOpenAiResponses } from "cursor-byok:protocol/openai-responses";
import plugin from "./main.ts";
import { codexWebSocketProvider } from "./provider.ts";

function assert(value: unknown, message = "assertion failed"): asserts value {
  if (!value) throw new Error(message);
}

const request: LlmRequest = {
  instructions: "Test only",
  messages: [],
  tools: [],
  reasoning: { enabled: false, effort: null },
  latency: "standard",
  maxOutputTokens: 128,
  cacheKey: "test-conversation",
};

Deno.test("Codex exposes an explicitly selectable WebSocket provider using existing accounts", () => {
  const standard = plugin.providers.find((provider) => provider.id === "codex");
  const websocket = plugin.providers.find((provider) => provider.id === "codex-websocket");
  assert(standard && websocket, "WebSocket provider is missing");
  assert(standard.resourceType === websocket.resourceType);
});

Deno.test("Responses WebSocket accepts 101 and acknowledges only a parsed terminal response", async () => {
  const events: ModelEvent[] = [];
  let completed = false;
  const response: NetworkEventStream & { complete(): Promise<void> } = {
    status: 101,
    headers: {},
    lines: (async function* () {
      yield 'data: {"type":"response.created","response":{"id":"resp-test"}}';
      yield 'data: {"type":"response.output_text.delta","delta":"ok"}';
      yield 'data: {"type":"response.completed","response":{"id":"resp-test","output":[]}}';
    })(),
    complete: () => {
      completed = true;
      return Promise.resolve();
    },
  };
  const context: PluginContext = {
    network: {
      fetch: () => {
        throw new Error("no auxiliary request expected");
      },
      stream: () => Promise.resolve(response),
    },
    signal: new AbortController().signal,
  };
  await streamOpenAiResponses({ url: "wss://example.test/responses", model: "test", request }, {
    emit: (event) => {
      if (event.type === "done") {
        assert(completed, "completion emitted before transport acknowledgment");
      }
      events.push(event);
    },
  }, context);
  assert(completed);
  assert(events.some((event) => event.type === "text-delta" && event.text === "ok"));
  assert(events.at(-1)?.type === "done");
});

function responseContext(response: NetworkEventStream): PluginContext {
  return {
    network: {
      fetch: () => {
        throw new Error("no auxiliary request expected");
      },
      stream: () => Promise.resolve(response),
    },
    signal: new AbortController().signal,
  };
}

Deno.test("WebSocket catalog display names distinguish transport without changing upstream model IDs", async () => {
  const models = await codexWebSocketProvider.models!.list({
    resource: {
      id: "account",
      type: "chatgpt-account",
      key: "test",
      privateData: { accessToken: "isolated-token" },
      state: { status: "ready" },
    },
  }, {
    network: {
      fetch: () =>
        Promise.resolve({
          status: 200,
          headers: {},
          body: JSON.stringify({ models: [{ slug: "gpt-test", display_name: "GPT Test" }] }),
        }),
      stream: () => {
        throw new Error("model discovery must use HTTP");
      },
    },
    signal: new AbortController().signal,
  });
  assert(models[0].id === "gpt-test");
  assert(models[0].displayName === "GPT Test (WebSocket)");
});

Deno.test("WebSocket error and missing terminal events cannot reuse the socket or emit done", async () => {
  for (const failure of [null, { type: "error", error: { message: "isolated-error" } }]) {
    let committed = false;
    const events: ModelEvent[] = [];
    const response: NetworkEventStream = {
      status: 101,
      headers: {},
      lines: (async function* () {
        yield 'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","content":[{"type":"output_text","text":"partial"}]}}';
        if (failure) yield `data: ${JSON.stringify(failure)}`;
      })(),
      complete: () => {
        committed = true;
        return Promise.resolve();
      },
    };
    let rejected = false;
    try {
      await streamOpenAiResponses({ url: "wss://example.test/responses", model: "test", request }, {
        emit: (event) => events.push(event),
      }, responseContext(response));
    } catch (error) {
      rejected = error instanceof Error &&
        error.message.includes(failure ? "isolated-error" : "without response.completed");
    }
    assert(rejected, "incomplete or failed WebSocket stream was accepted");
    assert(!committed && !events.some((event) => event.type === "done"));
  }
});

Deno.test("WebSocket malformed tool metadata cannot acknowledge a completed response", async () => {
  let committed = false;
  const events: ModelEvent[] = [];
  const response: NetworkEventStream = {
    status: 101,
    headers: {},
    lines: (async function* () {
      yield 'data: {"type":"response.function_call_arguments.delta","output_index":0,"delta":"{}"}';
      yield 'data: {"type":"response.completed","response":{"id":"test"}}';
    })(),
    complete: () => {
      committed = true;
      return Promise.resolve();
    },
  };
  let rejected = false;
  try {
    await streamOpenAiResponses({ url: "wss://example.test/responses", model: "test", request }, {
      emit: (event) => events.push(event),
    }, responseContext(response));
  } catch (error) {
    rejected = error instanceof Error && error.message.includes("incomplete tool metadata");
  }
  assert(rejected && !committed && !events.some((event) => event.type === "done"));
});

Deno.test("Codex WebSocket keeps account authorization, Fast and subscription request semantics", async () => {
  const input = {
    model: { id: "gpt-test", displayName: "Test" },
    resource: {
      id: "account",
      type: "chatgpt-account",
      key: "test",
      privateData: { accessToken: "isolated-token" },
      state: { status: "ready" as const },
    },
    request: { ...request, latency: "fast" as const },
  };
  let opened = false;
  const result = await codexWebSocketProvider.invoke(input, { emit: () => {} }, {
    ...responseContext({
      status: 401,
      headers: {},
      lines: (async function* () {
        yield "unauthorized";
      })(),
    }),
    network: {
      fetch: () => {
        throw new Error("unexpected HTTP fallback");
      },
      stream: (url, init) => {
        opened = true;
        assert(url === "wss://chatgpt.com/backend-api/codex/responses");
        assert(init?.headers?.authorization === "Bearer isolated-token");
        assert(init?.headers?.["OpenAI-Beta"] === "responses_websockets=2026-02-06");
        const body = JSON.parse(init?.body ?? "{}");
        assert(body.service_tier === "priority" && body.store === false);
        assert(!("max_output_tokens" in body));
        assert(body.prompt_cache_key === request.cacheKey);
        return Promise.resolve({
          status: 401,
          headers: {},
          lines: (async function* () {
            yield "unauthorized";
          })(),
        });
      },
    },
  });
  assert(opened && result.status === "auth-error");
});

Deno.test("WebSocket structured error statuses reach account refresh and rate-limit handling", async () => {
  for (const status of [401, 429, "401", 401.5]) {
    let committed = false;
    const result = await codexWebSocketProvider.invoke(
      {
        model: { id: "gpt-test", displayName: "Test" },
        resource: {
          id: "account",
          type: "chatgpt-account",
          key: "test",
          privateData: { accessToken: "isolated-token" },
          state: { status: "ready" },
        },
        request,
      },
      {
        emit: () => {
          throw new Error("error response must not emit model output");
        },
      },
      responseContext({
        status: 101,
        headers: {},
        lines: (async function* () {
          yield `data: ${
            JSON.stringify({ type: "error", status, error: { message: "request rejected" } })
          }`;
        })(),
        complete: () => {
          committed = true;
          return Promise.resolve();
        },
      }),
    );
    assert(!committed);
    if (status === 401) {
      assert(result.status === "auth-error", "structured 401 lost authorization classification");
    } else {
      assert(result.status === "request-error");
      assert(result.httpStatus === (status === 429 ? 429 : undefined));
    }
  }
});
