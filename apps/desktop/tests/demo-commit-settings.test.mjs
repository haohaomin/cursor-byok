import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("the product demo returns the last saved commit settings on subsequent reads", async () => {
  const previous = globalThis.window;
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: "custom",
  });
  try {
    globalThis.window = {
      location: new URL("http://demo.invalid/"),
      fetch: () => assert.fail("demo settings must not fall through to the network"),
    };
    const { installDemoApi } = await server.ssrLoadModule("/src/demo/api.ts");
    installDemoApi();
    const endpoint = "/__byok-api__/api/settings/commit";
    const get = async () => (await window.fetch(endpoint)).json();
    const initial = await get();
    assert.equal(initial.prompt, "");
    assert.ok(initial.default_prompt);
    for (const settings of [
      { model_id: "mock-gpt", prompt: "A demo prompt", prompt_locale: "zh-CN" },
      { model_id: "", prompt: "", prompt_locale: "en-US" },
    ]) {
      const saved = await window.fetch(endpoint, { method: "PATCH", body: JSON.stringify(settings) });
      assert.equal(saved.status, 200);
      const expected = { ...settings, default_prompt: initial.default_prompt };
      assert.deepEqual(await saved.json(), expected);
      assert.deepEqual(await get(), expected);
    }
  } finally {
    globalThis.window = previous;
    await server.close();
  }
});
