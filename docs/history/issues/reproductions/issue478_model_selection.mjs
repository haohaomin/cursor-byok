// Cursor 3.34.8 Glass selection only. No application startup, account or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const file = process.argv[2] ?? "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.glass.main.js";
const source = readFileSync(file, "utf8");
assert.equal(createHash("sha256").update(source).digest("hex"),
  "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b");
function slice(start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a);
  assert(a > 0 && b > a && b - a < 1500);
  return source.slice(a, b);
}
class Message {
  constructor(fields) { Object.assign(this, fields); }
}
const ctx = vm.createContext({ Lk: Message, eE: Message });
vm.runInContext([
  slice("function MIv(", "var Pue=D("),
  slice("function yDv(", "var kDv=D("),
].join("\n"), ctx, { timeout: 1000 });

const official = "claude-example";
const local = "a800000000000001";
const group = "alias:sample";
const plugin = "plugin:example/test";
const all = [official, local, group, plugin];
function selected({ storage = {}, parent = {}, overrides = {} } = {}) {
  const result = ctx.bDv({
    modelDetails: parent,
    storage,
    availableModels: all.map(name => ({
      name, supportsAgent: true, defaultOn: true, ...overrides[name],
    })),
    resolveModelParametersForSubmission: () => [],
  });
  return Array.from(result.selectedSubagentModels ?? [], model => model.modelId);
}

assert.deepEqual(selected(), all);
assert.deepEqual(selected({ overrides: { [local]: { isUserAdded: true } } }), [official, group, plugin]);
assert.deepEqual(selected({ storage: { aiSettings: {modelOverrideDisabled: [local]} } }), [official, group, plugin]);
assert.deepEqual(selected({ storage: { aiSettings: {modelOverrideEnabled: [local]} },
  overrides: { [local]: {defaultOn: false} } }), all);
assert.deepEqual(selected({ storage: {useOpenAIKey: true} }), [official]);
assert.deepEqual(selected({ storage: {useClaudeKey: true} }), [local, group, plugin]);
assert.deepEqual(selected({ storage: {useGoogleKey: true} }), all);
assert.deepEqual(selected({ parent: {apiKey: "fixture-only"} }), []);
assert.deepEqual(selected({ storage: {azureState: {useAzure: true}} }), []);
assert.deepEqual(selected({ storage: {bedrockState: {useBedrock: true}} }), []);
console.log("Cursor 3.34.8: 10 isolated subagent model selection cases passed");
