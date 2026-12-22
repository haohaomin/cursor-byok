import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { parse } from "@babel/parser";
import { transformWithOxc } from "vite";

const source = await readFile(new URL("../src/features/calls/CallDetails.tsx", import.meta.url), "utf8");
const { program } = parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] });
const local = program.body.map(node => node.type === "ExportNamedDeclaration" ? node.declaration : node)
  .filter(node => node?.type === "VariableDeclaration" || node?.type === "FunctionDeclaration")
  .map(node => source.slice(node.start, node.end)).join("\n");
const { code } = await transformWithOxc(local + "\nresult = CallDetails;", "call-details-created-at.tsx", {
  jsx: { runtime: "classic", pragma: "React.createElement", pragmaFrag: "React.Fragment" },
});
const script = new vm.Script(code);
const Tabs = Symbol("Tabs");
const React = {
  Fragment: Symbol("Fragment"),
  createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
};
const styles = new Proxy({}, { get: (_object, key) => String(key) });
function find(tree, predicate) {
  if (Array.isArray(tree)) return tree.flatMap(node => find(node, predicate));
  if (!tree || typeof tree !== "object") return [];
  return [...(predicate(tree) ? [tree] : []), ...find(tree.children, predicate)];
}
function content(tree) {
  if (Array.isArray(tree)) return tree.map(content).join("");
  if (tree && typeof tree === "object") return content(tree.children);
  return tree == null ? "" : String(tree);
}
function createdAt(epoch, locale) {
  const dateCalls = [];
  class ObservedDate extends Date {
    toLocaleString(...args) {
      dateCalls.push({ epoch: this.getTime(), args });
      return super.toLocaleString(...args);
    }
  }
  const context = vm.createContext({
    useState: value => [value, () => {}], Button: Symbol("Button"),
    cursorHistoryView: () => ({ request: null, response: null }), needsCursorHistory: () => true,
    React, Tabs, styles, useI18n: () => ({ locale }), Date: ObservedDate, t: key => key,
    JsonEditor: Symbol("JsonEditor"), ConversationImages: Symbol("ConversationImages"), result: undefined,
  });
  script.runInContext(context, { timeout: 500 });
  const view = context.result({
    detail: {
      call: { call_id: "synthetic-only", call_kind: "cursor_official", created_at_ms: epoch, status: "completed" },
      request: null, response_chunks: [], cursor_trace: null,
    },
  });
  const [tabs] = find(view, node => node.type === Tabs);
  assert.ok(tabs);
  const info = tabs.props.items.find(item => item.value === "call");
  assert.ok(info);
  const rows = find(info.content, node => node.type === "div" && node.children.some(
    child => child?.type === "dt" && content(child) === "Created At",
  ));
  assert.equal(rows.length, 1);
  const [heading, value] = rows[0].children;
  assert.equal(content(heading), "Created At");
  assert.equal(value.type, "dd");
  return { value: content(value), dateCalls };
}

const cases = [
  ["midnight", 1788591598000, "2026-09-05 06:59:58", "2026-09-04 23:59:58"],
  ["before daylight transition", 1772963999000, "2026-03-08 09:59:59", "2026-03-08 01:59:59"],
  ["after daylight transition", 1772964001000, "2026-03-08 10:00:01", "2026-03-08 03:00:01"],
  ["epoch zero", 0, "1970-01-01 00:00:00", "1969-12-31 16:00:00"],
];
const supported = ["en-US", "pt-BR", "ru-RU", "zh-CN"];
const systemZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
assert.deepEqual(Intl.DateTimeFormat.supportedLocalesOf(supported), supported);

test("the synthetic timestamps include a local-day boundary and a daylight-saving gap", () => {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    second: "2-digit", hourCycle: "h23",
  });
  // The same fixture also runs on developer machines in timezones outside the QA matrix.
  const column = systemZone === "UTC" ? 2 : systemZone === "America/Los_Angeles" ? 3 : null;
  if (column === null) return;
  for (const row of cases) {
    const fields = Object.fromEntries(formatter.formatToParts(row[1]).map(p => [p.type, p.value]));
    assert.equal(
      fields.year + "-" + fields.month + "-" + fields.day + " " + fields.hour + ":" + fields.minute + ":" + fields.second,
      row[column], row[0],
    );
  }
});

for (const locale of supported) {
  test(locale + ": Created At uses the app locale and leaves the timezone to the system", () => {
    for (const [name, epoch] of cases) {
      const actual = createdAt(epoch, locale);
      const expected = epoch + " · " + new Date(epoch).toLocaleString(locale);
      assert.equal(actual.value, expected, name);
      assert.deepEqual(actual.dateCalls, [{ epoch, args: [locale] }], "No explicit timezone or changed timestamp");
    }
  });
}

test("epoch zero and the existing out-of-range fallback retain the original timestamp prefix", () => {
  const zero = createdAt(0, "en-US");
  assert.ok(zero.value.startsWith("0 · "));
  const invalid = 8_640_000_000_000_001;
  const actual = createdAt(invalid, "en-US");
  assert.equal(actual.value, invalid + " · " + new Date(invalid).toLocaleString("en-US"));
});

test("opening call details never reads local history until the user requests it", async () => {
  const calls = [];
  const Button = Symbol("Button");
  const context = vm.createContext({
    React, Tabs, Button, styles, useI18n: () => ({ locale: "en-US" }), t: key => key,
    useState: value => [value, () => {}],
    cursorHistoryView: () => ({ request: null, response: null }), needsCursorHistory: () => true,
    api: { callCursorHistory: async id => { calls.push(id); return null; } },
    JsonEditor: Symbol("JsonEditor"), ConversationImages: Symbol("ConversationImages"), result: undefined,
  });
  script.runInContext(context, { timeout: 500 });
  const view = context.result({ detail: {
    call: { call_id: "explicit", call_kind: "provider_llm", created_at_ms: 1, status: "completed" },
    request: null, response_chunks: [], cursor_trace: null,
  } });
  const [tabs] = find(view, node => node.type === Tabs);
  const request = tabs.props.items.find(item => item.value === "request");
  const [lookup] = find(request.content, node => node.type === Button);
  assert.deepEqual(calls, []);
  assert.equal(content(lookup), "查询 Cursor 本地历史");
  await lookup.props.onClick();
  assert.deepEqual(calls, ["explicit"]);
});
