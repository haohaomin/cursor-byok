import { codeBuddyProvider } from "./provider.ts";
import type { PluginContext } from "cursor-byok:plugin";
import type { LlmRequest } from "cursor-byok:provider";
import type { ResourceSnapshot } from "cursor-byok:resource";
const resource: ResourceSnapshot = {
  id: "synthetic",
  type: "codebuddy-cn-account",
  key: "synthetic",
  privateData: { accessToken: "synthetic-access", expiresAtMs: Date.now() + 3600000 },
  state: { status: "ready" },
};
for (
  const [name, instructions, budget] of [
    ["long system instructions", "Project rule: preserve user edits.\n".repeat(100), null],
    [
      "Agent identity and safety rules",
      "You operate in Cursor. Never delete user files without approval.",
      null,
    ],
    ["configured output budget", "Follow the project rules.", 321],
  ] as const
) {
  Deno.test(`preserve ${name}`, async () => {
    let wire: Record<string, unknown> = {};
    const request: LlmRequest = {
      instructions,
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
      tools: [],
      reasoning: { enabled: false, effort: null },
      latency: "standard",
      maxOutputTokens: budget,
      cacheKey: "synthetic",
    };
    const context: PluginContext = {
      signal: new AbortController().signal,
      network: {
        fetch: async () => {
          throw new Error("unexpected credential refresh");
        },
        stream: async (_url, init) => {
          wire = JSON.parse(init?.body ?? "{}");
          return {
            status: 200,
            headers: {},
            lines: (async function* () {
              yield 'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":null}]}';
              yield "";
              yield 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}';
              yield "";
              yield "data: [DONE]";
              yield "";
            })(),
          };
        },
      },
    };
    const result = await codeBuddyProvider.invoke(
      { resource, model: { id: "test", displayName: "Test", privateData: null }, request },
      { emit() {} },
      context,
    );
    if (result.status !== "completed") throw new Error(JSON.stringify(result));
    if (budget !== null) {
      if (wire.max_completion_tokens !== budget && wire.max_tokens !== budget) {
        throw new Error("configured output limit was discarded");
      }
    } else {
      const messages = wire.messages as Array<{ role: string; content: unknown }>;
      if (JSON.stringify(messages[0]?.content) !== JSON.stringify(instructions)) {
        throw new Error("full system instructions were replaced");
      }
    }
  });
}

Deno.test("provider keeps the earlier serialized history as a prefix across turns", async () => {
  const requests: Record<string, unknown>[] = [];
  const context: PluginContext = {
    signal: new AbortController().signal,
    network: {
      fetch: async () => {
        throw new Error("unexpected fetch");
      },
      stream: async (_url, init) => {
        requests.push(JSON.parse(init?.body ?? "{}"));
        return {
          status: 200,
          headers: {},
          lines: (async function* () {
            yield 'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}';
            yield "";
            yield "data: [DONE]";
            yield "";
          })(),
        };
      },
    },
  };
  const request: LlmRequest = {
    instructions: "You operate in Cursor. Preserve project instructions.\n".repeat(80),
    tools: [{ name: "Read", description: "Read the file", parameters: { type: "object" } }],
    messages: [{ role: "user", content: [{ type: "text", text: "first" }] }],
    reasoning: { enabled: false, effort: null },
    latency: "standard",
    maxOutputTokens: 128,
    cacheKey: "stable",
  };
  const first = JSON.stringify(request);
  await codeBuddyProvider.invoke(
    { resource, model: { id: "test", displayName: "Test" }, request },
    { emit() {} },
    context,
  );
  if (JSON.stringify(request) !== first) throw new Error("provider mutated input");
  request.messages.push({
    role: "assistant",
    text: "OK",
    thinking: "",
    replayState: null,
    toolCalls: [],
  }, { role: "user", content: [{ type: "text", text: "second" }] });
  await codeBuddyProvider.invoke(
    { resource, model: { id: "test", displayName: "Test" }, request },
    { emit() {} },
    context,
  );
  const before = requests[0].messages as unknown[];
  const after = requests[1].messages as unknown[];
  if (JSON.stringify(before) !== JSON.stringify(after.slice(0, before.length))) {
    throw new Error("earlier provider history changed");
  }
  if (JSON.stringify(requests[0].tools) !== JSON.stringify(requests[1].tools)) {
    throw new Error("tool prefix changed");
  }
});
