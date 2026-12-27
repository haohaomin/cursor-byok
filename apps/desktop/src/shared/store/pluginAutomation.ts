import type { PluginDailyActionState, PluginDescriptor } from "../api";

export type AutomationTarget = {
  pluginId: string;
  resourceType: string;
  resourceId: string;
  createdAtMs: number;
  actionId: string;
};

export function automationKey({ pluginId, resourceType, resourceId, createdAtMs, actionId }: AutomationTarget) {
  return JSON.stringify([pluginId, resourceType, resourceId, createdAtMs, actionId]);
}

// Apply only the confirmed action. A newer directory can contain updated metrics,
// other saved actions, or a replacement account reusing the same resource ID.
export function applyAutomation(plugins: PluginDescriptor[], target: AutomationTarget, saved: PluginDailyActionState) {
  return plugins.map((plugin) => {
    if (plugin.id !== target.pluginId) return plugin;
    const resources = plugin.resources.map((group) => {
      if (group.type !== target.resourceType) return group;
      const items = group.resources.map((item) => {
        if (item.id !== target.resourceId || item.createdAtMs !== target.createdAtMs) return item;
        return { ...item, automations: { ...item.automations, [target.actionId]: saved } };
      });
      return { ...group, resources: items };
    });
    return { ...plugin, resources };
  });
}
