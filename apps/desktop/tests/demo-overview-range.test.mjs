import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const base = Date.UTC(2026, 7, 27, 8);
const originalWindow = globalThis.window;
let server;
before(async () => {
  globalThis.window = { location: new URL("https://demo.example/"), fetch: () => {
    throw new Error("An overview in the product demo must not make a network request");
  } };
  server = await createServer({
    configFile: false, root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: "custom",
  });
  (await server.ssrLoadModule("/src/demo/api.ts")).installDemoApi();
});
after(async () => { globalThis.window = originalWindow; await server?.close(); });

async function overview(start, end, extra = {}) {
  const params = new URLSearchParams(extra);
  if (start !== undefined) params.set("start_ms", start);
  if (end !== undefined) params.set("end_ms", end);
  const response = await window.fetch("/__byok-api__/api/overview?" + params);
  assert.equal(response.status, 200);
  return response.json();
}
function starts(result) { return result.token_usage_series.map(b => b.bucket_start_ms); }

test("the four-hour shortcut includes only hourly buckets intersecting [start, end)", async () => {
  const result = await overview(base, base + 4 * hour);
  assert.equal(result.token_usage_granularity, "hour");
  assert.deepEqual(starts(result), [0, 1, 2, 3].map(i => base + i * hour));
  const rolling = await overview(base + minute, base + 4 * hour + minute);
  assert.deepEqual(starts(rolling), [0, 1, 2, 3, 4].map(i => base + i * hour));
});

test("custom ranges can span one minute, 36 hours, or more than 1,440 days without padding or dropping history", async () => {
  const tiny = await overview(base + 4000, base + 8000);
  assert.deepEqual(starts(tiny), [base]);
  const extended = await overview(base, base + 36 * hour);
  assert.deepEqual(starts(extended), Array.from({ length: 36 }, (_, i) => base + i * hour));
  const midnight = Date.UTC(2015, 0, 1);
  const days = 2000;
  const long = await overview(midnight, midnight + days * day);
  const timestamps = starts(long);
  assert.equal(long.token_usage_granularity, "day");
  assert.ok(timestamps.length <= 1440);
  const step = timestamps[1] - timestamps[0];
  assert.ok(step >= day && timestamps[0] <= midnight && timestamps[0] + step > midnight);
  assert.ok(timestamps.at(-1) < midnight + days * day && timestamps.at(-1) + step >= midnight + days * day);
});

test("the initial sample and an explicit aligned annual calendar still have 365 daily buckets", async () => {
  const initial = await overview();
  assert.equal(initial.token_usage_granularity, "day");
  assert.equal(starts(initial).length, 365);
  const start = Date.UTC(2025, 7, 28);
  const annual = await overview(start, start + 365 * day, { bucket_ms: String(day) });
  assert.deepEqual(starts(annual), Array.from({ length: 365 }, (_, i) => start + i * day));
});
