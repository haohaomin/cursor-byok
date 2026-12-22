import { isValidOverviewTimestamp } from "../src/features/home/overview/overviewTimestamp.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import vm from "node:vm";
import { transformWithOxc } from "vite";
import { parseTimeInput } from "../src/shared/utils/parseTimeInput.ts";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const filter = "../src/features/home/overview/OverviewTimeRangeFilter.tsx";
const { code } = await transformWithOxc(read(filter), filter, {
  jsx: { runtime: "classic", pragma: "el", pragmaFrag: "frag" },
});
const detach = js => js.replace(/^import [^\n]+;\s*$/gm, "").replace(/^export function /gm, "function ");
const component = detach(code) + "\nOverviewTimeRangeFilter";
const runtime = detach(stripTypeScriptTypes(read("../src/i18n/runtime.ts"))) + "\n({ setRuntimeLocale, t })";
const locales = ["zh-CN", "en-US", "pt-BR", "ru-RU"];
const dictionaries = Object.fromEntries(locales.map((locale, i) => [
  ["zhCN", "enUS", "ptBR", "ruRU"][i], JSON.parse(read("../src/i18n/locales/" + locale + ".json")),
]));
const apply = read("../src/features/home/HomePage.tsx").match(/const resolveCustomRange = \(\) => \{[\s\S]*?const applyCustom = [\s\S]*?\n  \};/)?.[0];
assert(apply);

const nodes = value => Array.isArray(value) ? Array.from(value).flatMap(nodes)
  : value?.type ? [value, ...nodes(value.children)] : [];
const noOp = () => {};
const style = new Proxy({}, { get: (_, prop) => String(prop) });
function view(locale, customStart, customEnd, id = "fake-overview") {
  const lang = vm.runInNewContext(runtime, { ...dictionaries });
  lang.setRuntimeLocale(locale);
  const { t } = lang;
  const Filter = vm.runInNewContext(component, {
    el: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    frag: Symbol("fragment"), t, isValidOverviewTimestamp, styles: style, controls: style,
    useRef: current => ({ current }), useId: () => id, useState: value => [value, noOp],
    useEffect: noOp, useLayoutEffect: noOp, createPortal: node => node, document: { body: {} },
    ModelSelect: noOp, TooltipTrigger: noOp, Icon: noOp, refreshIcon: "",
  });
  const events = [];
  const selectedModels = ["fake-model"];
  const onCustomApply = vm.runInNewContext(apply + "\napplyCustom", {
    appliedTimeText: null, setAppliedTimeText: noOp, isValidOverviewTimestamp,
    parseTimeInput, customStart, customEnd, selectedModels,
    setCustomRange: ({ startMs, endMs }) => events.push(["range", startMs, endMs]),
    setAppliedModels: ids => events.push(["apply-models", ...ids]),
    setQuick: noOp, setPreset: noOp, setCustomOpen: flag => events.push(["open", flag]),
  });
  const items = nodes(Filter({
    customRange: { startMs: parseTimeInput(customStart), endMs: parseTimeInput(customEnd) },
    value: "custom", quick: null, customOpen: true, customStart, customEnd,
    selectedModels, modelOptions: [], busy: false, onCustomApply,
    onCustomStartChange: noOp, onCustomEndChange: noOp, onSelectedModelsChange: noOp,
    onCustomOpenChange: flag => events.push(["open", flag]),
  }));
  const [start, end] = items.filter(n => n.type === "input");
  const message = input => items.find(n => input.props["aria-describedby"] && n.props.id === input.props["aria-describedby"]);
  const label = input => items.find(n => input.props.id && n.type === "label" && n.props.htmlFor === input.props.id);
  const button = source => items.find(n => n.type === "button" && n.children.includes(t(source)));
  return { start, end, message, label, button, events, t };
}
function expectIssue(view, input, source, locale) {
  const translated = view.t(source);
  if (locale !== "zh-CN") assert.notEqual(translated, source);
  assert.equal(input.props["aria-invalid"], true);
  assert(input.props["aria-describedby"]);
  assert.deepEqual(view.message(input).children, [translated]);
  assert(view.label(input));
}

const startText = "2026-04-30T12:34:56.125";
const endText = "2026-04-30T12:34:56.126";
test("each invalid field describes its own reason in all four locales", () => {
  for (const locale of locales) {
    const bad = view(locale, "  ", "not a date");
    assert.equal(bad.button("应用").props.disabled, true);
    expectIssue(bad, bad.start, "请填写时间", locale);
    expectIssue(bad, bad.end, "请输入有效的日期或时间", locale);
    assert.notEqual(bad.start.props["aria-describedby"], bad.end.props["aria-describedby"]);
    const corrected = view(locale, startText, "not a date");
    assert.equal(corrected.start.props["aria-invalid"], undefined);
    assert.equal(corrected.start.props["aria-describedby"], undefined);
    assert.equal(corrected.button("应用").props.disabled, true);
  }
});

test("equal and reversed time ranges identify only the end field", () => {
  for (const end of [startText, "2026-04-30T12:34:56.124"]) {
    const bad = view("zh-CN", startText, end);
    assert.equal(bad.start.props["aria-invalid"], undefined);
    assert.equal(bad.button("应用").props.disabled, true);
    expectIssue(bad, bad.end, "结束时间必须晚于开始时间", "zh-CN");
  }
});

test("a valid one-millisecond range still applies exactly with the selected model", () => {
  const current = view("zh-CN", startText, endText);
  for (const input of [current.start, current.end]) {
    assert.equal(input.props["aria-invalid"], undefined);
    assert.equal(input.props["aria-describedby"], undefined);
  }
  assert.equal(current.button("应用").props.disabled, false);
  current.button("应用").props.onClick();
  assert.equal(parseTimeInput(endText) - parseTimeInput(startText), 1);
  assert.deepEqual(current.events, [
    ["range", parseTimeInput(startText), parseTimeInput(endText)], ["apply-models", "fake-model"], ["open", false],
  ]);
});

test("cancel closes the draft without applying any date or model selection", () => {
  const current = view("zh-CN", "", "invalid input");
  current.button("取消").props.onClick();
  assert.deepEqual(current.events, [["open", false]]);
});
