// Audit of upstream #483 head 122a4b3071b8c90c82985df46e55433c21b56845.
// Synthetic credentials and network only. No live account or host integration.
import { checkInAction } from "./checkin.ts";
import { codeBuddyModels } from "./models.ts";
import { codeBuddyProvider } from "./provider.ts";
import { credentialDraft, RESOURCE_TYPE } from "./resources.ts";
import type { PluginContext } from "cursor-byok:plugin";
import type { ResourceSnapshot } from "cursor-byok:resource";
import type { LlmRequest } from "cursor-byok:provider";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function fixture() {
  const draft = await credentialDraft({
    accessToken: "audit-old-access",
    refreshToken: "audit-old-refresh",
    expiresAtMs: Date.now() - 1000,
    refreshExpiresAtMs: Date.now() + 86_400_000,
    uid: "audit-user",
    email: null,
    nickname: null,
    enterpriseName: null,
    enterpriseId: null,
    domain: null,
  });
  const resource: ResourceSnapshot = {
    id: "audit-resource",
    type: RESOURCE_TYPE,
    key: draft.key,
    privateData: draft.privateData,
    state: { status: "ready" },
  };
  const requests: string[] = [];
  const context: PluginContext = {
    signal: new AbortController().signal,
    network: {
      fetch: async (url, init) => {
        requests.push(url);
        if (url.endsWith("/auth/token/refresh")) {
          assert(init?.sensitive === true, "refresh must stay sensitive");
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              code: 0,
              data: {
                accessToken: "audit-new-access",
                refreshToken: "audit-new-refresh",
                expiresIn: 3600,
              },
            }),
          };
        }
        return { status: 503, headers: {}, body: "temporarily unavailable" };
      },
      stream: async (url) => {
        requests.push(url);
        return {
          status: 503,
          headers: {},
          lines: (async function* () {
            yield "temporarily unavailable";
          })(),
        };
      },
    },
  };
  return { resource, context, requests };
}

const request: LlmRequest = {
  instructions: "Reply OK.",
  messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
  tools: [],
  reasoning: { enabled: false, effort: null },
  latency: "standard",
  maxOutputTokens: 64,
  cacheKey: "audit-only",
};

const operations = {
  "daily check-in": async (
    resource: ResourceSnapshot,
    context: PluginContext,
  ) => await checkInAction.run!(resource, null, context),
  "model discovery": async (
    resource: ResourceSnapshot,
    context: PluginContext,
  ) => await codeBuddyModels.list({ resource }, context),
  "chat completion": async (
    resource: ResourceSnapshot,
    context: PluginContext,
  ) =>
    await codeBuddyProvider.invoke(
      {
        resource,
        model: { id: "audit-model", displayName: "Audit", privateData: null },
        request,
      },
      { emit: async () => {} },
      context,
    ),
};

for (const [name, invoke] of Object.entries(operations)) {
  Deno.test(`rotated credentials survive ${name} HTTP 503`, async () => {
    const { resource, context, requests } = await fixture();
    let result: unknown;
    let failure: unknown;
    try {
      result = await invoke(resource, context);
    } catch (error) {
      failure = error;
    }
    assert(requests.length === 2, `expected token refresh then ${name}`);
    assert(
      requests[0].endsWith("/auth/token/refresh"),
      "refresh must run first",
    );
    // The upstream host only persists returned patches; an exception has none.
    const patch =
      (result as { patch?: { privateData?: Record<string, unknown> } })?.patch;
    const persisted = patch?.privateData ??
      resource.privateData as Record<string, unknown>;
    assert(
      persisted.refreshToken === "audit-new-refresh",
      `rotated credentials were lost after ${name}: ${
        failure instanceof Error ? failure.message : JSON.stringify(result)
      }`,
    );
  });
}
