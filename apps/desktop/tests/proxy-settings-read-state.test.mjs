import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Children, Fragment, createElement, useId } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";

const src = new URL("../src/", import.meta.url);
async function load(file, name) {
  const original = await readFile(new URL(file, src), "utf8");
  const { code } = await transformWithOxc(original, file, { jsx: { runtime: "classic", pragma: "el", pragmaFrag: "fragment" } });
  const body = code.replace(/^import [^;]+;\s*$/gm, "").replace(/^export (function|const) /gm, "$1 ");
  assert.doesNotMatch(body, /^(import|export)\s/m);
  return deps => Function("el", "fragment", ...Object.keys(deps), body + "\nreturn " + name)(createElement, Fragment, ...Object.values(deps));
}
const loadPage = await load("features/settings/SettingsPage.tsx", "SettingsPage");
const loadCard = await load("features/settings/ProxySettingsCard.tsx", "ProxySettingsCard");
const loadLocale = await load("i18n/runtime.ts", "({t,setRuntimeLocale})");
const Button = (await load("shared/ui/Button.tsx", "Button"))({ controls: {} });
const TextInput = (await load("shared/ui/FormControls.tsx", "TextInput"))({ styles: {} });
const dictionaries = Object.fromEntries(await Promise.all(
  [["zhCN", "zh-CN"], ["enUS", "en-US"], ["ptBR", "pt-BR"], ["ruRU", "ru-RU"]].map(async ([key, locale]) => [
    key, JSON.parse(await readFile(new URL("i18n/locales/" + locale + ".json", src), "utf8")),
  ])
));
const denied = () => assert.fail("unexpected service, native setting write, or side effect");
const leaf = () => null;
const walk = node => node?.props ? [node, ...Children.toArray(node.props.children).flatMap(walk)] : [];
const TitledCard = ({ title, action, children }) => createElement("section", {}, createElement("h2", {}, title), action, children);
const held = new Promise(() => {});
const flush = () => new Promise(done => setImmediate(done));
const confirmed = (address = "") => ({ mode: address ? "custom" : "default", address, auth_enabled: false, username: "", has_password: false });
const original = "http://original.invalid:7070";
const edited = "http://unsaved.invalid:7080";
const remote = "http://reread.invalid:7090";

function scheduler() {
  const slots = [], effects = new Map(), queue = [];
  let index = 0;
  const equal = (prev, deps) => prev?.length === deps.length && deps.every((x, i) => Object.is(x, prev[i]));
  function useState(initial) {
    const i = index++;
    if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
    return [slots[i], next => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
  }
  function cleanup() {
    for (const effect of effects.values()) { effect.clean?.(); effect.clean = undefined; }
  }
  return {
    useState, useRef: initial => useState(() => ({ current: initial }))[0],
    useCallback(fn, deps) {
      const i = index++;
      if (!equal(slots[i]?.deps, deps)) slots[i] = { deps, fn };
      return slots[i].fn;
    },
    useEffect(run, deps) {
      const i = index++, prior = effects.get(i);
      if (equal(prior?.deps, deps)) return;
      const active = { run, deps };
      effects.set(i, active);
      queue.push(() => { prior?.clean?.(); active.clean = run(); });
    },
    render(Page) {
      index = 0;
      const tree = Page();
      for (const run of queue.splice(0)) run();
      return tree;
    },
    replay() {
      cleanup();
      for (const effect of effects.values()) effect.clean = effect.run();
    },
  };
}
function fixture(locale = "zh-CN") {
  const { t, setRuntimeLocale } = loadLocale(dictionaries);
  setRuntimeLocale(locale);
  const schedulerState = scheduler();
  const reads = [], notices = [];
  let writes = 0;
  const message = msg => notices.push(msg);
  const api = new Proxy({
    statisticsStorage: () => held, compactionSettings: () => held, tabSettings: () => held,
    proxySettings: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
    setProxySettings: () => { writes++; return denied(); },
  }, { get: (target, key) => target[key] ?? denied });
  const leaves = Object.fromEntries(["PageContent", "LegacyModelImport", "ConversationStorageRow", "AppLifecycleSettingsCard", "CursorPromptsCard", "CommitSettingsCard",
    "CompactionSettingsCard", "AppApiSettingsCard", "ImageGenerationSettingsCard", "ExternalApiSettingsCard", "ExploreSettingsCard",
    "PricingSettingsCard", "TabSettingsCard", "DestructiveConfirm", "FormField", "Select", "Checkbox"].map(name => [name, leaf]));
  const cardBindings = { t, styles: {}, TitledCard, Button, TextInput, Select: leaf, Checkbox: leaf };
  const ProxySettingsCard = loadCard({ ...cardBindings, useId });
  const cardForActions = loadCard({ ...cardBindings, useId: () => "fixture-proxy" });
  const Page = loadPage({
    ...leaves, ...schedulerState, Button, TextInput, ProxySettingsCard, TitledCard, api, appStore: {},
    useKeepAliveContext: () => ({ active: true, _cacheKey: "" }),
    useManualSettingsRefreshRevision: () => 0,
    t, styles: {}, themeOptions: [{ id: "system" }], parseCompactionInteger: denied,
    window: { location: { href: "https://fixture.invalid/settings" } },
    useAppApiSettings: () => ({}), useImageGenerationSettings: () => ({}), useMessage: () => message,
    useI18n: () => ({ preference: "system", locale }),
    UNCONFIRMED_PORT_SETTINGS: { proxy_port: 0, service_port: 0 },
    useAppStore: () => ({ busy: false, detailed: null, ports: { proxy_port: 0, service_port: 0 }, theme: "system", themeSaving: false }),
  });
  return {
    reads, notices, writes: () => writes, replay: schedulerState.replay,
    view() {
      const app = schedulerState.render(Page);
      const card = walk(app.props.sections[0].content).find(x => x.type === ProxySettingsCard);
      assert(card);
      const view = cardForActions(card.props);
      const actions = walk(view.props.action).filter(node => node.type === "button" || node.type === Button)
        .map(node => node.type === Button ? Button(node.props) : node);
      const address = walk(view).find(node => node.type === TextInput && node.props.placeholder === "http://127.0.0.1:7890");
      return { html: renderToStaticMarkup(card), actions, address,
        edit: actions.find(x => x.props.children === t("编辑")), retry: actions.find(x => x.props.children === t("刷新")),
        cancel: actions.find(x => x.props.children === t("取消")) };
    },
  };
}
function assertUnknown(view, label = "来源不可用", retryName = "刷新: 代理设置") {
  assert.ok(view.html.includes('role="alert">' + label));
  assert.equal(view.retry?.type, "button");
  assert.equal(view.retry.props["aria-label"], retryName);
  assert.notEqual(view.retry.props.disabled, true);
}
function checkAddress(view, expected) {
  assert.equal(view.address?.props.value, expected);
  assert(view.html.includes('value="' + expected + '"'));
}
async function editKnown(f, value = original) {
  f.view();
  f.reads[0].resolve(confirmed(value));
  await flush();
  const ready = f.view();
  assert.equal(ready.edit.props.disabled, false);
  ready.edit.props.onClick();
  const editor = f.view();
  checkAddress(editor, value);
  editor.address.props.onChange({ target: { value: edited } });
  checkAddress(f.view(), edited);
}

test("initial pending is disabled; a confirmed default value enables ordinary Edit without a Retry", async () => {
  const f = fixture();
  assert.equal(f.view().edit.props.disabled, true);
  assert.match(f.view().html, /加载中…/);
  f.reads[0].resolve(confirmed());
  await flush();
  const ready = f.view();
  assert.match(ready.html, />默认</);
  assert.equal(ready.edit.props.disabled, false);
  assert.equal(ready.retry, undefined);
  assert.deepEqual(f.notices, []);
  assert.equal(f.writes(), 0);
});

test("first read failure exposes a named Retry; repeated clicks only read once and recovery enables the confirmed draft", async () => {
  const f = fixture();
  f.view();
  f.reads[0].reject(new Error("fixture proxy read failed"));
  await flush();
  const failed = f.view();
  assertUnknown(failed);
  assert.doesNotMatch(failed.html, /加载中…/);
  failed.retry.props.onClick();
  failed.retry.props.onClick();
  assert.equal(f.reads.length, 2);
  const pending = f.view();
  assert.match(pending.html, /加载中…/);
  assert.equal(pending.edit.props.disabled, true);
  assert.equal(pending.retry, undefined);
  f.reads[1].resolve(confirmed(remote));
  await flush();
  const ready = f.view();
  assert.equal(ready.edit.props.disabled, false);
  assert.equal(ready.retry, undefined);
  ready.edit.props.onClick();
  checkAddress(f.view(), remote);
  assert.equal(f.writes(), 0);
  assert.deepEqual(f.notices, ["fixture proxy read failed"]);
});

test("failed reread preserves previously confirmed settings and an unsaved editor; Cancel and Edit stay normal", async () => {
  const f = fixture();
  await editKnown(f);
  f.replay();
  assert.equal(f.reads.length, 2);
  f.reads[1].reject(new Error("fixture proxy reread failed"));
  await flush();
  const editor = f.view();
  checkAddress(editor, edited);
  assert.doesNotMatch(editor.html, /来源不可用|加载中…/);
  editor.cancel.props.onClick();
  const summary = f.view();
  assert(summary.html.includes(original));
  assert.equal(summary.edit.props.disabled, false);
  summary.edit.props.onClick();
  checkAddress(f.view(), original);
  assert.deepEqual(f.notices, ["fixture proxy reread failed"]);
  assert.equal(f.writes(), 0);
});

test("successful reread updates the confirmed summary without replacing the current draft; re-edit uses the new confirmed value", async () => {
  const f = fixture();
  await editKnown(f);
  f.replay();
  f.reads[1].resolve(confirmed(remote));
  await flush();
  const editor = f.view();
  checkAddress(editor, edited);
  editor.cancel.props.onClick();
  const summary = f.view();
  assert(summary.html.includes(remote));
  summary.edit.props.onClick();
  checkAddress(f.view(), remote);
  assert.equal(f.writes(), 0);
});

test("obsolete success cannot replace a newer confirmed proxy setting after effect replay", async () => {
  const f = fixture();
  f.view();
  f.replay();
  f.reads[1].resolve(confirmed(remote));
  await flush();
  f.reads[0].resolve(confirmed(original));
  await flush();
  const ready = f.view();
  assert(ready.html.includes(remote));
  assert(!ready.html.includes(original));
  assert.equal(f.writes(), 0);
});

test("obsolete failure cannot alert or stop a newer in-flight proxy read", async () => {
  const f = fixture();
  f.view();
  f.replay();
  f.reads[0].reject(new Error("fixture obsolete proxy read failed"));
  await flush();
  assert.deepEqual(f.notices, []);
  assert.match(f.view().html, /加载中…/);
  assert.equal(f.view().retry, undefined);
  f.reads[1].resolve(confirmed(remote));
  await flush();
  assert.match(f.view().html, /reread\.invalid/);
  assert.equal(f.writes(), 0);
});

test("first-read failure and its named Retry use the four existing translations", async () => {
  for (const [locale, error, retry] of [
    ["zh-CN", "来源不可用", "刷新: 代理设置"], ["en-US", "Source unavailable", "Refresh: Proxy settings"],
    ["pt-BR", "Origem indisponível", "Atualizar: Configurações de proxy"],
    ["ru-RU", "Источник недоступен", "Обновить: Настройки прокси"],
  ]) {
    const f = fixture(locale);
    f.view();
    f.reads[0].reject(new Error("fixture localized proxy read failed"));
    await flush();
    assertUnknown(f.view(), error, retry);
    assert.equal(f.writes(), 0);
  }
});
