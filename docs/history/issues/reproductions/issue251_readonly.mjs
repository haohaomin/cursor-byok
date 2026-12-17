// Exercise the installed Agent Host's role configuration and Ask selection in isolation.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const file = "/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-host/dist/9972.js";
const source = readFileSync(file, "utf8");
assert.equal(createHash("sha256").update(source).digest("hex"),
  "5407daeec865846a5b4b63194093071b2b23ee68023e03663b01a9747593dd5c");
function extract(start, end) {
  const index = source.indexOf(start);
  const limit = source.indexOf(end, index);
  assert(index >= 0 && limit > index);
  return source.slice(index, limit);
}
class Message {
  constructor(fields) { Object.assign(this, fields); }
}
const sandbox = { Ft: { _L: Message, Bk: Message, sx: Message, b$: { READONLY: 2 } }, xI: () => [] };
const custom = vm.runInNewContext("(" + extract("function lE(e,t,n){const o=e.name", "const cE=[KI,JI") + ")", sandbox);
const guide = vm.runInNewContext("(" + extract("function MI(){return{subagent_type", "function PI(e)") + ")", sandbox);
const policy = extract("const T=function(e){return e.permissionMode===Ft.b$.READONLY}", ",C=sE(S.subagent_type)");
const select = vm.runInNewContext("(S) => {" + policy + ";return { readonly: T, ask: _ }}", sandbox);
const handoff = extract("return{subagentConfig:S,effectiveReadonly:T", "prompt:g.prompt,readonly:d");
assert(handoff.includes("useAskModeForSubagent:_"));
assert(handoff.includes("effectiveReadonly:O,useAskModeForSubagent:F"));
assert(handoff.includes("d=F,h=(0,B.gI)"));
for (const [config, readonly, ask] of [
  [custom({ name: "Inspector", permissionMode: 2, tools: [] }, false), true, true],
  [custom({ name: "inspector", permissionMode: 1, tools: [] }, false), false, false],
  [custom({ name: "worker", permissionMode: 3, tools: [] }, false), false, false],
  [guide(), true, true],
  [{ permissionMode: 2, computeAllowedWritePaths: () => [] }, true, false],
]) {
  const result = select(config);
  assert.equal(result.readonly, readonly);
  assert.equal(result.ask, ask);
}
console.log("Agent Host: 5 role configurations, Ask selection and Task dispatch mapping checked");
