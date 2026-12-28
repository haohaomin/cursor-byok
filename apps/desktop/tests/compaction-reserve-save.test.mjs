import { parseCompactionInteger } from "../src/features/settings/compactionInput.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { parse } from "@babel/parser";
import { transformWithOxc } from "vite";

const source = new URL("../src/", import.meta.url);
async function load(path) {
  const code = await readFile(new URL(path, source), "utf8");
  const { program } = parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] });
  return {
    code, program,
    function(name) {
      const result = program.body.map(node => node.type === "ExportNamedDeclaration" ? node.declaration : node)
        .find(node => node?.type === "FunctionDeclaration" && node.id?.name === name);
      assert.ok(result, "Expected a function named " + name);
      return result;
    },
  };
}
const section = (product, node) => product.code.slice(node.start, node.end);
const [page, card, controls] = await Promise.all([
  load("features/settings/SettingsPage.tsx"),
  load("features/settings/CompactionSettingsCard.tsx"),
  load("shared/ui/FormControls.tsx"),
]);
const settings = page.function("SettingsPage");
const save = settings.body.body.find(node => node.type === "VariableDeclaration"
  && node.declarations.some(decl => decl.id.name === "saveCompaction"));
assert.ok(save, "Expected the settings save handler");
assert.match(page.code, /onSave=\{\(\) => void saveCompaction\(\)\}/);

const React = {
  Fragment: Symbol("Fragment"),
  createElement(type, props, ...children) { return { type, props, children }; },
};
const Button = Symbol("Button");
const styles = new Proxy({}, { get: (_object, key) => String(key) });
async function compile(code, expression) {
  const { code: js } = await transformWithOxc(code + "\nresult = " + expression + ";", "compaction-fixture.tsx", {
    jsx: { runtime: "classic", pragma: "React.createElement", pragmaFrag: "React.Fragment" },
  });
  const script = new vm.Script(js);
  return bindings => {
    const context = vm.createContext({
      React, Button, TitledCard: Symbol("TitledCard"), CompactionPromptFile: Symbol("CompactionPromptFile"),
      styles, t: text => text, result: undefined, ...bindings,
    });
    script.runInContext(context, { timeout: 500 });
    return context.result;
  };
}
const TextInput = (await compile(section(controls, controls.function("TextInput")), "TextInput"))();
const compactionDraftOf = (await compile(section(page, page.function("compactionDraftOf")), "compactionDraftOf"))();
const makeSave = await compile(section(page, save), "saveCompaction");

// Resolve the real handler import if present. The assertions can also run against a
// version with validation inline, rather than failing early on a missing new module.
const reserveImport = page.program.body.find(node => node.type === "ImportDeclaration"
  && node.specifiers.some(specifier => specifier.local.name === "parseCompactionReserveTokens"));
const parseCompactionReserveTokens = reserveImport
  ? (await import(new URL("features/settings/" + reserveImport.source.value + ".ts", source).href)).parseCompactionReserveTokens
  : undefined;
const CompactionSettingsCard = (await compile(section(card, card.function("CompactionSettingsCard")), "CompactionSettingsCard"))({
  TextInput, useId: () => ":compaction-fixture:", parseCompactionInteger, parseCompactionReserveTokens,
});

const settingsBefore = Object.freeze({
  auto_compaction_prompt_file: "", auto_compaction_reserve_tokens: 2468,
  auto_compaction_timeout_secs: 120, auto_compaction_output_tokens: 8192,
});
const labels = {
  reserveTokens: "自动压缩预留空间（token）",
  timeoutSecs: "自动压缩超时（秒）",
  outputTokens: "自动压缩摘要输出上限（token）",
};
function findOne(tree, predicate) {
  const found = [];
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    if (predicate(node)) found.push(node);
    visit(node.children);
  }
  visit(tree);
  assert.equal(found.length, 1);
  return found[0];
}
async function editAndSave(field, raw, by = "button", confirmed = settingsBefore) {
  let draft = compactionDraftOf(settingsBefore);
  let pending;
  const requests = [], messages = [];
  function render() {
    const save = makeSave({
      parseCompactionInteger, parseCompactionReserveTokens, compactionDraftOf, compaction: confirmed, compactionDraft: draft,
      compactionEditBase: settingsBefore, compactionRead: { current: null }, compactionSavePending: { current: false },
      setSavingCompaction: () => {}, setCompaction: () => {},
      setCompactionDraft: () => {}, setCompactionEditBase: () => {}, message: text => messages.push(text),
      api: Object.freeze({ setCompactionSettings: async changes => {
        const payload = JSON.parse(JSON.stringify(changes));
        requests.push(payload);
        return { ...confirmed, ...payload };
      } }),
    });
    return CompactionSettingsCard({
      settings: confirmed, draft, editing: true, saving: false,
      onDraftChange: next => { draft = next; }, onEdit: () => {}, onCancel: () => {},
      onSave: () => { pending = save(); },
    });
  }
  const input = tree => TextInput(findOne(tree, node => node.type === TextInput
    && node.props["aria-label"] === labels[field]).props);
  const control = input(render());
  assert.equal(control.type, "input");
  control.props.onChange({ target: { value: raw } });
  if (field === "reserveTokens") assert.equal(draft.reserveTokens, raw, "validation sees the original text");
  const updated = render();
  if (by === "enter") input(updated).props.onKeyDown({ key: "Enter", nativeEvent: { isComposing: false } });
  else findOne(updated.props.action, node => node.type === Button && node.children.join("") === "保存").props.onClick();
  assert.ok(pending, "the interaction invoked SettingsPage's save path");
  await pending;
  return { requests, messages };
}
const invalid = ["自动压缩预留空间须留空或填写 1 到 1000000 之间的整数"];
const success = ["自动压缩设置已保存"];
async function assertReserve(raw, expected, by) {
  const result = await editAndSave("reserveTokens", raw, by);
  assert.deepEqual(result.requests, expected === undefined ? [] : [{ auto_compaction_reserve_tokens: expected }]);
  assert.deepEqual(result.messages, expected === undefined ? invalid : success);
}

test("blank reserve restores automatic mode", async () => {
  for (const raw of ["", " \u00a0\u2028", "\ufeff\t\n"]) await assertReserve(raw, null);
});

test("reserve keeps the supported exact spellings and both inclusive bounds", async () => {
  for (const [raw, expected] of [
    ["1", 1], ["1000000", 1_000_000], ["+4096", 4096], ["1e6", 1_000_000], ["0x400", 1024],
    ["0o10", 8], ["0b1000", 8], ["\u00a0+00042\n", 42], ["1.20e1", 12], [".5e2", 50],
    ["1.", 1], ["1.000", 1], ["100000000e-8", 1],
  ]) await assertReserve(raw, expected, "enter");
});

for (const [raw, by] of [
  ["1024.000000000000001", "enter"],
  ["1000000.00000000001", "button"],
  ["0.99999999999999999", "enter"],
]) {
  test("reserve does not save a rounded noninteger: " + raw, async () => {
    await assertReserve(raw, undefined, by);
  });
}

test("reserve rejects unsupported syntax, real fractions, and out-of-range values", async () => {
  for (const raw of ["0", "+0", "-1", "1000001", "0xF4241", ".1", "1.1", "+0x400", "0b2", "1_024", "１２３", "1e+", "1e 2", "NaN", "Infinity"]) {
    await assertReserve(raw, undefined);
  }
});

test("large reserve input preserves exact exponent padding and rejects impossible powers", async () => {
  await assertReserve("1e+" + "0".repeat(50_000) + "6", 1_000_000);
  await assertReserve("1e-" + "9".repeat(50_000), undefined);
  await assertReserve("1e+" + "9".repeat(50_000), undefined);
  await assertReserve("0x" + "F".repeat(50_000), undefined);
});

test("valid timeout and summary output still save through their existing fields", async () => {
  const timeout = await editAndSave("timeoutSecs", "180", "enter");
  assert.deepEqual(timeout, { requests: [{ auto_compaction_timeout_secs: 180 }], messages: success });
  const output = await editAndSave("outputTokens", "16384");
  assert.deepEqual(output, { requests: [{ auto_compaction_output_tokens: 16384 }], messages: success });
});

// The real save handler uses the editing-session base, not a later GET.
test("a refreshed output limit is not overwritten by a timeout-only edit", async () => {
  const confirmed = { ...settingsBefore, auto_compaction_output_tokens: 32768 };
  const result = await editAndSave("timeoutSecs", "180", "button", confirmed);
  assert.deepEqual(result, { requests: [{ auto_compaction_timeout_secs: 180 }], messages: success });
});
