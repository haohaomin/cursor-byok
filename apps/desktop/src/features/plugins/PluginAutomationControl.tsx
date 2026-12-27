import { useState } from "react";
import { api, pluginText, type PluginDailyActionState, type PluginResourceAction, type PluginResourceView } from "../../shared/api";
import { useI18n } from "../../i18n/store";
import { appStore } from "../../shared/store/appStore";
import { Switch } from "../../shared/ui/Switch";
import styles from "./PluginResourcePanels.module.scss";

export function PluginAutomationControl({ pluginId, resourceType, resource, action, resourceAllowsScheduledRetry, disabled }: {
  pluginId: string; resourceType: string; resource: PluginResourceView; action: PluginResourceAction;
  resourceAllowsScheduledRetry: boolean; disabled: boolean;
}) {
  const { locale } = useI18n();
  const [receipt, setReceipt] = useState<{ source: PluginResourceView; state: PluginDailyActionState } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Failed reads retain the old descriptor, even when Activity reconnects.
  // A freshly published descriptor supersedes the confirmed local receipt.
  const saved = receipt?.source === resource ? receipt.state : resource.automations[action.id];
  if (!action.automation || action.automation.hidden) return null;
  const enabled = saved?.enabled ?? action.automation.defaultEnabled;
  const label = t("每日自动执行 {action}", { action: pluginText(action.displayName, locale) });
  const change = async (enabled: boolean) => {
    setPending(true);
    setError(null);
    try {
      const state = await api.setPluginDailyActionEnabled(pluginId, resourceType, resource.id, action.id, enabled);
      // Anchor to the latest published snapshot at settlement, not the render
      // that started the request: the manager can be hidden when it resolves.
      const source = appStore.getSnapshot().plugins.find((plugin) => plugin.id === pluginId)
        ?.resources.find((group) => group.type === resourceType)
        ?.resources.find((item) => item.id === resource.id);
      if (source) setReceipt({ source, state });
      await appStore.refreshPlugins();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setPending(false); }
  };
  return <div className={styles.automation}>
    <Switch checked={enabled} disabled={disabled || pending} label={label} onChange={(enabled) => void change(enabled)} />
    <span>{label}</span>
    {resourceAllowsScheduledRetry && enabled && saved?.lastRunSucceeded === false && <span>{t("上次未完成，将自动重试")}</span>}
    {error && <span role="alert" className={styles.error}>{error}</span>}
  </div>;
}
