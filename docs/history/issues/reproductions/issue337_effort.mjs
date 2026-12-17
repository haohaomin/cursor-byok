// Resolve a fresh subagent selection using only the audited 3.34.8 model functions.
// The reduced fixture uses the default for an unconfigured OpenAI model.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const base = process.argv[2] ?? "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench";
function moduleSlice(name, hash) {
  const source = readFileSync(join(base, name), "utf8");
  assert.equal(createHash("sha256").update(source).digest("hex"), hash);
  return (start, end) => {
    const a = source.indexOf(start);
    const b = source.indexOf(end, a);
    assert(a > 0 && b > a, start);
    return source.slice(a, b);
  };
}
const desktop = process.argv[4] === "desktop";
const workbench = desktop
  ? moduleSlice("workbench.desktop.main.js",
    "73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9")
  : moduleSlice("workbench.glass.main.js",
    "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b");
const ui = moduleSlice("workbench.anysphere-ui.js",
  "35a0cd411b63c9a93ceaab17e2e781971f517d4ff4ecb64f3063351a96da640d");

const id = "fixture";
const param = (id, value) => ({ id, value });
const options = (id, ...values) => ({
  id, parameterType: { [id === "fast" ? "booleanParameter" : "enumParameter"]: {
    values: values.map(value => ({ value })),
  } },
});
const fixture = [{
  name: id,
  parameterDefinitions: [
    options("context", "200k"), options("reasoning", "high", "max"), options("fast", "false", "true"),
  ],
  variants: ["high", "max"].flatMap(effort => ["false", "true"].map(fast => ({
    parameterValues: [param("context", "200k"), param("reasoning", effort), param("fast", fast)],
    isDefaultMaxConfig: effort === "high" && fast === "false",
    isDefaultNonMaxConfig: effort === "high" && fast === "false",
    isMaxMode: false,
  }))),
}];
// Optional input is an isolated AvailableModels response from issue346_catalog.py.
const bridge = process.argv[4] === "handoff";
const constructors = {};
function readCatalog(file) {
  const source = readFileSync(join(base, "../../../extensions/cursor-retrieval/dist/main.js"), "utf8");
  assert.equal(createHash("sha256").update(source).digest("hex"),
    "dbad0f36854920d4816c5cf178f568fc8011fb832b885f1d3a402560a489c1ec");
  const start = source.indexOf("function Nt(e,a){if(!e)t", 1023000);
  const end = source.indexOf(',KV=ro.makeMessageType("agent.v1.GetDefaultModelForCliRequest"', start);
  assert(start > 0 && end > start);
  const { yU: response, JV: usable, IS, OS } = vm.runInNewContext(source.slice(start, end) + ";({ yU, JV, IS, OS })",
    { TextEncoder, TextDecoder, Uint8Array, DataView, ArrayBuffer }, { timeout: 2000 });
  assert.equal(response.typeName, "aiserver.v1.AvailableModelsResponse");
  const { models } = response.fromBinary(readFileSync(file));
  if (bridge) {
    assert.equal(IS.typeName, "agent.v1.RequestedModel");
    assert.equal(OS.typeName, "agent.v1.RequestedModel.ModelParameterValue");
    Object.assign(constructors, { Lk: IS, eE: OS });
  } else {
    assert.equal(models.length, 12);
  }
  if (process.argv[5]) {
    assert.equal(usable.typeName, "agent.v1.GetUsableModelsResponse");
    const details = usable.fromBinary(readFileSync(process.argv[5])).models;
    assert.deepEqual(Array.from(details, d => d.modelId), Array.from(models, m => m.name));
    for (const [i, model] of models.entries()) {
      const thinking = model.name !== "openai-none";
      assert.equal(model.supportsThinking, thinking);
      assert.equal(details[i].thinkingDetails !== undefined, thinking);
    }
  }
  return models;
}
const catalog = process.argv[3] ? readCatalog(process.argv[3]) : fixture;
// The two bundles minify method arguments and helper names differently.
function method(signature, next) {
  const markers = s => desktop
    ? s.replace("(t,e,n)", "(e,t,i)").replace("(t,e", "(e,t").replace("(t)", "(e)")
    : s;
  return workbench(markers(signature), markers(next));
}
const ctx = vm.createContext({ catalog, ...constructors });
vm.runInContext([
  // Only the parameter matching, serving tier and default variant modules are initialized.
  "function N(){} function q(mod){return Object.values(mod)[0]} function ss(fn){return fn()}",
  ui("function ULs(", "var Hye=q("),
  "wUt(); GLs(); zye();",
  ui("function Shn(", "function bst("),
  "const Pdi=Shn, uSn=Shn, Gi=ss;",
  desktop ? workbench("function o2l(", "var VRh=") : workbench("function isu(", "var LDv="),
  "const service = { isPrivateInferenceMode:()=>false, getLlmGatewayHelperCatalog:()=>({models:catalog}),",
  "getAvailableDefaultModels:()=>catalog, getModelParameterPreferences:()=>globalThis.preference,",
  "structuredLogService:{info(){}},",
  method("normalizeModelList(t){", "doesModelSupportMaxMode("), ",",
  method("resolveToCatalogName(t,e){", "migrateVisibilityArrayToCatalog("), ",",
  method("resolvePersistedModelIdForRead(t,e){", "resolveSelectedModelsForRead(t,e){"), ",",
  method("resolveSelectedModelsForRead(t,e){", "fixupModelConfigForCurrentFlag(t){"), ",",
  method("fixupModelConfigForCurrentFlag(t){", "firstAvailableMaxModel("), ",",
  method("resolveSelectedModelsFromModelName(t,e=", "logSetModelConfigInputs("), ",",
  method("resolveModelParametersForSubmission(t,e,n){", "doesModelPreferencesRequireMaxMode("),
  "}; const spawn = { _modelConfigService:service,",
  method("_deriveSubagentSpawnModelConfig(t,e){", "_getCatalogModelsForSubagentSpawn(){"), ",",
  method("_getCatalogModelsForSubagentSpawn(){", "_beginLocalRunAbort("),
  "};",
].join("\n"), ctx, { timeout: 1000 });

function resolve(modelId, maxMode, wire, saved) {
  ctx.preference = saved && { parameters: [param("reasoning", saved)] };
  ctx.task = { modelId, modelParameters: wire };
  ctx.maxMode = maxMode;
  const selected = vm.runInContext(`(() => {
    const config = spawn._deriveSubagentSpawnModelConfig(task, maxMode);
    const m = config.selectedModels[0];
    return service.resolveModelParametersForSubmission(m.modelId, m.parameters, config.maxMode);
  })()`, ctx, { timeout: 1000 });
  return Object.fromEntries(selected.map(p => [p.id, p.value]));
}

function verifyCatalog() {
  const failures = [];
  let cases = 0;
  for (const { name } of catalog) {
    const effort = name.split("-")[1];
    const fallback = effort === "unset" ? "high" : effort;
    for (const maxMode of [false, true]) {
      for (const fast of [undefined, "false", "true"]) {
        for (const [reasoning, saved] of [
          [undefined, undefined], [undefined, "max"], ["max", "high"], ["low", "max"],
        ]) {
          const wire = [];
          if (reasoning) wire.push(param("reasoning", reasoning));
          if (fast) wire.push(param("fast", fast));
          // Cursor reads saved preferences only for an empty parameter list.
          const selected = wire.length ? reasoning : saved;
          const expected = effort === "none" ? undefined : selected ?? fallback;
          const actual = resolve(name, maxMode, wire, saved);
          if (actual.reasoning !== expected || actual.fast !== (fast ?? "false") ||
              actual.context !== "272000") {
            failures.push({ name, maxMode, wire, saved, expected, actual });
          }
          cases++;
        }
      }
    }
  }
  console.log({ workbench: desktop ? "Desktop" : "Glass", cases, mismatches: failures.length, examples: failures.slice(0, 2) });
  assert.equal(failures.length, 0);
}

// Glass 3.34.8, new local Task. Use synthetic storage, no credentials or experiments.
function handoff(input) {
  assert.equal(workbench("fYc=[", ",ZK=("), 'fYc=["explore"]');
  ctx.input = input;
  const result = vm.runInContext([
    'const fYc = ["explore"]; class pst {constructor(row){ Object.assign(this, row) }}',
    workbench("function MIv(", "var Pue="),
    workbench("function vDv(", "var kDv="),
    workbench("function d9r(", "function kiu("),
    workbench("function KKd(", "var IIi="),
    'Object.assign(service, { applySubmitModelOverrides: config=>config,',
    workbench("getSelectedModelsForComposer(t){", "getEffectiveModelConfigForComposer(t){"), ',',
    workbench("getEffectiveModelConfigForComposer(t){", "deriveSelectedModels(t){"), ',',
    workbench("deriveSelectedModels(t){", "getModelParameterPreferences(t){"), '});',
    'function request(config) {',
    '  const data = {modelConfig:config, fullConversationHeadersOnly:[]};',
    '  return JLr({composerDataService:{getComposerData:()=>data}, modelConfigService:service,',
    '    logService:{info(){}}}, config, {data,composerId:"fixture"});',
    '}',
    'function build() {',
    '  if (input.task) {',
    '    const task = d9r(input.task, {withDetached(){}});',
    '    return request(spawn._deriveSubagentSpawnModelConfig(task, input.maxMode));',
    '  }',
    '  const resolve = service.resolveModelParametersForSubmission.bind(service);',
    '  const choices = bDv({modelDetails:input.parent, availableModels:catalog,',
    '    storage:{aiSettings:{modelOverrideDisabled:input.hidden}},',
    '    resolveModelParametersForSubmission:(id,max)=>resolve(id,undefined,max)});',
    '  const overrides = vDv({overrides:input.overrides, resolveModelParametersForSubmission:resolve});',
    '  return {parent:request(input.parent), candidates:choices.selectedSubagentModels, overrides};',
    '} build()',
  ].join("\n"), ctx, { timeout: 1000 });
  console.log(JSON.stringify(result));
}

if (bridge) {
  handoff(JSON.parse(readFileSync(0, "utf8")));
} else if (process.argv[3]) {
  verifyCatalog();
} else {
  for (const maxMode of [false, true]) {
    for (const [wire, saved, expected] of [
      [undefined, undefined, "high"], [undefined, "max", "max"],
      ["max", undefined, "max"], ["max", "high", "max"], ["high", "max", "high"],
    ]) {
      const params = wire ? [param("reasoning", wire)] : [];
      assert.equal(resolve(id, maxMode, params, saved).reasoning, expected);
    }
  }
  console.log("Cursor 3.34.8: 10 isolated spawn and parameter resolution cases passed");
}
