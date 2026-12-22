import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

async function demo(t) {
  const originalWindow = globalThis.window;
  const server = await createServer({
    configFile: false, root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: "custom",
  });
  t.after(async () => { globalThis.window = originalWindow; await server.close(); });
  globalThis.window = { location: new URL("https://demo.example/"), fetch: () => {
    throw new Error("Demo statistics must not make a network request");
  } };
  (await server.ssrLoadModule("/src/demo/api.ts")).installDemoApi();
  return (path, init) => window.fetch("/__byok-api__/api" + path, init);
}

const storagePath = "/settings/storage/statistics";
const detailPath = "/llm-calls/mock-call-002";
const filter = new URLSearchParams({
  start_ms: String(Date.UTC(2026, 7, 27, 4)),
  end_ms: String(Date.UTC(2026, 7, 27, 8)),
  model_hashes: '["mock-gpt"]',
});
async function json(request) {
  const response = await request;
  assert.equal(response.status, 200);
  return response.json();
}

function clear(fetch, scope) {
  return json(fetch(storagePath, { method: "DELETE", body: JSON.stringify({ scope }) }));
}

test("demo details cleanup removes payloads without changing historical summaries", async (t) => {
  const fetch = await demo(t);
  const calls = await json(fetch("/llm-calls"));
  const counts = await json(fetch(storagePath));
  const before = await json(fetch(detailPath));
  const overview = await json(fetch("/overview?" + filter));
  assert.ok(counts.call_count > 0 && before.request && before.response_chunks.length > 0);

  assert.deepEqual(await clear(fetch, "details"), counts);
  const detail = await json(fetch(detailPath));
  assert.deepEqual(detail.call, before.call);
  assert.equal(detail.request, null);
  assert.deepEqual(detail.response_chunks, []);
  assert.equal(detail.cursor_trace, null);
  assert.deepEqual(await json(fetch("/llm-calls")), calls);
  assert.deepEqual(await json(fetch("/overview?" + filter)), overview);
});

test("demo full cleanup empties statistics everywhere and later detail cleanup cannot restore them", async (t) => {
  const fetch = await demo(t);
  const before = await Promise.all(["/overview", "/overview?" + filter].map(path => json(fetch(path))));
  for (const state of before) assert.ok(state.metrics.llm_calls > 0 && state.metrics.token_usage > 0);

  assert.deepEqual(await clear(fetch, "all"), { call_count: 0, trace_count: 0 });
  assert.deepEqual(await clear(fetch, "details"), { call_count: 0, trace_count: 0 });
  assert.deepEqual(await json(fetch(storagePath)), { call_count: 0, trace_count: 0 });
  assert.equal((await json(fetch("/llm-calls"))).length, 0);
  const missing = await fetch(detailPath);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).call, undefined);
  const after = await Promise.all(["/overview", "/overview?" + filter].map(path => json(fetch(path))));
  for (let i = 0; i < before.length; i++) {
    assert.ok(Object.values(after[i].metrics).every(total => total === 0));
    assert.deepEqual(after[i].model_usage, []);
    assert.equal(after[i].token_usage_granularity, before[i].token_usage_granularity);
    assert.deepEqual(after[i].token_usage_series, before[i].token_usage_series.map(({ bucket_start_ms }) => ({
      bucket_start_ms, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0,
    })));
  }
});
