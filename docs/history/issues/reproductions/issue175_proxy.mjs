// Exercise the installed Cursor proxy resolver with synthetic effective settings.
// No activation, SSH, credentials, or user configuration. All traffic stays on loopback.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import vm from "node:vm";

const root = process.argv[2] ?? "/Applications/Cursor.app/Contents/Resources/app";
const read = path => readFileSync(join(root, path), "utf8");
function checked(path, sha) {
  const text = read(path);
  assert.equal(createHash("sha256").update(text).digest("hex"), sha, path);
  return text;
}
assert.equal(JSON.parse(read("package.json")).version, "3.34.8");
assert.deepEqual(JSON.parse(read("extensions/cursor-mcp/package.json")).extensionKind, ["workspace"]);
const mcp = checked("extensions/cursor-mcp/dist/main.js",
  "a77403144b2ea7d9080e7b5c9dbd4825497c70726b944ecb863572fae3d9c250");
const host = checked("out/vs/workbench/api/node/extensionHostProcess.js",
  "984d374ea6a99ae6424de17a8b80910238b1f4384334960930c46dbc7294f8a6");
checked("node_modules/@vscode/proxy-agent/out/index.js",
  "f24deff6bd54155b4811e5c247feef1fe2a8a140e15b63ddd1260de2bd948236");
const { createProxyResolver, createFetchPatch } = createRequire(join(root, "package.json"))("@vscode/proxy-agent");
function piece(src, begin, end) {
  const i = src.indexOf(begin), j = src.indexOf(end, i);
  assert(i > 0 && j > i && j - i < 2000);
  return src.slice(i, j);
}
const settingsFor = vm.runInNewContext([
  piece(host, "function KCe(", "var FR="),
  piece(host, "function APe(", "var UR=kCe("),
  "APe",
].join("\n"), { hE: false }, { timeout: 1000 });
assert(mcp.includes("get fetch(){return Zl}"));
const wrapper = [
  piece(mcp, "function Al(e,t){return(r,n)=>", "const Ml="),
  piece(mcp, 'const Vl=Symbol.for("anysphere.cursor-network.privateInferenceHttpGuard")', "function Xl("),
  "Zl",
].join("\n");

const localhost = "127.0.0.1";
const url = "http://mcp.invalid/mcp";
const listen = server => new Promise(resolve => server.listen(0, localhost, () => resolve(server.address().port)));
const close = server => new Promise(resolve => server.close(resolve));
const log = { debug() {}, trace() {}, error() {}, warn() {} };
const endpoint = createServer((req, res) => {
  assert.equal(req.url, "/mcp");
  res.setHeader("Connection", "close");
  res.end(req.socket.tunnel ? "proxy" : "direct");
});
const proxy = createServer();
proxy.on("connect", (req, socket, head) => {
  assert.equal(req.url, "mcp.invalid:80");
  socket.tunnel = true;
  socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  if (head.length) socket.unshift(head);
  endpoint.emit("connection", socket);
});
const direct = "http://" + localhost + ":" + await listen(endpoint) + "/mcp";
const live = "http://" + localhost + ":" + await listen(proxy);
const tmp = createServer();
const closed = "http://" + localhost + ":" + await listen(tmp);
await close(tmp);
try {
  for (const [label, useHost, configured, env, expected, hostCalls, exclusions = []] of [
    ["host resolution", true, "", {}, "refused", 1],
    ["host disabled", false, "", {}, "direct", 0],
    ["explicit proxy", false, closed, {}, "refused", 0],
    ["environment", false, "", { HTTPS_PROXY: closed }, "refused", 0],
    ["reachable proxy", false, live, { HTTPS_PROXY: closed }, "proxy", 0],
    ["exact exclusion", false, closed, {}, "direct", 0, ["mcp.invalid"]],
    ["unrelated exclusion", false, closed, {}, "refused", 0, ["other.invalid"]],
    ["environment exclusion", false, "", { HTTP_PROXY: closed, NO_PROXY: "mcp.invalid" }, "direct", 0],
  ]) {
    const values = { "http.proxy": configured, "http.noProxy": exclusions, "http.proxySupport": "override",
      "http.useLocalProxyConfiguration": useHost, "http.systemCertificates": false };
    const configProvider = { getConfiguration: ns => ({
      get: (key, fallback) => values[ns ? ns + "." + key : key] ?? fallback,
    }) };
    let calls = 0;
    const params = { ...settingsFor({ configProvider, isRemote: true, useHostProxyDefault: true, proxyEnvOnly: false }),
      env, log, resolveProxy: async () => { calls++; return "PROXY " + new URL(closed).host; } };
    const { resolveProxyURL } = createProxyResolver(params);
    const patched = createFetchPatch(params, (input, init) => {
      assert.equal(input, url);
      // Replace only direct DNS with our local endpoint, after proxy selection.
      return fetch(init?.dispatcher ? url : direct, init);
    }, resolveProxyURL);
    const send = vm.runInNewContext(wrapper, { fetch: patched, ge: { cursor: {
      runsInAirlock: () => false, getPrivateInferenceEnablement: () => "disabled",
    } } }, { timeout: 1000 });
    const request = send(url, { method: "POST", body: "{}", signal: AbortSignal.timeout(3000) });
    if (expected === "refused") {
      await assert.rejects(request, err => err.cause?.code === "ECONNREFUSED" &&
        err.cause.address === localhost && err.cause.port === Number(new URL(closed).port));
    } else {
      assert.equal(await (await request).text(), expected);
    }
    assert.equal(calls, hostCalls);
    console.log(label, expected, "host lookups", calls);
  }
} finally {
  await Promise.all([close(endpoint), close(proxy)]);
}
