import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

let server;
let api;
let appStore;
let initial;
const originalWindow = globalThis.window;

before(async () => {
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
  initial = appStore.getSnapshot();
});

after(async () => {
  globalThis.window = originalWindow;
  await server?.close();
});

beforeEach(async () => {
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
    tokenPricing: async () => ({ global: initial.pricing, models: [] }),
    cursorHarness: async () => null,
    pluginRuntime: async () => ({ state: "ready" }),
    plugins: async () => [],
  });
  await appStore.refresh();
});

function deferCalls() {
  const requests = [];
  api.calls = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
  return requests;
}

const callIds = () => appStore.getSnapshot().calls.map(call => call.call_id);

for (const [olderRefresh, newerRefresh] of [
  ["refreshCalls", "refreshCalls"],
  ["refresh", "refreshCalls"],
  ["refreshCalls", "refresh"],
]) {
  test(`older ${olderRefresh} cannot overwrite calls from newer ${newerRefresh}`, async () => {
    const requests = deferCalls();
    const older = appStore[olderRefresh]();
    const newer = appStore[newerRefresh]();
    assert.equal(requests.length, 2);
    requests[1].resolve([{ call_id: "newer" }]);
    await newer;
    assert.deepEqual(callIds(), ["newer"]);
    requests[0].resolve([]);
    await older;
    assert.deepEqual(callIds(), ["newer"]);
    assert.equal(appStore.getSnapshot().busy, false);
  });
}

test("a successful poll can publish while a later poll is pending", async () => {
  const requests = deferCalls();
  const first = appStore.refreshCalls();
  const second = appStore.refreshCalls();
  requests[0].resolve([{ call_id: "first" }]);
  await first;
  assert.deepEqual(callIds(), ["first"]);
  requests[1].resolve([{ call_id: "second" }]);
  await second;
  assert.deepEqual(callIds(), ["second"]);
});

test("a late failure from an older global call request cannot replace the current state", async () => {
  const requests = deferCalls();
  const older = appStore.refresh();
  const newer = appStore.refreshCalls();
  requests[1].resolve([{ call_id: "newer" }]);
  await newer;
  requests[0].reject(new Error("stale call list error"));
  await older;
  assert.deepEqual(callIds(), ["newer"]);
  assert.equal(appStore.getSnapshot().error, null);
  assert.equal(appStore.getSnapshot().busy, false);
});

test("confirmed clear discards old rows and protects against reads already in flight", async () => {
  api.calls = async () => [{ call_id: "deleted" }];
  await appStore.refreshCalls();
  const requests = deferCalls();
  const oldSuccess = appStore.refreshCalls();
  const oldFailure = appStore.refreshCalls();
  appStore.discardClearedCalls();
  assert.equal(requests.length, 2);
  assert.equal(appStore.getSnapshot().callsRead, "ready");
  assert.deepEqual(callIds(), []);
  requests[0].resolve([{ call_id: "deleted" }]);
  requests[1].reject(new Error("retired failure"));
  await Promise.all([oldSuccess, oldFailure]);
  assert.equal(appStore.getSnapshot().callsRead, "ready");
  assert.deepEqual(callIds(), []);
  assert.equal(appStore.getSnapshot().error, null);
  const next = appStore.refreshCalls();
  requests[2].resolve([{ call_id: "new" }]);
  await next;
  assert.deepEqual(callIds(), ["new"]);
});

test("a current call list failure is reported without dropping models from a global refresh", async () => {
  api.models = async () => [{ model_hash: "new-model" }];
  api.calls = async () => { throw new Error("call list unavailable"); };
  await appStore.refresh();
  assert.deepEqual(appStore.getSnapshot().models.map(model => model.model_hash), ["new-model"]);
  assert.equal(appStore.getSnapshot().error, "call list unavailable");
  assert.equal(appStore.getSnapshot().busy, false);
});


test("cold, empty, unavailable, and recovered call reads remain distinct", async () => {
  assert.equal(initial.callsRead, "pending");
  assert.equal(appStore.getSnapshot().callsRead, "ready");
  api.calls = async () => { throw new Error("Unavailable"); };
  await appStore.refreshCalls();
  assert.deepEqual(callIds(), []);
  assert.equal(appStore.getSnapshot().callsRead, "unavailable");
  api.calls = async () => [{ call_id: "last-confirmed" }];
  await appStore.refreshCalls();
  assert.equal(appStore.getSnapshot().callsRead, "ready");
  api.calls = async () => { throw new Error("Unavailable again"); };
  await appStore.refreshCalls();
  assert.deepEqual(callIds(), ["last-confirmed"]);
  assert.equal(appStore.getSnapshot().callsRead, "unavailable");
  api.calls = async () => [];
  await appStore.refreshCalls();
  assert.deepEqual(callIds(), []);
  assert.equal(appStore.getSnapshot().callsRead, "ready");
});

test("newer failure cannot be hidden by a late older success", async () => {
  const requests = deferCalls();
  const older = appStore.refreshCalls();
  const newer = appStore.refreshCalls();
  requests[1].reject(new Error("Unavailable"));
  await newer;
  requests[0].resolve([{ call_id: "old" }]);
  await older;
  assert.deepEqual(callIds(), []);
  assert.equal(appStore.getSnapshot().callsRead, "unavailable");
});

test("a failure can settle while a newer request remains pending", async () => {
  const requests = deferCalls();
  const first = appStore.refreshCalls();
  const second = appStore.refreshCalls();
  requests[0].reject(new Error("First failed"));
  await first;
  assert.equal(appStore.getSnapshot().callsRead, "unavailable");
  requests[1].resolve([{ call_id: "recovered" }]);
  await second;
  assert.deepEqual(callIds(), ["recovered"]);
  assert.equal(appStore.getSnapshot().callsRead, "ready");
});
