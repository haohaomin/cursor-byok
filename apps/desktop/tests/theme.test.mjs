import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createServer } from "vite";

let server, api, appStore, originalSave;
const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const changes = new Set();
const media = {
  matches: true,
  addEventListener: (_event, listener) => changes.add(listener),
  removeEventListener: (_event, listener) => changes.delete(listener),
};
const root = {
  dataset: { themePreference: "default-light" },
  style: { setProperty(name, value) { this[name] = value; } },
};
const document = { documentElement: root, querySelector: () => null };

before(async () => {
  globalThis.window = { location: new URL("http://127.0.0.1:3101/"), matchMedia: () => media };
  globalThis.document = document;
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("../", import.meta.url)),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    appType: "custom",
  });
  ({ api } = await server.ssrLoadModule("/src/shared/api.ts"));
  ({ appStore } = await server.ssrLoadModule("/src/shared/store/appStore.ts"));
  originalSave = api.setThemePreference;
});

after(async () => {
  if (api) api.setThemePreference = originalSave;
  globalThis.window = originalWindow;
  globalThis.document = originalDocument;
  await server?.close();
});

test("React starts with the server preference at the new origin", () => {
  assert.equal(appStore.getSnapshot().theme, "default-light");
});

test("first paint uses the server preference before the React module", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const bootstrap = html.indexOf('src="/__byok-api__/api/settings/theme.js"');
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(bootstrap >= 0 && bootstrap < script.index);
  assert.ok(script.index < html.indexOf('src="/src/index.tsx"'));
  for (const preference of ["system", "default-dark", "default-light"]) {
    for (const dark of [false, true]) {
      const element = { dataset: { themePreference: preference }, style: { setProperty(name, value) { this[name] = value; } } };
      runInNewContext(script[1], {
        document: { documentElement: element, querySelector: () => null },
        window: { matchMedia: () => ({ matches: dark }) },
      });
      const light = preference === "default-light" || (preference === "system" && !dark);
      assert.equal(element.dataset.theme, light ? "default-light" : "default-dark");
      assert.equal(element.style.colorScheme, light ? "light" : "dark");
      assert.equal(element.style["--startup-background"], light ? "#f5f5f5" : "#141414");
    }
  }
});

test("theme only changes after persistence and overlapping writes are blocked", async () => {
  let finish;
  const writes = [];
  api.setThemePreference = (theme) => {
    writes.push(theme);
    return new Promise((resolve) => { finish = resolve; });
  };
  const saving = appStore.selectTheme("default-dark");
  assert.equal(appStore.getSnapshot().themeSaving, true);
  assert.equal(appStore.getSnapshot().theme, "default-light");
  await appStore.selectTheme("system");
  assert.deepEqual(writes, ["default-dark"]);
  finish("default-dark");
  await saving;
  assert.equal(appStore.getSnapshot().themeSaving, false);
  assert.equal(appStore.getSnapshot().theme, "default-dark");
  assert.equal(root.dataset.theme, "default-dark");
});

test("failed persistence leaves the previous selection and reports the error", async () => {
  api.setThemePreference = async (theme) => theme;
  await appStore.selectTheme("default-dark");
  api.setThemePreference = async () => { throw new Error("database unavailable"); };
  await appStore.selectTheme("default-light");
  assert.equal(appStore.getSnapshot().theme, "default-dark");
  assert.equal(root.dataset.theme, "default-dark");
  assert.equal(appStore.getSnapshot().error, "database unavailable");
  assert.equal(appStore.getSnapshot().themeSaving, false);
});

test("system changes remain live until an explicit saved theme is selected", async () => {
  api.setThemePreference = async (theme) => theme;
  await appStore.selectTheme("system");
  assert.equal(appStore.getSnapshot().error, null);
  assert.equal(root.dataset.theme, "default-dark");
  assert.equal(root.style["--startup-background"], "#141414");
  media.matches = false;
  changes.forEach((listener) => listener());
  assert.equal(root.dataset.theme, "default-light");
  assert.equal(root.style["--startup-background"], "#f5f5f5");
  assert.equal(appStore.getSnapshot().theme, "system");
  await appStore.selectTheme("default-dark");
  assert.equal(changes.size, 0);
  assert.equal(root.dataset.theme, "default-dark");
});
