import type { PluginContext } from "cursor-byok:plugin";
import type { ResourceSnapshot } from "cursor-byok:resource";
import {
  credentialImport,
  presentAccount,
  queryAccountQuota,
  quotaExhaustedPatch,
  refreshAccount,
} from "./resources.ts";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

const payload = {
  groups: [{
    buckets: [
      { bucketId: "3p-weekly", remainingFraction: 0 },
      { bucketId: "gemini-weekly", remainingFraction: 0.6 },
      { bucketId: "3p-5h", remainingFraction: 0.9 },
      { bucketId: "gemini-5h", remainingFraction: 0.8, resetTime: "2027-01-01T05:00:00Z" },
      { bucketId: "new-bucket", remainingFraction: 0.125, displayName: "New allocation" },
    ],
  }],
};

function context(body: unknown = payload, status = 200) {
  const calls: string[] = [];
  const ctx: PluginContext = {
    signal: new AbortController().signal,
    network: {
      fetch: (url, init) => {
        calls.push(url);
        assert(init?.headers?.authorization === "Bearer synthetic", "account token required");
        if (url.endsWith(":loadCodeAssist")) {
          return Promise.resolve({
            status: 200,
            headers: {},
            body: JSON.stringify({
              cloudaicompanionProject: "synthetic-project",
              currentTier: { id: "pro" },
            }),
          });
        }
        if (url.endsWith(":fetchAvailableModels")) {
          return Promise.resolve({
            status: 200,
            headers: {},
            body: JSON.stringify({
              models: { "gemini-test": { quotaInfo: { remainingFraction: 0.25 } } },
            }),
          });
        }
        assert(url.endsWith(":retrieveUserQuotaSummary"), "query quota buckets, not model quotas");
        assert(
          init?.body === JSON.stringify({ project: "synthetic-project" }),
          "use returned project",
        );
        return Promise.resolve({ status, headers: {}, body: JSON.stringify(body) });
      },
      stream: () => Promise.reject(new Error("unexpected inference")),
    },
  };
  return { ctx, calls };
}

function resource(quota: unknown): ResourceSnapshot {
  return {
    id: "quota-test",
    type: "antigravity-account",
    key: "synthetic",
    privateData: {
      accessToken: "synthetic",
      refreshToken: "keep",
      displayName: "Test",
      quota,
    } as never,
    state: { status: "ready" },
  };
}

Deno.test("quota summary delivers each window to account metrics and retains zero", async () => {
  const { ctx, calls } = context();
  const result = await queryAccountQuota("synthetic", ctx.network);
  const view = presentAccount(resource(result.quota));
  assert(calls.length === 2, "one project request and one quota request");
  assert(
    JSON.stringify(view.metrics?.map((m) => [m.id, m.value])) === JSON.stringify([
      ["gemini-5h", 80],
      ["gemini-weekly", 60],
      ["3p-5h", 90],
      ["3p-weekly", 0],
      ["new-bucket", 12.5],
    ]),
    "all windows must have stable identities and order",
  );
  assert(view.metrics?.[0].resetAtMs === Date.parse("2027-01-01T05:00:00Z"), "keep reset instant");
  const first = view.metrics?.[0].label;
  const last = view.metrics?.[4].label;
  assert(
    typeof first === "object" && first["zh-CN"] === "Gemini（5 小时）",
    "localize known windows",
  );
  assert(
    last === "New allocation" || typeof last === "object" && last["en-US"] === "New allocation",
    "keep unknown labels",
  );
});

Deno.test("quota summary authentication failure reaches the host without another endpoint", async () => {
  const { ctx, calls } = context({}, 401);
  const result = await refreshAccount(resource(null), ctx);
  assert(result.status === "auth-error", "host must recover authentication");
  assert(calls.length === 2, "stop after quota authentication failure");
});

Deno.test("quota summary terminal HTTP errors stop without a misleading success", async () => {
  for (const status of [400, 403, 429]) {
    const { ctx, calls } = context({}, status);
    let error: unknown;
    try {
      await queryAccountQuota("synthetic", ctx.network);
    } catch (caught) {
      error = caught;
    }
    assert(error instanceof Error, "quota failure must reject");
    assert(calls.length === 2, `${status}: no endpoint retry or model fallback`);
  }
});

Deno.test("quota summary rejects malformed or ambiguous buckets", async () => {
  for (
    const body of [{}, { groups: {} }, {
      groups: [{
        buckets: [
          { bucketId: "bad", remainingFraction: -0.1 },
        ],
      }],
    }, {
      groups: [{
        buckets: [
          { bucketId: "duplicate", remainingFraction: 0.2 },
          { bucketId: "duplicate", remainingFraction: 0.9 },
        ],
      }],
    }]
  ) {
    const { ctx, calls } = context(body);
    let error: unknown;
    try {
      await queryAccountQuota("synthetic", ctx.network);
    } catch (caught) {
      error = caught;
    }
    assert(error instanceof Error, "malformed quota must reject rather than discard existing data");
    assert(calls.length === 2, "do not mask malformed success with another endpoint");
  }
});

Deno.test("an explicit empty quota summary does not invent model windows", async () => {
  const { ctx } = context({ groups: [] });
  const result = await queryAccountQuota("synthetic", ctx.network);
  assert(!presentAccount(resource(result.quota)).metrics?.length, "empty stays empty");
});

Deno.test("rate-limit patch retains all quota windows and credentials", () => {
  const quota = {
    planLabel: "PRO",
    limitReached: false,
    coolingUntilMs: null,
    updatedAtMs: 1,
    buckets: { "gemini-5h": { remainingPercent: 80, resetAtMs: null, label: null } },
  };
  const patch = quotaExhaustedPatch(
    { accessToken: "synthetic", refreshToken: "keep", displayName: "Test", quota },
    "retry after 60s",
    1000,
  );
  const after = { ...resource(quota), privateData: patch.privateData! };
  assert(
    JSON.stringify(
      ((after.privateData as Record<string, unknown>).quota as typeof quota).buckets,
    ) ===
      JSON.stringify(quota.buckets),
    "retain complete windows, including nonzero percentages and reset times",
  );
  assert(
    (patch.privateData as Record<string, unknown>).refreshToken === "keep",
    "retain credentials",
  );
});

Deno.test("partial summary probes the next endpoint and retains the tighter duplicate window", async () => {
  const { ctx, calls } = context();
  const fetch = ctx.network.fetch;
  let summaries = 0;
  ctx.network.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (url.endsWith(":retrieveUserQuotaSummary") && ++summaries === 1) {
      response.body = JSON.stringify({
        groups: [{
          buckets: [
            { bucketId: "3p-5h", remainingFraction: 0.4, resetTime: "2027-01-01T06:00:00Z" },
            { bucketId: "3p-weekly", remainingFraction: 0.004, resetTime: "2027-01-01T06:00:00Z" },
            { bucketId: "gemini-5h", remainingFraction: 0.004 },
          ],
        }],
      });
    }
    return response;
  };
  const result = await queryAccountQuota("synthetic", ctx.network);
  assert(calls.length === 3, "partial 200 must query another summary endpoint");
  const metrics = presentAccount(resource(result.quota)).metrics!;
  const weekly = metrics.find((m) => m.id === "3p-weekly");
  assert(
    weekly?.value === 0 && weekly.resetAtMs == null,
    "0% must replace 0.4% and its reset time",
  );
  assert(metrics.find((m) => m.id === "gemini-5h")?.value === 0.4, "retain fractional quota");
  assert(metrics.find((m) => m.id === "gemini-weekly")?.value === 60, "missing window restored");
  assert(metrics.find((m) => m.id === "3p-5h")?.value === 40, "later 90% cannot overwrite 40%");
  assert(
    metrics.find((m) => m.id === "3p-5h")?.resetAtMs === Date.parse("2027-01-01T06:00:00Z"),
    "keep reset time belonging to the selected bucket",
  );
});

Deno.test("disabled windows are not presented as usable 100 percent quota", async () => {
  const body = structuredClone(payload);
  Object.assign(body.groups[0].buckets.find((b) => b.bucketId === "3p-5h")!, {
    remainingFraction: 1,
    disabled: true,
  });
  const { ctx } = context(body);
  const result = await queryAccountQuota("synthetic", ctx.network);
  const metric = presentAccount(resource(result.quota)).metrics!.find((m) => m.id === "3p-5h")!;
  assert(metric.value === 0, "disabled allocation has no usable quota");
  assert(
    typeof metric.label === "object" && metric.label["zh-CN"].includes("不可用"),
    "explain disabled status instead of silently changing the percentage",
  );
  assert(!result.quota.limitReached, "a disabled window must not disable all account models");
});

Deno.test("credential import rejects cancellation during quota lookup", async () => {
  const { ctx } = context();
  const controller = new AbortController();
  ctx.signal = controller.signal;
  const fetch = ctx.network.fetch;
  ctx.network.fetch = async (url, init) => {
    const result = await fetch(url, init);
    controller.abort();
    return result;
  };
  let error: unknown;
  try {
    await credentialImport.parse([{
      name: "account.json",
      content: JSON.stringify({
        access_token: "synthetic",
        refresh_token: "keep",
      }),
    }], ctx);
  } catch (caught) {
    error = caught;
  }
  assert(
    error instanceof DOMException && error.name === "AbortError",
    "cancelled import returns no drafts",
  );
});

Deno.test("missing initial quota explicitly asks the user to refresh", () => {
  const view = presentAccount(resource(null));
  assert(
    typeof view.description === "object" && view.description["zh-CN"].includes("刷新"),
    "initial metadata failure must have a visible retry hint",
  );
});

Deno.test("manual quota refresh preserves a live inference cooldown", async () => {
  const { ctx } = context();
  const retryAtMs = Date.now() + 3_600_000;
  const result = await refreshAccount(
    resource({ planLabel: "PRO", limitReached: true, coolingUntilMs: retryAtMs, updatedAtMs: 1 }),
    ctx,
  );
  assert(result.status === "completed", "refresh should succeed");
  assert(
    result.patch.state?.status === "cooling" && result.patch.state.retryAtMs === retryAtMs,
    "a quota read must not override a live RetryInfo cooldown",
  );
});

Deno.test("cancellation prevents metadata retries and publishing a late response", async () => {
  for (const phase of ["before", "project", "quota"]) {
    for (const networkFailure of [false, true]) {
      const controller = new AbortController();
      const { ctx, calls } = context();
      const fetch = ctx.network.fetch;
      ctx.signal = controller.signal;
      ctx.network.fetch = async (url, init) => {
        const result = await fetch(url, init);
        if (
          (phase === "project" && url.endsWith(":loadCodeAssist")) ||
          (phase === "quota" && url.endsWith(":retrieveUserQuotaSummary"))
        ) {
          controller.abort();
          if (networkFailure) throw new Error("synthetic network failure");
        }
        return result;
      };
      if (phase === "before") controller.abort();
      let error: unknown;
      try {
        await refreshAccount(resource(null), ctx);
      } catch (caught) {
        error = caught;
      }
      assert(
        error instanceof DOMException && error.name === "AbortError",
        "propagate cancellation",
      );
      assert(
        calls.length === (phase === "before" ? 0 : phase === "project" ? 1 : 2),
        "no retry after abort",
      );
    }
  }
});

Deno.test("metadata queries do not invent a project or expose response bodies", async () => {
  for (const body of ["not json synthetic-secret", "[]", "{}"]) {
    const { ctx, calls } = context();
    const fetch = ctx.network.fetch;
    ctx.network.fetch = async (url, init) => ({ ...await fetch(url, init), body });
    let error: unknown;
    try {
      await refreshAccount(resource(null), ctx);
    } catch (caught) {
      error = caught;
    }
    assert(
      error instanceof Error && !error.message.includes("synthetic-secret"),
      "safe metadata error",
    );
    assert(calls.length === 1, "invalid project metadata must stop before quota lookup");
  }
});
