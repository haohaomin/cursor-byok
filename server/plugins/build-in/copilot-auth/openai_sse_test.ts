import type { PluginContext } from "cursor-byok:plugin";
import { type LlmRequest, type ModelEvent, ProviderStreamError } from "cursor-byok:provider";
import { buildChatBody, streamOpenAiChat } from "cursor-byok:protocol/openai-chat";
import { streamOpenAiResponses } from "cursor-byok:protocol/openai-responses";

const request: LlmRequest = {
  instructions: "Fixture only",
  messages: [],
  tools: [],
  reasoning: { enabled: false, effort: null },
  latency: "standard",
  maxOutputTokens: null,
  cacheKey: null,
};

const protocols = [
  {
    name: "Chat",
    stream: streamOpenAiChat,
    delta: ['{"choices":[', '{"index":0,"delta":{"content":"hello"}}]}'],
    terminal: ['{"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}', "[DONE]"],
    failure: { error: { type: "server_error", message: "fixture upstream error" } },
  },
  {
    name: "Responses",
    stream: streamOpenAiResponses,
    delta: ['{"type":"response.output_text.delta",', '"delta":"hello"}'],
    terminal: ['{"type":"response.completed","response":{"status":"completed"}}'],
    failure: {
      type: "response.failed",
      response: { error: { code: "server_error", message: "fixture upstream error" } },
    },
  },
] as const;

type Protocol = (typeof protocols)[number];

function assert(condition: unknown, message = "assertion failed"): asserts condition {
  if (!condition) throw new Error(message);
}

function frame(data: string): string[] {
  return ["data: " + data, ""];
}

async function run(protocol: Protocol, lines: string[], tailError?: Error) {
  const events: ModelEvent[] = [];
  let error: unknown;
  const context: PluginContext = {
    signal: new AbortController().signal,
    network: {
      fetch: () => {
        throw new Error("no auxiliary request expected");
      },
      stream: () =>
        Promise.resolve({
          status: 200,
          headers: { "content-type": "text/event-stream" },
          lines: (async function* () {
            for (const line of lines) yield line;
            if (tailError) throw tailError;
          })(),
        }),
    },
  };
  try {
    await protocol.stream(
      { url: "https://example.invalid/fixture", model: "fixture", request },
      { emit: (event) => events.push(event) },
      context,
    );
  } catch (failure) {
    error = failure;
  }
  return { events, error };
}

function assertStopped(result: Awaited<ReturnType<typeof run>>) {
  assert(result.error === undefined, String(result.error));
  const text = result.events.filter((event) => event.type === "text-delta").map((event) =>
    event.text
  ).join("");
  assert(text === "hello", text);
  const terminal = result.events.at(-1);
  assert(terminal?.type === "done" && terminal.reason === "stop");
}

Deno.test("Chat rejects malformed tool identity after a complete delta", async () => {
  const chat = protocols[0];
  const delta = (tool: unknown) =>
    frame(JSON.stringify({ choices: [{ delta: { tool_calls: [tool] } }] }));
  const first = { index: 0, id: "first", function: { name: "Read", arguments: "{}" } };
  for (
    const change of [
      { id: { value: "private-id" } },
      { function: { name: ["private-id"] } },
      { function: 42 },
    ]
  ) {
    const { error, events } = await run(chat, [
      ...delta(first),
      ...delta({ index: 0, ...change }),
      ...chat.terminal.flatMap(frame),
    ]);
    assert(error instanceof Error && error.message.includes("tool"));
    assert(!error.message.includes("private-id"));
    assert(!events.some((event) => event.type === "done"));
  }
});

Deno.test("Chat rejects malformed arguments instead of issuing an empty or stale call", async () => {
  const chat = protocols[0];
  const call = (args: unknown) => {
    const tool = { index: 0, id: "call", function: { name: "Write", arguments: args } };
    return frame(JSON.stringify({ choices: [{ delta: { tool_calls: [tool] } }] }));
  };
  for (const args of [{ contents: "private-replacement" }, [], null, 42]) {
    for (const prior of [[], call(JSON.stringify({ path: "test", contents: "stale" }))]) {
      const { error, events } = await run(chat, [
        ...prior,
        ...call(args),
        ...chat.terminal.flatMap(frame),
      ]);
      assert(error instanceof Error && error.message.includes("arguments"));
      assert(!error.message.includes("private-replacement"));
      assert(!events.some((event) => event.type === "done"));
    }
  }
});

Deno.test("Chat preserves explicit empty reasoning without opening a thinking block", async () => {
  const cases = [
    { deltas: [{ reasoning_content: "" }], expected: "" },
    { deltas: [{ reasoning: "" }], expected: "" },
    { deltas: [{ reasoning_content: null }], expected: undefined },
    { deltas: [{}], expected: undefined },
    {
      deltas: [{ reasoning: "a" }, { reasoning_content: "" }, { reasoning_content: "b" }],
      expected: "ab",
    },
  ];
  for (const { deltas, expected } of cases) {
    const chat = protocols[0];
    const { events, error } = await run(chat, [
      ...[...deltas, { content: "<thi" }, { content: "nk>'中文" }].flatMap((delta) =>
        frame(JSON.stringify({ choices: [{ delta }] }))
      ),
      ...chat.terminal.flatMap(frame),
    ]);
    assert(error === undefined, String(error));
    const text = events.filter((e) => e.type === "text-delta").map((e) => e.text).join("");
    assert(text === "<think>'中文");
    const thinking = events.filter((e) => e.type.startsWith("thinking-"));
    assert(thinking.length === (expected ? 4 : 0));
    const states = events.filter((e) => e.type === "replay-state");
    assert(states.length === (expected === undefined ? 0 : 1), JSON.stringify(deltas));
    const body = buildChatBody({
      url: "https://example.invalid",
      model: "deepseek-v4-pro",
      request: {
        ...request,
        messages: [{
          role: "assistant",
          text,
          thinking: "display only",
          toolCalls: [],
          replayState: states[0] ?? null,
        }],
      },
    });
    const assistant = (body.messages as Record<string, unknown>[])[1];
    assert(assistant.content === text && assistant.reasoning_content === expected);
  }
});

Deno.test("Chat keeps empty replay data on a tool call and its matching result", () => {
  const body = buildChatBody({
    url: "https://example.invalid",
    model: "deepseek-v4-pro",
    request: {
      ...request,
      messages: [{
        role: "assistant",
        text: "",
        thinking: "display only",
        replayState: { providerKind: "openai_chat", value: { reasoning_content: "" } },
        toolCalls: [{ index: 0, callId: "call_bg", name: "Task", arguments: {} }],
      }, {
        role: "tool",
        callId: "call_bg",
        name: "Task",
        content: "ok",
        isError: false,
        parts: [],
      }],
    },
  });
  const [, assistant, result] = body.messages as Record<string, unknown>[];
  assert(assistant.content === null && assistant.reasoning_content === "");
  assert((assistant.tool_calls as { id: string }[])[0].id === "call_bg");
  assert(result.tool_call_id === "call_bg" && result.content === "ok");
});

Deno.test("DeepSeek Chat replays only complete Responses plaintext in order", async () => {
  const full = {
    type: "reasoning",
    summary: [{ type: "summary_text", text: "display only" }],
    content: [{ type: "reasoning_text", text: "read " }, { type: "reasoning_text", text: "it" }],
  };
  const model = "gateway/DeepSeek-V4-Pro";
  const next = { ...full, content: [{ type: "reasoning_text", text: " then verify" }] };
  for (
    const [target, output, expected, extraBody] of [
      [model, [full, next], "read it then verify"],
      [model, [full], undefined, { model: "other" }],
      ["gateway/not-deepseek", [full], undefined],
      ["deepseek-v4/other", [full], undefined],
      [model, [full, { type: "reasoning", encrypted_content: "opaque" }], undefined],
      [model, [{ ...full, content: [] }], undefined],
      [model, [{ ...full, content: full.summary }], undefined],
      [model, [{ ...full, content: [...full.content, { type: "reasoning_text" }] }], undefined],
    ] as const
  ) {
    const response = { status: "completed", output };
    const { events, error } = await run(
      protocols[1],
      frame(JSON.stringify({ type: "response.completed", response })),
    );
    assert(error === undefined, String(error));
    const replayState = events.find((e) => e.type === "replay-state");
    assert(replayState);
    const body = buildChatBody({
      url: "https://example.invalid",
      model: target,
      extraBody,
      request: {
        ...request,
        messages: [{
          role: "assistant",
          text: "answer",
          thinking: "display only",
          replayState,
          toolCalls: [],
        }],
      },
    });
    const assistant = (body.messages as Record<string, unknown>[])[1];
    assert(assistant.reasoning_content === expected, JSON.stringify(assistant));
  }
});

Deno.test("Chat ignores empty usage frames and preserves explicit zero counts", async () => {
  const chat = protocols[0];
  for (const count of [31, 0, null]) {
    const result = await run(chat, [
      ...frame(chat.delta.join("")),
      ...frame(chat.terminal[0]),
      ...frame(JSON.stringify({ choices: [], usage: { prompt_tokens: count } })),
      ...frame(
        JSON.stringify({ choices: [], usage: { completion_tokens: count === null ? null : 0 } }),
      ),
      ...frame('{"choices":[],"usage":{}}'),
      ...frame(chat.terminal[1]),
    ]);
    assertStopped(result);
    const usages = result.events.filter((event) => event.type === "usage");
    if (count === null) assert(usages.length === 0);
    else {
      assert(usages.length === 1 && usages[0].usage.inputTokens === count);
      assert(usages[0].usage.outputTokens === 0);
    }
  }
});

for (const protocol of protocols) {
  Deno.test(protocol.name + " HTTP SDK SSE accepts single and multi-line data events", async () => {
    const prelude = ["\ufeff: preface", "", "event: metadata-only", "", "data:", ""];
    for (const multiline of [false, true]) {
      for (const finalBlankLine of [false, true]) {
        const textLines = multiline
          ? [
            "event: message",
            "data: " + protocol.delta[0],
            ": comment",
            "data: " + protocol.delta[1],
            "",
          ]
          : frame(protocol.delta.join(""));
        const endLines = protocol.terminal.flatMap(frame);
        if (!finalBlankLine) endLines.pop();
        assertStopped(await run(protocol, [...prelude, ...textLines, ...endLines]));
      }
    }
  });

  Deno.test(
    protocol.name + " HTTP SDK SSE preserves upstream failures and rejects incomplete data",
    async () => {
      const text = frame(protocol.delta.join(""));
      const failure = JSON.stringify(protocol.failure);
      const rejected = await run(protocol, [...text, "data: {", "data: " + failure.slice(1), ""]);
      assert(rejected.error instanceof ProviderStreamError, String(rejected.error));
      assert(rejected.error.message.includes("fixture upstream error"));
      assert(!rejected.events.some((event) => event.type === "done"));

      const partial = await run(protocol, [...text, 'data: {"unfinished":']);
      assert(partial.error instanceof Error && partial.error.message.includes("invalid JSON"));
      assert(!partial.events.some((event) => event.type === "done"));

      const interruption = new Error("fixture transport interrupted before delimiter");
      const disconnected = await run(
        protocol,
        [...text, "data: " + protocol.terminal[0]],
        interruption,
      );
      assert(disconnected.error === interruption);
      assert(!disconnected.events.some((event) => event.type === "done"));
    },
  );

  Deno.test(
    protocol.name + " HTTP SDK SSE does not read past a delimited terminal event",
    async () => {
      assertStopped(
        await run(
          protocol,
          [...frame(protocol.delta.join("")), ...protocol.terminal.flatMap(frame)],
          new Error("fixture was read past its terminal event"),
        ),
      );
    },
  );
}

Deno.test("Responses HTTP SDK SSE preserves clean EOF after a completed item", async () => {
  assertStopped(
    await run(
      protocols[1],
      frame(JSON.stringify({
        type: "response.output_item.done",
        output_index: 0,
        item: {
          type: "message",
          status: "completed",
          content: [{ type: "output_text", text: "hello" }],
        },
      })),
    ),
  );
});
