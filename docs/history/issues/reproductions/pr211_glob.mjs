// Verify the installed Glob projection with synthetic paths and message wrappers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

const source = readFileSync(process.argv[2] ??
  "/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-exec/dist/main.js", "utf8");
assert.equal(createHash("sha256").update(source).digest("hex"),
  "daa80be2a1a5ba89895b7041fa9d3ee8077021891d5b3a53fdba5ca9c856c873");
function section(left, right, start = 0) {
  const a = source.indexOf(left, start), b = source.indexOf(right, a);
  assert(a > 0 && b > a && b - a < 1500);
  return source.slice(a, b);
}
const helpers = section("function iKe(", "const cKe=");
const project = section("d=e=>{const t=function(e,t=JJ)", ";let p;const h=", source.indexOf("const cKe="));
class Message {
  constructor(value) { Object.assign(this, value); }
}
const program = helpers + "const " + project + ";d";
const files = (files, totalFiles, clientTruncated = false, ripgrepTruncated = false) =>
  ({ result: { case: "files", value: { files, totalFiles, clientTruncated, ripgrepTruncated } } });
for (const platform of ["posix", "win32"]) {
  const JJ = path[platform], n = { glob_pattern: "**/*.rs" };
  const glob = vm.runInNewContext(program, { JJ, n, Mn: { g1: Message, wJ: Message } }, { timeout: 500 });
  const root = name => JJ.join(platform === "win32" ? "C:\\project" : "/project", name);
  const workspaceResults = {
    [root("a")]: files([JJ.join("src", "common.rs"), JJ.join("src", "a.rs")], 5, true),
    [root("z")]: files([JJ.join("src", "common.rs"), JJ.join("src", "z.rs")], 4, false, true),
  };
  const result = (path, scopes = workspaceResults) => glob({result: {case: "success", value: {
    path, pattern: "", workspaceResults: scopes,
  }}}).result.value;
  const page = result("src");
  assert.deepEqual([...page.files], ["common.rs", "a.rs", "common.rs", "z.rs"]);
  assert.equal(page.pattern, "**/*.rs");
  assert.equal(page.totalFiles, 9);
  assert(page.clientTruncated && page.ripgrepTruncated);
  assert.equal(result("").files[0], JJ.join("src", "common.rs"));
  assert.deepEqual([...result(JJ.join(root("a"), "src"), {
    [root("a")]: files([JJ.join(root("a"), "src", "a.rs"), JJ.join("src", "lib", "x.rs")], 2)
  }).files], ["a.rs", JJ.join("lib", "x.rs")]);
  console.log(platform, "relative, empty and absolute search path passed");
}
