import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

async function withFixture(run) {
  const originalWindow = globalThis.window;
  globalThis.window = { location: new URL("http://127.0.0.1/") };
  let server;
  try {
    server = await createServer({
      configFile: false,
      root: fileURLToPath(new URL("../", import.meta.url)),
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: "custom",
    });
    const { api } = await server.ssrLoadModule("/src/shared/api.ts");
    const { appStore } = await server.ssrLoadModule("/src/shared/store/appStore.ts");
    const overview = { ...appStore.getSnapshot().overview, metrics: { ...appStore.getSnapshot().overview.metrics, llm_calls: 17 } };
    const oldModel = { model_hash: "fixture-before", display_name: "Before", sort_order: 1 };
    const other = { model_hash: "fixture-other", display_name: "Unrelated", sort_order: 2 };
    const catalog = hash => ({
      channels: [{ id: "fixture-channel", name: "Fixture", model_hashes: [hash, other.model_hash] }],
      selection: { mode: "channel", channel_id: "fixture-channel" },
    });
    const alias = hash => ({
      id: "fixture-alias",
      targets: [
        { id: "fixture-target", enabled: true, source: { type: "api", model_hash: hash } },
        { id: "fixture-plugin", enabled: true, source: { type: "plugin", model_id: "fixture-plugin-model" } },
      ],
    });
    const metrics = [{ alias_id: "fixture-alias", calls: 5 }];
    const rates = { global: appStore.getSnapshot().pricing, models: [{ model_hash: oldModel.model_hash, input_per_million: 6 }] };
    Object.assign(api, {
      models: async () => [oldModel, other],
      overview: async () => overview,
      observability: async () => ({ detailed: false }),
      ports: async () => ({ proxy_port: 51000, service_port: 51001 }),
      tokenPricing: async () => rates,
      cursorHarness: async () => null,
      pluginRuntime: async () => ({ state: "ready" }),
      aliases: async () => [alias(oldModel.model_hash)],
      aliasMetrics: async () => metrics,
      aliasSettings: async () => null,
      channels: async () => catalog(oldModel.model_hash),
      calls: async () => [],
      plugins: async () => [],
    });
    await appStore.refresh();
    await run({ api, appStore, overview, oldModel, other, catalog, alias, metrics, rates });
  } finally {
    globalThis.window = originalWindow;
    await server?.close();
  }
}

test("a channel write reports its own result even when a refresh replaces the shared error", async () => {
  await withFixture(async ({ api, appStore }) => {
    let refresh;
    const unsubscribe = appStore.subscribe(() => {
      const { cursorBusy, error } = appStore.getSnapshot();
      if (cursorBusy || error !== "Channel rejected") return;
      unsubscribe();
      refresh = appStore.refresh();
    });
    const rejected = await appStore.changeChannels(async () => { throw new Error("Channel rejected"); });
    assert.ok(refresh);
    await refresh;
    assert.equal(appStore.getSnapshot().error, null);
    assert.equal(rejected.error, "Channel rejected");

    api.overview = async () => { throw new Error("Statistics unavailable"); };
    const saved = await appStore.changeChannels(async () => {});
    assert.equal(appStore.getSnapshot().error, "Statistics unavailable");
    assert.equal(saved.error, null);
  });
});

test("a confirmed model receipt updates the catalog even if statistics fail and older reads arrive later", async () => {
  await withFixture(async ({ api, appStore, overview, oldModel, other, catalog, alias, metrics, rates }) => {
    const saved = { ...oldModel, model_hash: "fixture-after", display_name: "Canonical server name" };
    const portsBefore = appStore.getSnapshot().ports;
    let releaseOldModels;
    api.models = () => new Promise(resolve => { releaseOldModels = () => resolve([oldModel, other]); });
    const oldRefresh = appStore.refresh();
    let releaseOldAliases;
    api.aliases = () => new Promise(resolve => { releaseOldAliases = () => resolve([alias(oldModel.model_hash)]); });
    const oldAliasRefresh = appStore.refreshAliases();
    let resolveReceipt;
    api.updateModel = (hash, draft) => {
      assert.equal(hash, oldModel.model_hash);
      assert.equal(draft.display_name, "Requested draft");
      return new Promise(resolve => { resolveReceipt = resolve; });
    };
    api.models = async () => [saved, other];
    api.channels = async () => catalog(saved.model_hash);
    api.aliases = async () => [alias(saved.model_hash)];
    api.overview = async () => { throw new Error("Fixture statistics unavailable"); };
    try {
      const saving = appStore.updateCursorModel(oldModel.model_hash, { display_name: "Requested draft" });
      assert.deepEqual(appStore.getSnapshot().models, [oldModel, other], "a pending write must not publish its draft");
      resolveReceipt(saved);
      assert.deepEqual(await saving, saved);
      const checkConfirmed = () => {
        const result = appStore.getSnapshot();
        assert.deepEqual(result.models, [saved, other]);
        assert.deepEqual(result.modelChannels, catalog(saved.model_hash));
        assert.deepEqual(result.aliases, [alias(saved.model_hash)]);
        assert.equal(result.overview, overview);
        assert.equal(result.aliasMetrics, metrics);
        assert.equal(result.modelPricing, rates.models);
        assert.equal(result.ports, portsBefore);
        assert.equal(result.error, "Fixture statistics unavailable");
      };
      checkConfirmed();
      releaseOldModels();
      releaseOldAliases();
      await Promise.all([oldRefresh, oldAliasRefresh]);
      checkConfirmed();

      const later = { ...saved, display_name: "Newer authoritative read" };
      api.models = async () => [later, other];
      api.overview = async () => ({ ...overview, metrics: { ...overview.metrics, llm_calls: 18 } });
      await appStore.refresh();
      assert.deepEqual(appStore.getSnapshot().models, [later, other]);
      assert.equal(appStore.getSnapshot().overview.metrics.llm_calls, 18);
    } finally {
      releaseOldModels?.();
      releaseOldAliases?.();
      await Promise.all([oldRefresh, oldAliasRefresh]);
    }
  });
});

test("confirmed model IDs follow both active and draft usage filters across edits", async () => {
  await withFixture(async ({ api, appStore, oldModel, other }) => {
    const saved = { ...oldModel, model_hash: "renamed", display_name: "Renamed" };
    const applied = [oldModel.model_hash, other.model_hash];
    const draft = ["alias", oldModel.model_hash, "plugin"];
    appStore.applyOverviewModels(applied);
    appStore.selectOverviewModels(draft);
    const filters = () => appStore.getSnapshot().overviewModels;
    api.updateModel = async () => { throw new Error("Rejected"); };
    await appStore.updateCursorModel(oldModel.model_hash, {});
    assert.deepEqual(filters(), { applied, draft });

    api.overview = async () => { throw new Error("Refresh unavailable"); };
    api.updateModel = async () => saved;
    await appStore.updateCursorModel(oldModel.model_hash, {});
    assert.deepEqual(filters(), {
      applied: [saved.model_hash, other.model_hash],
      draft: ["alias", saved.model_hash, "plugin"],
    });
    // A hidden overview can miss multiple catalog changes before it becomes visible again.
    appStore.selectOverviewModels([]);
    api.updateModel = async () => oldModel;
    await appStore.updateCursorModel(saved.model_hash, {});
    assert.deepEqual(filters(), { applied, draft: [] });
    assert.deepEqual(draft, ["alias", oldModel.model_hash, "plugin"]);
  });
});

test("a rejected model write preserves the prior state and a same-ID receipt updates only the record", async () => {
  await withFixture(async ({ api, appStore, oldModel, other }) => {
    const before = appStore.getSnapshot();
    api.updateModel = async () => { throw new Error("Fixture save unavailable"); };
    assert.equal(await appStore.updateCursorModel(oldModel.model_hash, { display_name: "Unconfirmed edit" }), null);
    const failed = appStore.getSnapshot();
    assert.equal(failed.models, before.models);
    assert.equal(failed.modelChannels, before.modelChannels);
    assert.equal(failed.aliases, before.aliases);
    assert.equal(failed.error, "Fixture save unavailable");

    const saved = { ...oldModel, tooltip_data: "Confirmed server note" };
    api.updateModel = async () => saved;
    api.overview = async () => { throw new Error("Fixture statistics unavailable"); };
    assert.deepEqual(await appStore.updateCursorModel(oldModel.model_hash, { tooltip_data: "Confirmed server note" }), saved);
    assert.deepEqual(appStore.getSnapshot().models, [saved, other]);
    assert.equal(appStore.getSnapshot().modelChannels, before.modelChannels);
    assert.equal(appStore.getSnapshot().aliases, before.aliases);
  });
});

for (const action of ["disable", "enable", "initialize"]) {
  test(`a delayed model refresh cannot roll back a confirmed Cursor ${action}`, () =>
    withFixture(async ({ api, appStore, oldModel }) => {
      const status = (enabled, ca = "ready") => ({
        ca, integration: enabled ? "enabled" : "disabled", settings_applied: enabled,
      });
      const before = status(action === "disable", action === "initialize" ? "missing" : "ready");
      const confirmed = status(action === "enable", action === "initialize" ? "untrusted" : "ready");
      api.cursorHarness = async () => before;
      api.setCursorEnabled = async enabled => status(enabled);
      api.initializeCursorCa = async () => confirmed;
      let finish;
      api.models = () => new Promise(resolve => { finish = resolve; });
      const pending = appStore.refresh();
      if (action === "initialize") await appStore.initializeCursorCa();
      else await appStore.setCursorEnabled(action === "enable");
      assert.deepEqual(appStore.getSnapshot().cursorHarness, confirmed);
      finish([oldModel]);
      await pending;
      assert.deepEqual(appStore.getSnapshot().models, [oldModel]);
      assert.deepEqual(appStore.getSnapshot().cursorHarness, confirmed);

      api.models = async () => [];
      await appStore.refresh();
      assert.deepEqual(appStore.getSnapshot().cursorHarness, before);
    }));
}
