// No network calls or extension activation. Only the pure AgentService decision function runs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const root = process.argv[2] ?? "/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-host";
const bundle = readFileSync(join(root, "dist/main.js"), "utf8");
assert.equal(createHash("sha256").update(bundle).digest("hex"),
  "6e72e6474d46a8bb63f2409bf7728d93f37217396e5d8c6120916548365bb502");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const setting = manifest.contributes.configuration.properties["cursorAgentHost.remoteInferenceRoute"];
assert.equal(setting.default, "auto");
assert.equal(setting.scope, "machine-overridable");
assert.deepEqual(setting.enum, ["auto", "always", "never"]);
assert.match(setting.description, /WSL/);
assert(bundle.includes("ar=sn({remoteName:q,route:D,privateInferenceCatalog:rr})"));
const a = bundle.indexOf("function sn(t){return", bundle.indexOf('const Fr="remoteInferenceRoute"'));
const b = bundle.indexOf('const on="agent_host.remote_agent_service_route"', a);
assert(a > 0 && b > a && b - a < 1024);
const routeFor = vm.runInNewContext(`(${bundle.slice(a, b)})`, {}, {timeout: 1000});
let count = 0;
for (const remoteName of [undefined, "wsl", "ssh-remote"]) {
  for (const route of setting.enum) {
    for (const privateInferenceCatalog of [undefined, {}]) {
      const result = routeFor({remoteName, route, privateInferenceCatalog});
      const ordinaryRemote = Boolean(remoteName && !privateInferenceCatalog);
      const probe = ordinaryRemote && route === "auto";
      assert.equal(result.probe, probe);
      assert.equal(result.initialKind, probe ? undefined :
        ordinaryRemote && route === "always" ? "external" : "builtin");
      assert.equal(result.ignoreOnLocal, !remoteName && route !== "auto");
      assert.equal(result.failClosedPrivateInference,
        Boolean(remoteName && privateInferenceCatalog && route === "always"));
      count++;
    }
  }
}
console.log(`Cursor 3.34.8: ${count} isolated AgentService route decisions passed`);
