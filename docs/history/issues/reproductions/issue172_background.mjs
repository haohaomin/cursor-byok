// Cursor 3.34.8 Glass. Invoke only the foreground handoff and action writer with local doubles.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const file = process.argv[2] ?? "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.glass.main.js";
const src = readFileSync(file, "utf8");
assert.equal(createHash("sha256").update(src).digest("hex"),
  "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b");
function slice(from, until) {
  const a = src.indexOf(from), b = src.indexOf(until, a);
  assert(a > 0 && b > a);
  return src.slice(a, b);
}
class Fields { constructor(fields) { Object.assign(this, fields); } }
const writes = [], calls = [];
const shellResult = { result: { case: "success", value: { shellId: 73, backgroundReason: 2, interleavedOutput: "marker" } } };
const sandbox = {
  W0: Fields, g3s: Fields, eii: Fields, gni: Fields, aie: Fields, TBe: Fields, I7s: Fields, A7s: Fields,
  Vle: { USER_REQUEST: 2 }, u3s: { ACCEPTED: 1 }, yst: { ACCEPTED: 1 },
  Cfr: "shell", Uvr: "task", Qc() {}, HVd() {}, WVd() {},
  i6r: () => ({ shellToolCallIds: ["shell", "unknown", "empty"], subagentToolCallIds: ["task", "absent"],
                alreadyBackgroundedShellToolCallIds: [], resolutions: [] }),
};
const { handoff, writer } = vm.runInNewContext([
  slice("function n6r(", "function kwv("), slice("function wwv(", "function WVd("),
  slice("async function Iwv(", "var gEi="),
  "({handoff:Iwv,writer:{" + slice("async submitConversationAction(t){", "queueFollowUpUserMessage(t){") + "}})"
].join("\n"), sandbox, {timeout: 1000});
const client = Object.assign(writer, {acceptsActions: true, clientStream: {
  async write({action}) { writes.push([action.case, action.value.toolCallId]); }
}});
const actual = await handoff({
  composerDataHandle: { data: { conversationActionManager: client } },
  composerAgentService: {getResourceAccessor() { return { get(kind) { return {
    async execute(_, {toolCallId}) {
      calls.push([kind, toolCallId]);
      if (toolCallId === "shell") return {status:1, shellResult};
      return {status: ["empty", "task"].includes(toolCallId) ? 1 : 2};
    }
  }; } }; } }
});
assert.equal(calls.length,5);
assert.deepEqual(writes.sort(), [["backgroundShellAction","shell"],["backgroundSubagentAction","task"]]);
const items = JSON.parse(JSON.stringify(actual.resolutions));
assert.deepEqual(items, [
  { toolCallId: "shell", resolution: {case:"shellResult",value:shellResult} },
  { toolCallId: "task", resolution: {case:"taskResult",value:{result:{case:"success",value:{isBackground:true, backgroundReason:2}}}} }
]);
assert(src.includes("abort(\"user_stopped_generation\",{interruptedPendingToolCallResolutions:"));
assert(src.includes("abort(\"new_message_submitted\",{interruptedPendingToolCallResolutions:"));
assert(src.includes("userMessageAction\",value:new Oge({userMessage:le,requestContext:u,prependUserMessages:oe,interruptedPendingToolCallResolutions:"));
console.log("Glass 3.34.8: five candidates, two accepted actions, two resolutions; Task has no agent ID.");
