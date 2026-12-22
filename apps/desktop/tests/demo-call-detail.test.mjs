import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const originalWindow = globalThis.window;
let server;
before(async () => {
  globalThis.window = { location: new URL("https://demo.example/"), fetch: () => {
    throw new Error("A demo call must not contact a provider");
  } };
  server = await createServer({
    configFile: false, root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: "custom",
  });
  (await server.ssrLoadModule("/src/demo/api.ts")).installDemoApi();
});
after(async () => { globalThis.window = originalWindow; await server?.close(); });

const get = path => window.fetch("/__byok-api__/api/llm-calls" + path);
test("a stale or mistyped demo detail ID never resolves to another call", async () => {
  const result = await get("/missing-demo-call");
  assert.equal(result.status, 404);
  const response = await result.json();
  assert.equal(typeof response.message, "string");
  assert.equal(response.call, undefined);
  assert.equal(response.request, undefined);
});
test("every call offered in the demo resolves to its own detail", async () => {
  const calls = await (await get("")).json();
  assert.ok(calls.length > 1);
  for (const item of calls) {
    const result = await get("/" + encodeURIComponent(item.call_id));
    assert.equal(result.status, 200);
    const detail = await result.json();
    assert.equal(detail.call.call_id, item.call_id);
    assert.equal(detail.call.model_id, item.model_id);
    assert.equal(detail.call.status, item.status);
  }
});
