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
    const modelTestAuthority = await server.ssrLoadModule("/src/shared/store/modelTestAuthority.ts");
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
    await run({ api, appStore, overview, oldModel, other, catalog, alias, metrics, rates, modelTestAuthority });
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

function scopeModel(model, changes = {}) {
  return { ...model, type: "openai", created_at_ms: 100, updated_at_ms: 100,
    max_completion_tokens: 32, anthropic_max_tokens: null, ...changes };
}

test("ordinary model test scopes track configured effective cap, not cosmetic changes", () =>
  withFixture(async ({ oldModel, other, modelTestAuthority }) => {
    const { configuredModelTestMax: cap, reconcileModelTestScopes: reconcile } = modelTestAuthority;
    const a = scopeModel(oldModel), b = scopeModel(other, { max_completion_tokens: 128 });
    const first = reconcile(new Map(), [a, b]);
    const aScope = first.get(a.model_hash), bScope = first.get(b.model_hash);
    assert.equal(aScope.maxOutputTokens, 32);
    assert.deepEqual(Object.keys(aScope).sort(), ["createdAtMs", "maxOutputTokens", "type"]);
    const cosmetic = { ...a, tooltip_data: "Metadata", group_name: "Group", sort_order: 9,
      updated_at_ms: 200, anthropic_max_tokens: 9 };
    assert.equal(reconcile(first, [b, cosmetic]), first);
    const changed = { ...a, max_completion_tokens: 1024 };
    const second = reconcile(first, [changed, b]);
    assert.notEqual(second.get(a.model_hash), aScope);
    assert.equal(second.get(b.model_hash), bScope);
    assert.equal(first.get(a.model_hash), aScope);
    assert.equal(a.max_completion_tokens, 32);
    const reversed = reconcile(second, [a, b]);
    assert.notEqual(reversed.get(a.model_hash), aScope);
    const removed = reconcile(reversed, [b]);
    assert.equal(removed.has(a.model_hash), false);
    assert.notEqual(reconcile(removed, [a, b]).get(a.model_hash), reversed.get(a.model_hash));
    assert.notEqual(reconcile(first, [{ ...a, created_at_ms: 300 }, b]).get(a.model_hash), aScope);
    assert.notEqual(reconcile(first, [{ ...a, type: "anthropic" }, b]).get(a.model_hash), aScope);

    const fallback = { ...a, max_completion_tokens: null };
    const defaultScopes = reconcile(new Map(), [fallback]);
    assert.equal(cap(fallback), 65_536);
    assert.equal(reconcile(defaultScopes, [{ ...fallback, max_completion_tokens: 65_536 }]), defaultScopes);
    const anthropic = { ...a, type: "anthropic", max_completion_tokens: 32 };
    const anthropicScopes = reconcile(new Map(), [anthropic]);
    assert.equal(cap(anthropic), 32);
    assert.equal(reconcile(anthropicScopes, [{ ...anthropic, anthropic_max_tokens: 32 }]), anthropicScopes);
    assert.equal(cap({ ...anthropic, anthropic_max_tokens: 128 }), 128);
    assert.notEqual(reconcile(anthropicScopes, [{ ...anthropic, anthropic_max_tokens: 128 }]), anthropicScopes);
  }));

test("accepted model test scopes ignore failed and superseded catalogue reads", () =>
  withFixture(async ({ api, appStore, oldModel, other }) => {
    const a = scopeModel(oldModel), b = scopeModel(other, { max_completion_tokens: 128 });
    const changed = { ...a, max_completion_tokens: 1024, updated_at_ms: 200 };
    const scopes = () => appStore.getSnapshot().modelTestScopes;
    api.models = async () => [a, b];
    await appStore.refresh();
    const original = scopes(), originalA = original.get(a.model_hash), originalB = original.get(b.model_hash);
    let releaseOld;
    api.models = () => new Promise(resolve => { releaseOld = () => resolve([changed, b]); });
    const pending = appStore.refresh();
    try {
      const metadata = { ...a, tooltip_data: "Metadata", updated_at_ms: 300 };
      api.models = async () => [metadata, b];
      await appStore.refresh();
      assert.deepEqual(appStore.getSnapshot().models, [metadata, b]);
      assert.equal(scopes(), original);
      releaseOld();
      await pending;
      assert.deepEqual(appStore.getSnapshot().models, [metadata, b]);
      assert.equal(scopes(), original);

      api.models = async () => { throw new Error("Fixture directory unavailable"); };
      await appStore.refresh();
      assert.deepEqual(appStore.getSnapshot().models, [metadata, b]);
      assert.equal(scopes(), original);

      api.models = async () => [changed, b];
      await appStore.refresh();
      const changedA = scopes().get(a.model_hash);
      assert.notEqual(changedA, originalA);
      assert.equal(changedA.maxOutputTokens, 1024);
      assert.equal(scopes().get(b.model_hash), originalB);
      // Both accepted publications happen without a mounted model page.
      api.models = async () => [a, b];
      await appStore.refresh();
      const newA = scopes().get(a.model_hash);
      assert.notEqual(newA, originalA);
      assert.notEqual(newA, changedA);
      api.models = async () => [b];
      await appStore.refresh();
      assert.equal(scopes().has(a.model_hash), false);
      api.models = async () => [a, b];
      await appStore.refresh();
      assert.notEqual(scopes().get(a.model_hash), newA);
      assert.equal(scopes().get(b.model_hash), originalB);
    } finally {
      releaseOld?.();
      await pending;
    }
  }));

test("a model test scope follows its successful same-ID save receipt even when reread fails", () =>
  withFixture(async ({ api, appStore, oldModel, other }) => {
    const a = scopeModel(oldModel), b = scopeModel(other, { max_completion_tokens: 128 });
    api.models = async () => [a, b];
    await appStore.refresh();
    const scopes = () => appStore.getSnapshot().modelTestScopes;
    const first = scopes();
    const saved = { ...a, max_completion_tokens: 1024, updated_at_ms: 200 };
    api.updateModel = async () => { throw new Error("Fixture save refused"); };
    assert.equal(await appStore.updateCursorModel(a.model_hash, {}), null);
    assert.equal(scopes(), first);
    api.updateModel = async () => saved;
    api.overview = async () => { throw new Error("Fixture statistics unavailable"); };
    assert.deepEqual(await appStore.updateCursorModel(a.model_hash, {}), saved);
    assert.deepEqual(appStore.getSnapshot().models, [saved, b]);
    assert.equal(scopes().get(a.model_hash).maxOutputTokens, 1024);
    assert.notEqual(scopes().get(a.model_hash), first.get(a.model_hash));
    assert.equal(scopes().get(b.model_hash), first.get(b.model_hash));
  }));
