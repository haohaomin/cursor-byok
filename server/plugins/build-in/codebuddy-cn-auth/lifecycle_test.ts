import type {
  JsonValue,
  NetworkRequestInit,
  NetworkResponse,
  PluginContext,
} from "cursor-byok:plugin";
import type { ResourceSnapshot } from "cursor-byok:resource";
import { prepareAccount } from "./credentials.ts";
import { checkInAction } from "./checkin.ts";
import { codeBuddyModels } from "./models.ts";
import { codeBuddyProvider } from "./provider.ts";
import { refreshAccount } from "./resources.ts";
import { codeBuddyOAuth } from "./oauth.ts";

function assert(value: unknown, message = "assertion failed"): asserts value {
  if (!value) throw new Error(message);
}
function account(expired = true): ResourceSnapshot {
  return {
    id: "synthetic",
    type: "codebuddy-cn-account",
    key: "synthetic",
    state: { status: "ready" },
    privateData: {
      accessToken: "old-access",
      refreshToken: "old-refresh",
      expiresAtMs: Date.now() + (expired ? -1000 : 3600000),
      refreshExpiresAtMs: Date.now() + 86400000,
      uid: "test",
      domain: "copilot.tencent.com",
    },
  };
}
function context(
  fetch: (url: string, init?: NetworkRequestInit) => NetworkResponse,
): PluginContext {
  return {
    signal: new AbortController().signal,
    network: {
      fetch: (url, init) => Promise.resolve(fetch(url, init)),
      stream: async () => ({
        status: 503,
        headers: { "retry-after": "3" },
        lines: (async function* () {
          yield "upstream unavailable";
        })(),
      }),
    },
  };
}
const response = (status: number, body: unknown): NetworkResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
});
const token = response(200, {
  code: 0,
  data: { accessToken: "new-access", refreshToken: "new-refresh", expiresIn: 3600 },
});

for (const operation of ["quota", "catalog", "check-in", "chat"] as const) {
  Deno.test(`prepare returns a durable rotation before ${operation} failure`, async () => {
    const record = account();
    const calls: string[] = [];
    const ctx = context((url) => {
      calls.push(url);
      return url.endsWith("/auth/token/refresh") ? token : response(503, {});
    });
    const patch = await prepareAccount(record, null, ctx);
    assert(patch?.privateData);
    assert(calls.length === 1);
    const saved = { ...record, privateData: patch.privateData, state: patch.state ?? record.state };
    let result: unknown;
    let error: unknown;
    try {
      if (operation === "quota") result = await refreshAccount(saved, ctx);
      if (operation === "catalog") result = await codeBuddyModels.list({ resource: saved }, ctx);
      if (operation === "check-in") result = await checkInAction.run(saved, null, ctx);
      if (operation === "chat") {
        result = await codeBuddyProvider.invoke(
          {
            resource: saved,
            model: { id: "test", displayName: "Test" },
            request: {
              instructions: "Rules",
              messages: [],
              tools: [],
              reasoning: { enabled: false, effort: null },
              latency: "standard",
              maxOutputTokens: 20,
              cacheKey: null,
            },
          },
          { emit() {} },
          ctx,
        );
      }
    } catch (cause) {
      error = cause;
    }
    assert(error || (result as { status: string })?.status === "request-error");
    assert((saved.privateData as Record<string, JsonValue>).refreshToken === "new-refresh");
    assert(calls.filter((url) => url.endsWith("/auth/token/refresh")).length === 1);
    if (operation === "chat") {
      const failure = result as { httpStatus: number; retryAfter: string };
      assert(failure.httpStatus === 503 && failure.retryAfter === "3");
    }
  });
}

Deno.test("prepare rejects expired refresh credentials and auth business errors without retrying", async () => {
  const expired = account();
  (expired.privateData as Record<string, JsonValue>).refreshExpiresAtMs = 1;
  const patch = await prepareAccount(
    expired,
    null,
    context(() => {
      throw new Error("no network expected");
    }),
  );
  assert(patch?.state?.status === "invalid");
  const rejected = await prepareAccount(
    account(),
    null,
    context(() => response(200, { code: 401, message: "revoked" })),
  );
  assert(rejected?.state?.status === "invalid");
});

Deno.test("prepare preserves cooling and ignores a stale rejection after rotation", async () => {
  const old = account();
  old.state = { status: "cooling", retryAtMs: Date.now() + 3600000 };
  const ctx = context(() => token);
  const patch = await prepareAccount(old, null, ctx);
  assert(patch?.privateData && patch.state?.status === "cooling");
  const saved = { ...old, privateData: patch.privateData };
  assert(
    await prepareAccount(
      saved,
      old,
      context(() => {
        throw new Error("must not rotate twice");
      }),
    ) === null,
  );
});

Deno.test("check-in submits once then rechecks after host authentication recovery", async () => {
  const calls: string[] = [];
  let checks = 0;
  const ctx = context((url) => {
    const endpoint = url.split("/").at(-1)!;
    calls.push(endpoint);
    if (endpoint === "refresh") return token;
    if (endpoint === "checkin-activity-status") {
      return response(200, { code: 0, data: { today_checked_in: ++checks > 1 } });
    }
    if (endpoint === "daily-checkin") return response(401, { code: 401 });
    return response(503, {});
  });
  const old = account(false);
  const first = await checkInAction.run(old, null, ctx);
  assert("status" in first && first.status === "auth-error");
  assert(JSON.stringify(calls) === JSON.stringify(["checkin-activity-status", "daily-checkin"]));
  const patch = await prepareAccount(old, old, ctx);
  assert(patch?.privateData);
  const result = await checkInAction.run({ ...old, privateData: patch.privateData }, null, ctx);
  assert(!("status" in result));
  assert(calls.filter((url) => url === "daily-checkin").length === 1);
  assert((result.patch?.privateData as Record<string, JsonValue>).refreshToken === "new-refresh");
});

Deno.test("check-in falls back only on 404, and rejects transport/business errors", async () => {
  for (const status of [401, 403, 429, 500]) {
    const calls: string[] = [];
    const ctx = context((url) => {
      calls.push(url);
      return response(status, { code: status });
    });
    try {
      await checkInAction.run(account(false), null, ctx);
    } catch { /* reported failure */ }
    assert(calls.length === 1, `unexpected fallback after ${status}`);
  }
  const calls: string[] = [];
  const result = await checkInAction.run(
    account(false),
    null,
    context((url) => {
      const endpoint = url.split("/").at(-1)!;
      calls.push(endpoint);
      if (endpoint === "checkin-activity-status") return response(404, {});
      if (endpoint === "checkin-status") {
        return response(200, { code: 0, data: { today_checked_in: true } });
      }
      return response(503, {});
    }),
  );
  assert(!("status" in result));
  assert(calls[1] === "checkin-status");
});

Deno.test("daily scheduling is declared without dropping the manual action", () => {
  assert(
    JSON.stringify(checkInAction.automation) ===
      JSON.stringify({ kind: "daily", defaultEnabled: true, hidden: true }),
  );
  assert(checkInAction.id === "check-in");
});

Deno.test("OAuth pending code cannot override HTTP failure", async () => {
  for (const status of [401, 403, 500, 503]) {
    let calls = 0;
    const result = await codeBuddyOAuth.poll({ state: "synthetic-state" }, context(() => {
      calls += 1;
      return response(status, { code: 11217 });
    }));
    assert(result.status === "failed", `HTTP ${status} incorrectly kept waiting`);
    assert(calls === 1, "HTTP failure must not fetch an account profile");
  }
});
