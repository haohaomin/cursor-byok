import { formatBytes } from "../src/shared/utils/numberFormat.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { parse } from "@babel/parser";
import { transformWithOxc } from "vite";

const path = new URL("../src/features/plugins/PluginManagementPage.tsx", import.meta.url);
const source = await readFile(path, "utf8");
const { program } = parse(source, { sourceType: "module", plugins: ["typescript", "jsx"] });
const component = ["RuntimeProgressModal", "phaseText"].map(name => {
  const declaration = program.body.find(node => node.type === "FunctionDeclaration" && node.id?.name === name);
  assert.ok(declaration, "Expected a function named " + name);
  return source.slice(declaration.start, declaration.end);
}).join("\n");

// Exercise the production render without mounting the page or starting the runtime.
const Modal = Symbol("Modal");
const React = {
  Fragment: Symbol("Fragment"),
  createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
};
const styles = new Proxy({}, { get: (_object, key) => String(key) });
const t = (source, values = {}) => source.replace(/\{(\w+)\}/g, (_match, key) => String(values[key]));
const { code } = await transformWithOxc(component + "\nresult = RuntimeProgressModal;", "plugin-progress.tsx", {
  jsx: { runtime: "classic", pragma: "React.createElement", pragmaFrag: "React.Fragment" },
});
const realm = vm.createContext({ React, Modal, styles, t, formatBytes, result: undefined });
vm.runInContext(code, realm, { timeout: 500 });
const RuntimeProgressModal = realm.result;
assert.equal(typeof RuntimeProgressModal, "function");

function collect(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(child => collect(child, predicate));
  if (!node || typeof node !== "object") return [];
  return [...(predicate(node) ? [node] : []), ...collect(node.children, predicate)];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node === "string") return node;
  return node && typeof node === "object" ? text(node.children) : "";
}
function view(status) {
  const result = RuntimeProgressModal({ open: true, status, starting: false, onClose: () => assert.fail("not mounted") });
  assert.equal(result.type, Modal);
  assert.equal(result.props.open, true);
  const bars = collect(result, node => node.props.role === "progressbar");
  assert.ok(bars.length <= 1);
  return { bar: bars[0], close: result.props.closeLabel, content: text(result) };
}
function downloading(downloaded_bytes, total_bytes, expected) {
  const { bar, content, close } = view({ state: "initializing", phase: "downloading", downloaded_bytes, total_bytes });
  assert.ok(bar);
  assert.equal(bar.props["aria-label"], "下载进度");
  assert.equal(bar.props["aria-valuemin"], 0);
  assert.equal(bar.props["aria-valuemax"], 100);
  assert.equal(bar.props["aria-valuenow"], expected);
  assert.equal(bar.children[0].props.style.width, (expected ?? 100) + "%");
  assert.equal(close, "取消");
  assert.doesNotMatch(content, /已安装/);
  return content;
}
test("known incomplete downloads keep ordinary percent rounding and byte formatting", () => {
  downloading(0, 1000, 0);
  downloading(666, 1000, 67);
  downloading(994, 1000, 99);
  const amounts = downloading(1536, 2048, 75).match(/\d+(?:\.\d+)?/g);
  assert.deepEqual(amounts, ["1.5", "2.0"]);
});

for (const [downloaded, total] of [[995, 1000], [999, 1000], [995, 999]]) {
  test("incomplete " + downloaded + "/" + total + " does not reach 100 percent", () => {
    downloading(downloaded, total, 99);
  });
}

test("at or above the known total the download can report a true 100 percent", () => {
  downloading(1000, 1000, 100);
  downloading(1001, 1000, 100);
});

test("unknown or zero total has no measured percent", () => {
  downloading(128, null, undefined);
  downloading(128, 0, undefined);
});

test("verification, installation, ready and failure keep their own stage and control", () => {
  for (const [state, phase, label, phrase] of [
    ["initializing", "verifying", "取消", "正在验证插件运行时下载文件"],
    ["initializing", "installing", "取消", "正在安装插件运行时"],
    ["ready", null, "完成", "插件运行时 fake-version 已安装，可以开始使用插件。"],
    ["failed", null, "关闭", "请重试初始化"],
  ]) {
    const result = view({ state, phase, downloaded_bytes: 1000, total_bytes: 1000, version: "fake-version" });
    assert.equal(result.bar, undefined);
    assert.equal(result.close, label);
    assert.ok(result.content.includes(phrase));
    assert.equal(result.content.includes("已安装"), state === "ready");
  }
});
