import type { PluginContext } from "cursor-byok:plugin";
import { antigravityProvider } from "./provider.ts";
import { queryAccountQuota, RESOURCE_TYPE } from "./resources.ts";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function* lines(body: string): AsyncGenerator<string> {
  yield body;
}

Deno.test("explicit account quota retry does not immediately retry other endpoints", async () => {
  let attempts = 0;
  const before = Date.now();
  const context: PluginContext = {
    signal: new AbortController().signal,
    network: {
      fetch: () => Promise.reject(new Error("unexpected fetch")),
      stream: () => {
        attempts++;
        return Promise.resolve({
          status: 429,
          headers: {},
          lines: lines(JSON.stringify({
            error: {
              code: 429,
              status: "RESOURCE_EXHAUSTED",
              message: "Account quota exhausted",
              details: [
                { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "QUOTA_EXHAUSTED" },
                { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "7200s" },
              ],
            },
          })),
        });
      },
    },
  };
  const result = await antigravityProvider.invoke({
    model: {
      id: "gemini-3.8-flash",
      displayName: "Synthetic Gemini model",
      maxOutputTokens: 65536,
      privateData: {
        routes: [{
          id: "gemini-3.8-flash-high",
          tier: "high",
          thinkingBudget: 0,
          maxOutputTokens: 65536,
        }],
      },
    },
    resource: {
      id: "synthetic-resource",
      type: RESOURCE_TYPE,
      key: "synthetic-account",
      state: { status: "ready" },
      privateData: {
        accessToken: "synthetic-access",
        refreshToken: null,
        projectId: "synthetic-project",
        expiresAtMs: Date.now() + 3_600_000,
      },
    },
    request: {
      instructions: "",
      messages: [{ role: "user", content: [{ type: "text", text: "fixture" }] }],
      tools: [],
      reasoning: { enabled: true, effort: "high" },
      latency: "standard",
      maxOutputTokens: 1024,
      cacheKey: "synthetic-conversation",
    },
  }, { emit: () => { throw new Error("failed request must not emit output"); } }, context);
  const state = "patch" in result ? result.patch?.state : undefined;
  console.log(JSON.stringify({ attempts, status: result.status, state: state ?? null }));
  assert(attempts === 1, `explicit account quota failure made ${attempts} requests instead of 1`);
  assert(result.status === "resource-error", "quota failure must reach the host resource state");
  assert(state?.status === "cooling", "missing quota retry state");
  assert(
    typeof state.retryAtMs === "number" && state.retryAtMs >= before + 7_200_000 &&
      state.retryAtMs <= Date.now() + 7_200_000,
    "server-provided 7200s retry was not retained",
  );
});

Deno.test("quota lookup does not turn an invalid access token into a successful refresh", async () => {
  let requests = 0;
  let rejected = false;
  let value: unknown;
  try {
    value = await queryAccountQuota("synthetic-invalid-access", {
      fetch: () => {
        requests++;
        return Promise.resolve({ status: 401, headers: {}, body: "unauthorized" });
      },
      stream: () => Promise.reject(new Error("unexpected stream")),
    });
  } catch {
    rejected = true;
  }
  console.log(JSON.stringify({ requests, rejected, value: value ?? null }));
  assert(rejected, "all HTTP 401 responses were reported as successful quota lookup");
});
