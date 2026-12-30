import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { pluginModelAuthorityKey } from "../src/shared/store/pluginModelAuthority.ts";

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
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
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
  Object.assign(api, originalApi, {
    models: async () => [],
    channels: async () => ({ channels: [], selection: { mode: "all" } }),
    aliases: async () => [],
    aliasMetrics: async () => [],
    aliasSettings: async () => ({ rate_limit_seconds: 60, transient_seconds: 30, authorization_seconds: 600, connect_timeout_seconds: 10, first_token_timeout_seconds: 60 }),
    calls: async () => [],
    overview: async () => initial.overview,
    observability: async () => ({ detailed: false }),
    ports: async () => initial.ports,
    tokenPricing: async () => ({ global: initial.pricing, models: [] }),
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

function automationDirectory(createdAtMs = 1) {
  return [{
    ...snapshot("automation")[0],
    resources: [{
      type: "account",
      actions: [{ id: "sync", target: "resource", automation: { kind: "daily" } }],
      resources: ["a", "b"].map((id) => ({ id, createdAtMs, automations: { sync: { enabled: false } } })),
    }],
  }];
}

const schedule = (resourceId) => ({
  pluginId: "fixture.plugin", resourceType: "account", resourceId, createdAtMs: 1, actionId: "sync",
});
const savedSchedules = () => appStore.getSnapshot().plugins[0].resources[0].resources.map((r) => r.automations.sync.enabled);

test("automation receipts survive a failed read without reviving batches or overwriting another account", async () => {
  const original = automationDirectory();
  api.plugins = async () => original;
  await appStore.refreshPlugins();
  const reads = deferSnapshots();
  const stale = appStore.refreshPlugins();
  const writes = [];
  api.setPluginDailyActionEnabled = (...args) => new Promise((resolve) => writes.push({ args, resolve }));
  const a = appStore.setPluginDailyActionEnabled(schedule("a"), true);
  const b = appStore.setPluginDailyActionEnabled(schedule("b"), true);
  await appStore.setPluginDailyActionEnabled(schedule("a"), true);
  assert.deepEqual(writes.map(({ args }) => args), ["a", "b"].map((id) => ["fixture.plugin", "account", id, "sync", true]));
  writes[1].resolve({ enabled: true });
  await waitForRequest(reads, 2);
  reads[1].reject(new Error("offline"));
  await b;
  assert.deepEqual(savedSchedules(), [false, true]);
  assert.equal(appStore.getSnapshot().pendingAutomations.size, 1);
  writes[0].resolve({ enabled: true });
  await waitForRequest(reads, 3);
  assert.equal(appStore.getSnapshot().pluginBatches.size, 0);
  reads[2].reject(new Error("still offline"));
  await a;
  reads[0].resolve(automationDirectory());
  await stale;
  assert.deepEqual(savedSchedules(), [true, true]);
  assert.equal(appStore.getSnapshot().pendingAutomations.size, 0);
  assert.equal(appStore.getSnapshot().pluginListRead.status, "unavailable");
  api.plugins = async () => original;
  await appStore.refreshPlugins();
  assert.deepEqual(savedSchedules(), [false, false]);
});

test("a confirmed toggle can be changed again before the earlier directory refresh finishes", async () => {
  api.plugins = async () => automationDirectory();
  await appStore.refreshPlugins();
  const reads = deferSnapshots();
  const writes = [];
  api.setPluginDailyActionEnabled = async (...args) => {
    const enabled = args.at(-1);
    writes.push(enabled);
    return { enabled };
  };
  const on = appStore.setPluginDailyActionEnabled(schedule("a"), true);
  await waitForRequest(reads, 1);
  const old = automationDirectory();
  old[0].resources[0].resources[0].automations.sync.enabled = true;
  try {
    assert.deepEqual(savedSchedules(), [true, false]);
    assert.equal(appStore.getSnapshot().pendingAutomations.size, 0);
    const off = appStore.setPluginDailyActionEnabled(schedule("a"), false);
    await waitForRequest(reads, 2);
    reads[1].resolve(automationDirectory());
    await off;
  } finally {
    reads[0].resolve(old);
    await on;
  }
  assert.deepEqual(writes, [true, false]);
  assert.deepEqual(savedSchedules(), [false, false]);
  assert.equal(appStore.getSnapshot().pluginListRead.status, "ready");
});

test("a replacement account does not inherit an old automation receipt", async () => {
  api.plugins = async () => automationDirectory();
  await appStore.refreshPlugins();
  let finish;
  api.setPluginDailyActionEnabled = () => new Promise((resolve) => { finish = resolve; });
  const pending = appStore.setPluginDailyActionEnabled(schedule("a"), true);
  api.plugins = async () => automationDirectory(2);
  await appStore.refreshPlugins();
  api.plugins = async () => { throw new Error("offline"); };
  finish({ enabled: true });
  await pending;
  assert.deepEqual(savedSchedules(), [false, false]);
});

test("reset releases an automation lock and retires the old receipt even if the account is reimported", async () => {
  api.plugins = async () => automationDirectory();
  await appStore.refreshPlugins();
  const writes = [];
  api.setPluginDailyActionEnabled = () => new Promise((resolve) => writes.push(resolve));
  const old = appStore.setPluginDailyActionEnabled(schedule("a"), true);
  await appStore.resetPlugins();
  await appStore.refreshPlugins();
  const current = appStore.setPluginDailyActionEnabled(schedule("a"), true);
  writes[0]({ enabled: true });
  await old;
  assert.equal(writes.length, 2);
  assert.deepEqual(savedSchedules(), [false, false]);
  assert.equal(appStore.getSnapshot().pendingAutomations.size, 1);
  api.plugins = async () => { throw new Error("offline"); };
  writes[1]({ enabled: true });
  await current;
  assert.deepEqual(savedSchedules(), [true, false]);
  assert.equal(appStore.getSnapshot().pendingAutomations.size, 0);
});

test("a delayed global refresh cannot overwrite a saved model group", async () => {
  let finish;
  api.aliases = () => new Promise((resolve) => { finish = resolve; });
  const refresh = appStore.refresh();
  appStore.updateAliases(() => [{ id: "alias:stable", display_name: "Saved name" }]);
  finish([{ id: "alias:stable", display_name: "Old name" }]);
  await refresh;
  assert.equal(appStore.getSnapshot().aliases[0].display_name, "Saved name");
  assert.equal(appStore.getSnapshot().error, null);
});

function deferSnapshots() {
  const requests = [];
  api.plugins = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
  return requests;
}

async function waitForRequest(requests, count) {
  for (let i = 0; i < 20 && requests.length < count; i++) await Promise.resolve();
  assert.equal(requests.length, count);
}

const presence = (id = "fixture.plugin") => appStore.getSnapshot().pluginPresence.get(id);

test("plugin presence survives metadata updates but not a published disappearance and readdition", async () => {
  const original = presence();
  assert.equal(typeof original, "symbol");
  const extra = { ...snapshot("extra")[0], id: "fixture.other" };
  api.plugins = async () => [...snapshot("changed"), extra];
  await appStore.refreshPlugins();
  const other = presence(extra.id);
  assert.equal(presence(), original);
  assert.equal(typeof other, "symbol");
  api.plugins = async () => [extra];
  await appStore.refreshPlugins();
  assert.equal(presence(), undefined);
  assert.equal(presence(extra.id), other);
  api.plugins = async () => [...snapshot("replacement"), extra];
  await appStore.refreshPlugins();
  assert.equal(typeof presence(), "symbol");
  assert.notEqual(presence(), original);
  assert.equal(presence(extra.id), other);
});

test("pending and failed plugin list reads retain the published presence", async () => {
  const original = presence();
  assert.equal(typeof original, "symbol");
  const reads = deferSnapshots();
  const pending = appStore.refreshPlugins();
  assert.equal(presence(), original);
  reads[0].reject(new Error("synthetic unavailable"));
  await pending;
  assert.equal(appStore.getSnapshot().pluginListRead.status, "unavailable");
  assert.equal(presence(), original);
  assert.equal(appStore.getSnapshot().pluginBatches.size, 0);
  api.plugins = async () => snapshot("recovered");
  await appStore.refreshPlugins();
  assert.equal(presence(), original);
});

test("an obsolete empty plugin read cannot retire a currently present plugin", async () => {
  const original = presence();
  assert.equal(typeof original, "symbol");
  const reads = deferSnapshots();
  const older = appStore.refreshPlugins();
  const newer = appStore.refreshPlugins();
  reads[1].resolve(snapshot("newest"));
  await newer;
  reads[0].resolve([]);
  await older;
  assert.equal(appStore.getSnapshot().plugins[0].name, "newest");
  assert.equal(presence(), original);
});

test("a confirmed reset clears presence and an obsolete read cannot resurrect it", async () => {
  const original = presence();
  assert.equal(typeof original, "symbol");
  const reads = deferSnapshots();
  const older = appStore.refreshPlugins();
  await appStore.resetPlugins();
  assert.equal(appStore.getSnapshot().pluginPresence.size, 0);
  reads[0].resolve(snapshot("obsolete"));
  await older;
  assert.equal(presence(), undefined);
  api.plugins = async () => snapshot("reinstalled");
  await appStore.refreshPlugins();
  assert.equal(typeof presence(), "symbol");
  assert.notEqual(presence(), original);
});

test("a refused reset and successful directory recovery retain the same plugin presence", async () => {
  const original = presence();
  assert.equal(typeof original, "symbol");
  api.resetPlugins = async () => { throw new Error("synthetic reset refusal"); };
  api.plugins = async () => snapshot("still present");
  assert.equal(await appStore.resetPlugins(), "synthetic reset refusal");
  assert.equal(presence(), original);
});

test("automation receipt metadata and a failed read do not retire a plugin visit", async () => {
  api.plugins = async () => automationDirectory();
  await appStore.refreshPlugins();
  const original = presence();
  assert.equal(typeof original, "symbol");
  api.setPluginDailyActionEnabled = async () => ({ enabled: true });
  api.plugins = async () => { throw new Error("synthetic unavailable"); };
  await appStore.setPluginDailyActionEnabled(schedule("a"), true);
  assert.deepEqual(savedSchedules(), [true, false]);
  assert.equal(appStore.getSnapshot().pluginListRead.status, "unavailable");
  assert.equal(presence(), original);
});


test("model authority changes only on accepted directory publications or successful reset", async () => {
  const pluginId="fixture.plugin",providerId="fixture-provider";
  const model=(id,enabled)=>({id:`plugin:${pluginId}/${providerId}/${id}`,modelId:id,pluginId,pluginName:"Fixture",
    providerId,displayName:id,description:null,icon:"",providerType:"openai",maxOutputTokens:null,images:false,enabled});
  const A=model("A",true),B=model("B",false);
  const directory=models=>[{...snapshot("Fixture")[0],providers:[{id:providerId,pluginId,models,displayName:"Fixture",description:"",
    providerType:"openai",resourceType:null,hasModels:true,configured:true}]}];
  const key=m=>pluginModelAuthorityKey(pluginId,providerId,m.id);
  const authority=()=>appStore.getSnapshot().pluginModelAuthority;
  api.plugins=async()=>directory([A,B]);
  await appStore.refreshPlugins();
  const initial=authority(),a=initial.get(key(A)),b=initial.get(key(B));
  assert(a&&b);
  const pending=deferSnapshots(),failed=appStore.refreshPlugins();
  assert.equal(authority(),initial);
  pending[0].reject(new Error("synthetic unavailable"));await failed;
  assert.equal(authority(),initial);assert.equal(appStore.getSnapshot().pluginListRead.status,"unavailable");
  const requests=deferSnapshots(),older=appStore.refreshPlugins(),newer=appStore.refreshPlugins();
  requests[1].resolve(directory([{...A},{...B}]));await newer;
  requests[0].resolve(directory([B]));await older;
  assert.equal(authority(),initial);assert.equal(appStore.getSnapshot().pluginListRead.status,"ready");

  const staleConvergence=deferSnapshots(),oldConvergence=appStore.refreshPlugins(),newUnchanged=appStore.refreshPlugins();
  staleConvergence[1].resolve(directory([{...A,description:"newer accepted metadata"},{...B}]));
  await newUnchanged;
  staleConvergence[0].resolve(directory([{...A,enabled:false},B]));
  await oldConvergence;
  assert.equal(authority(),initial);
  assert.equal(authority().get(key(A)),a);assert.equal(authority().get(key(B)),b);
  assert.equal(appStore.getSnapshot().plugins[0].providers[0].models[0].enabled,true);
  assert.equal(appStore.getSnapshot().plugins[0].providers[0].models[0].description,"newer accepted metadata");

  const staleFailure=deferSnapshots(),oldFailure=appStore.refreshPlugins(),newSuccess=appStore.refreshPlugins();
  staleFailure[1].resolve(directory([A,B]));await newSuccess;
  staleFailure[0].reject(new Error("synthetic stale catalogue failure"));await oldFailure;
  assert.equal(appStore.getSnapshot().pluginListRead.status,"ready");
  assert.equal(authority(),initial);
  assert.equal(authority().get(key(A)),a);assert.equal(authority().get(key(B)),b);

  api.plugins=async()=>directory([B]);await appStore.refreshPlugins();
  assert.equal(authority().has(key(A)),false);assert.equal(authority().get(key(B)),b);
  api.plugins=async()=>directory([A,B]);await appStore.refreshPlugins();
  const returned=authority().get(key(A));assert.notEqual(returned.token,a.token);
  api.plugins=async()=>directory([{...A,enabled:false},B]);await appStore.refreshPlugins();
  const changed=authority().get(key(A));assert.notEqual(changed.token,returned.token);
  api.plugins=async()=>directory([A,B]);await appStore.refreshPlugins();
  assert.notEqual(authority().get(key(A)).token,changed.token);assert.equal(authority().get(key(B)),b);
  const beforeReset=authority();
  api.resetPlugins=async()=>{throw new Error("synthetic reset refused");};
  assert.equal(await appStore.resetPlugins(),"synthetic reset refused");
  assert.equal(authority(),beforeReset);
  const resetReads=deferSnapshots(),retiredRead=appStore.refreshPlugins();
  api.resetPlugins=async()=>({state:"uninitialized"});
  await appStore.resetPlugins();assert.equal(authority().size,0);
  resetReads[0].resolve(directory([A,B]));await retiredRead;
  assert.equal(authority().size,0);
});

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

test("only published directory changes can retire an open plugin batch", async () => {
  const requests = deferSnapshots();
  const directory = (destructive = false) => [{
    id: "fixture.plugin", providers: [], resources: [{ type: "account", actions: [{ id: "report", target: "resource", destructive }] }],
  }];
  const current = () => appStore.getSnapshot().pluginBatches.get("fixture.plugin")?.[0]?.identity;
  const publish = async (plugins) => {
    const request = appStore.refreshPlugins();
    requests.at(-1).resolve(plugins);
    await request;
  };
  await publish(directory());
  const original = current();
  assert.ok(original);
  const stale = appStore.refreshPlugins();
  await publish(directory());
  requests[1].resolve(directory(true));
  await stale;
  assert.equal(current(), original);
  await publish(directory(true));
  assert.equal(current(), undefined);
  await publish(directory());
  assert.ok(current());
  assert.notEqual(current(), original);
  await appStore.resetPlugins();
  assert.equal(current(), undefined);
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

test("a slow startup refresh cannot erase the first runtime initialization status", async () => {
  let finishModels;
  api.models = () => new Promise((resolve) => { finishModels = resolve; });
  api.pluginRuntime = async () => ({ state: "uninitialized" });
  api.initializePluginRuntime = async () => ({ state: "initializing", phase: "checking" });

  const startup = appStore.refresh();
  await appStore.refreshPluginRuntime();
  assert.equal(appStore.getSnapshot().pluginRuntime.state, "uninitialized");
  await appStore.initializePluginRuntime();
  assert.equal(appStore.getSnapshot().pluginRuntime.phase, "checking");

  finishModels([{ model_hash: "fresh-global-model" }]);
  await startup;
  assert.equal(appStore.getSnapshot().pluginRuntime.state, "initializing");
  assert.equal(appStore.getSnapshot().pluginRuntime.phase, "checking");
  assert.equal(appStore.getSnapshot().models[0]?.model_hash, "fresh-global-model");
});

test("runtime polling publishes useful progress without rolling back a later ready state", async () => {
  const requests = [];
  api.pluginRuntime = () => new Promise((resolve) => requests.push(resolve));
  const first = appStore.refreshPluginRuntime();
  const delayed = appStore.refreshPluginRuntime();
  requests[0]({ state: "initializing", phase: "checking" });
  await first;
  assert.equal(appStore.getSnapshot().pluginRuntime.phase, "checking");

  const latest = appStore.refreshPluginRuntime();
  requests[2](ready);
  await latest;
  requests[1]({ state: "initializing", phase: "downloading" });
  await delayed;
  assert.equal(appStore.getSnapshot().pluginRuntime.state, "ready");

  const current = appStore.refreshPluginRuntime();
  requests[3]({ state: "uninitialized" });
  await current;
  assert.equal(appStore.getSnapshot().pluginRuntime.state, "uninitialized");
});

test("an authoritative runtime action excludes pending reads without hiding a current error", async () => {
  let finish;
  api.pluginRuntime = () => new Promise((resolve) => { finish = resolve; });
  api.initializePluginRuntime = async () => ({ state: "initializing", phase: "checking" });
  const stale = appStore.refreshPluginRuntime();
  await appStore.initializePluginRuntime();
  finish({ state: "uninitialized" });
  await stale;
  assert.equal(appStore.getSnapshot().pluginRuntime.phase, "checking");

  api.cancelPluginRuntimeInitialization = async () => {
    throw new Error("current cancellation error");
  };
  await appStore.cancelPluginRuntimeInitialization();
  assert.equal(appStore.getSnapshot().error, "current cancellation error");
});

test("reset invalidates the status returned by a pending runtime refresh", async () => {
  await appStore.resetPlugins();
  const requests = deferSnapshots();
  const refreshing = appStore.refreshPluginRuntime();
  await waitForRequest(requests, 1);
  await appStore.resetPlugins();
  requests[0].resolve(snapshot("before reset"));
  assert.equal(await refreshing, null);
  assert.equal(appStore.getSnapshot().pluginRuntime.state, "uninitialized");
  assert.deepEqual(appStore.getSnapshot().plugins, []);
});

test("reset invalidates the status returned by pending initialization", async () => {
  api.initializePluginRuntime = async () => ready;
  const requests = deferSnapshots();
  const initializing = appStore.initializePluginRuntime();
  await waitForRequest(requests, 1);
  await appStore.resetPlugins();
  requests[0].resolve(snapshot("before reset"));
  assert.equal(await initializing, null);
  assert.deepEqual(appStore.getSnapshot().plugins, []);
});

test("an unrelated global-refresh failure cannot discard a successful plugin read", async () => {
  const requests = deferSnapshots();
  const older = appStore.refreshPlugins();
  api.models = async () => { throw new Error("model list failed"); };
  const newer = appStore.refresh();
  requests[1].resolve(snapshot("newer"));
  requests[0].resolve(snapshot("older"));
  await Promise.all([older, newer]);
  assert.equal(appStore.getSnapshot().plugins[0].name, "newer");
  assert.equal(appStore.getSnapshot().error, "model list failed");
});

test("a plugin rejection cannot surface later through the global refresh catch", async () => {
  const requests = deferSnapshots();
  api.models = async () => [{ model_hash: "fresh-model" }];
  const errorPublications = [];
  const unsubscribe = appStore.subscribe(() => {
    if (appStore.getSnapshot().error === "old plugin error") errorPublications.push(requests.length);
  });
  let newer;
  try {
    const older = appStore.refresh();
    requests[0].reject(new Error("old plugin error"));
    queueMicrotask(() => {
      newer = appStore.refreshPlugins();
      requests[1].resolve(snapshot("newer"));
    });
    await older;
    await newer;
    assert.equal(appStore.getSnapshot().models[0]?.model_hash, "fresh-model");
    assert.equal(appStore.getSnapshot().plugins[0].name, "newer");
    // A failure published before the newer read exists is current at that point.
    // Do not count later unrelated updates that retain the same error field.
    assert.ok(errorPublications.length === 0 || errorPublications[0] === 1);
  } finally {
    unsubscribe();
  }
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

for (const [operation, endpoint] of [
  ["refreshPluginRuntime", "pluginRuntime"],
  ["initializePluginRuntime", "initializePluginRuntime"],
  ["cancelPluginRuntimeInitialization", "cancelPluginRuntimeInitialization"],
]) {
  test(`reset discards a late failure from ${operation}`, async () => {
    let reject;
    api[endpoint] = () => new Promise((_, fail) => { reject = fail; });
    const pending = appStore[operation]();
    await appStore.resetPlugins();
    reject(new Error("runtime failed before reset"));
    assert.equal(await pending, null);
    assert.equal(appStore.getSnapshot().error, null);
    assert.equal(appStore.getSnapshot().pluginRuntime.state, "uninitialized");
    assert.deepEqual(appStore.getSnapshot().plugins, []);
  });

  test(`a current failure from ${operation} remains visible`, async () => {
    api[endpoint] = async () => { throw new Error("current runtime failure"); };
    assert.equal(await appStore[operation](), null);
    assert.equal(appStore.getSnapshot().error, "current runtime failure");
  });
}

test("reset discards a late global runtime error without losing unrelated results", async () => {
  let rejectRuntime;
  api.pluginRuntime = () => new Promise((_, reject) => { rejectRuntime = reject; });
  api.models = async () => [{ model_hash: "fresh-model" }];
  const refreshing = appStore.refresh();
  await appStore.resetPlugins();
  rejectRuntime(new Error("old global runtime failure"));
  await refreshing;
  assert.equal(appStore.getSnapshot().error, null);
  assert.equal(appStore.getSnapshot().pluginRuntime.state, "uninitialized");
  assert.equal(appStore.getSnapshot().models[0]?.model_hash, "fresh-model");
  assert.equal(appStore.getSnapshot().busy, false);
});

test("reset does not hide an unrelated global refresh error", async () => {
  let rejectModels;
  api.models = () => new Promise((_, reject) => { rejectModels = reject; });
  const refreshing = appStore.refresh();
  await appStore.resetPlugins();
  rejectModels(new Error("current model list failure"));
  await refreshing;
  assert.equal(appStore.getSnapshot().error, "current model list failure");
  assert.equal(appStore.getSnapshot().pluginRuntime.state, "uninitialized");
  assert.equal(appStore.getSnapshot().busy, false);
});

test("a current global runtime error remains visible and preserves other results", async () => {
  api.pluginRuntime = async () => { throw new Error("current global runtime failure"); };
  api.models = async () => [{ model_hash: "fresh-model" }];
  await appStore.refresh();
  assert.equal(appStore.getSnapshot().error, "current global runtime failure");
  assert.equal(appStore.getSnapshot().pluginRuntime.state, "ready");
  assert.equal(appStore.getSnapshot().models[0]?.model_hash, "fresh-model");
  assert.equal(appStore.getSnapshot().busy, false);
});

test("a newer global refresh discards an older runtime error", async () => {
  let rejectRuntime;
  api.pluginRuntime = () => new Promise((_, reject) => { rejectRuntime = reject; });
  const older = appStore.refresh();
  api.pluginRuntime = async () => ready;
  await appStore.refresh();
  rejectRuntime(new Error("obsolete global runtime failure"));
  await older;
  assert.equal(appStore.getSnapshot().error, null);
  assert.equal(appStore.getSnapshot().pluginRuntime.state, "ready");
});

test("resource-only receipts preserve accepted model continuity across a failed reread", async () => {
  const initialDirectory=automationDirectory();
  const providerId="fixture-provider",pluginId="fixture.plugin";
  const A={id:"plugin:fixture.plugin/fixture-provider/A",modelId:"A",enabled:true};
  const B={id:"plugin:fixture.plugin/fixture-provider/B",modelId:"B",enabled:false};
  initialDirectory[0].providers=[{id:providerId,models:[A,B]}];
  api.plugins=async()=>initialDirectory;
  await appStore.refreshPlugins();
  const previous=appStore.getSnapshot().pluginModelAuthority;
  const ak=pluginModelAuthorityKey(pluginId,providerId,A.id),bk=pluginModelAuthorityKey(pluginId,providerId,B.id);
  assert(previous.get(ak));assert(previous.get(bk));
  api.setPluginDailyActionEnabled=async()=>({enabled:true});
  api.plugins=async()=>{throw new Error("synthetic catalogue unavailable");};
  await appStore.setPluginDailyActionEnabled(schedule("a"),true);
  assert.deepEqual(savedSchedules(),[true,false]);
  assert.equal(appStore.getSnapshot().pluginListRead.status,"unavailable");
  assert.equal(appStore.getSnapshot().pluginModelAuthority,previous);
  assert.equal(appStore.getSnapshot().pluginModelAuthority.get(ak),previous.get(ak));
  assert.equal(appStore.getSnapshot().pluginModelAuthority.get(bk),previous.get(bk));
});

test("accepted model authority can publish after an unrelated global refresh failure", async () => {
  const providerId="fixture-provider",pluginId="fixture.plugin";
  const A={id:"plugin:fixture.plugin/fixture-provider/A",modelId:"A",enabled:true};
  const B={id:"plugin:fixture.plugin/fixture-provider/B",modelId:"B",enabled:false};
  const directory=models=>[{...snapshot("Fixture")[0],providers:[{id:providerId,models}]}];
  const authority=()=>appStore.getSnapshot().pluginModelAuthority;
  const ak=pluginModelAuthorityKey(pluginId,providerId,A.id),bk=pluginModelAuthorityKey(pluginId,providerId,B.id);
  api.plugins=async()=>directory([A,B]);await appStore.refreshPlugins();
  const prior=authority(),a=prior.get(ak),b=prior.get(bk);assert(a&&b);
  const reads=deferSnapshots();
  api.models=async()=>{throw new Error("synthetic sibling failure");};
  const global=appStore.refresh();
  assert.equal(authority(),prior);
  await global;
  assert.equal(appStore.getSnapshot().error,"synthetic sibling failure");
  assert.equal(authority(),prior);
  await waitForRequest(reads,1);
  const published=new Promise(resolve=>{
    const unsubscribe=appStore.subscribe(()=>{
      if(appStore.getSnapshot().pluginListRead.status==="ready"&&!authority().has(ak)){
        unsubscribe();resolve();
      }
    });
  });
  reads[0].resolve(directory([B]));await published;
  assert.equal(authority().has(ak),false);assert.equal(authority().get(bk),b);
  api.plugins=async()=>directory([A,B]);await appStore.refreshPlugins();
  assert.notEqual(authority().get(ak).token,a.token);assert.equal(authority().get(bk),b);
});
