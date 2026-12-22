import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("an older global refresh preserves confirmed ports while still publishing model updates", async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { location: new URL("http://127.0.0.1/") };
  let server;
  let releaseModels;
  let pendingRefresh;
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
    const before = { proxy_port: 51100, service_port: 51101 };
    const draft = { proxy_port: 51102, service_port: 51103 };
    const confirmed = { proxy_port: 51112, service_port: 51113 };
    const model = { model_hash: "new-fixture-model" };
    const catalog = {
      channels: [{ id: "fixture-channel", name: "Fixture", model_hashes: [model.model_hash] }],
      selection: { mode: "channel", channel_id: "fixture-channel" },
    };
    const writes = [];
    Object.assign(api, {
      models: async () => [],
      channels: async () => ({ channels: [], selection: { mode: "all" } }),
      aliases: async () => [],
      aliasMetrics: async () => [],
      aliasSettings: async () => null,
      calls: async () => [],
      overview: async () => initial.overview,
      observability: async () => ({ detailed: false }),
      ports: async () => before,
      tokenPricing: async () => ({ global: initial.pricing, models: [] }),
      cursorHarness: async () => null,
      pluginRuntime: async () => ({ state: "ready" }),
      plugins: async () => [],
      setPorts: async value => {
        writes.push(value);
        return confirmed;
      },
    });
    await appStore.refresh();

    const pauseModels = () => {
      api.models = () => new Promise(resolve => {
        releaseModels = () => resolve([model]);
      });
    };
    let readOldPorts = false;
    api.ports = async () => {
      readOldPorts = true;
      return before;
    };
    api.channels = async () => catalog;
    pauseModels();
    pendingRefresh = appStore.refresh();
    assert.equal(readOldPorts, true);
    assert.equal(await appStore.updatePorts(draft), true);
    assert.deepEqual(writes, [draft]);
    assert.deepEqual(appStore.getSnapshot().ports, confirmed);

    releaseModels();
    await pendingRefresh;
    const settled = appStore.getSnapshot();
    assert.deepEqual(settled.models, [model]);
    assert.deepEqual(settled.modelChannels, catalog);
    assert.equal(settled.busy, false);
    assert.deepEqual(settled.ports, confirmed, "the earlier GET must not roll back the ports confirmed by the PUT");

    // A new refresh can still publish a different authoritative value.
    const later = { proxy_port: 51120, service_port: 51121 };
    api.models = async () => [model];
    api.ports = async () => later;
    await appStore.refresh();
    assert.deepEqual(appStore.getSnapshot().ports, later);

    // A failed write must not invalidate a valid refresh of the ports.
    const afterFailure = { proxy_port: 51130, service_port: 51131 };
    api.ports = async () => afterFailure;
    api.setPorts = async () => { throw new Error("Fixture write failed"); };
    pauseModels();
    pendingRefresh = appStore.refresh();
    assert.equal(await appStore.updatePorts(draft), false);
    releaseModels();
    await pendingRefresh;
    assert.deepEqual(appStore.getSnapshot().ports, afterFailure);
  } finally {
    releaseModels?.();
    await pendingRefresh;
    globalThis.window = originalWindow;
    await server?.close();
  }
});
