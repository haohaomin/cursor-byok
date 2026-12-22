import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateUsageCosts } from "../src/shared/utils/tokenPricing.ts";

const prices = (value) => ({
  input_per_million: value, output_per_million: value * 2,
  cache_read_per_million: value * 3, cache_write_per_million: value * 4,
});
const row = (model_hash) => ({
  model_hash, metrics: {
    input_tokens: 1_000_000, output_tokens: 1_000_000,
    cache_read_tokens: 1_000_000, cache_write_tokens: 1_000_000,
  },
});
const totals = (sum) => ({ input: sum, output: 2 * sum, cacheRead: 3 * sum, cacheWrite: 4 * sum });

test("aggregating the overview does not rescan every model price for every usage row", () => {
  const n = 256;
  let keyReads = 0;
  const overrides = Array.from({ length: n }, (_, i) => ({
    get model_hash() { keyReads++; return String(i); },
    ...prices(i + 1),
  }));
  const rows = Array.from({ length: n }, (_, i) => row(String(i)));
  assert.deepEqual(aggregateUsageCosts(rows, prices(7), overrides), totals(n * (n + 1) / 2));
  // Count stable input operations rather than timing a particular machine.
  assert.ok(keyReads <= 2 * n, `read ${keyReads} keys for ${n} overrides`);
});

test("indexed costs preserve overrides, global fallback and repeated historical rows", () => {
  const overrides = [
    { model_hash: "free", ...prices(0) },
    { model_hash: "a", ...prices(2) },
    { model_hash: "a", ...prices(9) },
  ];
  const rows = ["free", "a", "a", "unknown", null].map(row);
  assert.deepEqual(aggregateUsageCosts(rows, prices(7), overrides), totals(18));
  assert.deepEqual(aggregateUsageCosts([], prices(7), overrides), totals(0));
});
