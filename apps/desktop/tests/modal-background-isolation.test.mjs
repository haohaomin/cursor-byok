import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

let server, registerModalBackground, registerModalLayer, topDialog;
const originalNode = globalThis.Node;
const element = (order, inert = false) => ({
  order, inert, isConnected: true,
  compareDocumentPosition(other) { return other.order > this.order ? 4 : other.order < this.order ? 2 : 0; },
});

before(async () => {
  globalThis.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
  server = await createServer({
    configFile: false, root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: "custom",
  });
  ({ registerModalBackground, registerModalLayer, topDialog } = await server.ssrLoadModule("/src/shared/ui/modalIsolation.ts"));
});
after(async () => {
  globalThis.Node = originalNode;
  await server?.close();
});

test("ordinary regions stay inert through nested modals, then restore, without touching other chrome", () => {
  const nav = element(0), main = element(1), header = element(2);
  const cleanNav = registerModalBackground(nav), cleanMain = registerModalBackground(main);
  const lower = element(3), upper = element(4);
  let cleanLower, cleanUpper;
  try {
    assert.equal(nav.inert, false); assert.equal(main.inert, false);
    cleanLower = registerModalLayer(lower);
    assert.equal(topDialog(), lower); assert.equal(nav.inert, true); assert.equal(main.inert, true);
    assert.equal(header.inert, false); assert.equal(lower.inert, false);
    cleanUpper = registerModalLayer(upper);
    assert.equal(topDialog(), upper); assert.equal(lower.inert, true); assert.equal(upper.inert, false);
    assert.equal(nav.inert, true); assert.equal(main.inert, true); assert.equal(header.inert, false);
    cleanUpper(); cleanUpper = undefined;
    assert.equal(topDialog(), lower); assert.equal(lower.inert, false);
    assert.equal(nav.inert, true); assert.equal(main.inert, true);
    cleanLower(); cleanLower = undefined;
    assert.equal(topDialog(), undefined); assert.equal(nav.inert, false); assert.equal(main.inert, false);
  } finally { cleanUpper?.(); cleanLower?.(); cleanNav(); cleanMain(); }
});

test("late registration, pre-existing inert and stale ref cleanup restore only their own state", () => {
  const alreadyInert = element(0, true), fresh = element(1), modal = element(3);
  const close = registerModalLayer(modal);
  const cleanOriginal = registerModalBackground(alreadyInert);
  const cleanFresh = registerModalBackground(fresh);
  const cleanReplacement = registerModalBackground(fresh);
  try {
    cleanFresh(); // stale cleanup must not release current registration
    assert.equal(fresh.inert, true); assert.equal(alreadyInert.inert, true);
    close();
    assert.equal(fresh.inert, false); assert.equal(alreadyInert.inert, true);
    // A region can become inert for an independent reason while no modal
    // owns it. A subsequent modal must not erase that state on close.
    fresh.inert = true;
    const closeAgain = registerModalLayer(modal);
    closeAgain();
    assert.equal(fresh.inert, true);
    fresh.inert = false;
  } finally { close(); cleanReplacement(); cleanOriginal(); }
  assert.equal(fresh.inert, false); assert.equal(alreadyInert.inert, true);
});
