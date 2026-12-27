// Proposed standalone unit regression; copy unchanged to apps/desktop/tests/calls-optional-refresh-gate.test.mjs.
// Only mocked in-memory management functions. No real network or user data.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

let server, api, appStore, initial;
const originalWindow = globalThis.window;
const originalFetch = globalThis.fetch;
const originalT = globalThis.t;
const block = async () => { throw Error("Unexpected real fetch in synthetic refresh fixture"); };
const turn = () => new Promise(resolve => setImmediate(resolve));
const defer = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const model = hash => ({ model_hash: hash });
const call = id => ({ call_id: id });
const models = () => appStore.getSnapshot().models.map(row => row.model_hash);
const calls = () => appStore.getSnapshot().calls.map(row => row.call_id);

before(async () => {
  globalThis.fetch = block;
  globalThis.window = { location: new URL("http://127.0.0.1/"), fetch: block };
  globalThis.t = key => key;
  server = await createServer({
    configFile: false, root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: "custom",
  });
  ({ api } = await server.ssrLoadModule("/src/shared/api.ts"));
  ({ appStore } = await server.ssrLoadModule("/src/shared/store/appStore.ts"));
  initial = appStore.getSnapshot();
});

after(async () => {
  try { await server?.close(); }
  finally {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
    globalThis.t = originalT;
  }
});

beforeEach(async () => {
  Object.assign(api, {
    models: async () => [model("fixture-confirmed-model")],
    channels: async () => ({ channels: [], selection: { mode: "all" } }),
    aliases: async () => [],
    aliasMetrics: async () => [],
    aliasSettings: async () => null,
    calls: async () => [call("fixture-confirmed-call")],
    overview: async () => initial.overview,
    observability: async () => ({ detailed: false }),
    ports: async () => ({ service_port: 32100, proxy_port: 32000 }),
    tokenPricing: async () => ({ global: initial.pricing, models: [] }),
    cursorHarness: async () => null,
    pluginRuntime: async () => ({ state: "ready" }),
    plugins: async () => [],
  });
  await appStore.refresh();
  assert.deepEqual(models(), ["fixture-confirmed-model"]);
  assert.deepEqual(calls(), ["fixture-confirmed-call"]);
  assert.equal(appStore.getSnapshot().busy, false);
  assert.equal(appStore.getSnapshot().error, null);
});

for (const lateReceipt of ["success", "failure"]) {
  test("required sibling 503 returns before optional held Calls; late old " + lateReceipt + " cannot replace current state", async () => {
    const held = defer();
    const requiredError = "Fixture independent required configuration GET failed (503)";
    let started = 0;
    api.models = async () => { throw Error(requiredError); };
    api.ports = async () => ({ service_port: 32101, proxy_port: 32000 });
    api.calls = () => {
      started++;
      return started === 1 ? held.promise : Promise.resolve([call("fixture-newer-call")]);
    };
    const pendingGlobal = appStore.refresh();
    let returned = false;
    void pendingGlobal.then(() => { returned = true; });
    try {
      // All ordinary mocks settle by the next event-loop turn; Calls has no
      // scheduled settlement and remains held until our finally below.
      await turn();
      assert.equal(started, 1, "Must actually have one global Calls GET in flight");
      assert.equal(appStore.getSnapshot().busy, false, "A failed required read must release the current toolbar");
      assert.equal(returned, true, "A required failure must return even while optional Calls remains held");
      assert.equal(appStore.getSnapshot().error, requiredError);
      assert.deepEqual(models(), ["fixture-confirmed-model"]);
      assert.equal(appStore.getSnapshot().ports.service_port, 32100,
        "Do not publish a partial required configuration after its sibling failed");
      assert.deepEqual(calls(), ["fixture-confirmed-call"]);
      // Confirm a newer independent poll, then let the retired old read finish.
      await appStore.refreshCalls();
      assert.equal(started, 2);
      assert.deepEqual(calls(), ["fixture-newer-call"]);
    } finally {
      if (lateReceipt === "success") held.resolve([call("fixture-retired-old-call")]);
      else held.reject(Error("Fixture obsolete Calls read failed"));
      await pendingGlobal;
      await turn();
    }
    assert.deepEqual(calls(), ["fixture-newer-call"]);
    assert.equal(appStore.getSnapshot().callsRead, "ready");
    assert.equal(appStore.getSnapshot().busy, false);
    assert.equal(appStore.getSnapshot().error, requiredError,
      "The retired Calls error must not replace the required failure");
  });
}

test("successful required configuration publishes and unlocks before the held Calls, but global refresh promise retains its original completion contract", async () => {
  const held = defer();
  let started = 0, returned = false;
  api.models = async () => [model("fixture-new-confirmed-model")];
  api.ports = async () => ({ service_port: 32101, proxy_port: 32000 });
  api.calls = () => { started++; return held.promise; };
  const pendingGlobal = appStore.refresh();
  void pendingGlobal.then(() => { returned = true; });
  try {
    await turn();
    assert.equal(started, 1);
    assert.equal(returned, false, "Do not silently change successful refresh's public await contract");
    assert.equal(appStore.getSnapshot().busy, false,
      "An independent optional Calls GET must not lock confirmed configuration UI");
    assert.deepEqual(models(), ["fixture-new-confirmed-model"]);
    assert.equal(appStore.getSnapshot().ports.service_port, 32101);
    assert.deepEqual(calls(), ["fixture-confirmed-call"], "Unsettled Calls must not invent a result");
  } finally {
    held.resolve([call("fixture-new-confirmed-call")]);
    await pendingGlobal;
    await turn();
  }
  assert.equal(returned, true);
  assert.deepEqual(calls(), ["fixture-new-confirmed-call"]);
  assert.equal(appStore.getSnapshot().callsRead, "ready");
  assert.equal(appStore.getSnapshot().error, null);
});
