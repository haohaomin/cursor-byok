import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const path = "/__byok-api__/api/settings/desktop";
const startup = { silent_start: false, show_dock_icon: true };
const previous = { window: globalThis.window, fetch: globalThis.fetch, t: globalThis.t };
let server;
let lifecycle;
let api;
let settings;
let dock;
let events;
let beforeWrite;
let beforeDock;
let writeFailure;

const externalPatch = patch => {
  events.push(["second-client", patch]);
  settings = { ...settings, ...patch };
};

before(async () => {
  // Exercise the installed Tauri JavaScript command wrapper, never a native window.
  globalThis.window = {
    location: new URL("http://127.0.0.1/"),
    __TAURI_INTERNALS__: {
      async invoke(command, { visible }) {
        assert.equal(command, "plugin:app|set_dock_visibility");
        events.push(["native", visible]);
        beforeDock?.(visible);
        dock = visible;
      },
    },
  };
  globalThis.t = source => source;
  globalThis.fetch = async (url, init = {}) => {
    assert.equal(url, path);
    const method = init.method ?? "GET";
    if (method === "GET") {
      events.push(["GET"]);
      return Response.json(settings);
    }
    assert.equal(init.headers["content-type"], "application/json");
    const body = JSON.parse(init.body);
    events.push([method, body]);
    beforeWrite?.();
    if (writeFailure) {
      return Response.json({ message: "Fixture storage failed" }, { status: 503 });
    }
    // Keep both real contracts: PUT replaces, PATCH merges into what is now stored.
    if (method === "PUT") settings = body;
    else if (method === "PATCH") settings = { ...settings, ...body };
    else assert.fail("Unexpected write: " + method);
    return Response.json(settings);
  };
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: "custom",
  });
  lifecycle = await server.ssrLoadModule("/src/shared/native/appLifecycle.ts");
  ({ api } = await server.ssrLoadModule("/src/shared/api.ts"));
});

beforeEach(() => {
  settings = { ...startup };
  dock = startup.show_dock_icon;
  events = [];
  beforeWrite = undefined;
  beforeDock = undefined;
  writeFailure = false;
});

after(async () => {
  globalThis.window = previous.window;
  globalThis.fetch = previous.fetch;
  globalThis.t = previous.t;
  await server?.close();
});

test("silent startup preserves a Dock preference saved by another client", async () => {
  beforeWrite = () => externalPatch({ show_dock_icon: false });
  await lifecycle.writeSilentStart(true);
  assert.deepEqual(settings, { silent_start: true, show_dock_icon: false });
  assert.deepEqual(events, [
    ["PATCH", { silent_start: true }],
    ["second-client", { show_dock_icon: false }],
  ]);
});

test("the Dock command runs first and preserves a silent-start edit made while it runs", async () => {
  beforeDock = () => externalPatch({ silent_start: true });
  await lifecycle.writeDockIconVisibility(false);
  assert.deepEqual(settings, { silent_start: true, show_dock_icon: false });
  assert.equal(dock, false);
  assert.deepEqual(events, [
    ["GET"], ["native", false], ["second-client", { silent_start: true }],
    ["PATCH", { show_dock_icon: false }],
  ]);
});

test("a failed Dock save restores the previous visibility without writing a second field", async () => {
  settings.show_dock_icon = dock = false;
  writeFailure = true;
  beforeWrite = () => externalPatch({ silent_start: true });
  await assert.rejects(lifecycle.writeDockIconVisibility(true), { message: "Fixture storage failed", status: 503 });
  assert.equal(dock, false);
  assert.deepEqual(settings, { silent_start: true, show_dock_icon: false });
  assert.deepEqual(events, [
    ["GET"], ["native", true], ["PATCH", { show_dock_icon: true }],
    ["second-client", { silent_start: true }], ["native", false],
  ]);
});

test("a rejected native Dock command is not persisted", async () => {
  beforeDock = () => { throw new Error("Fixture bridge failed"); };
  await assert.rejects(lifecycle.writeDockIconVisibility(false), /Fixture bridge failed/);
  assert.deepEqual(events, [["GET"], ["native", false]]);
  assert.equal(dock, true);
  assert.deepEqual(settings, startup);
});

test("a failed rollback does not hide the original storage failure", async () => {
  writeFailure = true;
  beforeDock = visible => {
    if (visible) throw new Error("Fixture rollback failed");
  };
  await assert.rejects(lifecycle.writeDockIconVisibility(false), { message: "Fixture storage failed", status: 503 });
  assert.deepEqual(settings, startup);
  assert.deepEqual(events, [["GET"], ["native", false], ["PATCH", { show_dock_icon: false }], ["native", true]]);
});

test("an explicit false survives the silent-start wire and a failure never calls the Dock", async () => {
  settings.silent_start = true;
  await lifecycle.writeSilentStart(false);
  assert.equal(settings.silent_start, false);
  writeFailure = true;
  await assert.rejects(lifecycle.writeSilentStart(true), { message: "Fixture storage failed", status: 503 });
  assert.deepEqual(settings, startup);
  assert.deepEqual(events, [["PATCH", { silent_start: false }], ["PATCH", { silent_start: true }]]);
});

test("the legacy full settings writer remains available", async () => {
  const patch = { silent_start: true, show_dock_icon: false };
  assert.deepEqual(await api.setDesktopSettings(patch), patch);
  assert.deepEqual(await lifecycle.readDesktopSettings(), patch);
  assert.deepEqual(events, [["PUT", patch], ["GET"]]);
});

for (const observerThrows of [false, true]) {
  test(`rollback failure observer preserves primary error identity (${observerThrows ? "throwing" : "ordinary"} observer)`, async () => {
    const rollbackError = new Error("Fixture rollback failed");
    writeFailure = true;
    beforeDock = visible => { if (visible) throw rollbackError; };
    const originalPatch = api.patchDesktopSettings;
    let primaryError;
    const reported = [];
    api.patchDesktopSettings = async patch => {
      try { return await originalPatch(patch); }
      catch (cause) { primaryError = cause; throw cause; }
    };
    try {
      await assert.rejects(lifecycle.writeDockIconVisibility(false, cause => {
        reported.push(cause);
        if (observerThrows) throw new Error("Fixture observer failed");
      }), cause => {
        assert.strictEqual(cause, primaryError);
        assert.equal(cause.message, "Fixture storage failed");
        assert.equal(cause.status, 503);
        return true;
      });
      assert.equal(reported.length, 1);
      assert.strictEqual(reported[0], rollbackError);
      assert.equal(dock, false);
      assert.deepEqual(settings, startup);
      assert.deepEqual(events, [["GET"], ["native", false], ["PATCH", { show_dock_icon: false }], ["native", true]]);
    } finally {
      api.patchDesktopSettings = originalPatch;
    }
  });
}

test("does not report a rollback failure when the prior Dock state was restored", async () => {
  writeFailure = true;
  const reported = [];
  await assert.rejects(lifecycle.writeDockIconVisibility(false, cause => reported.push(cause)), { message: "Fixture storage failed", status: 503 });
  assert.deepEqual(reported, []);
  assert.equal(dock, true);
  assert.deepEqual(settings, startup);
  assert.deepEqual(events, [["GET"], ["native", false], ["PATCH", { show_dock_icon: false }], ["native", true]]);
});
