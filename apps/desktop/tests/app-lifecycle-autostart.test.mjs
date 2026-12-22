import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Children, Fragment, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";

const src = new URL("../src/", import.meta.url);
const styles = Object.freeze({});
const flush = () => new Promise(done => setImmediate(done));

async function load(file, exported) {
  const source = await readFile(new URL(file, src), "utf8");
  const { code } = await transformWithOxc(source, file, {
    jsx: { runtime: "classic", pragma: "element", pragmaFrag: "fragment" },
  });
  const body = code.replace(/^import [^;]+;\s*$/gm, "").replace(/^export (function|const) /gm, "$1 ");
  assert.doesNotMatch(body, /^(?:import|export)\s/m);
  return bindings => Function("element", "fragment", ...Object.keys(bindings), body + "\nreturn " + exported)(
    createElement, Fragment, ...Object.values(bindings)
  );
}

const Switch = (await load("shared/ui/Switch.tsx", "Switch"))({ styles });
const Button = (await load("shared/ui/Button.tsx", "Button"))({ controls: styles });
const loadCard = await load("features/settings/AppLifecycleSettingsCard.tsx", "AppLifecycleSettingsCard");
const dictionaries = Object.fromEntries(await Promise.all(
  ["zh-CN", "en-US", "pt-BR", "ru-RU"].map(async locale => [
    locale, JSON.parse(await readFile(new URL("i18n/locales/" + locale + ".json", src), "utf8")),
  ])
));
const loadI18n = await load("i18n/runtime.ts", "({ t, setRuntimeLocale })");

// The actual Card, Switch, Button, translations, and React markup are used. Only
// explicit hook/effect scheduling and the native bindings are simulated.
function setupHooks() {
  const state = [], effects = new Map(), queued = [];
  let index = 0;
  const equal = (a, b) => a?.length === b.length && b.every((v, i) => Object.is(a[i], v));
  function useState(initial) {
    const i = index++;
    if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
    return [state[i], next => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
  }
  function useCallback(fn, deps) {
    const i = index++;
    if (!equal(state[i]?.deps, deps)) state[i] = { fn, deps };
    return state[i].fn;
  }
  function useEffect(run, deps) {
    const i = index++;
    const previous = effects.get(i);
    if (equal(previous?.deps, deps)) return;
    const next = { run, deps };
    effects.set(i, next);
    queued.push(() => { previous?.cleanup?.(); next.cleanup = run(); });
  }
  function cleanup() {
    for (const effect of effects.values()) {
      effect.cleanup?.();
      effect.cleanup = undefined;
    }
  }
  return {
    useState, useRef: initial => useState(() => ({ current: initial }))[0], useCallback, useEffect,
    render(Card) {
      index = 0;
      const tree = Card();
      for (const run of queued.splice(0)) run();
      return tree;
    },
    replayMount() {
      cleanup();
      for (const effect of effects.values()) effect.cleanup = effect.run();
    },
    cleanup,
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const walk = node => node?.props ? [node, ...Children.toArray(node.props.children).flatMap(walk)] : [];
const abort = () => assert.fail("Unrelated desktop side effect");

function fixture({ native = true, locale = "zh-CN", dock = false } = {}) {
  const hooks = setupHooks();
  const reads = [], writes = [], notifications = [];
  const { t, setRuntimeLocale } = loadI18n({
    zhCN: dictionaries["zh-CN"], enUS: dictionaries["en-US"],
    ptBR: dictionaries["pt-BR"], ruRU: dictionaries["ru-RU"],
  });
  setRuntimeLocale(locale);
  const message = text => notifications.push(text);
  const Card = loadCard({
    ...hooks, styles, t, Switch, Button, useMessage: () => message,
    TitledCard: ({ title, children }) => createElement("section", {}, createElement("h2", {}, title), children),
    hasNativeAppLifecycle: () => native, hasDockVisibilitySetting: () => dock, hasQuitSetting: () => false, quitApp: abort,
    readAutostart: () => {
      const next = deferred();
      reads.push(next);
      return next.promise;
    },
    writeAutostart: enabled => {
      const next = { ...deferred(), enabled };
      writes.push(next);
      return next.promise;
    },
    currentAppVersion: async () => "0.fixture",
    readDesktopSettings: async () => ({ silent_start: true, show_dock_icon: true }),
    writeDockIconVisibility: abort, writeSilentStart: abort,
    updateStore: { check: abort, install: abort },
    useUpdateStore: () => ({ availableVersion: null, checking: false, installing: false }),
  });
  return {
    reads, writes, notifications, replayMount: hooks.replayMount, cleanup: hooks.cleanup,
    view() {
      const tree = hooks.render(Card);
      const row = walk(Children.toArray(tree.props.children)[0]);
      const control = row.find(node => node.type === Switch);
      const input = control && Switch(control.props);
      const retry = row.find(node => node.type === Button);
      return {
        html: renderToStaticMarkup(tree),
        input, retry: retry && Button(retry.props),
        retries: walk(tree).filter(node => node.type === Button && node.props.children === t("刷新"))
          .map(node => Button(node.props)),
        error: row.find(node => node.props.role === "alert")?.props.children,
        status: row.find(node => node.props.role === "status")?.props.children,
        toggle() {
          assert.equal(input?.type, "button");
          assert.equal(input.props.disabled, false);
          input.props.onClick({ defaultPrevented: false });
        },
      };
    },
  };
}

function checkSwitch(view, checked, disabled = false) {
  assert.equal(view.input?.type, "button");
  assert.equal(view.input.props.role, "switch");
  assert.equal(view.input.props["aria-checked"], checked);
  assert.equal(view.input.props.disabled, disabled);
}
function checkUnknown(view, error = "来源不可用", retry = "刷新") {
  assert.equal(view.input, undefined, "an unread value must not be exposed as an OFF switch");
  assert.equal(view.error, error);
  assert.equal(view.retry?.type, "button");
  assert.equal(view.retry.props.children, retry);
  assert.notEqual(view.retry.props.disabled, true);
}

test("first native read failure is not OFF; a keyboard-ready Retry reads once and unlocks only after confirmation", async context => {
  const f = fixture();
  context.after(f.cleanup);
  const loading = f.view();
  assert.equal(f.reads.length, 1);
  f.reads[0].reject(new Error("fixture initial read failed"));
  await flush();
  const unknown = f.view();
  checkUnknown(unknown);
  assert.equal(loading.input, undefined);
  assert.equal(loading.status, "加载中…");
  assert.match(unknown.html, /role="alert">来源不可用<\/small>/);
  assert.deepEqual(f.notifications, ["fixture initial read failed"]);
  assert.equal(f.reads.length, 1);
  unknown.retry.props.onClick();
  unknown.retry.props.onClick();
  assert.equal(f.reads.length, 2);
  assert.equal(f.view().input, undefined);
  assert.equal(f.writes.length, 0);
  f.reads[1].resolve(true);
  await flush();
  const ready = f.view();
  checkSwitch(ready, true);
  assert.match(ready.html, /aria-label="静默启动"/);
  assert.equal(ready.retry, undefined);
  assert.equal(f.writes.length, 0);
});

test("confirmed OFF is editable; write stays locked through readback, and only verified matching state is successful", async context => {
  const f = fixture();
  context.after(f.cleanup);
  f.view();
  f.reads[0].resolve(false);
  await flush();
  const off = f.view();
  checkSwitch(off, false);
  assert.doesNotMatch(off.html, /aria-label="静默启动"/);
  off.toggle();
  off.toggle();
  assert.deepEqual(f.writes.map(call => call.enabled), [true]);
  assert.equal(f.reads.length, 1);
  checkSwitch(f.view(), false, true);
  f.writes[0].resolve();
  await flush();
  checkSwitch(f.view(), false, true);
  assert.equal(f.reads.length, 2);
  f.reads[1].resolve(false);
  await flush();
  const mismatch = f.view();
  checkSwitch(mismatch, false);
  assert.deepEqual(f.notifications, ["保存失败"]);
  mismatch.toggle();
  f.writes[1].resolve();
  await flush();
  f.reads[2].resolve(true);
  await flush();
  checkSwitch(f.view(), true);
  assert.deepEqual(f.notifications, ["保存失败", "已开启开机启动"]);
});

test("failed update or failed readback is unknown, and Retry never repeats the update", async context => {
  const f = fixture();
  context.after(f.cleanup);
  f.view();
  f.reads[0].resolve(false);
  await flush();
  f.view().toggle();
  f.writes[0].reject(new Error("fixture native write failed"));
  await flush();
  assert.equal(f.reads.length, 1);
  let unknown = f.view();
  checkUnknown(unknown);
  unknown.retry.props.onClick();
  f.reads[1].resolve(false);
  await flush();
  f.view().toggle();
  f.writes[1].resolve();
  await flush();
  f.reads[2].reject(new Error("fixture readback failed"));
  await flush();
  unknown = f.view();
  checkUnknown(unknown);
  unknown.retry.props.onClick();
  f.reads[3].resolve(true);
  await flush();
  checkSwitch(f.view(), true);
  assert.deepEqual(f.writes.map(call => call.enabled), [true, true]);
  assert.deepEqual(f.notifications, ["fixture native write failed", "fixture readback failed"]);
});

test("late success from a disposed initial read cannot reverse a newer read and a confirmed user selection", async context => {
  const f = fixture();
  context.after(f.cleanup);
  f.view();
  f.replayMount();
  assert.equal(f.reads.length, 2);
  f.reads[1].resolve(true);
  await flush();
  f.view().toggle();
  assert.deepEqual(f.writes.map(call => call.enabled), [false]);
  f.writes[0].resolve();
  await flush();
  f.reads[2].resolve(false);
  await flush();
  f.reads[0].resolve(true);
  await flush();
  checkSwitch(f.view(), false);
  assert.deepEqual(f.notifications, ["已关闭开机启动"]);
});

test("obsolete failure neither notifies nor clears an in-flight current read", async context => {
  const f = fixture();
  context.after(f.cleanup);
  f.view();
  f.replayMount();
  f.reads[0].reject(new Error("fixture obsolete error"));
  await flush();
  assert.deepEqual(f.notifications, []);
  const pending = f.view();
  assert.equal(pending.input, undefined);
  assert.equal(pending.status, "加载中…");
  assert.equal(pending.retry, undefined);
  assert.equal(f.reads.length, 2);
  f.reads[1].resolve(false);
  await flush();
  checkSwitch(f.view(), false);
});

test("Web stays disabled with no native autostart request, retry or silent-start control", async context => {
  const f = fixture({ native: false });
  context.after(f.cleanup);
  const initial = f.view();
  checkSwitch(initial, false, true);
  f.replayMount();
  await flush();
  const current = f.view();
  checkSwitch(current, false, true);
  assert.equal(current.error, undefined);
  assert.equal(current.status, undefined);
  assert.equal(current.retry, undefined);
  assert.doesNotMatch(current.html, /aria-label="静默启动"/);
  assert.equal(f.reads.length, 0);
  assert.equal(f.writes.length, 0);
});

test("unknown and Retry use the existing localized messages in all four supported locales", async () => {
  for (const [locale, status, retry] of [
    ["zh-CN", "来源不可用", "刷新"],
    ["en-US", "Source unavailable", "Refresh"],
    ["pt-BR", "Origem indisponível", "Atualizar"],
    ["ru-RU", "Источник недоступен", "Обновить"],
  ]) {
    const f = fixture({ locale });
    try {
      f.view();
      f.reads[0].reject(new Error("fixture localized read failed"));
      await flush();
      checkUnknown(f.view(), status, retry);
    } finally {
      f.cleanup();
    }
  }
});

test("return waits for the already issued SET, then reads committed state before permitting a new edit", async context => {
  const f = fixture();
  context.after(f.cleanup);
  let stored = false;
  f.view();
  f.reads[0].resolve(stored);
  await flush();
  f.view().toggle(); // Start one SET ON; the simulated OS has not saved it yet.
  assert.deepEqual(f.writes.map(call => call.enabled), [true]);
  f.replayMount();
  const readsBeforeSetSettles = f.reads.length;
  if (f.reads[1]) f.reads[1].resolve(stored); // A premature GET reads the old OFF value.
  await flush();
  const whileWaiting = f.view();
  stored = true;
  f.writes[0].resolve();
  await flush();
  assert.equal(f.reads.length, 2);
  f.reads[1].resolve(stored); // A correctly ordered GET sees the committed ON value.
  await flush();
  const ready = f.view();
  checkSwitch(ready, true);
  assert.equal(readsBeforeSetSettles, 1, "no GET can overtake the setter after effect replay");
  assert.equal(whileWaiting.input, undefined);
  assert.equal(whileWaiting.status, "加载中…");
  assert.deepEqual(f.notifications, [], "do not revive the old lifecycle's save notice");

  ready.toggle();
  assert.deepEqual(f.writes.map(call => call.enabled), [true, false]);
  stored = false;
  f.writes[1].resolve();
  await flush();
  f.reads[2].resolve(stored);
  await flush();
  checkSwitch(f.view(), false);
  assert.deepEqual(f.notifications, ["已关闭开机启动"]);
});

test("a returning view reads even when the pending old SET fails, with no obsolete notice or duplicate SET", async context => {
  const f = fixture();
  context.after(f.cleanup);
  f.view();
  f.reads[0].resolve(false);
  await flush();
  f.view().toggle();
  f.replayMount();
  f.replayMount(); // A second interruption while waiting must replace the first reader.
  assert.equal(f.reads.length, 1, "both resumed views must wait for the same SET");
  checkNoControl(f.view());
  f.writes[0].reject(new Error("fixture delayed obsolete SET failed"));
  await flush();
  assert.deepEqual(f.notifications, []);
  assert.equal(f.reads.length, 2);
  checkNoControl(f.view());
  f.reads[1].resolve(false);
  await flush();
  checkSwitch(f.view(), false);
  assert.deepEqual(f.writes.map(call => call.enabled), [true]);
  assert.deepEqual(f.notifications, []);
});

function checkNoControl(view) {
  assert.equal(view.input, undefined);
  assert.equal(view.retry, undefined);
  assert.equal(view.status, "加载中…");
}

test("return reads immediately if the SET already finished, even when its prior readback is held", async context => {
  const f = fixture();
  context.after(f.cleanup);
  f.view();
  f.reads[0].resolve(false);
  await flush();
  f.view().toggle();
  f.writes[0].resolve();
  await flush();
  assert.equal(f.reads.length, 2);
  f.replayMount();
  assert.equal(f.reads.length, 3, "do not wait for the disposed lifecycle's obsolete GET");
  f.reads[2].resolve(true);
  await flush();
  checkSwitch(f.view(), true);
  f.reads[1].resolve(false);
  await flush();
  checkSwitch(f.view(), true);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.notifications, []);
});

test("the read-only Refresh is named for Launch at login in all locales", async () => {
  for (const [locale, retry, name] of [
    ["zh-CN", "刷新", "开机启动"],
    ["en-US", "Refresh", "Launch at login"],
    ["pt-BR", "Atualizar", "Iniciar com o sistema"],
    ["ru-RU", "Обновить", "Запуск при входе"],
  ]) {
    const f = fixture({ locale });
    try {
      f.view();
      f.reads[0].reject(new Error("fixture autostart unavailable"));
      await flush();
      const failed = f.view();
      assert.equal(failed.retries.length, 1);
      assert.ok(failed.retries.every(button => button.props.children === retry));
      assert.equal(failed.retry.props["aria-label"], retry + ": " + name);
      assert.equal(failed.retries.filter(button => button.props["aria-label"] === retry + ": " + name).length, 1);
    } finally {
      f.cleanup();
    }
  }
});

test("the original version, Dock, silent-start and updater rendering still work as controls", async context => {
  const f = fixture({ dock: true });
  context.after(f.cleanup);
  f.view();
  f.reads[0].resolve(true);
  await flush();
  const ready = f.view();
  assert.match(ready.html, /当前版本 0\.fixture/);
  assert.match(ready.html, />检查更新<\/button>/);
  for (const label of ["静默启动", "在 Dock 栏显示"]) {
    const markup = [...ready.html.matchAll(/<button\b[^>]*>/g)].map(match => match[0])
      .find(button => button.includes('aria-label="' + label + '"'));
    assert(markup, label);
    assert.match(markup, /aria-checked="true"/);
    assert.doesNotMatch(markup, / disabled=/);
  }
  assert.equal(f.writes.length, 0);
});
