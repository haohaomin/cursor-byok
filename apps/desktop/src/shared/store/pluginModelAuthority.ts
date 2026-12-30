import type { PluginDescriptor, PluginModelDescriptor } from "../api";

export type PluginModelAuthority = Readonly<{ modelId: string; enabled: boolean; token: symbol }>;
export type PluginModelAuthorityMap = ReadonlyMap<string, PluginModelAuthority>;
export type PluginModelChoice = Readonly<{ enabled: boolean; token: symbol }>;

export const pluginModelAuthorityKey = (pluginId: string, providerId: string, id: string) =>
  JSON.stringify([pluginId, providerId, id]);

// A hidden editor may miss accepted absence or convergence followed by a
// reverse update. Track only each currently accepted model's continuity.
export function reconcilePluginModelAuthority(
  previous: PluginModelAuthorityMap,
  plugins: readonly PluginDescriptor[],
): PluginModelAuthorityMap {
  const next = new Map<string, PluginModelAuthority>();
  for (const plugin of plugins) {
    for (const provider of plugin.providers) {
      for (const model of provider.models) {
        const key = pluginModelAuthorityKey(plugin.id, provider.id, model.id);
        const old = previous.get(key);
        next.set(key, old && old.modelId === model.modelId && old.enabled === model.enabled
          ? old : { modelId: model.modelId, enabled: model.enabled, token: Symbol() });
      }
    }
  }
  return next.size === previous.size && [...next].every(([key, stamp]) => previous.get(key) === stamp)
    ? previous : next;
}

export function modelAuthorityStamp(
  pluginId: string, providerId: string, model: PluginModelDescriptor, authority: PluginModelAuthorityMap,
): PluginModelAuthority | undefined {
  const stamp = authority.get(pluginModelAuthorityKey(pluginId, providerId, model.id));
  return stamp && stamp.modelId === model.modelId && stamp.enabled === model.enabled ? stamp : undefined;
}

export function currentModelChoice(
  pluginId: string, providerId: string, model: PluginModelDescriptor,
  authority: PluginModelAuthorityMap, choices: ReadonlyMap<string, PluginModelChoice>,
): PluginModelChoice | undefined {
  const stamp = modelAuthorityStamp(pluginId, providerId, model, authority);
  const choice = choices.get(model.id);
  return stamp && choice && stamp.token === choice.token && choice.enabled !== stamp.enabled ? choice : undefined;
}

export function retainCurrentModelChoices(
  pluginId: string, providerId: string, models: readonly PluginModelDescriptor[],
  authority: PluginModelAuthorityMap, choices: ReadonlyMap<string, PluginModelChoice>,
): ReadonlyMap<string, PluginModelChoice> {
  const next = new Map<string, PluginModelChoice>();
  for (const model of models) {
    const choice = currentModelChoice(pluginId, providerId, model, authority, choices);
    if (choice) next.set(model.id, choice);
  }
  return next.size === choices.size ? choices : next;
}
