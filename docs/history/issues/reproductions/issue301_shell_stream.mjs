// Exercise only the UTF-8 decoder and its per-stream wrapper from Cursor 3.34.8.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import vm from "node:vm";

const wire = process.argv[2] === "--wire";
const path = (wire ? undefined : process.argv[2]) ??
  "/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-exec/dist/main.js";
const bytes = readFileSync(path);
assert.equal(createHash("sha256").update(bytes).digest("hex"),
  "daa80be2a1a5ba89895b7041fa9d3ee8077021891d5b3a53fdba5ca9c856c873");
const source = bytes.toString("utf8");
function between(start, end) {
  const first = source.indexOf(start);
  assert(first >= 0);
  const last = source.indexOf(end, first + start.length);
  assert(last > first);
  return source.slice(first, last);
}
assert(source.includes('46193(e){"use strict";e.exports=require("node:string_decoder")}'));
assert(source.includes("ue=()=>(0,O.uY)(le),de={stdout:(0,B.W)(ue),stderr:(0,B.W)(ue)}"));
assert(source.includes("function A(e){if(void 0===e)return I();"));
assert(source.includes("const e=de[r.type]"));
assert(source.includes("oe=e.write(r.data)"));
assert(source.includes("const r=de[t].end()"));
const utf8 = between('function I(){const e=new o.StringDecoder("utf8")', "function C(e,t)");
const wrapper = between('17432(e,t,r){"use strict";', ",2520(e,t,r){");
const makeDecoder = vm.runInNewContext(`(() => {
  const o = { StringDecoder };
  ${utf8}
  const load = id => { if (id !== 46193) throw Error("unexpected module"); return o; };
  load.d = (target, exports) => { target.make = exports.W; };
  const target = {};
  ({${wrapper}})[17432](null, target, load);
  return () => target.make()(I);
})()`, { Buffer, StringDecoder }, { timeout: 1000 });

let checks = 0;
for (const repetitions of [500, 3000]) {
  const text = JSON.stringify({
    head: "ISSUE301_HEAD",
    body: "中文终端测试🙂".repeat(repetitions),
    tail: "ISSUE301_TAIL",
  }) + "\n";
  const input = Buffer.from(text);
  for (const size of [1, 2, 3, 4, 8191, 8192, 8193, 16384]) {
    const stdout = makeDecoder();
    const stderr = makeDecoder();
    let live = "";
    let error = "";
    for (let start = 0; start < input.length; start += size) {
      live += stdout.write(input.subarray(start, start + size));
      if (start === 0) error += stderr.write(Buffer.from([0xe4]));
    }
    error += stderr.write(Buffer.from([0xb8, 0xad, 0xff])) + stderr.end();
    assert.equal(error, "中�");
    assert.equal(live + stdout.end(), text);
    checks++;
  }
  console.log(input.length, "bytes, all chunk sizes preserved text");
}
const pending = makeDecoder();
assert.equal(pending.write(Buffer.from([0xf0, 0x9f])), "");
assert.equal(pending.end(), "�");
console.log(checks, "interleaved streams passed, incomplete tail replaced");

// Run just the terminal-card conversion branch with inert result constructors.
const workbench = readFileSync(process.argv[3] ??
  "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.glass.main.js");
assert.equal(createHash("sha256").update(workbench).digest("hex"),
  "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b");
const glass = workbench.toString("utf8");
const start = glass.indexOf('case"shellToolCall":{const s=t.tool.value;if(i.tool=Je.RUN_TERMINAL_COMMAND_V2');
const end = glass.indexOf('case"updateTodosToolCall"', start);
const helper = glass.indexOf("function FAd(t)");
const next = glass.indexOf("async function kdv(", helper);
assert(start > 0 && end > start && helper > 0 && next > helper);
const display = vm.runInNewContext(`(t => {
  const i = {}, Je = {RUN_TERMINAL_COMMAND_V2: 1};
  class JB { constructor(data) { Object.assign(this, data); } }
  const fnn = JB;
  ${glass.slice(helper, next)}
  switch (t.tool.case) { ${glass.slice(start, end)} }
  return i.result.value;
})`, {}, { timeout: 1000 });
for (const terminal of ["success", "failure"]) {
  const output = value => display({ tool: {
    case: "shellToolCall", value: { result: { result: { case: terminal, value } } },
  } }).output;
  const streams = { stdout: "AB", stderr: "警告1警告2" };
  assert.equal(output({ ...streams, interleavedOutput: "警告1A警告2B" }), "警告1A警告2B");
  assert.equal(output({ ...streams, interleavedOutput: "AB警告1警告2" }), "AB警告1警告2");
  assert.equal(output(streams), "AB\n警告1警告2");
}
console.log("6 terminal-card conversions passed");

// Run the storage and restoration branches in isolation. Stub protobuf codecs
// at the boundary so both the reduced tool and the display result are observable.
function branch(first, next) {
  const from = glass.indexOf(first), until = glass.indexOf(next, from);
  assert(from > 0 && until > from && until - from < 12000);
  return glass.slice(from, until);
}
const storageRoundTrip = vm.runInNewContext(`(() => {
  const Je = {RUN_TERMINAL_COMMAND_V2: 1}, Qd = {};
  class Bu {}
  class xu { toJsonString() { return JSON.stringify(this); } }
  class O5e extends xu {}
  class JB extends xu {
    static fromJsonString(raw) { return Object.assign(new JB(), JSON.parse(raw)); }
    getType() { return JB; }
    static fields = {list: () => ["output"]};
    equals(other) { return this.output === other.output; }
  }
  class Tool {
    constructor(tool) { this.tool = tool; }
    clone() { return new Tool(JSON.parse(JSON.stringify(this.tool))); }
    toBinary() { return JSON.stringify(this.tool); }
  }
  const xi = {wrap: x => x}, F0 = x => x, YC = buffer => ({buffer});
  const kp = {fromBinary: raw => new Tool(JSON.parse(raw))};
  ${branch("function rRf(t){", "function Qpr(")}
  ${branch("function nlt(t,e,n=0){", "var zKc,")}
  ${branch("function mzc(t,e){", "function vzc(")}
  return (tool, card) => {
    const log = { warn(message) { throw Error(message); } };
    const stored = Fmr({toolFormerData: {tool: 1, toolCall: new Tool(tool),
      result: Object.assign(new JB(), card)}}, log);
    const serialized = JSON.stringify(nlt(stored));
    const restored = fzc(gzc(JSON.parse(serialized).toolFormerData, log), log);
    return {card: restored.result, raw: restored.toolCall.tool.value.result.result.value};
  };
})()`, {}, { timeout: 1000 });

function checkStoredResult(tool, card) {
  const { card: restored, raw } = storageRoundTrip(tool, card);
  assert.equal(restored.output, card.output);
  const value = tool.value.result.result.value;
  if (value.outputLocation) {
    assert.equal(restored.outputLocation.filePath, value.outputLocation.filePath);
    assert.equal(raw.outputLocation.filePath, value.outputLocation.filePath);
    assert.equal(raw.stdout, "");
    assert.equal(raw.stderr, "");
    assert.equal(raw.interleavedOutput, undefined);
    assert.ok(restored.output);
  } else {
    assert.equal(raw.interleavedOutput, value.interleavedOutput);
    assert.equal(raw.error, value.error);
  }
}

if (wire) {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  if (payload.input !== undefined) {
    const bytes = Buffer.from(payload.input);
    const decoder = makeDecoder();
    const chunks = [];
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      chunks.push(decoder.write(bytes.subarray(offset, offset + 8192)));
    }
    const tail = decoder.end();
    if (tail) chunks.push(tail);
    console.log(JSON.stringify(chunks));
  } else {
    const result = { case: payload.terminal ?? "success", value: payload.value ?? payload };
    const tool = { case: "shellToolCall", value: { result: { result } } };
    const card = display({ tool });
    checkStoredResult(tool, card);
    console.log(JSON.stringify(payload.terminal ? card : card.output));
  }
}
