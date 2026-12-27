import type { PluginDescriptor } from "../api";

export const pluginAddMethodPresenceKey = (pluginId: string, resourceType: string, methodId: string, methodType: string) =>
  JSON.stringify([pluginId, resourceType, methodId, methodType]);

// An authorization method belongs to an accepted directory observation, not
// just its ID. Numeric identities also serve as stable, unique React keys.
export function reconcileAddMethodPresence(
  plugins: PluginDescriptor[],
  previous: ReadonlyMap<string, number>,
  allocate: () => number,
) {
  const next = new Map<string, number>();
  for (const plugin of plugins) {
    for (const resource of plugin.resources) {
      for (const method of resource.add ?? []) {
        const key = pluginAddMethodPresenceKey(plugin.id, resource.type, method.id, method.type);
        next.set(key, next.get(key) ?? previous.get(key) ?? allocate());
      }
    }
  }
  return next;
}
