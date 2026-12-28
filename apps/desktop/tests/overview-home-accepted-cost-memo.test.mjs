import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { aggregateUsageCosts, costsForMetrics } from "../src/shared/utils/tokenPricing.ts";

// Count the actual product costs performed by the actual HomePage derive
// block, not machine timing. A persistent dependency-slot harness models
// the React useMemo contract for repeated warm renders of one owner.
const home = readFileSync(new URL("../src/features/home/HomePage.tsx", import.meta.url), "utf8");
const A = "  const metrics = ", B = "\n  const openCustom = ";
for (const anchor of [A,B]) assert.equal(home.split(anchor).length, 2, "exact actual Home metrics anchors");
assert.ok(home.indexOf(A) < home.indexOf(B));
const block = home.slice(home.indexOf(A), home.indexOf(B));
assert.ok(block.includes("aggregateUsageCosts(") && block.includes("costsForMetrics("));
const plain = value => JSON.parse(JSON.stringify(value));
const prices = n => ({input_per_million:n,output_per_million:2*n,cache_read_per_million:3*n,cache_write_per_million:4*n});
const hash = i => i.toString(16).padStart(16,"0");
const rowMetrics = factor => ({
  llm_calls:1000*factor,successful_calls:1000*factor,failed_calls:0,
  input_tokens:1_000_000*factor,output_tokens:500_000*factor,
  cache_read_tokens:250_000*factor,cache_write_tokens:125_000*factor,
  prompt_tokens:1_375_000*factor,token_usage:1_875_000*factor,
});
const accepted = (factor=1, n=128) => {
  const rows = Array.from({length:n},(_,i)=>({model_hash:hash(i+1),metrics:rowMetrics(factor)}));
  const metrics = Object.fromEntries(Object.keys(rowMetrics(factor)).map(k=>[k,rows.reduce((sum,r)=>sum+r.metrics[k],0)]));
  return {metrics,model_usage:rows};
};
const expectedMetrics = (factor, modelPrice, globalPrice, n=128, overrides=64) => {
  const whole = rowMetrics(factor*n);
  const sum = factor * (overrides*modelPrice + (n-overrides)*globalPrice);
  return {
    llmCalls:whole.llm_calls, successfulCalls:whole.successful_calls, failedCalls:whole.failed_calls,
    tokenUsage:whole.token_usage, promptTokens:whole.prompt_tokens,
    cacheReadTokens:whole.cache_read_tokens, cacheWriteTokens:whole.cache_write_tokens,
    costs:{input:sum,output:sum,cacheRead:sum*0.75,cacheWrite:sum*0.5},
  };
};
function owner() {
  const trace = {aggregate:0,fallback:0,overrideKeys:0};
  let index=0;
  const slots=[];
  const useMemo = (fn,deps) => {
    const i=index++, previous=slots[i];
    if(previous&&previous.deps.length===deps.length&&deps.every((x,k)=>Object.is(x,previous.deps[k]))) return previous.value;
    const value=fn();slots[i]={deps:[...deps],value};return value;
  };
  const renderActual = vm.runInNewContext(`(filteredOverview,pricing,modelPricing)=>{
    const modelUsage = filteredOverview?.model_usage ?? [];
    ${block}
    return metrics;
  }`, {
    useMemo,
    aggregateUsageCosts:(...args)=>{trace.aggregate++;return aggregateUsageCosts(...args)},
    costsForMetrics:(...args)=>{trace.fallback++;return costsForMetrics(...args)},
  });
  const overrides=n=>Array.from({length:64},(_,i)=>({
    get model_hash(){trace.overrideKeys++;return hash(i+1)},
    ...prices(n),
  }));
  const render=(overview,global,modelPrices)=>{index=0;return renderActual(overview,global,modelPrices)};
  return {trace,overrides,render};
}

test("unrelated warm Home draft rerenders reuse the same accepted cost aggregation", () => {
  const o=owner(), snapshot=accepted(), global=prices(4), overrides=o.overrides(8);
  const results=Array.from({length:21},()=>o.render(snapshot,global,overrides));
  // All 1+20 executions already performed before asserting the work budget.
  assert.ok(results.every(value=>JSON.stringify(value)===JSON.stringify(expectedMetrics(1,8,4))));
  assert.equal(o.trace.aggregate,1,`actual aggregate calls across stable accepted refs: ${o.trace.aggregate}; override reads: ${o.trace.overrideKeys}`);
  assert.equal(o.trace.overrideKeys,64);
  assert.equal(o.trace.fallback,0);
  assert.ok(results.every(value=>value===results[0]),"same derived metrics reference while accepted inputs are identical");
});

test("accepted overview, global price, and model-price identity each recompute exact costs", () => {
  const o=owner(), snapshot=accepted(), snapshot2=accepted(2), global=prices(4), global2=prices(8),
    overrides=o.overrides(8), overrides2=o.overrides(12);
  const r1=o.render(snapshot,global,overrides);
  const r2=o.render(snapshot2,global,overrides);
  const r3=o.render(snapshot2,global2,overrides);
  const r4=o.render(snapshot2,global2,overrides2);
  assert.deepEqual([r1,r2,r3,r4].map(plain),[
    expectedMetrics(1,8,4), expectedMetrics(2,8,4), expectedMetrics(2,8,8), expectedMetrics(2,12,8),
  ]);
  assert.notStrictEqual(r1,r2);assert.notStrictEqual(r2,r3);assert.notStrictEqual(r3,r4);
  assert.deepEqual(o.trace,{aggregate:4,fallback:0,overrideKeys:256});
});

test("missing and genuinely empty accepted overview preserve the global fallback contract", () => {
  const o=owner(), global=prices(4), overrides=o.overrides(8), empty=accepted(1,0);
  assert.equal(o.render(null,global,overrides),null);
  const r1=o.render(empty,global,overrides);
  const r2=o.render(empty,prices(8),overrides);
  assert.deepEqual(plain(r1),expectedMetrics(1,0,0,0,0));
  assert.deepEqual(plain(r2),expectedMetrics(1,0,0,0,0));
  assert.equal(o.trace.aggregate,0);
  assert.equal(o.trace.fallback,2);
  assert.equal(o.trace.overrideKeys,0);
});

// Preserve the previous defensive projection contract for incomplete runtime
// payloads. These are compatibility controls, not valid new backend DTO cases.
for (const omitted of ["missing", "null"]) {
  test("accepted metrics with " + omitted + " model_usage retain global cost fallback", () => {
    const o=owner(), global=prices(4), overrides=o.overrides(8);
    const overview={metrics:rowMetrics(1)};
    if(omitted==="null") overview.model_usage=null;
    const result=o.render(overview,global,overrides);
    assert.deepEqual(plain(result),expectedMetrics(1,0,4,1,0));
    assert.deepEqual(o.trace,{aggregate:0,fallback:1,overrideKeys:0});
  });
}
