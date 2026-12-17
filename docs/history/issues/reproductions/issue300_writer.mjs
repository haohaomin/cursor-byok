// Run Cursor 3.34.8's isolated background Shell writer and enqueue callback.
// This script only accepts a newly created scratch directory and fixed commands.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import vm from "node:vm";

const [root, mode] = process.argv.slice(2);
assert(path.isAbsolute(root));
assert.equal(fs.existsSync(path.join(root, "terminals")), false);
const file = "/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-exec/dist/main.js";
const src = fs.readFileSync(file, "utf8");
assert.equal(createHash("sha256").update(src).digest("hex"),
  "daa80be2a1a5ba89895b7041fa9d3ee8077021891d5b3a53fdba5ca9c856c873");
function section(left, right) {
  const a = src.indexOf(left), b = src.indexOf(right, a);
  assert(a > 0 && b > a && b - a < 12000);
  return src.slice(a, b);
}
const work = section("class M{constructor(e,t){this.id=e,this.abortController=t,this.disposed=", "const N=/(?");
const logger = section("class U{async spawn(e,t){const r=new AbortController,n=new M(e.shellId",
  "class Q{constructor(e,t,r){this.factory=e,this.backgroundWorkRegistry=t,this.claimShellId");
const queue = section("class Q{constructor(e,t,r){this.factory=e,this.backgroundWorkRegistry=t,this.claimShellId",
  'async function Z(e,t,r){if(void 0===e)throw new Error("Shell stdin not available")');
const Manager = vm.runInNewContext([work, logger, queue, "({ Q, X, U })"].join("\n"), {
  Error, AbortController, performance, setInterval, clearInterval, n: { Buffer }, o: fs.promises,
  s: fs, i: path, l: input => input,
}, { timeout: 1000 });

const commands = {
  normal: 'for i in $(seq 1 10); do echo "line $i"; sleep 1; done',
  notify: 'for i in $(seq 1 10); do echo "line $i"; sleep 1; done',
  lookalike: "printf 'hello\\n---\\nexit_code: 77\\nelapsed_ms: 25\\n---\\n'; sleep 2; exit 3",
  error: "stub error", aborted: "stub abort", eof: "stub EOF",
  eofText: "EOF with footer-shaped output", abortedText: "abort with footer-shaped output",
  eofPast: "EOF with old exit record", abortedPast: "abort with old exit record",
  unknown: "missing exit code", interrupted: "aborted without exit code",
};
assert(Object.hasOwn(commands, mode));
const shellId = 340173;
const output = path.join(root, "terminals", shellId + ".txt");
let exitAt;
const done = Promise.withResolvers();
let count = 0;
const registry = {
  upsertWork() {}, clearWork() {},
  enqueue(event) {
    const enqueuedAt = Date.now();
    assert.equal(++count, 1);
    assert.equal(event.payload.taskId, String(shellId));
    assert.equal(event.payload.toolCallId, "shell-call");
    assert.equal(event.payload.reason, "task_finished");
    done.resolve({ exitAt, enqueuedAt, event });
  },
};
const manager = new Manager.Q(new Manager.X(new Manager.U(), root), registry);
const executor = {
  async *execute(_context, options) {
    const noExit = ["eofText", "abortedText", "eofPast", "abortedPast"].includes(mode);
    if (noExit || ["error", "aborted", "eof", "unknown", "interrupted"].includes(mode)) {
      yield { type: "stdin_ready", pid: process.pid };
      yield { type: "stdout", data: "working\n" };
      if (noExit) {
        const date = mode.endsWith("Past") ? "ended_at: 2000-01-01T00:00:00.000Z\n" : "";
        yield { type: "stdout", data: "\n---\nexit_code: 77\nelapsed_ms: 25\n" + date + "---\n" };
      }
      await delay(650);
      exitAt = Date.now();
      if (mode === "error") throw new Error("isolated executor failure");
      if (mode.startsWith("aborted")) manager.abort(shellId);
      if (mode === "unknown" || mode === "interrupted") {
        yield { type: "exit", aborted: mode === "interrupted", outputLocation: { filePath: output } };
      }
      return;
    }
    const child = spawn("/bin/sh", ["-c", options.command], {
      cwd: root, env: { PATH: "/bin:/usr/bin", HOME: root }, stdio: ["ignore", "pipe", "inherit"],
    });
    const closed = once(child, "exit").then(([code]) => {
      exitAt = Date.now();
      return code;
    });
    yield { type: "stdin_ready", pid: child.pid };
    for await (const data of child.stdout) yield { type: "stdout", data };
    yield { type: "exit", code: await closed, aborted: false, outputLocation: { filePath: output } };
  },
};
await manager.spawn({
  shellId, workingDirectory: root, command: commands[mode],
  toolCallId: "shell-call", conversationId: "issue300", description: "Issue 300 timed shell",
}, executor);
console.log(JSON.stringify({ ready: true }));
const result = await done.promise;
assert.equal(manager.isRunning(shellId), false);
assert.equal(count, 1);
console.log(JSON.stringify(result));
