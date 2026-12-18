import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

let server;
let api;
let updateStore;
let native;
let originalClaim;
const originalWindow = globalThis.window;

before(async () => {
  globalThis.window = { location: new URL("http://127.0.0.1/") };
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: "custom",
    plugins: [{
      name: "fake-native-updater",
      load(id) {
        if (!id.endsWith("/shared/native/appLifecycle.ts")) return;
        return `
          export const fixture = { next: null, installs: 0, native: true };
          export const hasNativeAppLifecycle = () => fixture.native;
          export const checkForUpdate = async () => fixture.next;
          export const installUpdate = async () => { fixture.installs++; };
        `;
      },
    }],
  });
  ({ api } = await server.ssrLoadModule("/src/shared/api.ts"));
  ({ fixture: native } = await server.ssrLoadModule("/src/shared/native/appLifecycle.ts"));
  ({ updateStore } = await server.ssrLoadModule("/src/shared/store/updateStore.ts"));
  originalClaim = api.claimUpdateNotice;
});

after(async () => {
  if (api) api.claimUpdateNotice = originalClaim;
  globalThis.window = originalWindow;
  await server?.close();
});

beforeEach(() => {
  native.native = true;
  native.installs = 0;
  native.next = { version: "1.2.66", close: async () => {} };
  api.claimUpdateNotice = async () => true;
});

test("a previously notified update stays available for manual installation", async () => {
  api.claimUpdateNotice = async (version) => {
    assert.equal(version, "1.2.66");
    return false;
  };
  assert.equal(await updateStore.checkAutomatically(), null);
  assert.equal(updateStore.getSnapshot().availableVersion, "1.2.66");
  api.claimUpdateNotice = async () => { throw new Error("manual checks must not claim a notice"); };
  assert.equal(await updateStore.check(), "1.2.66");
  await updateStore.install();
  assert.equal(native.installs, 1);
});

test("a failed notice write can be retried without losing the available update", async () => {
  api.claimUpdateNotice = async () => { throw new Error("database unavailable"); };
  await assert.rejects(updateStore.checkAutomatically(), /database unavailable/);
  assert.equal(updateStore.getSnapshot().availableVersion, "1.2.66");
  assert.equal(updateStore.getSnapshot().checking, false);
  api.claimUpdateNotice = async () => true;
  assert.equal(await updateStore.checkAutomatically(), "1.2.66");
});

test("checks without an update or native lifecycle never record a notice", async () => {
  api.claimUpdateNotice = async () => { throw new Error("unexpected notice write"); };
  native.next = null;
  assert.equal(await updateStore.checkAutomatically(), null);
  native.native = false;
  assert.equal(await updateStore.checkAutomatically(), null);
});
