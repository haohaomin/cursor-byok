// Cursor 3.34.8. Only the execution cache and replay-target selection run here.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const glass = readFileSync("/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.glass.main.js", "utf8");
assert.equal(createHash("sha256").update(glass).digest("hex"),
  "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b");
function section(start, end) {
  const a = glass.indexOf(start), b = glass.indexOf(end, a);
  assert(a >= 0 && b > a && b - a < 2000);
  return glass.slice(a, b);
}
class Record {
  constructor(value) { Object.assign(this, value); }
}
const api = vm.runInNewContext([
  section("function wLf(", "var Jpn,TLf,"),
  "const " + section("Vnd=1e3,", "$nd=c5(").slice(0, -1) + ";",
  "({create:Wnd,",
  section("async withReplayResumeTarget(t){", "async replayRunningBackgroundHandoff("),
  "})",
].join("\n"), {xBe: Record, Zni: Record, MIt: Record, ved: Error}, {timeout: 1000});

const task = {parentConversationId: "parent", toolCallId: "branch", forkAgentId: "parent"};
let creates = 0, runs = 0, lookups = 0;
const host = {
  isCloudEnvironment: () => false,
  subagentComposerService: {
    findSubagentForToolCall(call, parent) {
      assert.equal(call, "branch");
      assert.equal(parent, "parent");
      lookups++;
      return "child-1";
    },
  },
  async createOrResumeSession(_, input) {
    const {args} = await api.withReplayResumeTarget.call(this, input);
    return args.resumeAgentId ?? "child-" + ++creates;
  },
  async runSession() {
    runs++;
    return {status: "success", finalMessage: "fixture"};
  },
};
const first = api.create(host);
const pending = first.execute({}, task);
assert.equal(first.execute({}, {...task}), pending);
const result = await pending;
assert.equal(result.result.value.agentId, "child-1");
assert.equal(await first.execute({}, {...task}), result);
assert.deepEqual([creates, runs, lookups], [1, 1, 0]);

const replay = await api.create(host).execute({}, task);
assert.equal(replay.result.value.agentId, "child-2");
assert.deepEqual([creates, runs, lookups], [2, 2, 0]);
const ordinary = await api.create(host).execute({}, {...task, forkAgentId: undefined});
assert.equal(ordinary.result.value.agentId, "child-1");
assert.deepEqual([creates, runs, lookups], [2, 3, 1]);
console.log("Same executor reused running and successful fork. Fresh executor skipped fork lookup. Ordinary Task looked up the child.");
