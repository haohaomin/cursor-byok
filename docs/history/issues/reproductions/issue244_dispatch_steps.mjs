// Cursor 3.34.8 Glass placeholder grouping only. No application startup or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const file = (process.argv[2] === "--stdin" ? undefined : process.argv[2]) ?? "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.glass.main.js";
const source = readFileSync(file, "utf8");
assert.equal(createHash("sha256").update(source).digest("hex"),
  "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b");
function slice(start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a);
  assert(a > 0 && b > a && b - a < 1500);
  return source.slice(a, b);
}
assert(source.includes('{no:8,name:"subagent_dispatch_steps",kind:"message",T:upl,repeated:!0}'));
assert(source.includes('isPlaceholder===!0?Ae.dispatchByStepServerBubbleId.get(Ve):void 0'));
assert(source.includes('Wdv(ke.grouping,we,Udv(n.subagentRunsByParentToolCallId,we.toolCallId))'));
const iT = { UNSPECIFIED: 0, RUNNING: 1, BACKGROUNDED: 2, SUCCESS: 3, ERROR: 4, ABORTED: 5 };
const ctx = vm.createContext({ iT, gIt: { TASK: 1 }, Je: { TASK_V2: "fixture" } });
vm.runInContext([
  slice("function Ldv(", "function Fdv("),
  slice("function Udv(", "function $Ad("),
  slice("function Rve(", "function Zlv("),
].join("\n"), ctx, { timeout: 1000 });

const bubbles = ["text", "first", "more", "second"];
const foreground = { stepIndex: 1, toolCallId: "fg", tool: 1, backgrounded: false };
const background = { stepIndex: 3, toolCallId: "bg", tool: 1, backgrounded: true };
assert.equal(ctx.Hdv([], bubbles).get("second"), undefined);
const entries = ctx.Hdv([foreground, background, { ...background, stepIndex: 4 }], bubbles);
assert.equal(entries.size, 2);
assert.equal(entries.get("text"), undefined);
assert.deepEqual({ ...ctx.Wdv({}, entries.get("first"), { status: iT.SUCCESS }) },
  { isRenderable: true, toolCallId: "fg", toolCallCase: "taskToolCall" });
const entry = entries.get("second");
for (const [status, expected] of [
  [undefined, "running"], [iT.RUNNING, "running"], [iT.BACKGROUNDED, "running"],
  [iT.SUCCESS, "success"], [iT.ERROR, "error"], [iT.ABORTED, "cancelled"],
]) {
  const runs = { fg: { status: iT.ERROR } };
  if (status !== undefined) runs.bg = { status };
  const card = ctx.Wdv({}, entry, ctx.Udv(runs, entry.toolCallId));
  assert.equal(card.toolCallCase, "taskToolCall");
  assert.equal(card.toolCallId, "bg");
  assert.equal(card.taskStatus, expected);
  assert.equal(card.toolFormerStatus, expected === "running" ? "loading" : "completed");
}
console.log("PASS: missing and out-of-range indices, foreground, six background states");

if (process.argv[2] === "--stdin") {
  const snapshots = JSON.parse(readFileSync(0, "utf8"));
  for (const { uid, steps, index, call, status, expected } of snapshots) {
    const dispatch = { stepIndex: index, toolCallId: call, tool: 1, backgrounded: true };
    const entry = ctx.Hdv([dispatch], steps).get(steps[index]);
    assert.ok(entry && Number.isInteger(iT[status]));
    const runs = { [call]: { status: iT[status] } };
    const card = ctx.Wdv({}, entry, ctx.Udv(runs, entry.toolCallId));
    assert.equal(card.toolCallId, call);
    assert.equal(card.taskStatus, expected);
    assert.equal(card.toolFormerStatus, expected === "running" ? "loading" : "completed");
    console.log(uid, card.taskStatus, card.toolFormerStatus);
  }
}
