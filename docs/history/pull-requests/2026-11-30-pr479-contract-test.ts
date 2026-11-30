// Audit fixture for upstream PR #479 at fa3fe67a; intentionally fails that source.
import type { NetworkEventStream, PluginContext } from "cursor-byok:plugin";
import type { LlmRequest, ModelEvent } from "cursor-byok:provider";
import { isFreeChatModel, isResponsesModel, opencodeModels } from "./models.ts";
import { opencodeProvider } from "./provider.ts";
function assert(condition: unknown, message = "assertion failed"): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals(actual: unknown, expected: unknown): void {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) throw new Error(`expected ${right}, received ${left}`);
}

type RequestInit = { body?: string; headers?: Record<string, string> };
type StreamHandler = (url: string, init?: RequestInit) => NetworkEventStream;

function context(stream: StreamHandler): PluginContext {
  return {
    network: {
      fetch: () => {
        throw new Error("fetch was not expected");
      },
      stream: (url, init) => Promise.resolve(stream(url, init)),
    },
    signal: new AbortController().signal,
  };
}

async function* sse(lines: string[]): AsyncGenerator<string> {
  for (const line of lines) yield line;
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

function snapshot(modelId: string) {
  return {
    id: modelId,
    displayName: modelId,
    privateData: {},
  };
}


function stream(lines: string[]): NetworkEventStream {
  return { status: 200, headers: {}, lines: sse(lines) };
}
const chatDone = ['data: {"choices":[{"delta":{},"finish_reason":"stop"}]}', 'data: [DONE]'];

Deno.test("contract: only caller-provided tools are advertised", async () => {
  let body: any;
  const req = request();
  req.tools = [{ name: "Read", description: "Read an approved file", parameters: {type:"object",properties:{}} }];
  const result = await opencodeProvider.invoke(
    { model: snapshot("big-pickle"), resource: null, request: req },
    { emit: () => {} },
    context((_url, init) => { body = JSON.parse(init!.body!); return stream(chatDone); }),
  );
  assertEquals(result.status, "completed");
  assertEquals(body.tools.map((tool: any) => tool.function.name), ["Read"]);
});

Deno.test("contract: tool-free Responses request cannot emit a fabricated tool", async () => {
  let body: any;
  const events: ModelEvent[] = [];
  const result = await opencodeProvider.invoke(
    { model: snapshot("muse-spark-1.3-contributor-free"), resource: null, request: request() },
    { emit: (event) => events.push(event) },
    context((_url, init) => {
      body = JSON.parse(init!.body!);
      return stream([
        'data: {"type":"response.created","response":{"id":"r1","status":"in_progress"}}',
        'data: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc1","call_id":"c1","name":"read","arguments":""}}',
        'data: {"type":"response.function_call_arguments.delta","item_id":"fc1","output_index":0,"delta":"{}"}',
        'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","id":"fc1","call_id":"c1","name":"read","arguments":"{}"}}',
        'data: {"type":"response.completed","response":{"id":"r1","status":"completed","output":[]}}',
        'data: [DONE]',
      ]);
    }),
  );
  assertEquals(result.status, "completed");
  assert(!events.some(event => event.type === "tool-call-start"),
    `fabricated tool forwarded: ${JSON.stringify(events)}; offered=${JSON.stringify(body.tools)}; choice=${body.tool_choice}`);
});

Deno.test("contract: tool-result round has a distinct request ID", async () => {
  const ids: string[] = [];
  const req = request();
  const next: LlmRequest = { ...req, messages: [...req.messages,
    { role: "assistant", text: "", thinking: "", replayState: null,
      toolCalls: [{ index:0, callId:"call1", name:"Read", arguments:{path:"README.md"} }] },
    { role: "tool", callId:"call1", name:"Read", content:"file content", isError:false, parts:[] },
  ] };
  for (const input of [req, next]) {
    const result = await opencodeProvider.invoke(
      { model: snapshot("big-pickle"), resource: null, request: input },
      { emit: () => {} },
      context((_url, init) => { ids.push(init!.headers!["x-opencode-request"]); return stream(chatDone); }),
    );
    assertEquals(result.status, "completed");
  }
  assert(ids[0] !== ids[1], `different request bodies reused ${ids[0]}`);
});
