import assert from "node:assert/strict";
import { test } from "node:test";
import { costsForMetrics, costsForUsage, aggregateUsageCosts } from "../src/shared/utils/tokenPricing.ts";
const max = Number.MAX_VALUE;
const validExtreme = {input_per_million:max,output_per_million:max/2,cache_read_per_million:max,cache_write_per_million:max};
const metrics = {input_tokens:1_000_000,output_tokens:2_000_000,cache_read_tokens:250_000,cache_write_tokens:500_000};
const expected = {input:max,output:max,cacheRead:max/4,cacheWrite:max/2};
test("finite price cost must not overflow the intermediate per-million product", () => {
  assert.deepEqual(costsForMetrics(metrics,validExtreme),expected);
  const row={model_hash:"fictional",metrics};
  const global={input_per_million:1,output_per_million:1,cache_read_per_million:1,cache_write_per_million:1};
  const overrides=[{model_hash:"fictional",...validExtreme}];
  assert.deepEqual(costsForUsage(row,global,overrides),expected);
  assert.deepEqual(aggregateUsageCosts([row],global,overrides),expected);
});
test("ordinary ordering, genuine overflow, zero and subnormal amounts remain unchanged",()=>{
  assert.deepEqual(costsForMetrics({input_tokens:1_000_000,output_tokens:0,cache_read_tokens:1_000_000,cache_write_tokens:2_000_000},
    {input_per_million:5,output_per_million:max,cache_read_per_million:Number.MIN_VALUE,cache_write_per_million:6.25}),
    {input:5,output:0,cacheRead:Number.MIN_VALUE,cacheWrite:12.5});
  assert.equal(costsForMetrics({input_tokens:2_000_000,output_tokens:0,cache_read_tokens:0,cache_write_tokens:0},
    {input_per_million:max,output_per_million:0,cache_read_per_million:0,cache_write_per_million:0}).input,Infinity);
});
