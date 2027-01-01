import { setNumberFormatLocale } from "../src/shared/utils/numberFormat.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Children, Fragment, createElement, forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";

const source = new URL("../src/", import.meta.url);
async function load(file, names) {
  const input = await readFile(new URL(file, source), "utf8");
  const { code } = await transformWithOxc(input, file, { jsx: { runtime: "classic", pragma: "el", pragmaFrag: "fragment" } });
  const script = code.replace(/^import [^;]+;\s*$/gm, "").replace(/^export (function|const) /gm, "$1 ");
  assert.doesNotMatch(script, /^(?:import|export)\s/m);
  return deps => Function("el", "fragment", ...Object.keys(deps), script + "\nreturn " + names)(
    createElement, Fragment, ...Object.values(deps)
  );
}
const loadRuntime = await load("i18n/runtime.ts", "({t, setRuntimeLocale})");
const loadStore = await load("i18n/store.ts", "({initializeI18n, useI18n, setLocalePreference})");
const loadPage = await load("features/settings/SettingsPage.tsx", "SettingsPage");
const loadSelect = await load("shared/ui/Select.tsx", "Select");
const locales = {
  "zh-CN": ["zhCN", "跟随系统", "简体中文", "界面语言"],
  "en-US": ["enUS", "Use system language", "English", "Display language"],
  "pt-BR": ["ptBR", "Seguir o sistema", "Português (Brasil)", "Idioma da interface"],
  "ru-RU": ["ruRU", "Как в системе", "Русский", "Язык интерфейса"],
};
const dictionaries = Object.fromEntries(await Promise.all(Object.entries(locales).map(async ([locale, [dep]]) =>
  [dep, JSON.parse(await readFile(new URL("i18n/locales/" + locale + ".json", source), "utf8"))]
)));

const walk = node => node?.props ? [node, ...Children.toArray(node.props.children).flatMap(walk)] : [];
const leaf = () => null;
const forbidden = () => assert.fail("unexpected real side effect or popup work");
const mockPageHooks = {
  useState: value => [value, forbidden], useRef: value => ({ current: value }),
  useEffect: () => {}, useCallback: fn => fn,
};
const selectDeps = { Icon: leaf, VirtualList: forbidden, createPortal: forbidden, chevronDownIcon: undefined, styles: {},
  useKeepAliveContext: () => ({ active: false, _cacheKey: "" }) };
const Select = loadSelect({
  ...selectDeps, useEffect, useId, useLayoutEffect, useImperativeHandle, useMemo, useRef, useState, forwardRef,
});
const optionA = { value: "system", label: "System" };
const optionB = { value: "manual", label: "Manual" };
const basicProps = { value: "system", options: [optionA, optionB], ariaLabel: "Select fixture", onChange: forbidden };

function stage(locale) {
  const { t, setRuntimeLocale } = loadRuntime(dictionaries);
  const values = new Map(), writes = [];
  const document = { documentElement: { lang: "" } };
  const window = { location: { href: "https://fixture.invalid/settings" },
    addEventListener: event => assert.equal(event, "languagechange") };
  const localStorage = { getItem: k => values.get(k) ?? null,
    setItem: (k, v) => { writes.push([k, v]); values.set(k, v); },
    removeItem: k => values.delete(k) };
  const i18n = loadStore({ document, window, navigator: { languages: [locale] }, localStorage,
    useSyncExternalStore: (_, get) => get(), setNumberFormatLocale, setRuntimeLocale });
  i18n.initializeI18n();
  const TitledCard = ({ title, children }) => createElement("section", {}, createElement("h2", {}, title), children);
  const leafNames = ["PageContent", "LegacyModelImport", "ConversationStorageRow", "AppLifecycleSettingsCard", "CursorPromptsCard", "CommitSettingsCard",
    "CompactionSettingsCard", "AppApiSettingsCard", "ImageGenerationSettingsCard", "ExternalApiSettingsCard", "ExploreSettingsCard",
    "PricingSettingsCard", "ProxySettingsCard", "TabSettingsCard", "Button", "Checkbox", "DestructiveConfirm", "FormField", "TextInput"];
  const SettingsPage = loadPage({
    ...Object.fromEntries(leafNames.map(name => [name, leaf])),
    ...mockPageHooks, ...i18n, t, Select, TitledCard, styles: {}, window,
    useKeepAliveContext: () => ({ active: true, _cacheKey: "" }),
    useManualSettingsRefreshRevision: () => 0,
    api: new Proxy({}, { get: forbidden }), appStore: new Proxy({}, { get: forbidden }),
    UNCONFIRMED_PORT_SETTINGS: { proxy_port: 0, service_port: 0 },
    useAppStore: () => ({ busy: false, detailed: null, ports: { proxy_port: 0, service_port: 0 }, theme: "system", themeSaving: false }),
    useAppApiSettings: () => ({}), useImageGenerationSettings: () => ({}), useMessage: () => forbidden,
    parseCompactionInteger: forbidden, themeOptions: [{ id: "system" }],
  });
  return {
    writes,
    view() {
      const nodes = walk(SettingsPage().props.sections[0].content);
      const card = nodes.find(x => x.type === TitledCard && x.props.title === t("语言"));
      const control = walk(card).find(x => x.type === Select);
      const otherControl = nodes.find(x => x.type === Select && x.props.ariaLabel === t("清理范围"));
      assert(control);
      assert(otherControl);
      return { html: renderToStaticMarkup(card), control, otherControl, effectiveLocale: document.documentElement.lang };
    },
  };
}

const attr = (markup, name) => markup.match(new RegExp("(?:^|\\s)" + name + '="([^"]*)"'))?.[1];
const buttonsIn = html => [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(match => match[0]);
function closedButton(markup) {
  assert(markup?.startsWith("<button"));
  const head = markup.slice(0, markup.indexOf(">"));
  assert.equal(attr(head, "aria-expanded"), "false");
  assert.equal(attr(head, "aria-controls"), undefined);
  const visible = [...markup.matchAll(/(<span(?:\s[^>]*)?>)([^<]+)<\/span>/g)].map(match => (
    { id: attr(match[1], "id"), text: match[2] }
  ));
  assert.equal(visible.length, 1);
  return { label: attr(head, "aria-label"), describedBy: attr(head, "aria-describedby"), visible: visible[0] };
}

for (const [locale, [, systemLabel, manualLabel, name]] of Object.entries(locales)) {
  test(locale + ": the closed language button keeps its name and describes its actual displayed preference", () => {
    const f = stage(locale);
    const system = f.view();
    assert.equal(system.control.props.value, "system");
    system.control.props.onChange(locale);
    const manual = f.view();
    assert.deepEqual(f.writes, [["cursor-byok.locale", locale]]);
    assert.equal(system.effectiveLocale, manual.effectiveLocale);
    assert.equal(manual.effectiveLocale, locale);

    for (const [view, choice] of [[system, systemLabel], [manual, manualLabel]]) {
      const found = buttonsIn(view.html);
      assert.equal(found.length, 1);
      const button = closedButton(found[0]);
      assert.equal(button.label, name, "preserve the original localized control name");
      assert.equal(button.visible.text, choice);
      assert.ok(button.describedBy, "the focused trigger needs a programmatic value reference");
      assert.equal(button.visible.id, button.describedBy);
      assert.equal(view.html.split('id="' + button.describedBy + '"').length - 1, 1);
    }
  });
}

test("two opted-in triggers rendered in the same actual React root have different visible-label IDs", () => {
  const children = [createElement(Select, { ...basicProps, describeSelectedValue: true }),
    createElement(Select, { ...basicProps, value: "manual", describeSelectedValue: true })];
  const html = renderToStaticMarkup(createElement("div", {}, ...children));
  const result = buttonsIn(html).map(closedButton);
  assert.equal(result.length, 2);
  assert.ok(result[0].describedBy && result[1].describedBy);
  assert.notEqual(result[0].describedBy, result[1].describedBy);
  for (const item of result) {
    assert.equal(item.visible.id, item.describedBy);
    assert.equal(html.split('id="' + item.describedBy + '"').length - 1, 1);
  }
});

test("the existing Settings clear-range consumer keeps its original closed markup without the opt-in", () => {
  const { otherControl } = stage("zh-CN").view();
  assert.equal(otherControl.props.describeSelectedValue, undefined);
  const button = closedButton(buttonsIn(renderToStaticMarkup(otherControl))[0]);
  assert.equal(button.label, "清理范围");
  assert.equal(button.visible.text, "仅清理详细记录");
  assert.equal(button.describedBy, undefined);
  assert.equal(button.visible.id, undefined);
});

test("the original click, arrow and Escape keep open and closed semantics for opt-in and ordinary selects", () => {
  for (const optedIn of [false, true]) {
    const VirtualList = forbidden;
    const slots = [];
    let offset = 0;
    const OpenSelect = loadSelect({
      ...selectDeps, VirtualList, createPortal: node => node, document: { body: {} }, forwardRef,
      useRef: value => ({ current: value }), useLayoutEffect: () => {}, useEffect: () => {},
      useId: () => "fixture-listbox",
      useState(initial) {
        const slot = offset++;
        if (!(slot in slots)) slots[slot] = initial;
        return [slots[slot], next => { slots[slot] = typeof next === "function" ? next(slots[slot]) : next; }];
      },
    });
    function view() {
      offset = 0;
      const props = optedIn ? { ...basicProps, describeSelectedValue: true } : basicProps;
      return Children.toArray(OpenSelect(props).props.children);
    }
    const first = view();
    assert.equal(first.length, 2);
    assert.equal(first[1].props["aria-live"], "polite");
    assert.equal(first[1].props.children, "");
    assert.equal(first[0].props["aria-expanded"], false);
    assert.equal(first[0].props["aria-controls"], undefined);
    if (!optedIn) assert.equal(first[0].props["aria-describedby"], undefined);
    first[0].props.onClick();
    const [opened] = view();
    assert.equal(opened.props["aria-expanded"], true);
    let arrowPrevented = 0;
    opened.props.onKeyDown({ key: "ArrowDown", preventDefault: () => arrowPrevented++ });
    assert.equal(arrowPrevented, 1);

    const [button, popup, feedback] = view();
    assert.equal(feedback.props["aria-live"], "polite");
    assert.equal(feedback.props["aria-atomic"], "true");
    assert.equal(feedback.props.children, `${optionB.label} (2/2)`);
    assert.equal(button.props["aria-expanded"], true);
    assert.equal(button.props["aria-controls"], "fixture-listbox");
    assert.equal(button.props["aria-describedby"], undefined);
    assert.ok(walk(button).every(node => node.props.id === undefined));
    assert.equal(popup.props.role, "listbox");
    assert.equal(popup.props.id, "fixture-listbox");
    assert.equal(popup.props.children.type, VirtualList);
    // The main VirtualList passes the item's index and the original Select uses it for the highlight.
    const rowFor = popup.props.children.props.children;
    const selected = rowFor(optionA, 0);
    const active = rowFor(optionB, 1);
    assert.deepEqual([selected.props["aria-selected"], selected.props["data-active"]], [true, undefined]);
    assert.deepEqual([active.props["aria-selected"], active.props["data-active"]], [false, true]);

    let escapePrevented = 0, escapeStopped = 0;
    button.props.onKeyDown({ key: "Escape", preventDefault: () => escapePrevented++, stopPropagation: () => escapeStopped++ });
    assert.deepEqual([escapePrevented, escapeStopped], [1, 1]);
    const after = view();
    assert.equal(after.length, 2);
    assert.equal(after[1].props["aria-live"], "polite");
    assert.equal(after[1].props.children, "");
    assert.equal(after[0].props["aria-expanded"], false);
    assert.equal(after[0].props["aria-controls"], undefined);
    assert.equal(after[0].props["aria-describedby"], first[0].props["aria-describedby"]);
    assert.equal(walk(after[0]).filter(node => node.type === "span" && node.props.children === "System").length, 1);
  }
});
