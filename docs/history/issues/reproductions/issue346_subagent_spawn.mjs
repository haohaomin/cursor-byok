// Isolated parameter handoff in the 3.34.8 Glass workbench. No app entrypoint or live account.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const path = process.argv[2] ?? "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.glass.main.js";
const source = readFileSync(path, "utf8");
assert.equal(createHash("sha256").update(source).digest("hex"),
  "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b");
const slice = (start, end) => {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a);
  assert(a > 0 && b > a);
  return source.slice(a, b);
};
assert(slice('"agent.v1.SubagentArgs"', ']),zml=')
  .includes('{no:21,name:"model_parameters",kind:"message",T:eE,repeated:!0}'));
assert(source.includes('eE=b.makeMessageType("agent.v1.RequestedModel.ModelParameterValue"'));
assert(source.includes('wireParameters:t.modelParameters,resolvedModelId:y,catalogModelId:L'));
const context = vm.createContext({});
vm.runInContext([
  slice("function d9r(", "function kiu("),
  slice("function isu(", "var LDv="),
].join("\n"), context, { timeout: 1000 });

const params = [{ id: "reasoning", value: "xhigh" }, { id: "fast", value: "false" }];
const existing = [{ id: "reasoning", value: "low" }];
const modelId = "search";
function apply(wire, selected) {
  const task = context.d9r({ modelId, modelParameters: wire }, { withDetached() {} });
  const values = context.ssu({
    wireParameters: task.modelParameters,
    resolvedModelId: task.modelId,
    catalogModelId: modelId,
    catalogModels: [],
    maxMode: false,
  });
  return JSON.parse(JSON.stringify(context.isu(selected, modelId, values)));
}
const blank = [{ modelId }];
const active = [{ modelId, parameters: existing }];
const other = [{ modelId: "other" }];
assert.deepEqual(apply([], blank), blank);
assert.deepEqual(apply(params, blank), [{ modelId, parameters: params }]);
assert.deepEqual(apply(params, active), active);
assert.deepEqual(apply(params, other), other);
assert.deepEqual(apply(params, []), []);
console.log("Cursor 3.34.8: descriptor and 5 isolated parameter handoff cases passed");
