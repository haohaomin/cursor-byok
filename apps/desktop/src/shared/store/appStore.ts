import { useSyncExternalStore } from "react";
import { api, type Alias, type AliasMetrics, type AliasSettings, type CursorHarnessStatus, type LlmCall, type Model, type ModelInput, type ModelChannelCatalog, type ModelTokenPricing, type Overview, type PluginDescriptor, type PluginRuntimeStatus, type PortSettings, type TokenPricingSettings } from "../api";
import { applyTheme, isThemeId, type ThemeId } from "../theme/theme";

export const DEFAULT_TOKEN_PRICING: TokenPricingSettings = {
  input_per_million: 5.0,
  output_per_million: 25.0,
  cache_read_per_million: 0.5,
  cache_write_per_million: 6.25,
};

type PluginListSettled = "ready" | "unavailable";
export type PluginListRead =
  | { status: PluginListSettled }
  | { status: "pending"; generation: number; previous: PluginListSettled | null };

export type AppSnapshot = {
  models: Model[];
  modelChannels: ModelChannelCatalog;
  aliases: Alias[];
  aliasMetrics: AliasMetrics[];
  aliasSettings: AliasSettings | null;
  calls: LlmCall[];
  overview: Overview;
  detailed: boolean;
  ports: PortSettings;
  pricing: TokenPricingSettings;
  modelPricing: ModelTokenPricing[];
  busy: boolean;
  error: string | null;
  theme: ThemeId;
  themeSaving: boolean;
  cursorHarness: CursorHarnessStatus | null;
  cursorBusy: boolean;
  pluginRuntime: PluginRuntimeStatus | null;
  plugins: PluginDescriptor[];
  pluginListRead: PluginListRead;
};

const savedTheme = (): ThemeId => {
  const saved = typeof document === "undefined" ? null : document.documentElement.dataset.themePreference ?? null;
  return isThemeId(saved) ? saved : "system";
};

let snapshot: AppSnapshot = {
  models: [],
  modelChannels: { channels: [], selection: { mode: "all" } },
  aliases: [],
  aliasMetrics: [],
  aliasSettings: null,
  calls: [],
  overview: {
    metrics: {
      llm_calls: 0,
      successful_calls: 0,
      failed_calls: 0,
      token_usage: 0,
      prompt_tokens: 0,
      input_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      output_tokens: 0,
    },
    model_usage: [],
    token_usage_granularity: "day",
    token_usage_series: [],
  },
  detailed: false,
  ports: { proxy_port: 0, service_port: 0 },
  pricing: DEFAULT_TOKEN_PRICING,
  modelPricing: [],
  busy: false,
  error: null,
  theme: savedTheme(),
  themeSaving: false,
  cursorHarness: null,
  cursorBusy: false,
  pluginRuntime: null,
  plugins: [],
  pluginListRead: { status: "pending", generation: 0, previous: null },
};

let pluginRevision = 0;
let pluginSnapshotRevision = 0;
let refreshRevision = 0;
let aliasRevision = 0;

export function pluginListStatus(read: PluginListRead): PluginListRead["status"] {
  // A retired read no longer owns the directory indicator.
  return read.status === "pending" && read.generation !== pluginRevision
    ? read.previous ?? "unavailable"
    : read.status;
}

const listeners = new Set<() => void>();

function update(patch: Partial<AppSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
}

async function perform(task: () => Promise<void>) {
  update({ error: null });
  try {
    await task();
  } catch (cause) {
    update({ error: cause instanceof Error ? cause.message : String(cause) });
  }
}

export const appStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: () => snapshot,

  updateAliases(change: (aliases: Alias[]) => Alias[]) {
    aliasRevision += 1;
    update({ aliases: change(snapshot.aliases) });
  },

  updateAliasSettings(aliasSettings: AliasSettings) {
    aliasRevision += 1;
    update({ aliasSettings });
  },

  async refreshAliases() {
    const revision = ++aliasRevision;
    const [aliases, aliasMetrics, aliasSettings] = await Promise.all([api.aliases(), api.aliasMetrics(), api.aliasSettings()]);
    if (revision === aliasRevision) update({ aliases, aliasMetrics, aliasSettings });
  },

  async refresh() {
    const refreshId = ++refreshRevision;
    const pluginRevisionAtStart = pluginRevision;
    const aliasRevisionAtStart = aliasRevision;
    update({ busy: true, error: null });
    try {
      const [models, calls, overview, settings, ports, pricing, modelPricing, cursorHarness, pluginRuntime, aliases, aliasMetrics, aliasSettings, modelChannels] = await Promise.all([
        api.models(),
        api.calls(),
        api.overview(),
        api.observability(),
        api.ports(),
        api.pricingSettings(),
        api.modelPricingSettings(),
        api.cursorHarness(),
        api.pluginRuntime().catch((cause) => {
          // Runtime failures belong to the plugin lifecycle. Keep them out of
          // the aggregate catch, which also handles unrelated model/settings IO.
          if (refreshId === refreshRevision && pluginRevisionAtStart === pluginRevision) {
            update({ error: cause instanceof Error ? cause.message : String(cause) });
          }
          return null;
        }),
        api.aliases(),
        api.aliasMetrics(),
        api.aliasSettings(),
        api.channels(),
        // Publish plugin reads independently: an unrelated API failure must not
        // discard a successfully fetched, newer plugin snapshot.
        appStore.refreshPlugins(),
      ]);
      if (refreshId === refreshRevision) {
        update({
          models, calls, overview, modelChannels,
          ...(aliasRevisionAtStart === aliasRevision ? { aliases, aliasMetrics, aliasSettings } : {}),
          detailed: settings.detailed, ports, pricing, modelPricing, cursorHarness,
          ...(pluginRevisionAtStart === pluginRevision && pluginRuntime ? { pluginRuntime } : {}),
        });
      }
    } catch (cause) {
      if (refreshId === refreshRevision) update({ error: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      if (refreshId === refreshRevision) update({ busy: false });
    }
  },

  async deleteModel(modelHash: string) {
    await perform(async () => {
      await api.deleteModel(modelHash);
      await appStore.refresh();
    });
  },

  async initializeCursorCa() {
    update({ cursorBusy: true, error: null });
    try {
      const status = await api.initializeCursorCa();
      update({ cursorHarness: status });
      return status;
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
      return null;
    } finally { update({ cursorBusy: false }); }
  },
  async resetPlugins() {
    pluginRevision += 1;
    update({ error: null });
    try {
      const pluginRuntime = await api.resetPlugins();
      pluginRevision += 1;
      update({ pluginRuntime, plugins: [] });
      return true;
    } catch (cause) {
      pluginRevision += 1;
      update({ error: cause instanceof Error ? cause.message : String(cause) });
      await appStore.refreshPluginRuntime();
      return false;
    }
  },
  async initializePluginRuntime() {
    const revision = pluginRevision;
    update({ error: null });
    try {
      const pluginRuntime = await api.initializePluginRuntime();
      if (revision !== pluginRevision) return null;
      update({ pluginRuntime });
      if (pluginRuntime.state === "ready") await appStore.refreshPlugins();
      if (revision !== pluginRevision) return null;
      return pluginRuntime;
    } catch (cause) {
      if (revision === pluginRevision) {
        update({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      return null;
    }
  },
  async refreshPluginRuntime() {
    const revision = pluginRevision;
    try {
      const wasReady = snapshot.pluginRuntime?.state === "ready";
      const pluginRuntime = await api.pluginRuntime();
      if (revision !== pluginRevision) return null;
      update({ pluginRuntime });
      if (!wasReady && pluginRuntime.state === "ready") {
        await appStore.refreshPlugins();
      }
      if (revision !== pluginRevision) return null;
      return pluginRuntime;
    } catch (cause) {
      if (revision === pluginRevision) {
        update({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      return null;
    }
  },
  async cancelPluginRuntimeInitialization() {
    const revision = pluginRevision;
    try {
      const pluginRuntime = await api.cancelPluginRuntimeInitialization();
      if (revision !== pluginRevision) return null;
      update({ pluginRuntime });
      return pluginRuntime;
    } catch (cause) {
      if (revision === pluginRevision) {
        update({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      return null;
    }
  },
  async refreshPlugins() {
    const revision = pluginRevision;
    const request = ++pluginSnapshotRevision;
    const list = snapshot.pluginListRead;
    update({
      pluginListRead: {
        status: "pending", generation: revision,
        previous: list.status === "pending" ? list.previous : list.status,
      },
    });
    try {
      const plugins = await api.plugins();
      if (revision === pluginRevision && request === pluginSnapshotRevision) {
        update({ plugins, pluginListRead: { status: "ready" } });
      }
    } catch {
      if (revision === pluginRevision && request === pluginSnapshotRevision) {
        update({ pluginListRead: { status: "unavailable" } });
      }
    }
  },
  async removePluginConfiguration(pluginId: string) {
    await perform(async () => {
      await api.removePluginConfiguration(pluginId);
      await appStore.refreshPlugins();
    });
  },
  async setCursorEnabled(enabled: boolean) {
    update({ cursorBusy: true, error: null });
    try { update({ cursorHarness: await api.setCursorEnabled(enabled) }); }
    catch (cause) { update({ error: cause instanceof Error ? cause.message : String(cause) }); }
    finally { update({ cursorBusy: false }); }
  },
  async changeChannels(task: () => Promise<unknown>) {
    update({ cursorBusy: true, error: null });
    try {
      await task();
      await appStore.refresh();
      return true;
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
      return false;
    } finally { update({ cursorBusy: false }); }
  },
  async createModels(models: ModelInput[], channelId?: string) {
    update({ cursorBusy: true, error: null });
    try {
      const created = await (channelId ? api.createChannelModels(channelId, models) : api.createModels(models));
      await appStore.refresh();
      return created;
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
      return null;
    } finally { update({ cursorBusy: false }); }
  },
  async importV0049Models() {
    update({ cursorBusy: true, error: null });
    try {
      const result = await api.importV0049Models();
      await appStore.refresh();
      return result;
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
      return null;
    } finally { update({ cursorBusy: false }); }
  },
  async updateCursorModel(hash: string, model: ModelInput) {
    update({ cursorBusy: true, error: null });
    try {
      const updated = await api.updateModel(hash, model);
      await appStore.refresh();
      return updated;
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
      return null;
    } finally { update({ cursorBusy: false }); }
  },
  async reorderCursorModels(modelHashes: string[]) {
    const previous = snapshot.models;
    const byHash = new Map(previous.map((model) => [model.model_hash, model]));
    if (modelHashes.length !== previous.length || new Set(modelHashes).size !== previous.length) {
      update({ error: t("模型配置已发生变化，请刷新后重试") });
      return false;
    }
    const reordered: Model[] = [];
    for (const [index, hash] of modelHashes.entries()) {
      const model = byHash.get(hash);
      if (!model) {
        update({ error: t("模型配置已发生变化，请刷新后重试") });
        return false;
      }
      reordered.push({ ...model, sort_order: index + 1 });
    }
    update({ models: reordered, cursorBusy: true, error: null });
    try {
      update({ models: await api.reorderModels(modelHashes) });
      return true;
    } catch (cause) {
      update({
        models: previous,
        error: cause instanceof Error ? cause.message : String(cause),
      });
      return false;
    } finally {
      update({ cursorBusy: false });
    }
  },

  async refreshCalls() {
    try {
      update({ calls: await api.calls() });
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  },

  async openCallDetails(callId: string) {
    await perform(() => api.openCallDetails(callId));
  },
  async updateDetailed(detailed: boolean) {
    await perform(async () => update(await api.setObservability(detailed)));
  },
  async updatePorts(ports: PortSettings) {
    try {
      update({ error: null });
      update({ ports: await api.setPorts(ports) });
      return true;
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
      return false;
    }
  },
  async updatePricingSettings(pricing: TokenPricingSettings) {
    try {
      update({ error: null });
      update({ pricing: await api.setPricingSettings(pricing) });
      return true;
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
      return false;
    }
  },
  async updateModelPricingSettings(modelPricing: ModelTokenPricing[]) {
    try {
      update({ error: null });
      update({ modelPricing: await api.setModelPricingSettings(modelPricing) });
      return true;
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
      return false;
    }
  },
  async selectTheme(theme: ThemeId) {
    if (snapshot.themeSaving) return;
    update({ themeSaving: true, error: null });
    try {
      const saved = await api.setThemePreference(theme);
      applyTheme(saved);
      document.documentElement.dataset.themePreference = saved;
      update({ theme: saved });
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      update({ themeSaving: false });
    }
  },
};

export function useAppStore() {
  return useSyncExternalStore(appStore.subscribe, appStore.getSnapshot);
}
