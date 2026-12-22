import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("demo alias timing uses the same partial, validated snapshot contract", async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { location: new URL("http://127.0.0.1/") };
  let server;
  try {
    server = await createServer({
      root: fileURLToPath(new URL("../", import.meta.url)),
      configFile: false,
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: "custom",
    });
    const { aliasResponse } = await server.ssrLoadModule("/src/demo/aliases.ts");
    const call = (method, body) => aliasResponse("/aliases/settings", method, body);
    const initial = await call("GET").json();
    const patched = call("PATCH", { rate_limit_seconds: 77, authorization_seconds: 900 });
    assert.equal(patched.status, 200);
    const updated = await patched.json();
    assert.deepEqual(updated, { ...initial, rate_limit_seconds: 77, authorization_seconds: 900 });
    assert.deepEqual(await call("PATCH", {}).json(), updated, "empty patch reads the current values");
    for (const invalid of [{ rate_limit_seconds: null }, { authorization_seconds: 599 }, { first_token_timeout_seconds: 1.5 },
      { unknown_seconds: 30 }, { connect_timeout_seconds: 86_401, transient_seconds: 81 }, null, []]) {
      const rejected = call("PATCH", invalid);
      assert.equal(rejected.status, 400);
      assert.equal((await rejected.json()).code, "invalid_argument");
      assert.deepEqual(await call("GET").json(), updated, "rejected input cannot partially write a valid field");
    }
    const legacy = { ...initial, connect_timeout_seconds: 30 };
    assert.deepEqual(await call("PUT", legacy).json(), legacy);
    assert.deepEqual(await call("GET").json(), legacy);
  } finally {
    globalThis.window = originalWindow;
    await server?.close();
  }
});
