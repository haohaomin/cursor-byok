import { type AccountData, quotaExhaustedPatch } from "./resources.ts";

const now = 1_800_000_000_000;
const account: AccountData = {
  accessToken: "synthetic-access",
  refreshToken: null,
  displayName: "test",
  quota: null,
};

function assertDelay(error: string, expected: number) {
  const patch = quotaExhaustedPatch(account, error, now);
  if (patch.state?.status !== "cooling" || patch.state.retryAtMs !== now + expected) {
    throw new Error(`expected cooldown ${expected} ms; got ${JSON.stringify(patch.state)}`);
  }
}

Deno.test("Google RetryInfo retryDelay sets the cooldown", () => {
  assertDelay(
    JSON.stringify({
      error: {
        status: "RESOURCE_EXHAUSTED",
        details: [{
          "@type": "type.googleapis.com/google.rpc.RetryInfo",
          retryDelay: "54.125s",
        }],
      },
    }),
    54_125,
  );
});

Deno.test("quota reset hours and minutes are not reduced to one minute", () => {
  assertDelay("quota will reset after 4h54m36s", 17_676_000);
});

Deno.test("retry in compound units is not read as seconds", () => {
  assertDelay("Please retry in 2m30s", 150_000);
});

Deno.test("short retry hints cannot override a later quota reset", () => {
  assertDelay("retry_after: 54; quota will reset after 4h54m36s", 17_676_000);
});

Deno.test("seconds, fractions, milliseconds, and days keep their units", () => {
  for (
    const [text, delay] of [
      ["retry_after: 54", 54_000],
      ["retry after 10.125", 10_125],
      ["retry in 6000ms", 6_000],
      ["Please retry in 54.125s.", 54_125],
      ["quota will reset after 4h54m36s.", 17_676_000],
      ["quota resets in 1d2h", 93_600_000],
      ['{"retry_after":54.125}', 54_125],
      ["retry_after: 10000001", 10_000_001_000],
    ] as const
  ) assertDelay(text, delay);
});

Deno.test("structured reset text and RetryInfo use the later deadline", () => {
  assertDelay(
    JSON.stringify({
      error: {
        message: "quota will reset after 2h",
        details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "54s" }],
      },
    }),
    7_200_000,
  );
});

Deno.test("invalid hints use the default cooldown and short valid hints use the minimum", () => {
  for (
    const text of [
      "no reset information",
      "retry after -10",
      "retry after NaN",
      "retry after 5x",
      "retry after 99999999999999999999999999s",
      "retry after 1e309",
      "retry after 3.5.6s",
      '{"error":{"details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"invalid"}]}}',
    ]
  ) assertDelay(text, 60_000);
  assertDelay("retry after 0.01s", 5_000);
});

Deno.test("a later saved cooldown is preserved together with credentials and quota", () => {
  const data: AccountData = {
    ...account,
    refreshToken: "synthetic-refresh",
    quota: {
      planLabel: "PRO",
      limitReached: true,
      coolingUntilMs: now + 3_600_000,
      updatedAtMs: now - 1,
      buckets: { "gemini-5h": { remainingPercent: 0, resetAtMs: now + 3_600_000, label: null } },
    },
  };
  const patch = quotaExhaustedPatch(data, "retry after 54", now);
  const saved = patch.privateData as unknown as AccountData;
  if (
    patch.state?.status !== "cooling" || patch.state.retryAtMs !== now + 3_600_000 ||
    saved.refreshToken !== data.refreshToken || saved.quota?.buckets["gemini-5h"]?.remainingPercent !== 0
  ) {
    throw new Error("existing cooldown, quota and credentials must survive a rate-limit patch");
  }
});
