import { requestError } from "cursor-byok:provider";
import { defineProviderPlugin } from "cursor-byok:plugin";
import type { PluginContext } from "cursor-byok:plugin";
import { prepareAccount, refreshAccount } from "../../../plugins/build-in/grok-auth/resources.ts";
import { prepareAccount as prepareGoogle } from "../../../plugins/build-in/antigravity-auth/credentials.ts";
import { presentAccount as presentGoogle, refreshAccount as refreshGoogle } from "../../../plugins/build-in/antigravity-auth/resources.ts";
import { presentAccount as presentCodex, refreshAccount as refreshCodex } from "../../../plugins/build-in/codex-auth/resources.ts";

import { codeBuddyProvider } from "../../../plugins/build-in/codebuddy-cn-auth/provider.ts";
import { prepareAccount as prepareCodeBuddy } from "../../../plugins/build-in/codebuddy-cn-auth/credentials.ts";
import { refreshAccount as refreshCodeBuddy, presentAccount as presentCodeBuddy } from "../../../plugins/build-in/codebuddy-cn-auth/resources.ts";
import { checkInAction } from "../../../plugins/build-in/codebuddy-cn-auth/checkin.ts";
const codeBuddy = { providers: [codeBuddyProvider], resources: [{type: "codebuddy-cn-account", displayName: "Synthetic CodeBuddy", prepare: prepareCodeBuddy, refresh: refreshCodeBuddy, present: presentCodeBuddy, actions:[checkInAction]}] };
import type { ResourceSnapshot } from "cursor-byok:resource";
const codeBuddyCalls: string[] = [];
function codeBuddyContext(resource: ResourceSnapshot): PluginContext {
  const data = resource.privateData as Record<string, unknown>;
  return { signal: new AbortController().signal, network: {
    fetch: async url => {
      const endpoint = url.split("/").at(-1)!;
      codeBuddyCalls.push(`${endpoint}:${data.accessToken}`);
      if (endpoint === "refresh") return {status:200,headers:{},body:JSON.stringify({code:0,data:{accessToken:"new-access",refreshToken:"new-refresh",expiresIn:3600}})};
      return {status:503,headers:{},body:"synthetic downstream unavailable"};
    },
    stream: async url => {
      codeBuddyCalls.push(`chat:${data.accessToken}`);
      return {status:503,headers:{},lines:(async function*(){yield "synthetic downstream unavailable";})()};
    },
  }};
}

type TestData = { token: string; delayMs?: number; rejectedDelayMs?: number; rejectPrepare?: boolean; rejectRefresh?: boolean; discoveryDelayMs?: number };

// Synthetic worker state is only observed by the host integration tests.
let exchanges = 0;
let discoveries = 0;
const invocations: unknown[] = [];
const grokCalls: string[] = [];
const googleCalls: string[] = [];
const codexCalls: string[] = [];
const actionCalls: string[] = [];
let actionCancellations = 0;
const codexContext: PluginContext = {
  signal: new AbortController().signal,
  network: {
    fetch: async url => {
      codexCalls.push(url.split("/").at(-1)!);
      if (url.endsWith("/usage")) return { status: 200, headers: {}, body: JSON.stringify({
        rate_limit: {
          allowed: true,
          primary_window: { limit_window_seconds: 604800, used_percent: 25, reset_at: Date.parse("2099-03-01T00:00:00Z") + 0.5 },
          secondary_window: { limit_window_seconds: 18000, used_percent: 100, reset_at: Date.parse("2099-02-01T00:00:00Z") },
        },
        rate_limit_reset_credits: { available_count: 7 },
      }) };
      if (!url.endsWith("/rate-limit-reset-credits")) throw new Error("unexpected Codex endpoint");
      return { status: 200, headers: {}, body: JSON.stringify({ available_count: 9, credits: [
        { id: "future", status: "available", expires_at: Date.parse("2099-03-01T00:00:00Z") + 0.5 },
        { id: "unknown", status: "available" },
      ] }) };
    },
    stream: () => { throw new Error("unexpected inference network call"); },
  },
};
const googleContext: PluginContext = {
  signal: new AbortController().signal,
  network: {
    fetch: async (url, init) => {
      const token = init?.headers?.authorization ?? "";
      if (url.endsWith("/token")) {
        googleCalls.push("token");
        const mode = new URLSearchParams(init?.body).get("refresh_token")!.replace("refresh-google-", "");
        if (mode === "revoked") {
          return { status: 400, headers: {}, body: JSON.stringify({ error: "invalid_grant" }) };
        }
        return { status: 200, headers: {}, body: JSON.stringify({
          access_token: `opaque-google-${mode}-rotated`, refresh_token: `rotated-google-${mode}`, expires_in: 3600,
        }) };
      }
      const phase = url.endsWith("loadCodeAssist") ? "project" : "quota";
      if (phase === "quota" && !url.endsWith("retrieveUserQuotaSummary")) throw new Error("unexpected Google metadata endpoint");
      googleCalls.push(`${phase}:${token}`);
      const rotated = token.endsWith("-rotated");
      const status = phase === "project"
        ? (token.includes("-project") && !rotated ? 401 : 200)
        : rotated ? (token.includes("-reject") ? 401 : token.includes("-unavailable") ? 503 : 200) : 401;
      return { status, headers: {}, body: JSON.stringify({
        cloudaicompanionProject: "synthetic-project",
        groups: [{ buckets: [
          { bucketId: "3p-weekly", remainingFraction: 0.004 },
          { bucketId: "gemini-5h", remainingFraction: 0.75, resetTime: "2027-01-01T05:00:00Z" },
          { bucketId: "3p-5h", remainingFraction: 0 },
          { bucketId: "gemini-weekly", remainingFraction: 0.5 },
        ] }],
      }) };
    },
    stream: () => { throw new Error("unexpected inference network call"); },
  },
};
const grokContext: PluginContext = {
  signal: new AbortController().signal,
  network: {
    fetch: async (url, init) => {
      const token = init?.headers?.authorization ?? "";
      grokCalls.push(url.includes("oauth2/token") ? "token" : token);
      if (url.includes("oauth2/token")) {
        const mode = new URLSearchParams(init?.body).get("refresh_token")!.replace("refresh-", "");
        return { status: 200, headers: {}, body: JSON.stringify({
          access_token: `opaque-${mode}-rotated`, refresh_token: `rotated-${mode}`, expires_in: 3600,
        }) };
      }
      const status = token.includes("-rotated")
        ? (token.includes("reject") ? 401 : token.includes("unavailable") ? 503 : 200)
        : 401;
      return { status, headers: {}, body: JSON.stringify({ creditUsagePercent: 25 }) };
    },
    stream: () => { throw new Error("unexpected inference network call"); },
  },
};

export default defineProviderPlugin({
  providers: [{
    ...codeBuddy.providers[0],
    models: { list: (input, _context) => codeBuddy.providers[0].models!.list(input, codeBuddyContext(input.resource!)) },
    invoke: (input, output, _context) => codeBuddy.providers[0].invoke(input, output, codeBuddyContext(input.resource!)),
  }, {
    id: "fake", displayName: "fake", providerType: "test", resourceType: "account",
    models: { list: async input => {
      discoveries++;
      await new Promise(resolve => setTimeout(resolve, (input.resource!.privateData as TestData).discoveryDelayMs ?? 0));
      return [{ id: input.resource!.key, displayName: input.resource!.key }];
    } },
    invoke: async (input, output, context) => {
      invocations.push(structuredClone(input));
      const scenario = input.request.instructions;
      if (scenario.startsWith("network:") || scenario.startsWith("uncaught-network:") || scenario.startsWith("blocked-network:")) {
        const url = scenario.slice(scenario.indexOf(":") + 1);
        if (scenario.startsWith("uncaught-network:")) await context.network.stream(url);
        try { await context.network.stream(url); }
        catch (error) { return requestError(error); }
        throw new Error("fixture expected a network failure");
      }

      if (scenario === "request-503" || scenario === "request-400" || scenario === "partial-request-503") {
        if (scenario === "partial-request-503") output.emit({ type: "text-delta", text: "partial" });
        return { status: "request-error", httpStatus: scenario === "request-400" ? 400 : 503, message: "isolated upstream timeout 503" };
      }
      if (scenario.startsWith("event-before-error:") && input.resource!.key === "one") {
        switch (scenario.split(":")[1]) {
          case "text": output.emit({ type: "text-delta", text: "partial" }); break;
          case "thinking": output.emit({ type: "thinking-delta", text: "partial" }); break;
          case "tool": output.emit({ type: "tool-call-start", index: 0, callId: "partial-tool", name: "Read" }); break;
          case "usage": output.emit({ type: "usage", usage: { inputTokens: 10 } }); break;
        }
        return { status: "resource-error", message: "synthetic after-output error" };
      }
      if ((scenario === "exhausted-one" || scenario === "delayed-exhausted") && input.resource!.key === "one" || scenario === "exhausted-all") {
        if (scenario === "delayed-exhausted") await new Promise(resolve => setTimeout(resolve, 300));
        return { status: "resource-error", message: "synthetic account exhausted", patch: {
          state: { status: "cooling", retryAtMs: Date.now() + 3600000 },
        } };
      }
      if (scenario === "reject-one" && input.resource!.key === "one") {
        return { status: "auth-error", message: "synthetic 401" };
      }
      if (scenario === "partial-resource-error" && input.resource!.key === "one") {
        output.emit({ type: "text-delta", text: "partial-one" });
        return { status: "resource-error", message: "synthetic account exhausted", patch: {
          state: { status: "cooling", retryAtMs: Date.now() + 3600000 },
        } };
      }
      if (scenario === "after-output") {
        output.emit({ type: "text-delta", text: "partial" });
      }
      if (scenario === "always-reject" || scenario === "after-output" ||
          (scenario === "retry" && invocations.length === 1)) {
        return { status: "auth-error", message: "synthetic 401" };
      }
      output.emit({ type: "text-delta", text: (input.resource!.privateData as TestData).token });
      output.emit({ type: "done", reason: "stop" });
      if (scenario === "late-quota-patch") {
        await new Promise(resolve => setTimeout(resolve, 300));
        return { status: "completed", patch: {
          privateData: { ...(input.resource!.privateData as TestData), quota: 75 },
        } };
      }
      return { status: "completed" };
    },
  }],
  resources: [{
    ...codeBuddy.resources![0],
    prepare: (resource, rejected, _context) => codeBuddy.resources![0].prepare!(resource, rejected, codeBuddyContext(resource)),
    refresh: (resource, _context) => codeBuddy.resources![0].refresh!(resource, codeBuddyContext(resource)),
    actions: [{ ...codeBuddy.resources![0].actions![0], run: (resource, input, _context) => codeBuddy.resources![0].actions![0].run(resource, input, codeBuddyContext(resource)) }],
  }, {
    type: "account", displayName: "account",
    present: () => ({ displayName: JSON.stringify({ exchanges, discoveries, invocations, grokCalls, googleCalls, codexCalls, actionCalls, actionCancellations, codeBuddyCalls }) }),
    actions: [{ id: "check-in", displayName: "Synthetic check-in", automation: { kind: "daily", defaultEnabled: true }, run: async (resource, input, context) => {
      const token = (resource.privateData as TestData).token;
      actionCalls.push(token);
      if (input === "wait-cancel" || resource.key === "stalled") {
        await new Promise<void>(resolve => context.signal.addEventListener("abort", () => { actionCancellations++; resolve(); }, { once: true }));
        throw new Error("cancelled action");
      }
      if (resource.key === "failed") throw new Error("synthetic failed account");
      if (resource.key === "slow") await new Promise(resolve => setTimeout(resolve, 200));
      if (input === "always-reject" || token !== "fresh-2") return { status: "auth-error", message: "synthetic rejected action" };
      if (input === "fail-after-refresh") throw new Error("synthetic downstream 503");
      return { title: "Checked in", patch: { privateData: { ...(resource.privateData as TestData), checkedIn: true } } };
    }}],
    prepare: async (resource, rejected) => {
      const data = resource.privateData as TestData;
      if (data.rejectPrepare || (data.rejectRefresh && rejected)) {
        return { state: { status: "invalid", message: "synthetic revoked account" } };
      }
      if (data.token.startsWith("fresh-") && !rejected) return null;
      const generation = ++exchanges;
      await new Promise(resolve => setTimeout(resolve,
        rejected ? (data.rejectedDelayMs ?? 150) : (data.delayMs ?? 150)));
      return {
        privateData: { ...data, token: `fresh-${generation}`, refreshToken: `rotated-${generation}` },
        state: { status: "ready" },
      };
    },
  }, {
    type: "grok-account", displayName: "Synthetic Grok account",
    present: () => ({ displayName: "test" }),
    prepare: (resource, rejected) => prepareAccount(resource, rejected, grokContext),
    refresh: (resource) => refreshAccount(resource, grokContext),
  }, {
    type: "antigravity-account", displayName: "Synthetic Google account",
    present: presentGoogle,
    prepare: (resource, rejected) => prepareGoogle(resource, rejected, googleContext),
    refresh: (resource) => refreshGoogle(resource, googleContext),
  }, {
    type: "chatgpt-account", displayName: "Synthetic Codex account",
    present: presentCodex,
    refresh: (resource, context) => refreshCodex(resource, { ...codexContext, signal: context.signal }),
  }],
});
