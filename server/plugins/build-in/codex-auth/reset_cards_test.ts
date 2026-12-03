import { deepStrictEqual as assertEquals, ok as assert } from "node:assert/strict";
import type {
  JsonValue,
  NetworkRequestInit,
  NetworkResponse,
  PluginContext,
} from "cursor-byok:plugin";
import type { ResourceSnapshot } from "cursor-byok:resource";
import { consumeResetCardAction, listResetCardsAction, RESOURCE_TYPE } from "./resources.ts";

function snapshot(privateData: JsonValue): ResourceSnapshot {
  return {
    id: "resource-1",
    type: RESOURCE_TYPE,
    key: "codex:acct-1",
    privateData,
    state: { status: "ready" },
  };
}
function context(
  handlers: { fetch: (url: string, init?: NetworkRequestInit) => NetworkResponse },
): PluginContext {
  return {
    network: {
      fetch: (url, init) => Promise.resolve(handlers.fetch(url, init)),
      stream: () => {
        throw new Error("stream was not expected");
      },
    },
    signal: new AbortController().signal,
  };
}
const resource = snapshot({
  accessToken: "access-secret",
  accountId: "acct-1",
  refreshToken: null,
  displayName: "person@example.com",
  quota: null,
});
const creditsUrl = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const consumeUrl = `${creditsUrl}/consume`;
const usageUrl = "https://chatgpt.com/backend-api/wham/usage";
const json = (value: unknown, headers: Record<string, string> = {}): NetworkResponse => ({
  status: 200,
  headers,
  body: JSON.stringify(value),
});

Deno.test("reset card action lists safe card metadata and optional expiry", async () => {
  const result = await listResetCardsAction.run(
    snapshot({
      accessToken: "access-secret",
      accountId: "acct-1",
      refreshToken: null,
      displayName: "person@example.com",
      quota: null,
    }),
    null,
    context({
      fetch: (url, init) => {
        assertEquals(url, "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits");
        assertEquals(init?.headers?.["ChatGPT-Account-Id"], "acct-1");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            available_count: 1,
            credits: [{
              id: "credit-1",
              reset_type: "codex_rate_limits",
              status: "available",
              granted_at: "2026-06-12T01:33:14Z",
              expires_at: "2026-07-12T01:33:14Z",
              title: "One free rate limit reset",
            }],
          }),
        };
      },
    }),
  );
  assert("title" in result, "expected a completed reset-card action");
  assertEquals(result.cards, [{
    id: "credit-1",
    title: "One free rate limit reset",
    status: "available",
    grantedAtMs: Date.parse("2026-06-12T01:33:14Z"),
    expiresAtMs: Date.parse("2026-07-12T01:33:14Z"),
    fields: [{
      id: "reset-type",
      label: { "en-US": "Reset type", "zh-CN": "重置类型" },
      value: "codex_rate_limits",
    }],
  }]);
});

for (const expiresAt of [undefined, "2100-01-01T00:00:00Z"]) {
  Deno.test(`consumption preserves refreshed data with ${expiresAt ?? "unknown expiry"}`, async () => {
    const requests: string[] = [];
    const result = await consumeResetCardAction.run(
      resource,
      { cardId: "credit-1" },
      context({
        fetch: (url, init): NetworkResponse => {
          requests.push(url);
          if (requests.length === 1) {
            return json({
              available_count: 2,
              credits: [{ id: "credit-1", status: "available", expires_at: expiresAt }],
            });
          }
          if (url === consumeUrl) {
            const body = JSON.parse(init?.body ?? "{}");
            assertEquals(init?.method, "POST");
            assertEquals(body.credit_id, "credit-1");
            assert(typeof body.redeem_request_id === "string" && body.redeem_request_id.length > 0);
            return json({ code: "reset" });
          }
          if (url === usageUrl) {
            return json({
              plan_type: "plus",
              rate_limit: {
                primary_window: { remaining_percent: 81, reset_at: 4102444800 },
                secondary_window: { remaining_percent: 64, reset_at: 4102531200 },
              },
              rate_limit_reset_credits: { available_count: 5 },
            });
          }
          return json({
            available_count: 5,
            credits: [{ id: "after-reset", status: "available", title: "Remaining card" }],
          });
        },
      }),
    );
    assertEquals(requests, [creditsUrl, consumeUrl, usageUrl, creditsUrl]);
    assert("title" in result, "expected a completed reset-card action");
    assertEquals(result.cards, [{
      id: "after-reset",
      title: "Remaining card",
      status: "available",
      fields: [],
    }]);
    const quota = (result.patch?.privateData as Record<string, unknown>).quota as Record<
      string,
      unknown
    >;
    assertEquals(quota.planLabel, "ChatGPT Plus");
    assertEquals(quota.resetCreditsAvailable, 5);
    assertEquals(quota.weekly, { usedPercent: 36, remainingPercent: 64, resetAtMs: 4102531200000 });
    assertEquals(quota.fiveHour, {
      usedPercent: 19,
      remainingPercent: 81,
      resetAtMs: 4102444800000,
    });
    assertEquals(result.patch?.state, { status: "ready" });
  });
}

// No process-wide clock mutation: dates in the far future make clock skew and
// exact-deadline checks independent of wall time and other tests.
const cases: { name: string; expiry: unknown; headers?: Record<string, string> }[] = [
  { name: "expired by host clock", expiry: "1970-01-01T00:00:01Z" },
  {
    name: "expired by service clock ahead of host",
    expiry: "2099-01-01T00:00:00Z",
    headers: { date: "Fri, 01 Jan 2100 00:00:00 GMT" },
  },
  {
    name: "at service deadline",
    expiry: "2100-01-01T00:00:00Z",
    headers: { date: "Fri, 01 Jan 2100 00:00:00 GMT" },
  },
  { name: "malformed string", expiry: "tomorrow" },
  { name: "malformed object", expiry: {} },
  { name: "explicit null", expiry: null },
  { name: "unrepresentable timestamp", expiry: 1e300 },
  { name: "past expiry with invalid response date", expiry: 0, headers: { date: "invalid" } },
];
for (const { name, expiry, headers } of cases) {
  Deno.test(`rejects ${name} before consumption`, async () => {
    const requests: string[] = [];
    let failure: unknown;
    try {
      await consumeResetCardAction.run(
        resource,
        { cardId: "credit-1" },
        context({
          fetch: (url) => {
            requests.push(url);
            if (url !== creditsUrl) throw new Error("rejected card reached consume");
            return json({
              available_count: 1,
              credits: [{ id: "credit-1", status: "available", expires_at: expiry }],
            }, headers);
          },
        }),
      );
    } catch (cause) {
      failure = cause;
    }
    assertEquals(requests, [creditsUrl]);
    assert(failure instanceof Error);
    assertEquals(failure.message, "The selected reset card is not available");
  });
}

for (
  const response of [
    { status: 409, headers: {}, body: JSON.stringify({ code: "expired" }) },
    json({ code: "expired" }),
    json({ error: "expired", code: "not_reset" }),
    json({}),
    { status: 200, headers: {}, body: "not JSON" },
  ]
) {
  Deno.test(`service rejection is not success: ${response.status} ${response.body}`, async () => {
    const requests: string[] = [];
    let failure: unknown;
    try {
      await consumeResetCardAction.run(
        resource,
        { cardId: "credit-1" },
        context({
          fetch: (url) => {
            requests.push(url);
            if (url === creditsUrl) {
              return json({
                available_count: 1,
                credits: [{
                  id: "credit-1",
                  status: "available",
                  expires_at: "2100-01-01T00:00:00Z",
                }],
              });
            }
            return response;
          },
        }),
      );
    } catch (cause) {
      failure = cause;
    }
    assert(failure instanceof Error);
    assert(failure.message.startsWith("Codex reset card consumption"));
    // No refresh, retry, success card or patch follows a refused redemption.
    assertEquals(requests, [creditsUrl, consumeUrl]);
  });
}
