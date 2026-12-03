import { deepStrictEqual as equal, ok as assert, rejects } from "node:assert/strict";
import type { JsonValue, NetworkResponse, PluginContext } from "cursor-byok:plugin";
import type { ResourceSnapshot } from "cursor-byok:resource";
import { consumeResetCardAction, presentAccount, refreshAccount } from "./resources.ts";

const resource: ResourceSnapshot = {
  id: "resource-1",
  type: "chatgpt-account",
  key: "codex:acct-1",
  privateData: {
    accessToken: "test-token",
    accountId: "acct-1",
    refreshToken: null,
    displayName: "test",
    quota: null,
  },
  state: { status: "ready" },
};
const usage = {
  plan_type: "pro",
  rate_limit: { primary_window: { used_percent: 25 } },
  rate_limit_reset_credits: { available_count: 7 },
};
const json = (body: unknown, status = 200): NetworkResponse => ({
  status,
  headers: { date: "Sun, 01 Feb 2099 00:00:00 GMT" },
  body: JSON.stringify(body),
});
const deadline = Date.parse("2099-03-01T00:00:00Z");

Deno.test("fractional millisecond expiry remains an integer at the native host boundary", async () => {
  const result = await refreshAccount(
    resource,
    context((url) =>
      url.endsWith("/usage") ? json(usage) : json({
        credits: [{ id: "fractional", status: "available", expires_at: deadline + 0.5 }],
      })
    ),
  );
  if (result.status !== "completed") throw new Error("missing quota");
  equal(metrics(result.patch.privateData!).find((metric) => metric.id === "reset-credits"), {
    id: "reset-credits",
    label: { "en-US": "Reset cards", "zh-CN": "重置卡" },
    unit: "count",
    value: 7,
    nextExpiryAtMs: deadline,
  });
});
function context(
  fetch: (url: string) => NetworkResponse,
  signal = new AbortController().signal,
): PluginContext {
  return {
    signal,
    network: {
      fetch: (url) => Promise.resolve(fetch(url)),
      stream: () => {
        throw new Error("unexpected stream");
      },
    },
  };
}
function metrics(privateData: JsonValue) {
  return presentAccount({ ...resource, privateData }).metrics!;
}

Deno.test("refresh projects the earliest known future card expiry without changing usage counts", async () => {
  const calls: string[] = [];
  const result = await refreshAccount(
    resource,
    context((url) => {
      calls.push(url);
      return url.endsWith("/usage") ? json(usage) : json({
        available_count: 9,
        credits: [
          { id: "later", status: "available", expires_at: "2099-06-01T00:00:00Z" },
          { id: "nearest", status: "available", expires_at: deadline / 1000 },
          { id: "service-expired", status: "available", expires_at: "2099-01-01T00:00:00Z" },
          { id: "at-deadline", status: "available", expires_at: "2099-02-01T00:00:00Z" },
          { id: "used", status: "consumed", expires_at: "2099-02-02T00:00:00Z" },
          { id: "unknown", status: "available" },
          { id: "invalid", status: "available", expires_at: "not-a-date" },
        ],
      });
    }),
  );
  equal(result.status, "completed");
  if (result.status !== "completed") throw new Error("missing quota");
  const projected = metrics(result.patch.privateData!);
  equal(projected.find((metric) => metric.id === "weekly")?.value, 75);
  equal(projected.find((metric) => metric.id === "reset-credits"), {
    id: "reset-credits",
    label: { "en-US": "Reset cards", "zh-CN": "重置卡" },
    unit: "count",
    value: 7,
    nextExpiryAtMs: deadline,
  });
  equal(calls.map((url) => url.split("/").at(-1)), ["usage", "rate-limit-reset-credits"]);
});

Deno.test("optional card detail failures keep valid quota and do not claim a known expiry", async () => {
  const cached: ResourceSnapshot = {
    ...resource,
    privateData: {
      ...(resource.privateData as Record<string, JsonValue>),
      quota: { resetCreditsAvailable: 1, resetCreditsNextExpiryAtMs: deadline },
    },
  };
  for (const failure of ["http", "json", "network"]) {
    const result = await refreshAccount(
      cached,
      context((url) => {
        if (url.endsWith("/usage")) return json(usage);
        if (failure === "network") throw new Error("offline");
        return failure === "http"
          ? json({}, 503)
          : { status: 200, headers: {}, body: "broken-json" };
      }),
    );
    equal(result.status, "completed");
    if (result.status !== "completed") throw new Error("lost valid quota");
    const projected = metrics(result.patch.privateData!);
    equal(projected.find((metric) => metric.id === "weekly")?.value, 75);
    const cards = projected.find((metric) => metric.id === "reset-credits")!;
    equal(cards.value, 7);
    equal(Object.hasOwn(cards, "nextExpiryAtMs"), false);
  }
});

Deno.test("usage authentication refusal does not query optional card details", async () => {
  const calls: string[] = [];
  const result = await refreshAccount(
    resource,
    context((url) => {
      calls.push(url.split("/").at(-1)!);
      return json({ error: "unauthorized" }, 401);
    }),
  );
  equal(result.status, "auth-error");
  equal(calls, ["usage"]);
});

Deno.test("card detail cancellation does not turn into a successful partial refresh", async () => {
  const controller = new AbortController();
  await rejects(
    refreshAccount(
      resource,
      context((url) => {
        if (url.endsWith("/usage")) return json(usage);
        controller.abort(new Error("cancelled card lookup"));
        throw controller.signal.reason;
      }, controller.signal),
    ),
    /cancelled card lookup/,
  );
});

Deno.test("unknown and elapsed card expiries stay absent without deducting available count", async () => {
  const result = await refreshAccount(
    resource,
    context((url) =>
      url.endsWith("/usage") ? json(usage) : json({
        available_count: 7,
        credits: [
          { id: "expired", status: "available", expires_at: "2000-01-01T00:00:00Z" },
          { id: "unknown", status: "available" },
          { id: "invalid", status: "available", expires_at: null },
        ],
      })
    ),
  );
  if (result.status !== "completed") throw new Error("missing quota");
  const cards = metrics(result.patch.privateData!).find((metric) => metric.id === "reset-credits")!;
  equal(cards.value, 7);
  equal(Object.hasOwn(cards, "nextExpiryAtMs"), false);
});

Deno.test("successful consumption saves refreshed expiry with only one post-consumption card lookup", async () => {
  let lists = 0;
  const calls: string[] = [];
  const result = await consumeResetCardAction.run(
    resource,
    { cardId: "redeem" },
    context((url) => {
      calls.push(url.split("/").at(-1)!);
      if (url.endsWith("/consume")) return json({ code: "reset" });
      if (url.endsWith("/usage")) return json(usage);
      lists++;
      return json({
        available_count: lists === 1 ? 2 : 1,
        credits: [
          {
            id: "redeem",
            status: lists === 1 ? "available" : "consumed",
            expires_at: "2099-06-01T00:00:00Z",
          },
          { id: "remaining", status: "available", expires_at: deadline },
        ],
      });
    }),
  );
  assert("title" in result, "expected a completed reset-card action");
  equal(metrics(result.patch!.privateData!).find((metric) => metric.id === "reset-credits"), {
    id: "reset-credits",
    label: { "en-US": "Reset cards", "zh-CN": "重置卡" },
    unit: "count",
    value: 7,
    nextExpiryAtMs: deadline,
  });
  equal(calls, ["rate-limit-reset-credits", "consume", "usage", "rate-limit-reset-credits"]);
});
