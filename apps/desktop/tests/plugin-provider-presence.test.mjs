import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

let server, api, appStore, originalApi, key;
const originalWindow = globalThis.window;
const provider = (id, description = "") => ({ id, description, models: [] });
const plugin = (id, providers) => ({ id, providers, resources: [] });
const lookup = (pluginId, providerId) => appStore.getSnapshot().pluginProviderPresence.get(key(pluginId, providerId));
const publish = async (plugins) => { api.plugins = async () => plugins; await appStore.refreshPlugins(); };

before(async () => {
  globalThis.window = { location: new URL("http://127.0.0.1/") };
  server = await createServer({
    configFile: false, root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: "custom",
  });
  ({ api } = await server.ssrLoadModule("/src/shared/api.ts"));
  ({ appStore, pluginProviderPresenceKey: key } = await server.ssrLoadModule("/src/shared/store/appStore.ts"));
  originalApi = { ...api };
});
after(async () => {
  if (originalApi) Object.assign(api, originalApi);
  globalThis.window = originalWindow;
  await server?.close();
});
beforeEach(async () => {
  Object.assign(api, originalApi, { resetPlugins: async () => ({ state: "uninitialized" }), pluginRuntime: async () => ({ state: "ready" }) });
  await publish([]);
});

test("continuous providers keep identity, gaps retire only their own composite identities", async () => {
  await publish([plugin("p", [provider("a"), provider("b")]), plugin("q", [provider("a")])]);
  const a = lookup("p", "a"), b = lookup("p", "b"), q = lookup("q", "a");
  assert.equal(typeof a, "symbol"); assert.notEqual(a, b); assert.notEqual(a, q);
  assert.notEqual(key("p:a", "b"), key("p", "a:b"));
  await publish([plugin("p", [provider("a", "new catalog"), provider("b")]), plugin("q", [provider("a")])]);
  assert.equal(lookup("p", "a"), a);
  await publish([plugin("p", [provider("b")]), plugin("q", [provider("a")])]);
  assert.equal(lookup("p", "a"), undefined);
  await publish([plugin("p", [provider("a"), provider("b")]), plugin("q", [provider("a")])]);
  assert.notEqual(lookup("p", "a"), a); assert.equal(lookup("p", "b"), b); assert.equal(lookup("q", "a"), q);
});

test("failed and obsolete reads cannot retire a continuously accepted provider", async () => {
  const directory = [plugin("p", [provider("a")])];
  await publish(directory);
  const token = lookup("p", "a");
  let resolve;
  api.plugins = () => new Promise(done => { resolve = done; });
  const held = appStore.refreshPlugins();
  assert.equal(lookup("p", "a"), token);
  await publish(directory);
  resolve([plugin("p", [])]); await held;
  assert.equal(lookup("p", "a"), token);
  api.plugins = async () => { throw Error("synthetic unavailable"); };
  await appStore.refreshPlugins();
  assert.equal(appStore.getSnapshot().pluginListRead.status, "unavailable");
  assert.equal(lookup("p", "a"), token);
  await publish(directory);
  assert.equal(lookup("p", "a"), token);
});

test("accepted outer absence and successful reset retire providers; failed reset preserves them", async () => {
  const directory = [plugin("p", [provider("a")])];
  await publish(directory);
  const before = lookup("p", "a");
  api.resetPlugins = async () => { throw Error("synthetic reset failure"); };
  await appStore.resetPlugins();
  assert.equal(lookup("p", "a"), before);
  await publish([]);
  await publish(directory);
  const afterGap = lookup("p", "a"); assert.notEqual(afterGap, before);
  api.resetPlugins = async () => ({ state: "uninitialized" });
  await appStore.resetPlugins();
  assert.equal(appStore.getSnapshot().pluginProviderPresence.size, 0);
  await publish(directory);
  assert.notEqual(lookup("p", "a"), afterGap);
});

test("confirmed automation resource receipt and failed reread preserve provider identity", async () => {
  const directory = [{ ...plugin("p", [provider("a")]), resources: [{
    type: "account",
    actions: [{id:"sync",target:"resource",automation:{kind:"daily"}}],
    resources: [{id:"r",createdAtMs:1,automations:{sync:{enabled:false}}}],
  }] }];
  await publish(directory); const before = lookup("p", "a");
  api.setPluginDailyActionEnabled = async () => ({enabled:true});
  api.plugins = async () => { throw Error("synthetic unavailable"); };
  await appStore.setPluginDailyActionEnabled({pluginId:"p",resourceType:"account",resourceId:"r",createdAtMs:1,actionId:"sync"}, true);
  assert.equal(lookup("p", "a"), before);
  assert.equal(appStore.getSnapshot().plugins[0].resources[0].resources[0].automations.sync.enabled,true);
});
