// Cursor 3.34.8, isolated local Task functions. Storage, cloning and model configuration are fixtures.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const app = "/Applications/Cursor.app/Contents/Resources/app/";
function read(file, hash) {
  const text = readFileSync(app + file, "utf8");
  assert.equal(createHash("sha256").update(text).digest("hex"), hash);
  return (start, end) => {
    const p = text.indexOf(start), q = text.indexOf(end, p);
    assert(p >= 0 && q > p, start);
    return text.slice(p, q);
  };
}
const glass = read("out/vs/workbench/workbench.glass.main.js",
  "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b");
const exec = read("extensions/cursor-agent-exec/dist/main.js",
  "daa80be2a1a5ba89895b7041fa9d3ee8077021891d5b3a53fdba5ca9c856c873");
const context = vm.createContext({
  Gn: () => "child", eX: Error, Je: { TASK: 1, TASK_V2: 2 }, xV: { TASK: 1 },
  Jtn: { PLAN: 2 }, uJ: { CLOUD: 2 }, fE: {}, _i: {}, performance,
  hse: () => ({}), hr: {}, K3v: () => "", OJd: async () => {}, XOr() {},
});
const api = vm.runInContext([
  "const " + exec('tBe="self"', ";") + ";",
  exec("function EBe(", "function xBe("),
  glass("function d9r(", "function kiu("),
  glass("function $3v(", "function z3v("),
  "({ convert:d9r, isFork:EBe,",
  glass("async _createOrResumeSubagentSpawn(", "async runSubagentWithHandle(") + ",",
  glass("_assertCanForkDirectChild(t){", "async _runSubagent(") + ",",
  glass("shouldSuppressSubagentProgressUpdateTool(t){", "async _startMissingLocalExtensionHostsBounded("),
  "})",
].join("\n"), context, { timeout: 1000 });
const { task, state, resume } = JSON.parse(readFileSync(0, "utf8"));
assert(api.isFork(resume) && !api.isFork("Self-123"));
const args = api.convert(task, { withDetached() {} });
assert.equal(args.forkAgentId, "parent");
assert.equal(args.resumeAgentId, undefined);
assert.equal(args.modelId, "test-model");
assert.equal(args.modelParameters[0].value, "high");
const parent = { data: {
  composerId: "parent", conversationState: state, queueItems: ["queued"],
  fullConversationHeadersOnly: [{ bubbleId: "history" }, { bubbleId: "dispatch" }],
  conversationMap: { history: {}, dispatch: { toolFormerData: { tool: 2, toolCallId: task.toolCallId } } },
}};
const before = structuredClone(parent);
let prompt;
Object.assign(api, {
  _prependRequiredGlobalCommandPrompt: t => t.prompt,
  _waitForParentTaskBubbleIfPossible() {}, _resolveInheritedGitWorktree() {},
  _beginLocalRunAbort: () => new AbortController(), _resolveTaskDescriptionTitle: () => "Review",
  _deriveSubagentSpawnModelConfig: t => ({ modelName: t.modelId }),
  _deriveLineageFromParent: () => ({}), _appendPromptBubbles(_, input) { prompt = input.prompt; },
  _composerDataService: {
    getHandleIfLoaded: () => parent, getComposerData: h => h.data,
    getComposerHandleById: id => id === "parent" ? parent : undefined,
    appendSubComposer: data => ({ data }),
  },
  _instantiationService: { invokeFunction: f => f({ get: () => ({
    deepCloneComposer: (data, composerId) => ({ ...structuredClone(data), composerId }),
  }) }) },
});
const { data } = await api._createOrResumeSubagentSpawn(args, { mode: "fork" });
assert.deepEqual(parent, before);
assert.equal(data.composerId, "child");
assert.equal(data.subagentInfo.forkedFromComposerId, "parent");
assert.equal(data.subagentInfo.parentComposerId, "parent");
assert.equal(data.subagentInfo.conversationLengthAtSpawn, 1);
assert.equal(data.queueItems.length, 0);
assert.equal(data.conversationMap.dispatch, undefined);
assert.equal(prompt, task.prompt);
assert(api.shouldSuppressSubagentProgressUpdateTool(data));
process.stdout.write(JSON.stringify({ id: data.composerId, prompt, state: data.conversationState }));
