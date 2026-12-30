import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Children, Fragment, createElement, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";
import { reconcilePluginModelAuthority } from "../src/shared/store/pluginModelAuthority.ts";
import { reconcileModelTestScopes } from "../src/shared/store/modelTestAuthority.ts";

async function load(path, result) {
  const source = await readFile(new URL("../src/" + path, import.meta.url), "utf8");
  const { code } = await transformWithOxc(source, path, { jsx: { runtime: "classic", pragma: "el", pragmaFrag: "fragment" } });
  const body = code.replace(/^import [^;]+;\s*$/gm, "").replace(/^export (?=(?:function|const|class)\b)/gm, "");
  assert.doesNotMatch(body, /^(?:import|export)\s/m);
  return bindings => Function("el", "fragment", ...Object.keys(bindings), body + "\nreturn " + result)(
    createElement, Fragment, ...Object.values(bindings)
  );
}
const loadStore = await load("shared/store/appStore.ts",
  "({appStore, pluginListStatus: typeof pluginListStatus === 'function' ? pluginListStatus : undefined})");
const loadPage = await load("features/plugins/PluginManagementPage.tsx", "PluginManagementPage");
const reconcileAddMethodPresence = (await load("shared/store/pluginAddMethodPresence.ts", "reconcileAddMethodPresence"))({});
const Button = (await load("shared/ui/Button.tsx", "Button"))({ controls: {} });
const skip = () => null;
const stop = () => assert.fail("unexpected non-read operation");
const t = (source, params = {}) => source.replace(/\{(\w+)\}/g, (_, key) => String(params[key]));
const css = new Proxy({}, { get: (_, key) => String(key) });
const walk = node => node?.props ? [node, ...Children.toArray(node.props.children).flatMap(walk)] : [];
const flush = () => new Promise(done => setImmediate(done));
const ready = { state: "ready" };
const plugin = [{ id: "fixture.directory", name: "Synthetic directory card", version: "", author: null,
  icon: "data:image/gif;base64,R0lGODlhAQABAAAAACw=", providers: [], resources: [] }];

function setup({ runtime = ready } = {}) {
  const reads = [];
  let current, portsFailure = false, directory;
  // Only lexical, in-memory readers are allowed; no API module or native bridge is loaded.
  const api = new Proxy({
    plugins: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
    pluginRuntime: async () => runtime,
    models: async () => [], calls: async () => [], aliases: async () => [], aliasMetrics: async () => [],
    aliasSettings: async () => null, cursorHarness: async () => null,
    overview: async () => current.getSnapshot().overview,
    observability: async () => ({ detailed: false }),
    ports: async () => {
      if (portsFailure) throw new Error("fixture unrelated ports read failure");
      return { proxy_port: 0, service_port: 0 };
    },
    tokenPricing: async () => ({ global: current.getSnapshot().pricing, models: [] }),
    channels: async () => ({ channels: [], selection: { mode: "all" } }),
  }, { get: (o, key) => {
    assert(Object.hasOwn(o,key), "non-read API access forbidden: " + String(key));
    return o[key];
  } });
  const { appStore, pluginListStatus } = loadStore({
    api, t, useSyncExternalStore, isThemeId: () => false, applyTheme: stop,
    reconcileAddMethodPresence, reconcilePluginModelAuthority, reconcileModelTestScopes,
  });
  current = appStore;
  const Page = loadPage({
    t, styles: css, api, appStore, pluginListStatus, pluginText: stop,
    packagedDesktop: false, useAppStore: appStore.getSnapshot, useI18n: () => ({ locale: "zh-CN" }),
    useEffect, useRef, useState, useKeepAliveContext: () => ({ active: true, _cacheKey: undefined }), useMessage: () => stop, Button,
    DestructiveConfirm: skip, PageActions: skip, PluginInstallAction: skip, Modal: skip,
    ActionMenu: stop, TruncatedButton: stop, PluginAddPanel: stop, PluginSettingsPanel: stop, PluginBatchAction: stop,
    PageContent: ({ sections }) => { directory = sections[0].content; return createElement("main", {}, directory); },
    Card: ({ children }) => createElement("article", {}, children),
  });
  function view() {
    const html = renderToStaticMarkup(createElement(Page));
    assert(directory);
    return html;
  }
  function retry() {
    const cards = walk(directory).find(node => node.type?.name === "PluginCards");
    const item = walk(cards.type(cards.props)).find(node => node.type === Button && node.props.children === "刷新");
    assert(item, "the real directory must offer a read-only Refresh");
    return Button(item.props);
  }
  return { appStore, pluginListStatus, reads, view, retry, failPorts: () => { portsFailure = true; } };
}

test("ready runtime: first pending, failed, single Retry, and neutral confirmed 200 [] are distinct", async () => {
  const f = setup();
  const activation = f.appStore.refreshPluginRuntime();
  await flush();
  assert.equal(f.reads.length,1);
  assert.match(f.view(), /role="status">正在加载…/);
  assert.doesNotMatch(f.view(), /还没有安装插件|暂无数据/);
  f.reads[0].reject(new Error("fixture failed list"));
  await activation;
  assert.match(f.view(), /role="alert">来源不可用/);
  assert.doesNotMatch(f.view(), /fixture failed list|还没有安装插件|暂无数据/);
  const action = f.retry();
  assert.equal(action.type,"button");
  assert.notEqual(action.props.disabled,true);
  assert.equal(action.props["aria-label"],"刷新: 插件配置");
  action.props.onClick();
  action.props.onClick();
  assert.equal(f.reads.length,2,"the second stale button callback must not start a duplicate GET");
  assert.match(f.view(), /正在加载…/);
  f.reads[1].resolve([]);
  await flush();
  const confirmed = f.view();
  assert.match(confirmed, /暂无数据/);
  assert.doesNotMatch(confirmed, /还没有安装插件|正在加载…|来源不可用/);
  assert.equal(f.appStore.getSnapshot().error,null);
});

test("old cards and unrelated global settings errors survive a new directory read failure", async () => {
  const f = setup();
  const initial = f.appStore.refreshPluginRuntime();
  await flush();
  f.reads[0].resolve(plugin);
  await initial;
  assert.match(f.view(), /Synthetic directory card/);

  f.failPorts();
  const aggregate = f.appStore.refresh();
  await aggregate;
  assert.equal(f.appStore.getSnapshot().error,"fixture unrelated ports read failure");
  assert.match(f.view(), /Synthetic directory card/);
  f.reads[1].reject(new Error("fixture list source unavailable"));
  await flush();
  assert.equal(f.appStore.getSnapshot().error,"fixture unrelated ports read failure");
  assert.equal(f.appStore.getSnapshot().pluginRuntime,ready);
  assert.equal(f.appStore.getSnapshot().plugins,plugin);
  assert.match(f.view(), /来源不可用/);
  assert.match(f.view(), /Synthetic directory card/);
});

test("an older successful read cannot erase the latest unavailable state and last confirmed cards", async () => {
  const f = setup();
  const initial = f.appStore.refreshPluginRuntime();
  await flush();
  f.reads[0].resolve(plugin);
  await initial;
  const old=f.appStore.refreshPlugins();
  const latest=f.appStore.refreshPlugins();
  f.reads[2].reject(new Error("fixture latest failed"));
  await latest;
  f.reads[1].resolve([]);
  await old;
  assert.equal(f.appStore.getSnapshot().plugins,plugin);
  assert.match(f.view(), /来源不可用/);
  assert.match(f.view(), /Synthetic directory card/);
});

test("the uninitialized runtime retains its original gate, with no directory read", async () => {
  const f = setup({ runtime: { state: "uninitialized" } });
  await f.appStore.refreshPluginRuntime();
  assert.equal(f.reads.length,0);
  assert.match(f.view(), /初始化插件/);
  assert.doesNotMatch(f.view(), /来源不可用|暂无数据|还没有安装插件/);
});

test("the read-status accessor leaves a live pending read alone but settles an obsolete read epoch", () => {
  const f = setup();
  assert.equal(f.pluginListStatus(f.appStore.getSnapshot().pluginListRead),"pending");
  // Compare plain immutable read records; no runtime action or destructive event.
  assert.equal(f.pluginListStatus({ status:"pending", generation:-1, previous:"ready" }),"ready");
  assert.equal(f.pluginListStatus({ status:"pending", generation:-1, previous:null }),"unavailable");
});
