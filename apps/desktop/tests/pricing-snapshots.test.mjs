import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("a slow global refresh cannot replace either part of the confirmed pricing snapshot", async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { location: new URL("http://127.0.0.1/") };
  let server;
  let unsubscribe;
  let releaseOldRefresh;
  let oldRefresh;
  try {
    server = await createServer({
      configFile: false,
      root: fileURLToPath(new URL("../", import.meta.url)),
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: "custom",
    });
    const { api } = await server.ssrLoadModule("/src/shared/api.ts");
    const { appStore } = await server.ssrLoadModule("/src/shared/store/appStore.ts");
    const initial = appStore.getSnapshot();
    const before = { global: initial.pricing, models: [{ model_hash: "m", ...initial.pricing, output_per_million: 8 }] };
    Object.assign(api, {
      models: async () => [],
      channels: async () => ({ channels: [], selection: { mode: "all" } }),
      aliases: async () => [],
      aliasMetrics: async () => [],
      aliasSettings: async () => null,
      calls: async () => [],
      overview: async () => initial.overview,
      observability: async () => ({ detailed: false }),
      ports: async () => initial.ports,
      tokenPricing: async () => before,
      cursorHarness: async () => null,
      pluginRuntime: async () => ({ state: "ready" }),
      plugins: async () => [],
    });
    await appStore.refresh();

    // The server may normalize what was sent; only publish what it confirmed.
    const draft = { global: { ...before.global, input_per_million: 8 }, models: [{ ...before.models[0], model_hash: " m ", output_per_million: 13 }] };
    const confirmed = { ...draft, models: [{ ...draft.models[0], model_hash: "m" }] };
    const requests = [];
    api.models = async () => [{ model_hash: "fresh-unrelated-model" }];
    api.tokenPricing = () => new Promise(resolve => { releaseOldRefresh = () => resolve(before); });
    api.setTokenPricing = async (settings) => { requests.push(settings); return confirmed; };

    const observations = [];
    const current = () => {
      const { pricing, modelPricing } = appStore.getSnapshot();
      return { global: pricing, models: modelPricing };
    };
    unsubscribe = appStore.subscribe(() => observations.push(current()));
    assert.deepEqual(current(), before);
    oldRefresh = appStore.refresh();
    assert.equal(await appStore.updateTokenPricing(draft), true);
    assert.deepEqual(requests, [draft]);
    assert.deepEqual(current(), confirmed);
    releaseOldRefresh();
    await oldRefresh;
    assert.deepEqual(current(), confirmed);
    assert.equal(appStore.getSnapshot().models[0].model_hash, "fresh-unrelated-model");
    assert.equal(appStore.getSnapshot().busy, false);
    for (const observed of observations) {
      const expected = observed.global.input_per_million === before.global.input_per_million ? before : confirmed;
      assert.deepEqual(observed, expected, "subscribers must never observe a mixed pricing snapshot");
    }
  } finally {
    unsubscribe?.();
    releaseOldRefresh?.();
    await oldRefresh;
    globalThis.window = originalWindow;
    await server?.close();
  }
});
