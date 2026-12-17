// Exercise the verified 3.34.8 Read window and result functions. No user files are opened.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const path = process.argv[2] ??
  "/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-exec/dist/main.js";
const source = readFileSync(path, "utf8");
assert.equal(createHash("sha256").update(source).digest("hex"),
  "daa80be2a1a5ba89895b7041fa9d3ee8077021891d5b3a53fdba5ca9c856c873");
const start = source.indexOf("function tYe(");
const end = source.indexOf("function rYe(", start);
assert(start > 0 && end > start && end - start < 512);
class Range {
  constructor(value) { Object.assign(this, value); }
}
const lines = vm.runInNewContext(`(${source.slice(start, end)})`,
  { Yz: Error, fs: { E8: Range } }, { timeout: 1000 });
const file = ["one", "二", "three", "four"];
for (const [offset, limit, first, last] of [
  [2, 2, 2, 3], [-2, undefined, 3, 4], [undefined, 1, 1, 1],
  [3, 20, 3, 4], [-10, 1, 1, 1], [-1, 5, 4, 4], [0, 1, 1, 1],
]) {
  const {startIndex, endIndex, readRange} = lines(file.length, offset, limit);
  assert.deepEqual(file.slice(startIndex, endIndex), file.slice(first - 1, last));
  assert.deepEqual([readRange.startLine, readRange.endLine], [first, last]);
}
assert.throws(() => lines(4, 5), /beyond file length/);
assert.equal(lines(4), undefined);
console.log("Cursor 3.34.8: 9 isolated Read window calculations passed");

// Use Cursor's own result and early render branches. Message wrappers and
// protobuf constructors are stand-ins. No formatter or file access is needed.
function section(left, right) {
  const a = source.indexOf(left), b = source.indexOf(right, a);
  assert(a > 0 && b > a && b - a < 3000);
  return source.slice(a, b);
}
const build = vm.runInNewContext(
  `(${section("function ZVe(", "function eYe(")})`,
  { fs: { uX: Range, A2: Range } }, { timeout: 1000 });
const hex = vm.runInNewContext(
  `(${section("function pY(", "function hY(")})`, { Buffer }, { timeout: 1000 });
const render = vm.runInNewContext(
  `(${section('async(e,{result:r},n)=>{const s=new Map;if("success"===r?.case)', ",serializeError:e=>")})`,
  { Buffer, pY: hex, LX: () => "image/png",
    LB: (text, error = false) => ({ text, error }), y: text => text, DVe: () => 100000 },
  { timeout: 1000 });
for (const text of ["prefix", ""]) {
  const capped = build(text, 4, 400000, "large.md", undefined, false, true);
  assert.equal(capped.result.value.isEmpty, false);
  assert.equal(capped.result.value.exceededLimit, true);
  assert.equal(capped.result.value.output.value, "");
  const model = await render({}, capped, {});
  assert.equal(model.error, true);
  assert.match(model.text, /offset and limit/);
}
const empty = build("", 0, 0, "empty.md");
assert.equal(empty.result.value.isEmpty, true);
assert.equal((await render({}, empty, {})).text, "File is empty.");
const blank = build("", 4, 400000, "large.md", lines(4, 4, 1).readRange);
assert.equal(blank.result.value.isEmpty, false);
assert.equal(blank.result.value.exceededLimit, false);
console.log("Cursor 3.34.8: 4 isolated Read output checks passed");

// Cursor resolves an image ID before checking the inline preview limit.
const png = readFileSync(new URL("../../../../apps/desktop/src/shared/assets/provider-icons/huoshan.png", import.meta.url));
assert(png.length > 32768);
const id = createHash("sha256").update(png).digest();
const image = exceededLimit => ({ result: { case: "success", value: {
  output: { case: "dataBlobId", value: id },
  fileSize: png.length, path: "picture.png", exceededLimit,
} } });
const blobs = new Map();
const client = { blobStore: { getBlob: async (_, key) => blobs.get(hex(key)) } };
await assert.rejects(render({}, image(false), client), /Failed to hydrate blob/);
blobs.set(hex(id), png);
const limited = await render({}, image(true), client);
assert(limited.error);
assert.match(limited.text, /offset and limit/);
const result = await render({}, image(false), client);
assert.equal(result.isError, false);
const part = result.content.find(p => p.type === "image");
assert.equal(part.mimeType, "image/png");
assert.deepEqual(Buffer.from(part.data, "base64"), png);
console.log("Cursor 3.34.8: 3 isolated Read image hydration checks passed");
