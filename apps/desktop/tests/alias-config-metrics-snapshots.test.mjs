import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const browserWindow = globalThis.window;
let server;
let api;
let appStore;

const alias = (display_name) => ({ id: "fixture-alias", display_name, targets: [] });
const settings = { first_token_timeout_seconds: 10 };
const metrics = (succeeded) => [{ alias_id: "fixture-alias", calls: succeeded, attempts: succeeded, switches: 0, succeeded, running: 0, failed: 0 }];

function pendingReads(key) {
  const reads = [];
  api[key] = () => new Promise((resolve, reject) => reads.push({ resolve, reject }));
  return reads;
}

const tick = () => new Promise(resolve => setImmediate(resolve));

beforeEach(async () => {
  globalThis.window = { location: new URL("http://127.0.0.1/") };
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: "custom",
  });
  ({ api } = await server.ssrLoadModule("/src/shared/api.ts"));
  ({ appStore } = await server.ssrLoadModule("/src/shared/store/appStore.ts"));
  const initial = appStore.getSnapshot();
  Object.assign(api, {
    models: async () => [],
    channels: async () => ({ channels: [], selection: { mode: "all" } }),
    aliases: async () => [alias("Ready group")],
    aliasSettings: async () => settings,
    aliasMetrics: async () => [],
    calls: async () => [],
    overview: async () => initial.overview,
    observability: async () => ({ detailed: false }),
    ports: async () => initial.ports,
    tokenPricing: async () => ({ global: initial.pricing, models: [] }),
    cursorHarness: async () => null,
    pluginRuntime: async () => ({ state: "ready" }),
    plugins: async () => [],
  });
});

afterEach(async () => {
  globalThis.window = browserWindow;
  await server?.close();
});

test("optional pending or failed statistics cannot hide a successful configuration read", async () => {
  const reads = pendingReads("aliasMetrics");
  await appStore.refreshAliases();
  const ready = appStore.getSnapshot();
  assert.equal(ready.aliasConfigStatus, "ready");
  assert.deepEqual(ready.aliases, [alias("Ready group")]);
  assert.deepEqual(ready.aliasSettings, settings);
  assert.equal(ready.aliasMetricsStatus, "unknown");

  reads[0].reject(new Error("statistics unavailable"));
  await tick();
  assert.equal(appStore.getSnapshot().aliasMetricsStatus, "unavailable");
  assert.equal(appStore.getSnapshot().aliasMetricsError, "statistics unavailable");
  assert.deepEqual(appStore.getSnapshot().aliases, ready.aliases);
  assert.deepEqual(appStore.getSnapshot().aliasSettings, settings);
  assert.equal(appStore.getSnapshot().error, null);
});

test("new statistics success is not masked by a late old statistics error", async () => {
  const reads = pendingReads("aliasMetrics");
  await appStore.refreshAliases();
  await appStore.refresh();
  assert.equal(appStore.getSnapshot().busy, false);
  reads[1].resolve(metrics(2));
  await tick();
  reads[0].reject(new Error("old failure"));
  await tick();
  assert.deepEqual(appStore.getSnapshot().aliasMetrics, metrics(2));
  assert.equal(appStore.getSnapshot().aliasMetricsStatus, "ready");
  assert.equal(appStore.getSnapshot().aliasMetricsError, null);
});

test("a late old statistics success cannot clear a newer explicit unavailable status", async () => {
  const reads = pendingReads("aliasMetrics");
  await appStore.refresh();
  await appStore.refreshAliases();
  reads[1].reject(new Error("new failure"));
  await tick();
  reads[0].resolve(metrics(1));
  await tick();
  assert.equal(appStore.getSnapshot().aliasMetricsStatus, "unavailable");
  assert.equal(appStore.getSnapshot().aliasMetricsError, "new failure");
  assert.deepEqual(appStore.getSnapshot().aliasMetrics, []);
  assert.equal(appStore.getSnapshot().aliasConfigStatus, "ready");
});

test("configuration shares a read order across global and model-group refreshes", async () => {
  const reads = pendingReads("aliases");
  const earlier = appStore.refreshAliases();
  const later = appStore.refresh();
  reads[1].resolve([alias("New configuration")]);
  await later;
  reads[0].resolve([alias("Old configuration")]);
  await earlier;
  assert.deepEqual(appStore.getSnapshot().aliases, [alias("New configuration")]);
  assert.equal(appStore.getSnapshot().aliasConfigStatus, "ready");
});

test("a saved model-group does not get overwritten by an in-flight configuration read", async () => {
  const reads = pendingReads("aliases");
  const refresh = appStore.refresh();
  appStore.updateAliases(() => [alias("Saved by user")]);
  reads[0].resolve([alias("Old configuration")]);
  await refresh;
  assert.deepEqual(appStore.getSnapshot().aliases, [alias("Saved by user")]);
});

test("a genuine configuration failure is not a confirmed empty result and retains known groups", async () => {
  api.aliases = async () => { throw new Error("configuration unavailable"); };
  await assert.rejects(appStore.refreshAliases(), /configuration unavailable/);
  assert.equal(appStore.getSnapshot().aliasConfigStatus, "unavailable");
  api.aliases = async () => [alias("Known group")];
  await appStore.refreshAliases();
  assert.equal(appStore.getSnapshot().aliasConfigStatus, "ready");
  api.aliases = async () => { throw new Error("later failure"); };
  await assert.rejects(appStore.refreshAliases(), /later failure/);
  assert.deepEqual(appStore.getSnapshot().aliases, [alias("Known group")]);
  assert.equal(appStore.getSnapshot().aliasConfigStatus, "unavailable");
});
