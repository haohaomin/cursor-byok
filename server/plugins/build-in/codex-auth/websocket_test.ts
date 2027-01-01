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

Deno.test("WebSocket error events preserve overflow, authentication and quota signals", async () => {
  for (
    const [status, code] of [
      [400, "context_length_exceeded"],
      [401],
      [429],
      [429, "usage_limit_reached"],
      ["401"],
      [401.5],
    ] as const
  ) {
    let committed = false;
    const event = {
      type: "error",
      status,
      code,
      error: { message: "request rejected", input: "PRIVATE_FIXTURE", reset_after_seconds: 600 },
    };
    const start = Date.now();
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
          yield `data: ${JSON.stringify(event)}`;
        })(),
        complete: () => {
          committed = true;
          return Promise.resolve();
        },
      }),
    );
    assert(!committed);
    assert(result.status !== "completed" && !result.message.includes("PRIVATE_FIXTURE"));
    if (status === 401) {
      assert(result.status === "auth-error", "structured 401 lost authorization classification");
    } else if (status === 400) {
      assert(result.status === "request-error");
      assert(result.httpStatus === 400 && result.streamCode === "context_length_exceeded");
    } else if (code === "usage_limit_reached") {
      assert(result.status === "resource-error" && result.patch.state?.status === "cooling");
      const retry = result.patch.state.retryAtMs;
      assert(retry !== undefined && retry >= start + 600000 && retry <= Date.now() + 600000);
    } else {
      assert(result.status === "request-error");
      assert(result.httpStatus === (status === 429 ? 429 : undefined));
    }
  }
});

const finalCall = {
  type: "function_call",
  id: "fc_1",
  call_id: "call_1",
  name: "TodoWrite",
  arguments: JSON.stringify({ merge: true, todos: [{ id: "next", status: "completed" }] }),
  status: "completed",
};

async function snapshotStream(
  url: string,
  frames: unknown[],
  events: ModelEvent[],
  commit: () => void,
) {
  await streamOpenAiResponses(
    { url, model: "test", request },
    {
      emit: (event) => events.push(event),
    },
    responseContext({
      status: url.startsWith("wss:") ? 101 : 200,
      headers: {},
      lines: (async function* () {
        for (const frame of frames) {
          yield "data: " + JSON.stringify(frame);
          if (!url.startsWith("wss:")) yield "";
        }
      })(),
      complete: () => {
        commit();
        return Promise.resolve();
      },
    }),
  );
}

Deno.test("Responses snapshot delivers each tool once with text and native reasoning", async () => {
  const reasoning = { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "opaque" };
  const message = { type: "message", content: [{ type: "output_text", text: "Updating" }] };
  const output = [reasoning, message, finalCall];
  const final = { type: "response.completed", response: { id: "resp", output } };
  const added = {
    type: "response.output_item.added",
    output_index: 2,
    item: { ...finalCall, arguments: "", status: "in_progress" },
  };
  const item = { type: "response.output_item.done", output_index: 2, item: finalCall };
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (
      const frames of [
        [final],
        [
          added,
          {
            type: "response.function_call_arguments.delta",
            output_index: 2,
            item_id: finalCall.id,
            delta: finalCall.arguments,
          },
          item,
          final,
        ],
        [added, {
          type: "response.function_call_arguments.delta",
          output_index: 2,
          delta: '{"merge":',
        }, final],
        [{
          type: "response.function_call_arguments.done",
          output_index: 2,
          arguments: finalCall.arguments,
        }, final],
        [
          { type: "response.reasoning_summary_text.delta", output_index: 0, delta: "plan" },
          { type: "response.reasoning_summary_text.done", output_index: 0, text: "plan" },
          { type: "response.output_item.done", output_index: 0, item: reasoning },
          { type: "response.output_text.delta", output_index: 1, delta: "Up" },
          item,
          final,
        ],
      ]
    ) {
      const events: ModelEvent[] = [];
      let commits = 0;
      await snapshotStream(url, frames, events, () => commits++);
      const starts = events.filter((event) => event.type === "tool-call-start");
      assert(starts.length === 1 && starts[0].callId === "call_1" && starts[0].index === 2);
      assert(
        events.filter((e) => e.type === "tool-call-arguments-delta").map((e) => e.delta).join(
          "",
        ) === finalCall.arguments,
      );
      assert(events.filter((e) => e.type === "tool-call-end").length === 1);
      assert(
        events.filter((e) => e.type === "text-delta").map((e) => e.text).join("") === "Updating",
      );
      const replay = events.filter((e) => e.type === "replay-state");
      assert(
        replay.length === 1 &&
          JSON.stringify(replay[0].value) === JSON.stringify({ items: [reasoning] }),
      );
      const done = events.at(-1);
      assert(done?.type === "done" && done.reason === "tool-use");
      assert(commits === (url.startsWith("wss:") ? 1 : 0));
    }
  }
});

Deno.test("Responses rejects conflicting function item IDs before acknowledgment", async () => {
  const added = {
    type: "response.output_item.added",
    output_index: 0,
    item: { ...finalCall, arguments: "", status: "in_progress" },
  };
  const delta = {
    type: "response.function_call_arguments.delta",
    output_index: 0,
    item_id: "fc_other",
    delta: finalCall.arguments,
  };
  const done = {
    type: "response.function_call_arguments.done",
    output_index: 0,
    item_id: "fc_other",
    arguments: finalCall.arguments,
  };
  const other = { ...finalCall, id: "fc_other" };
  const final = { type: "response.completed", response: { output: [finalCall] } };
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (
      const frames of [
        [added, delta, final],
        [added, done, final],
        [delta, final],
        [done, final],
        [added, { type: "response.output_item.done", output_index: 0, item: other }, final],
        [added, { type: "response.completed", response: { output: [other] } }],
      ]
    ) {
      let committed = false, rejected = false;
      const events: ModelEvent[] = [];
      try {
        await snapshotStream(url, frames, events, () => committed = true);
      } catch (error) {
        rejected = error instanceof Error && error.message.includes("item_id");
      }
      assert(rejected && !committed && !events.some((e) => e.type === "done"));
    }
  }
});

Deno.test("Responses tool cannot move or change kind during stream", async () => {
  const second = { ...finalCall, call_id: "call_second" };
  const message = { type: "message", content: [{ type: "output_text", text: "only text" }] };
  const sameId = { ...message, id: finalCall.id };
  const unindexed = { type: "response.output_text.delta", item_id: finalCall.id, delta: "only" };
  const done = (output_index: number, item: unknown) => ({
    type: "response.output_item.done",
    output_index,
    item,
  });
  const complete = (...output: unknown[]) => ({ type: "response.completed", response: { output } });
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (
      const frames of [
        [complete(sameId, finalCall)],
        [complete(finalCall, sameId)],
        [done(1, sameId), done(0, finalCall), complete()],
        [done(0, finalCall), done(1, sameId), complete()],
        [unindexed, done(0, finalCall), complete()],
        [done(0, finalCall), unindexed, complete()],
        [complete(finalCall, second)],
        [done(0, finalCall), done(1, second), complete()],
        [done(0, finalCall), complete(message)],
        [done(0, message), complete(finalCall)],
        [
          { type: "response.output_text.delta", output_index: 0, delta: "only" },
          done(0, finalCall),
          complete(),
        ],
        [
          done(0, finalCall),
          { type: "response.output_text.done", output_index: 0, text: "only" },
          complete(),
        ],
        [
          { type: "response.content_part.added", output_index: 0, part: { type: "output_text" } },
          done(0, finalCall),
          complete(),
        ],
        [
          done(0, finalCall),
          { type: "response.content_part.done", output_index: 0, part: message.content[0] },
          complete(),
        ],
        [
          { type: "response.reasoning_summary_text.delta", output_index: 0, delta: "thinking" },
          done(0, finalCall),
          complete(),
        ],
        [
          done(0, finalCall),
          { type: "response.reasoning_text.done", output_index: 0, text: "thinking" },
          complete(),
        ],
        [
          { type: "response.reasoning_text.delta", output_index: 0, delta: "thinking" },
          complete(finalCall),
        ],
        [
          done(0, finalCall),
          { type: "response.reasoning_summary_text.done", output_index: 0, text: "thinking" },
          complete(),
        ],
      ]
    ) {
      const events: ModelEvent[] = [];
      let committed = false, rejected = false;
      try {
        await snapshotStream(url, frames, events, () => committed = true);
      } catch (error) {
        rejected = error instanceof Error && error.message.includes("OpenAI Responses");
      }
      assert(rejected && !committed && !events.some((event) => event.type === "done"));
      if (frames.length === 1) {
        assert(
          !events.some((event) => event.type === "tool-call-start" || event.type === "text-delta"),
        );
      }
    }
  }
});

Deno.test("Responses reformatted arguments keep the original deltas and reject changed tokens", async () => {
  const streamed = JSON.stringify({ path: 'a" b', nested: [1, true] }, null, 2);
  const compact = JSON.stringify(JSON.parse(streamed));
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (
      const [delta, snapshot] of [
        [streamed, compact],
        [streamed, compact.replace(" b", "b")],
        ['{"n": 9007199254740993}', '{"n":9007199254740992}'],
        ['{"n": 0,"n":1}', '{"n":1}'],
        ['{"n": 1 2}', '{"n":12}'],
        ['{"n":12}', '{"n": 1 2}'],
      ]
    ) {
      const item = { ...finalCall, arguments: snapshot };
      const frames = [
        { type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } },
        { type: "response.function_call_arguments.delta", output_index: 0, delta },
        { type: "response.function_call_arguments.done", output_index: 0, arguments: snapshot },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { output: [item] } },
      ];
      const events: ModelEvent[] = [];
      let committed = false, rejected = false;
      try {
        await snapshotStream(url, frames, events, () => committed = true);
      } catch (error) {
        if (!(error instanceof Error && error.message.includes("arguments"))) throw error;
        rejected = true;
      }
      if (snapshot === compact) {
        assert(!rejected);
        assert(events.filter((e) => e.type === "tool-call-end").length === 1);
        const parts = events.filter((e) => e.type === "tool-call-arguments-delta");
        assert(parts.length === 1 && parts[0].delta === streamed);
      } else {
        assert(rejected && !committed && !events.some((e) => e.type === "done"));
      }
    }
  }
});

Deno.test("Responses argument completion is final even before call metadata", async () => {
  const added = {
    type: "response.output_item.added",
    output_index: 0,
    item: { ...finalCall, status: "in_progress" },
  };
  const done = {
    type: "response.function_call_arguments.done",
    output_index: 0,
    item_id: finalCall.id,
    arguments: finalCall.arguments,
  };
  const prefix = { ...done, arguments: done.arguments.slice(0, -1) };
  const delta = {
    type: "response.function_call_arguments.delta",
    output_index: 0,
    item_id: finalCall.id,
    delta: done.arguments.slice(-1),
  };
  const final = { type: "response.completed", response: { output: [finalCall] } };
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (
      const frames of [
        [added, { ...done, arguments: "" }, final],
        [added, { ...done, arguments: undefined }, final],
        [added, { ...delta, delta: undefined }, final],
        [prefix, delta, final],
        [prefix, final],
        [added, done, delta, final],
      ]
    ) {
      const events: ModelEvent[] = [];
      let committed = false, rejected = false;
      try {
        await snapshotStream(url, frames, events, () => committed = true);
      } catch (error) {
        rejected = error instanceof Error && error.message.includes("arguments");
      }
      assert(rejected && !committed && !events.some((e) => e.type === "done"));
    }
    const events: ModelEvent[] = [];
    await snapshotStream(url, [done, done, final], events, () => {});
    assert(events.filter((e) => e.type === "tool-call-end").length === 1);
    assert(events.filter((e) => e.type === "tool-call-arguments-delta").length === 1);
    events.length = 0;
    const header = { ...finalCall, arguments: undefined };
    await snapshotStream(
      url,
      [added, { ...final, response: { output: [header] } }],
      events,
      () => {},
    );
    assert(events.filter((e) => e.type === "tool-call-end").length === 1);
    assert(events.filter((e) => e.type === "tool-call-arguments-delta").length === 1);
  }
});

Deno.test("Responses rejects malformed tool identity before committing a call", async () => {
  const added = { type: "response.output_item.added", output_index: 0, item: finalCall };
  const complete = { type: "response.completed", response: { output: [finalCall] } };
  const invalid = { value: "private-id" };
  for (const url of ["https://example.test", "wss://example.test"]) {
    const frames = [
      { type: "response.function_call_arguments.delta", output_index: 0, item_id: 42, delta: "" },
      {
        type: "response.function_call_arguments.done",
        output_index: 0,
        item_id: false,
        arguments: finalCall.arguments,
      },
      ...["id", "call_id", "name"].flatMap((field) => {
        const item = { ...finalCall, [field]: invalid };
        return [
          { ...added, type: "response.output_item.done", item },
          { ...complete, response: { output: [item] } },
        ];
      }),
    ];
    for (const frame of frames) {
      const events: ModelEvent[] = [];
      let committed = false, rejected = false;
      try {
        await snapshotStream(url, [added, frame, complete], events, () => committed = true);
      } catch (error) {
        rejected = error instanceof Error && error.message.includes("tool") &&
          !error.message.includes("private-id");
      }
      assert(rejected && !committed && !events.some((event) => event.type === "done"));
    }
  }
});

Deno.test("Responses rejects malformed argument frames before committing a tool call", async () => {
  const added = { type: "response.output_item.added", output_index: 0, item: finalCall };
  const complete = { type: "response.completed", response: { output: [finalCall] } };
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (const args of [{ path: "private-replacement" }, [], null, 42]) {
      const item = { ...finalCall, arguments: args };
      const delta = {
        type: "response.function_call_arguments.delta",
        output_index: 0,
        delta: args,
      };
      for (
        const frames of [
          [{ ...added, item }, complete],
          [added, delta, complete],
          [added, { ...added, type: "response.output_item.done", item }, complete],
          [added, { ...complete, response: { output: [item] } }],
        ]
      ) {
        const events: ModelEvent[] = [];
        let committed = false, rejected = false;
        try {
          await snapshotStream(url, frames, events, () => committed = true);
        } catch (error) {
          rejected = error instanceof Error && error.message.includes("arguments") &&
            !error.message.includes("private-replacement");
        }
        assert(rejected && !committed && !events.some((event) => event.type === "done"));
      }
    }
  }
});

Deno.test("Responses requires actual tool arguments before a successful completion", async () => {
  const added = {
    type: "response.output_item.added",
    output_index: 0,
    item: { ...finalCall, status: "in_progress", arguments: "" },
  };
  const missing = { ...finalCall, arguments: undefined };
  const done = { type: "response.completed", response: {} };
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (
      const frames of [
        [added, done],
        [added, { type: "response.completed", response: { output: [missing] } }],
        [added, { type: "response.output_item.done", output_index: 0, item: missing }],
        [
          added,
          { type: "response.function_call_arguments.done", output_index: 0, arguments: " " },
          done,
        ],
      ]
    ) {
      const events: ModelEvent[] = [];
      let committed = false, rejected = false;
      try {
        await snapshotStream(url, frames, events, () => committed = true);
      } catch (error) {
        rejected = error instanceof Error && error.message.includes("missing arguments");
      }
      assert(rejected && !committed && !events.some((e) => e.type === "done"));
    }
    const events: ModelEvent[] = [];
    const delta = { type: "response.function_call_arguments.delta", output_index: 0, delta: "{}" };
    await snapshotStream(url, [added, delta, done], events, () => {});
    assert(
      events.some((event) => event.type === "tool-call-arguments-delta" && event.delta === "{}"),
    );
  }
});

Deno.test("Responses rejects failed bodies inside a completed event", async () => {
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (
      const body of [
        { status: "failed" },
        { status: "incomplete" },
        { status: "cancelled" },
        { status: "completed", error: { code: "server_error", message: "interrupted" } },
      ]
    ) {
      const events: ModelEvent[] = [];
      let committed = false, rejected = false;
      try {
        const frame = { type: "response.completed", response: { ...body, output: [finalCall] } };
        await snapshotStream(url, [frame], events, () => committed = true);
      } catch (error) {
        rejected = error instanceof Error && error.message.includes("OpenAI Responses");
      }
      assert(rejected && !committed && !events.some((e) => e.type === "done"));
    }
  }
});

Deno.test("Responses added arguments reach the tool exactly once", async () => {
  const added = (args: string) => ({
    type: "response.output_item.added",
    output_index: 0,
    item: { ...finalCall, status: "in_progress", arguments: args },
  });
  const full = added(finalCall.arguments);
  const done = { type: "response.completed", response: {} };
  const delta = {
    type: "response.function_call_arguments.delta",
    output_index: 0,
    item_id: finalCall.id,
    delta: finalCall.arguments.slice(6),
  };
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (
      const frames of [
        [full, done],
        [added(finalCall.arguments.slice(0, 6)), delta, done],
        [full, { type: "response.completed", response: { output: [finalCall] } }],
      ]
    ) {
      const events: ModelEvent[] = [];
      let commits = 0;
      await snapshotStream(url, frames, events, () => commits++);
      const args = events.filter((e) => e.type === "tool-call-arguments-delta").map((e) => e.delta)
        .join("");
      assert(args === finalCall.arguments);
      assert(events.filter((e) => e.type === "tool-call-end").length === 1);
      assert(commits === (url.startsWith("wss:") ? 1 : 0));
    }
  }
});

Deno.test("WebSocket rejects inconsistent and malformed final tool snapshots before acknowledgment", async () => {
  for (
    const item of [
      { ...finalCall, name: "Read" },
      { ...finalCall, call_id: "other" },
      { ...finalCall, arguments: "{}" },
      { ...finalCall, status: "incomplete" },
      { type: "function_call", name: "Read" },
    ]
  ) {
    let committed = false, rejected = false;
    const events: ModelEvent[] = [];
    const frames: unknown[] = [];
    if ("call_id" in item) {
      frames.push({ type: "response.output_item.done", output_index: 0, item: finalCall });
    }
    frames.push({ type: "response.completed", response: { output: [item] } });
    try {
      await snapshotStream("wss://example.test", frames, events, () => committed = true);
    } catch (error) {
      rejected = error instanceof Error && error.message.includes("OpenAI Responses");
    }
    assert(rejected && !committed && !events.some((e) => e.type === "done"));
  }
});

Deno.test("Responses rejects a final tool snapshot with an unfinished sibling", async () => {
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (const type of ["message", "reasoning"]) {
      for (const status of ["incomplete", "in_progress", "failed"]) {
        const item = { type, status, content: [] };
        const complete = (output: unknown[]) => ({
          type: "response.completed",
          response: { status: "completed", output, usage: { output_tokens: 7 } },
        });
        for (
          const frames of [
            [complete([finalCall, item])],
            [{ type: "response.output_item.done", output_index: 1, item }, complete([finalCall])],
          ]
        ) {
          const events: ModelEvent[] = [];
          let committed = false, rejected = false;
          try {
            await snapshotStream(url, frames, events, () => committed = true);
          } catch (error) {
            rejected = error instanceof Error && error.message.includes("incomplete item");
          }
          assert(rejected && !committed, JSON.stringify(frames));
          assert(!events.some((e) => e.type === "tool-call-start" || e.type === "done"));
          assert(events.some((e) => e.type === "usage" && e.usage.outputTokens === 7));
        }
      }
    }
  }
});

Deno.test("Responses incomplete items cannot turn a truncated stream into success", async () => {
  for (
    const item of [
      { ...finalCall, status: "incomplete", arguments: "{" },
      { type: "message", status: "incomplete", content: [{ type: "output_text", text: "part" }] },
    ]
  ) {
    for (const terminal of ["response.incomplete", "response.completed", null]) {
      const events: ModelEvent[] = [];
      const frames: unknown[] = [{ type: "response.output_item.done", output_index: 0, item }];
      if (terminal) frames.push({ type: terminal, response: {} });
      let rejected = false;
      try {
        await snapshotStream("https://example.test", frames, events, () => {});
      } catch (error) {
        rejected = error instanceof Error && error.message.includes("OpenAI Responses");
      }
      const done = events.filter((e) => e.type === "done");
      if (terminal === "response.incomplete") {
        assert(!rejected && done.length === 1 && done[0].reason === "length");
      } else {
        assert(rejected && done.length === 0);
      }
      assert(!events.some((e) => e.type === "tool-call-start"));
    }
  }
});

Deno.test("Responses incomplete preserves reported usage on HTTP and WebSocket", async () => {
  const reported = {
    input_tokens: 20,
    input_tokens_details: { cached_tokens: 8 },
    output_tokens: 6,
    output_tokens_details: { reasoning_tokens: 2 },
    total_tokens: 26,
  };
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (const usage of [reported, undefined, null]) {
      const events: ModelEvent[] = [];
      let commits = 0;
      await snapshotStream(
        url,
        [
          {
            type: "response.output_text.delta",
            output_index: 0,
            content_index: 0,
            delta: "partial",
          },
          {
            type: "response.incomplete",
            response: {
              id: "resp",
              status: "incomplete",
              incomplete_details: { reason: "max_output_tokens" },
              usage,
            },
          },
        ],
        events,
        () => commits++,
      );
      const done = events.at(-1);
      assert(done?.type === "done" && done.reason === "length");
      assert(events.some((event) => event.type === "text-delta" && event.text === "partial"));
      assert(commits === (url.startsWith("wss:") ? 1 : 0));
      const usageEvents = events.filter((event) => event.type === "usage");
      if (usage) {
        assert(usageEvents.length === 1, "reported usage was lost");
        assert(events.at(-2) === usageEvents[0], "usage must precede completion");
        const counts = usageEvents[0].usage;
        assert(counts.inputTokens === 20 && counts.outputTokens === 6 && counts.totalTokens === 26);
        assert(counts.cacheReadTokens === 8 && counts.reasoningTokens === 2);
      } else {
        assert(usageEvents.length === 0, "unreported usage was fabricated");
      }
    }
  }
});

Deno.test("Responses completed emits usage only for reported counts", async () => {
  const cases: [unknown, Record<string, number>][] = [
    [undefined, {}],
    [null, {}],
    [{}, {}],
    [{ input_tokens: null, output_tokens: null, total_tokens: null }, {}],
    [
      { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
      { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    ],
    [
      { input_tokens: 12, output_tokens: 3, total_tokens: 15 },
      { inputTokens: 12, outputTokens: 3, totalTokens: 15 },
    ],
    [
      {
        input_tokens_details: { cached_tokens: 0, cache_write_tokens: 7 },
        output_tokens_details: { reasoning_tokens: 2 },
      },
      { cacheReadTokens: 0, cacheWriteTokens: 7, reasoningTokens: 2 },
    ],
  ];
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (const [usage, expected] of cases) {
      const events: ModelEvent[] = [];
      let commits = 0;
      await snapshotStream(
        url,
        [
          { type: "response.output_text.delta", delta: "ok" },
          { type: "response.completed", response: { id: "fixture", status: "completed", usage } },
        ],
        events,
        () => commits++,
      );
      assert(events.some((event) => event.type === "text-delta" && event.text === "ok"));
      const done = events.at(-1);
      assert(done?.type === "done" && done.reason === "stop");
      assert(commits === (url.startsWith("wss:") ? 1 : 0));
      const emitted = events.filter((event) => event.type === "usage");
      if (Object.keys(expected).length === 0) {
        assert(emitted.length === 0, `unexpected usage event for ${JSON.stringify(usage)}`);
        continue;
      }
      assert(emitted.length === 1, "expected one reported usage event");
      const reported = Object.fromEntries(
        Object.entries(emitted[0].usage).filter(([, value]) => value !== null),
      );
      assert(
        JSON.stringify(reported) === JSON.stringify(expected),
        JSON.stringify({ reported, expected }),
      );
    }
  }
});

Deno.test("Responses repairs each content part exactly once on HTTP and WebSocket", async () => {
  const done = (content_index: number, text: string) => ({
    type: "response.output_text.done",
    output_index: 0,
    content_index,
    text,
  });
  const delta = (content_index: number, delta: string) => ({
    type: "response.output_text.delta",
    output_index: 0,
    content_index,
    delta,
  });
  const part = (content_index: number, text: string, type = "output_text") => ({
    type: "response.content_part.done",
    output_index: 0,
    content_index,
    part: { type, text },
  });
  const message = {
    type: "message",
    content: ["甲一", "乙二"].map((text) => ({ type: "output_text", text })),
  };
  const end = { type: "response.completed", response: { id: "resp" } };
  const item = { type: "response.output_item.done", output_index: 0, item: message };
  const snapshot = { ...end, response: { id: "resp", output: [message] } };
  for (const url of ["https://example.test", "wss://example.test"]) {
    for (
      const [frames, expected] of [
        [[done(0, "甲一"), delta(1, "乙"), done(1, "乙二"), done(1, "乙二"), end], "甲一乙二"],
        [[delta(0, "甲"), delta(1, "乙"), item, done(0, "甲一"), snapshot], "甲乙一二"],
        [[done(0, "ok"), done(1, "ok"), done(1, "ok"), end], "okok"],
        [[{ type: "response.output_text.delta", delta: "甲一乙" }, item, snapshot], "甲一乙二"],
        [[delta(0, "甲"), part(0, "甲一"), part(0, "甲一"), part(1, "乙二"), end], "甲一乙二"],
        [[part(0, "甲一"), done(0, "甲一"), part(1, "乙二"), item, snapshot], "甲一乙二"],
        [[part(0, "private", "reasoning_text"), part(1, "正文"), end], "正文"],
      ] as [unknown[], string][]
    ) {
      const events: ModelEvent[] = [];
      let commits = 0;
      await snapshotStream(url, frames, events, () => commits++);
      const actual = events.filter((e) => e.type === "text-delta").map((e) => e.text).join("");
      assert(actual === expected, JSON.stringify({ expected, actual }));
      assert(commits === (url.startsWith("wss:") ? 1 : 0));
    }
  }
});
