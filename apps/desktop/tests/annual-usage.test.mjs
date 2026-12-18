import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { annualUsageDays, annualUsageRange } from "../src/features/home/overview/annualUsage.ts";

const DAY = 86_400_000;
const end = Date.parse("2026-12-17T00:00:00Z");

function daily(range) {
  return {
    token_usage_granularity: "day",
    token_usage_series: Array.from({ length: 365 }, (_, i) => ({
      bucket_start_ms: range.startMs + i * DAY,
      input_tokens: i === 275 ? 110 : i === 364 ? 220 : 0,
      cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 0,
    })),
  };
}

test("the UTC midnight cutoff has exactly 365 days ending on the previous date", () => {
  const range = annualUsageRange(end);
  assert.deepEqual(range, { startMs: end - 365 * DAY, endMs: end, bucketMs: DAY });
  const days = annualUsageDays(daily(range), range);
  assert.equal(days.length, 365);
  assert.equal(days[0].date, "2025-12-17");
  assert.equal(days.at(-1).date, "2026-12-16");
  assert.deepEqual(annualUsageRange(end + 1), { startMs: end - 364 * DAY, endMs: end + 1, bucketMs: DAY });
});

test("covered sparse dates preserve old recorded tokens and real zero days", () => {
  const range = annualUsageRange(end);
  const days = annualUsageDays(daily(range), range);
  assert.deepEqual(days[275], { date: "2026-09-18", tokens: 110 });
  assert.deepEqual(days[334], { date: "2026-11-16", tokens: 0 });
  assert.deepEqual(days.at(-1), { date: "2026-12-16", tokens: 220 });
});

test("the calendar refuses rolling-60-day, wrong granularity, or noncontiguous data", () => {
  const range = annualUsageRange(end);
  const data = daily(range);
  assert.equal(annualUsageDays({ ...data, token_usage_series: data.token_usage_series.slice(-60) }, range), null);
  assert.equal(annualUsageDays({ ...data, token_usage_granularity: "hour" }, range), null);
  [data.token_usage_series[5], data.token_usage_series[6]] = [data.token_usage_series[6], data.token_usage_series[5]];
  assert.equal(annualUsageDays(data, range), null);
});

test("the annual boundaries do not drift with the browser's system time zone", () => {
  const url = new URL("../src/features/home/overview/annualUsage.ts", import.meta.url);
  const call = `import { annualUsageRange } from ${JSON.stringify(url.href)}; console.log(JSON.stringify(annualUsageRange(${end}))); `;
  for (const TZ of ["America/Los_Angeles", "Asia/Shanghai"]) {
    const value = execFileSync(process.execPath, ["--input-type=module", "-e", call], {
      encoding: "utf8", env: { ...process.env, TZ },
    });
    assert.deepEqual(JSON.parse(value), annualUsageRange(end));
  }
});
