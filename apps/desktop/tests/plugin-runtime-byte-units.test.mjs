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
test("byte counts below 1 KiB keep bytes rather than a rounded larger unit", () => {
  assert.match(downloading(512, 1023, 50), /已下载 512 B \/ 1023 B/);
});

test("unknown and zero totals still omit a measured percentage", () => {
  assert.match(downloading(0, null, undefined), /已下载 0 B/);
  assert.match(downloading(128, 0, undefined), /已下载 128 B/);
});

test("ordinary rounding and complete known totals do not change", () => {
  assert.match(downloading(666, 1000, 67), /已下载 666 B \/ 1000 B/);
  assert.match(downloading(1000, 1000, 100), /已下载 1000 B \/ 1000 B/);
});

test("sizes scaled by 1024 are labeled KiB, preserving their numbers", () => {
  assert.match(downloading(1024, 2048, 50), /已下载 1\.0 KiB \/ 2\.0 KiB/);
  assert.match(downloading(1_000_000, null, undefined), /已下载 977 KiB/);
});

test("binary megabyte-sized snapshots use MiB, not a decimal megabyte suffix", () => {
  assert.match(downloading(2**20, 2**21, 50), /已下载 1\.0 MiB \/ 2\.0 MiB/);
  assert.match(downloading(25_000_000, 50_000_000, 50), /已下载 24 MiB \/ 48 MiB/);
});

test("binary gigabyte-sized snapshots use GiB, not a decimal gigabyte suffix", () => {
  assert.match(downloading(2**30, 2**31, 50), /已下载 1\.0 GiB \/ 2\.0 GiB/);
});
