// Isolate the Cursor 3.34.8 agent-host directory formatter and the attachment branch.
// No file, terminal, model or networking services are supplied to the extracted code.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { posix, win32 } from "node:path";
import vm from "node:vm";

const path = process.argv[2] ?? "/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-host/dist/9972.js";
const source = readFileSync(path, "utf8");
assert.equal(createHash("sha256").update(source).digest("hex"),
  "5407daeec865846a5b4b63194093071b2b23ee68023e03663b01a9747593dd5c");
const formatter = source.slice(293498, 295391);
const attachments = source.slice(1025241, 1026484);
assert(formatter.startsWith("function Ed("));
assert(attachments.startsWith("for(const e of M.terminals)"));

function render(folders) {
  const h = [];
  vm.runInNewContext(formatter + "\n" + attachments, {
    Ec: { posix, win32 }, M: {
      terminals: [{ title: "Build", path: "terminals/build.txt", content: "output" }],
      terminalSelections: [], folders,
    },
    o: { formattingOptions: {} }, h, K: [],
    Cd: entry => JSON.stringify(entry.extraAttributes), Kr: output => ({ output }),
  }, { timeout: 1000 });
  assert(h[0].text.includes('"path":"terminals/build.txt"'));
  return h[1]?.text;
}

function dir(absPath, childrenDirs = [], childrenFiles = []) {
  return { absPath, childrenDirs, childrenFiles, childrenWereProcessed: true, fullSubtreeExtensionCounts: {} };
}

const root = dir("/backend/src", [dir("/backend/src/api", [], [{ name: "handler.ts" }])]);
assert(render([{ path: "backend/src", directoryTree: root }]).includes("/backend/src/\n  - api/\n    - handler.ts"));
assert.equal(render([{ path: "backend/src" }]), undefined);

const win = dir("D:\\repo", [{
  ...dir("D:\\repo\\lib"), childrenWereProcessed: false,
  numFiles: 17, fullSubtreeExtensionCounts: { ".ts": 8, ".rs": 8, "": 1 },
}]);
const collapsed = render([{ path: "repo", directoryTree: win }]);
assert(collapsed.includes("lib\\"));
assert(collapsed.includes("17 files in subtree: 8 *.rs, 8 *.ts, 1 *no-ext"));
root.childrenDirs[0].childrenFiles = Array.from({ length: 2000 }, (_, i) => ({ name: "long-" + i + ".ts" }));
root.childrenFiles.push({ name: "z.rs" });
const large = render([{ path: "backend/src", directoryTree: root }]);
assert(large.includes("api/...") && large.includes("z.rs") && !large.includes("long-"));
console.log("Agent host: four attachment cases passed, including terminal path forwarding");
