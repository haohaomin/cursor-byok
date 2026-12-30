import { useSyncExternalStore } from "react";
import { api, type Alias, type AliasMetrics, type AliasSettings, type CursorHarnessStatus, type LlmCall, type Model, type ModelInput, type ModelChannelCatalog, type ModelTokenPricing, type Overview, type PluginDescriptor, type PluginResourceAction, type PluginResourceDescriptor, type PluginRuntimeStatus, type PortSettings, type TokenPricingSettings, type TokenPricingSnapshot } from "../api";
import { applyTheme, isThemeId, type ThemeId } from "../theme/theme";
import { applyAutomation, automationKey, type AutomationTarget } from "./pluginAutomation";
import { reconcileAddMethodPresence } from "./pluginAddMethodPresence";
import { reconcilePluginModelAuthority, type PluginModelAuthorityMap } from "./pluginModelAuthority";
import { reconcileModelTestScopes, type OrdinaryModelTestScope } from "./modelTestAuthority";

export const DEFAULT_TOKEN_PRICING: TokenPricingSettings = {
  input_per_million: 5.0,
  output_per_million: 25.0,
  cache_read_per_million: 0.5,
  cache_write_per_million: 6.25,
};

// The placeholder must not be mistaken for management-confirmed automatic ports.
export const UNCONFIRMED_PORT_SETTINGS: PortSettings = { proxy_port: 0, service_port: 0 };

type AliasReadStatus = "unknown" | "ready" | "unavailable";
type PluginListSettled = "ready" | "unavailable";
export type PluginListRead =
  | { status: PluginListSettled }
  | { status: "pending"; generation: number; previous: PluginListSettled | null };

export type BatchActionTarget = {
  resource: PluginResourceDescriptor;
  action: PluginResourceAction;
  identity: symbol;
};

export type AppSnapshot = {
  models: Model[];
  modelTestScopes: ReadonlyMap<string, OrdinaryModelTestScope>;
  modelChannels: ModelChannelCatalog;
  modelChannelsConfirmed: boolean;
  aliases: Alias[];
  aliasSettings: AliasSettings | null;
  aliasConfigStatus: AliasReadStatus;
  aliasMetrics: AliasMetrics[];
  aliasMetricsStatus: AliasReadStatus;
  aliasMetricsError: string | null;
  calls: LlmCall[];
  callsRead: "pending" | "ready" | "unavailable";
  overview: Overview;
  overviewModels: { applied: string[]; draft: string[] };
  detailed: boolean | null;
  detailedSaving: boolean;
  ports: PortSettings;
  pricing: TokenPricingSettings;
  modelPricing: ModelTokenPricing[];
  busy: boolean;
  error: string | null;
  // Keep the cause of a failed required refresh with the unavailable Cursor gate.
  requiredRefreshError: string | null;
  theme: ThemeId;
  themeSaving: boolean;
  cursorHarness: CursorHarnessStatus | null;
  cursorBusy: boolean;
  pluginRuntime: PluginRuntimeStatus | null;
  plugins: PluginDescriptor[];
  pluginPresence: ReadonlyMap<string, symbol>;
  pendingAutomations: ReadonlyMap<string, symbol>;
  pluginBatches: ReadonlyMap<string, BatchActionTarget[]>;
  pluginAddMethodPresence: ReadonlyMap<string, number>;
  pluginListRead: PluginListRead;
  pluginProviderPresence: ReadonlyMap<string, symbol>;
  pluginModelAuthority: PluginModelAuthorityMap;
};

const savedTheme = (): ThemeId => {
  const saved = typeof document === "undefined" ? null : document.documentElement.dataset.themePreference ?? null;
  return isThemeId(saved) ? saved : "system";
};

let snapshot: AppSnapshot = {
  models: [],
  modelTestScopes: new Map(),
  modelChannels: { channels: [], selection: { mode: "all" } },
  modelChannelsConfirmed: false,
  aliases: [],
  aliasSettings: null,
  aliasConfigStatus: "unknown",
  aliasMetrics: [],
  aliasMetricsStatus: "unknown",
  aliasMetricsError: null,
  calls: [],
  callsRead: "pending",
  overviewModels: { applied: [], draft: [] },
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
  detailed: null,
  detailedSaving: false,
  ports: UNCONFIRMED_PORT_SETTINGS,
  pricing: DEFAULT_TOKEN_PRICING,
  modelPricing: [],
  busy: false,
  error: null,
  requiredRefreshError: null,
  theme: savedTheme(),
  themeSaving: false,
  cursorHarness: null,
  cursorBusy: false,
  pluginRuntime: null,
  plugins: [],
  pluginPresence: new Map(),
  pendingAutomations: new Map(),
  pluginBatches: new Map(),
  pluginAddMethodPresence: new Map(),
  pluginListRead: { status: "pending", generation: 0, previous: null },
  pluginProviderPresence: new Map(),
  pluginModelAuthority: new Map(),
};

let detailedSaveRevision = 0;
let pluginRevision = 0;
let addMethodPresenceSequence = 0;
let pluginSnapshotRevision = 0;
let pluginRuntimeReadRevision = 0;
let publishedPluginRuntimeRead = 0;
let refreshRevision = 0;
let modelCatalogRevision = 0;
let aliasRevision = 0;
let aliasConfigReadRevision = 0;
let aliasConfigPublishedRevision = 0;
let aliasMetricsReadRevision = 0;
let portsRevision = 0;
let cursorHarnessRevision = 0;
let pricingRevision = 0;
let callsRevision = 0;
let settledCallsRevision = 0;

export function pluginListStatus(read: PluginListRead): PluginListRead["status"] {
  // A retired read no longer owns the directory indicator.
  return read.status === "pending" && read.generation !== pluginRevision
    ? read.previous ?? "unavailable"
    : read.status;
}

const listeners = new Set<() => void>();

function update(patch: Partial<AppSnapshot>) {
  if (patch.models) {
    patch = {
      ...patch,
      modelTestScopes: reconcileModelTestScopes(snapshot.modelTestScopes, patch.models),
    };
  }
  // Cached routes may miss intermediate successful directory publications.
  // Keep each identity only while the same plugin ID is continuously present.
  // Failed reads do not replace plugins, so these visits remain valid.
  if (patch.plugins !== undefined) {
    const plugins = patch.plugins;
    patch = {
      ...patch,
      pluginPresence: new Map(plugins.map(plugin => [plugin.id, snapshot.pluginPresence.get(plugin.id) ?? Symbol()])),
      pluginAddMethodPresence: reconcileAddMethodPresence(plugins, snapshot.pluginAddMethodPresence, () => ++addMethodPresenceSequence),
    };
  }
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
}

// Hidden routes can miss intermediate directory updates. Keep an identity
// only while the same batch action is continuously available across reads.
function pluginBatches(plugins: PluginDescriptor[]) {
  const batches = new Map<string, BatchActionTarget[]>();
  for (const plugin of plugins) {
    const previous = snapshot.pluginBatches.get(plugin.id);
    const targets: BatchActionTarget[] = [];
    for (const resource of plugin.resources) {
      for (const action of resource.actions) {
        if (action.target !== "resource" || action.destructive) continue;
        const same = previous?.find((item) => item.resource.type === resource.type && item.action.id === action.id);
        targets.push({ resource, action, identity: same?.identity ?? Symbol() });
      }
    }
    batches.set(plugin.id, targets);
  }
  return batches;
}

export const pluginProviderPresenceKey = (pluginId: string, providerId: string) => JSON.stringify([pluginId, providerId]);

// Reconcile only authoritative accepted directory snapshots. Hidden provider
// editors can miss a successful absence and subsequent same-ID publication.
function reconcileProviderPresence(plugins: PluginDescriptor[]) {
  const next = new Map<string, symbol>();
  for (const plugin of plugins) {
    for (const provider of plugin.providers) {
      const key = pluginProviderPresenceKey(plugin.id, provider.id);
      next.set(key, next.get(key) ?? snapshot.pluginProviderPresence.get(key) ?? Symbol());
    }
  }
  return next;
}

function acceptCallsRead(revision: number) {
  // A pending newer read must not starve the table. Once a result settles,
  // neither an older success nor an older error may supersede its status.
  if (revision <= settledCallsRevision) return false;
  settledCallsRevision = revision;
  return true;
}

function pluginRuntimeReadCanPublish(revision: number, request: number) {
  return revision === pluginRevision && request > publishedPluginRuntimeRead;
}

function acceptPluginRuntimeRead(revision: number, request: number) {
  if (!pluginRuntimeReadCanPublish(revision, request)) return false;
  // A slow poll may publish while a newer one is pending, but never afterwards.
  publishedPluginRuntimeRead = request;
  return true;
}

function publishPluginRuntimeAction(pluginRuntime: PluginRuntimeStatus) {
  // A confirmed action supersedes all runtime snapshots already in flight.
  publishedPluginRuntimeRead = pluginRuntimeReadRevision;
  update({ pluginRuntime });
}

function publishSavedModel(previousHash: string, saved: Model) {
  const nextHash = saved.model_hash;
  const matches = (model: Model) => model.model_hash === previousHash || model.model_hash === nextHash;
  const index = snapshot.models.findIndex(matches);
  const models = index === -1
    ? [...snapshot.models, saved]
    : snapshot.models.flatMap((model, i) => i === index ? [saved] : matches(model) ? [] : [model]);
  modelCatalogRevision += 1;
  if (previousHash === nextHash) {
    update({ models });
    return;
  }

  // The model update cascades its ID to both channel membership and API alias targets.
  const modelChannels = {
    ...snapshot.modelChannels,
    channels: snapshot.modelChannels.channels.map((channel) => channel.model_hashes.includes(previousHash)
      ? { ...channel, model_hashes: channel.model_hashes.map((hash) => hash === previousHash ? nextHash : hash) }
      : channel),
  };
  const aliases = snapshot.aliases.map((alias) => {
    const targets = alias.targets.map((target) => target.source.type === "api" && target.source.model_hash === previousHash
      ? { ...target, source: { ...target.source, model_hash: nextHash } }
      : target);
    return targets.some((target, i) => target !== alias.targets[i]) ? { ...alias, targets } : alias;
  });
  aliasRevision += 1;
  // A hidden overview may miss several renames. Move its filters with each confirmed ID.
  const rekey = (ids: string[]) => ids.includes(previousHash)
    ? [...new Set(ids.map(id => id === previousHash ? nextHash : id))]
    : ids;
  const { applied, draft } = snapshot.overviewModels;
  update({ models, modelChannels, aliases, overviewModels: { applied: rekey(applied), draft: rekey(draft) } });
}

async function perform(task: () => Promise<void>) {
  update({ error: null });
  try {
    await task();
  } catch (cause) {
    update({ error: cause instanceof Error ? cause.message : String(cause) });
  }
}

function readAliasConfiguration() {
  const revision = ++aliasConfigReadRevision;
  const savedRevision = aliasRevision;
  // An earlier read may contribute progress, but may not overwrite a newer
  // confirmed configuration, explicit failure or already-saved user edit.
  const canPublish = () => revision > aliasConfigPublishedRevision && savedRevision === aliasRevision;
  const result = Promise.all([api.aliases(), api.aliasSettings()]).catch((cause) => {
    if (!canPublish()) return null;
    aliasConfigPublishedRevision = revision;
    update({ aliasConfigStatus: "unavailable" });
    throw cause;
  });
  const accept = (received: Awaited<typeof result>): Partial<AppSnapshot> => {
    if (!received || !canPublish()) return {};
    aliasConfigPublishedRevision = revision;
    const [aliases, aliasSettings] = received;
    return { aliases, aliasSettings, aliasConfigStatus: "ready" };
  };
  return { result, accept };
}

async function refreshAliasStatistics() {
  const revision = ++aliasMetricsReadRevision;
  try {
    const aliasMetrics = await api.aliasMetrics();
    if (revision === aliasMetricsReadRevision) update({ aliasMetrics, aliasMetricsStatus: "ready", aliasMetricsError: null });
  } catch (cause) {
    if (revision === aliasMetricsReadRevision) update({
      aliasMetricsStatus: "unavailable",
      aliasMetricsError: cause instanceof Error ? cause.message : String(cause),
    });
  }
}

export const appStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: () => snapshot,

  selectOverviewModels(draft: string[]) {
    update({ overviewModels: { ...snapshot.overviewModels, draft } });
  },

  applyOverviewModels(applied: string[]) {
    update({ overviewModels: { ...snapshot.overviewModels, applied } });
  },

  updateAliases(change: (aliases: Alias[]) => Alias[]) {
    aliasRevision += 1;
    update({ aliases: change(snapshot.aliases) });
  },

  updateAliasSettings(aliasSettings: AliasSettings) {
    aliasRevision += 1;
    update({ aliasSettings });
  },

  async refreshAliases() {
    void refreshAliasStatistics();
    const configuration = readAliasConfiguration();
    const changes = configuration.accept(await configuration.result);
    if (changes.aliasConfigStatus) update(changes);
  },

  async refresh() {
    const detailedSaveAtStart = detailedSaveRevision;
    const refreshId = ++refreshRevision;
    const modelCatalogRevisionAtStart = modelCatalogRevision;
    const pluginRevisionAtStart = pluginRevision;
    const pluginRuntimeRequest = ++pluginRuntimeReadRevision;
    const portsRevisionAtStart = portsRevision;
    const harnessRevisionAtStart = cursorHarnessRevision;
    const pricingRevisionAtStart = pricingRevision;
    update({ busy: true, error: null, requiredRefreshError: null });
    // Optional model-group statistics must not gate configuration or global refresh.
    void refreshAliasStatistics();
    let callsToAwait: Promise<void> | null = null;
    try {
      const configuration = readAliasConfiguration();
      const required = [
        api.models(),
        api.overview(),
        api.observability().then(({ detailed }) => ({ detailed })),
        api.ports(),
        api.tokenPricing(),
        api.cursorHarness(),
        api.pluginRuntime().catch((cause) => {
          // Runtime failures belong to the plugin lifecycle. Keep them out of
          // the aggregate catch, which also handles unrelated model/settings IO.
          if (refreshId === refreshRevision && pluginRuntimeRequest === pluginRuntimeReadRevision
              && pluginRuntimeReadCanPublish(pluginRevisionAtStart, pluginRuntimeRequest)) {
            update({ error: cause instanceof Error ? cause.message : String(cause) });
          }
          return null;
        }),
        api.channels(),
        configuration.result,
      ] as const;
      // Both the global and polling paths publish through one ordering gate.
      // Start the call read in its original order, independently of configuration publication.
      const callsReceipt = appStore.refreshCalls();
      const [models, overview, settings, ports, tokenPricing, cursorHarness, pluginRuntime, modelChannels, aliasConfiguration] = await Promise.all([
        ...required,
        // Publish plugin reads independently: an unrelated API failure must not
        // discard a successfully fetched, newer plugin snapshot.
        appStore.refreshPlugins(),
      ] as const);
      if (refreshId === refreshRevision) {
        // This refresh owns its copy of the GET value. Reconcile at publication,
        // not when the GET resolves: another member of Promise.all may still be pending.
        if (detailedSaveAtStart !== detailedSaveRevision && snapshot.detailed !== null) {
          settings.detailed = snapshot.detailed;
        }
        update({
          overview,
          ...(modelCatalogRevisionAtStart === modelCatalogRevision ? { models, modelChannels, modelChannelsConfirmed: true } : {}),
          ...configuration.accept(aliasConfiguration),
          detailed: settings.detailed,
          ...(harnessRevisionAtStart === cursorHarnessRevision ? { cursorHarness } : {}),
          ...(portsRevisionAtStart === portsRevision ? { ports } : {}),
          ...(pricingRevisionAtStart === pricingRevision ? { pricing: tokenPricing.global, modelPricing: tokenPricing.models } : {}),
          ...(pluginRuntime && acceptPluginRuntimeRead(pluginRevisionAtStart, pluginRuntimeRequest) ? { pluginRuntime } : {}),
        });
      }
      callsToAwait = callsReceipt;
    } catch (cause) {
      if (refreshId === refreshRevision) {
        const error = cause instanceof Error ? cause.message : String(cause);
        update({ error, requiredRefreshError: error });
      }
    } finally {
      if (refreshId === refreshRevision) update({ busy: false });
    }
    // Keep the awaited-success contract without re-locking the interface.
    if (callsToAwait) await callsToAwait;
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
      cursorHarnessRevision += 1;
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
      update({
        pluginRuntime, plugins: [], pluginBatches: new Map(), pendingAutomations: new Map(),
        pluginProviderPresence: new Map(), pluginModelAuthority: new Map(),
      });
      return null;
    } catch (cause) {
      pluginRevision += 1;
      const error = cause instanceof Error ? cause.message : String(cause);
      update({ error });
      await appStore.refreshPluginRuntime();
      return error;
    }
  },
  async initializePluginRuntime() {
    const revision = pluginRevision;
    update({ error: null });
    try {
      const pluginRuntime = await api.initializePluginRuntime();
      if (revision !== pluginRevision) return null;
      publishPluginRuntimeAction(pluginRuntime);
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
    const request = ++pluginRuntimeReadRevision;
    try {
      const pluginRuntime = await api.pluginRuntime();
      if (!acceptPluginRuntimeRead(revision, request)) return null;
      const wasReady = snapshot.pluginRuntime?.state === "ready";
      update({ pluginRuntime });
      if (!wasReady && pluginRuntime.state === "ready") {
        await appStore.refreshPlugins();
      }
      if (revision !== pluginRevision) return null;
      return pluginRuntime;
    } catch (cause) {
      if (request === pluginRuntimeReadRevision && pluginRuntimeReadCanPublish(revision, request)) {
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
      publishPluginRuntimeAction(pluginRuntime);
      return pluginRuntime;
    } catch (cause) {
      if (revision === pluginRevision) {
        update({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      return null;
    }
  },
  async setPluginDailyActionEnabled(target: AutomationTarget, enabled: boolean) {
    const key = automationKey(target);
    if (snapshot.pendingAutomations.has(key)) return;
    const request = Symbol();
    update({ pendingAutomations: new Map(snapshot.pendingAutomations).set(key, request) });
    try {
      const { pluginId, resourceType, resourceId, actionId } = target;
      const saved = await api.setPluginDailyActionEnabled(pluginId, resourceType, resourceId, actionId, enabled);
      if (snapshot.pendingAutomations.get(key) !== request) return;
      // Rows unmount during filtering and paging. Publish before refreshing so
      // a failed read keeps the receipt without restoring unavailable batches.
      const plugins = applyAutomation(snapshot.plugins, target, saved);
      update({ plugins, pluginBatches: snapshot.pluginBatches.size ? pluginBatches(plugins) : snapshot.pluginBatches });
    } finally {
      // A reset may have released this slot for a new write to the same ID.
      if (snapshot.pendingAutomations.get(key) === request) {
        const pendingAutomations = new Map(snapshot.pendingAutomations);
        pendingAutomations.delete(key);
        update({ pendingAutomations });
      }
    }
    // A confirmed write frees the switch even if the directory read stalls.
    await appStore.refreshPlugins();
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
        update({
          plugins, pluginBatches: pluginBatches(plugins), pluginListRead: { status: "ready" },
          pluginProviderPresence: reconcileProviderPresence(plugins),
          pluginModelAuthority: reconcilePluginModelAuthority(snapshot.pluginModelAuthority, plugins),
        });
      }
    } catch {
      if (revision === pluginRevision && request === pluginSnapshotRevision) {
        update({ pluginBatches: new Map(), pluginListRead: { status: "unavailable" } });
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
    try {
      const cursorHarness = await api.setCursorEnabled(enabled);
      cursorHarnessRevision += 1;
      update({ cursorHarness });
    }
    catch (cause) { update({ error: cause instanceof Error ? cause.message : String(cause) }); }
    finally { update({ cursorBusy: false }); }
  },
  async changeChannels(task: () => Promise<unknown>) {
    update({ cursorBusy: true, error: null });
    try {
      await task();
      await appStore.refresh();
      return { error: null };
    } catch (cause) {
      // A concurrent refresh can replace the shared error before the caller resumes.
      const error = cause instanceof Error ? cause.message : String(cause);
      update({ error });
      return { error };
    } finally { update({ cursorBusy: false }); }
  },
  async createModels(models: ModelInput[], channelId?: string, onFailure?: (error: string) => void) {
    update({ cursorBusy: true, error: null });
    try {
      const created = await (channelId ? api.createChannelModels(channelId, models) : api.createModels(models));
      await appStore.refresh();
      return created;
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      update({ error });
      onFailure?.(error);
      return null;
    } finally { update({ cursorBusy: false }); }
  },
  async confirmV0049Models(previewTicket: string) {
    update({ cursorBusy: true, error: null });
    try {
      const result = await api.confirmV0049Models(previewTicket);
      await appStore.refresh();
      return result;
    } finally { update({ cursorBusy: false }); }
  },
  async updateCursorModel(hash: string, model: ModelInput, onFailure?: (error: string) => void) {
    update({ cursorBusy: true, error: null });
    try {
      const updated = await api.updateModel(hash, model);
      publishSavedModel(hash, updated);
      await appStore.refresh();
      return updated;
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      update({ error });
      onFailure?.(error);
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
      const confirmed = await api.reorderModels(modelHashes);
      // A successful reorder is an authoritative catalog mutation, just
      // like a confirmed model save. Older global reads cannot undo it.
      modelCatalogRevision += 1;
      update({ models: confirmed });
      return true;
    } catch (cause) {
      update({
        // Do not roll back a catalog that replaced our optimistic order.
        ...(snapshot.models === reordered ? { models: previous } : {}),
        error: cause instanceof Error ? cause.message : String(cause),
      });
      return false;
    } finally {
      update({ cursorBusy: false });
    }
  },

  async refreshCalls() {
    const revision = ++callsRevision;
    try {
      const calls = await api.calls();
      // Faster polling than the server can respond must not starve the table.
      if (acceptCallsRead(revision)) update({ calls, callsRead: "ready" });
    } catch (cause) {
      if (acceptCallsRead(revision)) update({
        callsRead: "unavailable",
        ...(revision === callsRevision ? { error: cause instanceof Error ? cause.message : String(cause) } : {}),
      });
    }
  },

  discardClearedCalls() {
    // A successful all-clear is authoritative even if the next poll fails.
    settledCallsRevision = ++callsRevision;
    update({ calls: [], callsRead: "ready" });
  },

  async openCallDetails(callId: string) {
    await perform(() => api.openCallDetails(callId));
  },
  async updateDetailed(detailed: boolean) {
    if (snapshot.detailedSaving) return;
    update({ detailedSaving: true });
    try {
      await perform(async () => {
        const saved = await api.setObservability(detailed);
        detailedSaveRevision += 1;
        update(saved);
      });
    } finally {
      update({ detailedSaving: false });
    }
  },
  async updatePorts(ports: PortSettings) {
    try {
      update({ error: null });
      const saved = await api.setPorts(ports);
      // A refresh already in flight must not restore ports from before this save.
      portsRevision += 1;
      update({ ports: saved });
      return true;
    } catch (cause) {
      update({ error: cause instanceof Error ? cause.message : String(cause) });
      return false;
    }
  },
  async updateTokenPricing(settings: TokenPricingSnapshot) {
    try {
      update({ error: null });
      const saved = await api.setTokenPricing(settings);
      // A global refresh that started before this save cannot roll back either rate.
      pricingRevision += 1;
      update({ pricing: saved.global, modelPricing: saved.models });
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
