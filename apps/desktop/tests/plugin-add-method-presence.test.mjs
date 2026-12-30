import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

let server, api, appStore, originalApi, key;
const originalWindow = globalThis.window;
const method = (id, type = "oauth2.authorization-code", description = "") => ({ id, type, description });
const resource = (type, add) => ({ type, add, actions: [], resources: [] });
const plugin = (id, resources) => ({ id, providers: [], resources });
const get = (p, r, m, type = "oauth2.authorization-code") => appStore.getSnapshot().pluginAddMethodPresence.get(key(p, r, m, type));
const publish = async (plugins) => { api.plugins = async () => plugins; await appStore.refreshPlugins(); };

before(async () => {
  globalThis.window = { location: new URL("http://127.0.0.1/") };
  server = await createServer({ configFile:false, root:fileURLToPath(new URL("../",import.meta.url)),
    optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:"custom" });
  ({ api } = await server.ssrLoadModule("/src/shared/api.ts"));
  ({ appStore } = await server.ssrLoadModule("/src/shared/store/appStore.ts"));
  ({ pluginAddMethodPresenceKey:key } = await server.ssrLoadModule("/src/shared/store/pluginAddMethodPresence.ts"));
  originalApi = { ...api };
});
after(async () => {
  if(originalApi) Object.assign(api, originalApi);
  globalThis.window = originalWindow; await server?.close();
});
beforeEach(async () => {
  Object.assign(api, originalApi, {resetPlugins:async()=>({state:"uninitialized"}), pluginRuntime:async()=>({state:"ready"})});
  await publish([]);
});

test("same method IDs across tuples are distinct and metadata keeps the token", async () => {
  await publish([plugin("p",[resource("r",[method("a")]),resource("s",[method("a")])]),plugin("q",[resource("r",[method("a")])])]);
  const p=get("p","r","a"),s=get("p","s","a"),q=get("q","r","a");
  assert.equal(typeof p,"number"); assert.equal(new Set([p,s,q]).size,3);
  assert.notEqual(key("p:r","m","a","oauth2.0"),key("p","r:m","a","oauth2.0"));
  await publish([plugin("p",[resource("r",[method("a","oauth2.authorization-code","updated")]),resource("s",[method("a")])]),plugin("q",[resource("r",[method("a")])])]);
  assert.equal(get("p","r","a"),p); assert.equal(get("p","s","a"),s); assert.equal(get("q","r","a"),q);
});

test("an observed method or resource absence and a different method type retire the token", async () => {
  const dir=[plugin("p",[resource("r",[method("a")]),resource("s",[method("b")])])];
  await publish(dir); const first=get("p","r","a"), b=get("p","s","b");
  await publish([plugin("p",[resource("r",[]),resource("s",[method("b")])])]);assert.equal(get("p","r","a"),undefined);
  await publish(dir);const second=get("p","r","a");assert.notEqual(second,first);
  await publish([plugin("p",[resource("s",[method("b")])])]);assert.equal(get("p","r","a"),undefined);
  await publish(dir);const third=get("p","r","a");assert.notEqual(third,second);
  await publish([plugin("p",[resource("r",[method("a","oauth2.0")]),resource("s",[method("b")])])]);
  assert.equal(get("p","r","a"),undefined);assert.equal(typeof get("p","r","a","oauth2.0"),"number");
  await publish(dir);assert.notEqual(get("p","r","a"),third);assert.equal(get("p","s","b"),b);
});

test("pending, failed and obsolete reads do not retire add methods", async () => {
  const dir=[plugin("p",[resource("r",[method("a")])])];
  await publish(dir);const old=get("p","r","a");
  let resolve;api.plugins=()=>new Promise(done=>{resolve=done;});
  const held=appStore.refreshPlugins();assert.equal(get("p","r","a"),old);
  await publish(dir);resolve([plugin("p",[])]);await held;
  assert.equal(get("p","r","a"),old);
  api.plugins=async()=>{throw Error("synthetic unavailable");};
  await appStore.refreshPlugins();assert.equal(appStore.getSnapshot().pluginListRead.status,"unavailable");
  assert.equal(get("p","r","a"),old);
  await publish(dir);assert.equal(get("p","r","a"),old);
});

test("successful reset clears add methods; failed reset preserves them",async()=>{
  const dir=[plugin("p",[resource("r",[method("a")])])];
  await publish(dir);const old=get("p","r","a");
  api.resetPlugins=async()=>{throw Error("synthetic reject");};await appStore.resetPlugins();assert.equal(get("p","r","a"),old);
  api.resetPlugins=async()=>({state:"uninitialized"});await appStore.resetPlugins();
  assert.equal(appStore.getSnapshot().pluginAddMethodPresence.size,0);
  await publish(dir);assert.notEqual(get("p","r","a"),old);
});

test("confirmed resource automation receipt is independent of add method continuity",async()=>{
  const r={...resource("r",[method("a")]),actions:[{id:"sync",target:"resource",automation:{kind:"daily"}}],resources:[{id:"x",createdAtMs:1,automations:{sync:{enabled:false}}}]};
  await publish([plugin("p",[r])]);const old=get("p","r","a");
  api.setPluginDailyActionEnabled=async()=>({enabled:true});
  api.plugins=async()=>{throw Error("synthetic unavailable");};
  await appStore.setPluginDailyActionEnabled({pluginId:"p",resourceType:"r",resourceId:"x",createdAtMs:1,actionId:"sync"},true);
  assert.equal(get("p","r","a"),old);
  assert.equal(appStore.getSnapshot().plugins[0].resources[0].resources[0].automations.sync.enabled,true);
});
