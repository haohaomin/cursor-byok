import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

let server;
let api;
let appStore;
let initial;
let originalApi;
const originalWindow = globalThis.window;
const ready = { state: "ready" };

before(async () => {
  globalThis.window = { location: new URL("http://127.0.0.1/") };
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  ({ api } = await server.ssrLoadModule("/src/shared/api.ts"));
  ({ appStore } = await server.ssrLoadModule("/src/shared/store/appStore.ts"));
  originalApi = { ...api };
  initial = appStore.getSnapshot();
});

after(async () => {
  if (originalApi) Object.assign(api, originalApi);
  globalThis.window = originalWindow;
  await server?.close();
});

beforeEach(async () => {
  Object.assign(api, {
    models: async () => [],
    calls: async () => [],
    overview: async () => initial.overview,
    observability: async () => ({ detailed: false }),
    ports: async () => initial.ports,
    pricingSettings: async () => initial.pricing,
    modelPricingSettings: async () => [],
    cursorHarness: async () => null,
    pluginRuntime: async () => ready,
    plugins: async () => snapshot("initial"),
    resetPlugins: async () => ({ state: "uninitialized" }),
    removePluginConfiguration: async () => {},
  });
  await appStore.refresh();
});

function snapshot(name) {
  return [{ id: "fixture.plugin", name, resources: [], providers: [] }];
}

function deferSnapshots() {
  const requests = [];
  api.plugins = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
  return requests;
}

async function waitForRequest(requests, count) {
  for (let i = 0; i < 20 && requests.length < count; i++) await Promise.resolve();
  assert.equal(requests.length, count);
}

test("an older plugin snapshot cannot replace a newer one", async () => {
  const requests = deferSnapshots();
  const older = appStore.refreshPlugins();
  const newer = appStore.refreshPlugins();
  requests[1].resolve(snapshot("newer"));
  await newer;
  requests[0].resolve(snapshot("older"));
  await older;
  assert.equal(appStore.getSnapshot().plugins[0].name, "newer");
});

test("an older failed snapshot cannot replace the result of a newer refresh", async () => {
  const requests = deferSnapshots();
  const older = appStore.refreshPlugins();
  const newer = appStore.refreshPlugins();
  requests[1].resolve(snapshot("newer"));
  await newer;
  requests[0].reject(new Error("stale failure"));
  await older;
  assert.equal(appStore.getSnapshot().error, null);
});

test("a global refresh cannot replace a later plugin refresh", async () => {
  const requests = deferSnapshots();
  const older = appStore.refresh();
  const newer = appStore.refreshPlugins();
  requests[1].resolve(snapshot("newer"));
  await newer;
  requests[0].resolve(snapshot("older"));
  await older;
  assert.equal(appStore.getSnapshot().plugins[0].name, "newer");
  assert.equal(appStore.getSnapshot().busy, false);
});

test("a plugin refresh cannot replace a later global refresh", async () => {
  const requests = deferSnapshots();
  const older = appStore.refreshPlugins();
  const newer = appStore.refresh();
  requests[1].resolve(snapshot("newer"));
  await newer;
  requests[0].resolve(snapshot("older"));
  await older;
  assert.equal(appStore.getSnapshot().plugins[0].name, "newer");
});

test("a global refresh discards its obsolete plugin error but keeps unrelated failures", async () => {
  const requests = deferSnapshots();
  const older = appStore.refresh();
  const newer = appStore.refreshPlugins();
  requests[1].resolve(snapshot("newer"));
  await newer;
  requests[0].reject(new Error("old plugin error"));
  await older;
  assert.equal(appStore.getSnapshot().error, null);
  assert.equal(appStore.getSnapshot().plugins[0].name, "newer");

  api.models = async () => { throw new Error("model list failed"); };
  const unrelated = appStore.refresh();
  requests[2].resolve(snapshot("current"));
  await unrelated;
  assert.equal(appStore.getSnapshot().error, "model list failed");
});

test("a plugin snapshot resolved early in a slow global refresh is still checked at publication", async () => {
  let finishModels;
  api.models = () => new Promise((resolve) => { finishModels = resolve; });
  const requests = deferSnapshots();
  const older = appStore.refresh();
  requests[0].resolve(snapshot("older"));
  await Promise.resolve();
  const newer = appStore.refreshPlugins();
  requests[1].resolve(snapshot("newer"));
  await newer;
  finishModels([]);
  await older;
  assert.equal(appStore.getSnapshot().plugins[0].name, "newer");
});

test("runtime readiness uses the same snapshot ordering", async () => {
  await appStore.resetPlugins();
  const requests = deferSnapshots();
  const older = appStore.refreshPluginRuntime();
  await waitForRequest(requests, 1);
  const newer = appStore.refreshPlugins();
  requests[1].resolve(snapshot("newer"));
  await newer;
  requests[0].resolve(snapshot("older"));
  await older;
  assert.equal(appStore.getSnapshot().plugins[0].name, "newer");
});

test("configuration removal uses the same snapshot ordering", async () => {
  const requests = deferSnapshots();
  const older = appStore.removePluginConfiguration("fixture.plugin");
  await waitForRequest(requests, 1);
  const newer = appStore.refreshPlugins();
  requests[1].resolve(snapshot("newer"));
  await newer;
  requests[0].resolve(snapshot("older"));
  await older;
  assert.equal(appStore.getSnapshot().plugins[0].name, "newer");
});

test("reset invalidates old snapshots and their errors, then permits new reads", async () => {
  const requests = deferSnapshots();
  const older = appStore.refreshPlugins();
  const oldFailure = appStore.refreshPlugins();
  await appStore.resetPlugins();
  requests[0].resolve(snapshot("removed"));
  requests[1].reject(new Error("before reset"));
  await Promise.all([older, oldFailure]);
  assert.deepEqual(appStore.getSnapshot().plugins, []);
  assert.equal(appStore.getSnapshot().error, null);
  const fresh = appStore.refreshPlugins();
  requests[2].resolve(snapshot("fresh"));
  await fresh;
  assert.equal(appStore.getSnapshot().plugins[0].name, "fresh");
});
