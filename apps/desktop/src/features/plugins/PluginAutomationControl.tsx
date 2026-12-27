import { useState } from "react";
import { pluginText, type PluginResourceAction, type PluginResourceView } from "../../shared/api";
import { useI18n } from "../../i18n/store";
import { appStore, useAppStore } from "../../shared/store/appStore";
import { automationKey } from "../../shared/store/pluginAutomation";
import { Switch } from "../../shared/ui/Switch";
import styles from "./PluginResourcePanels.module.scss";

export function PluginAutomationControl({ pluginId, resourceType, resource, action, resourceAllowsScheduledRetry, disabled }: {
  pluginId: string; resourceType: string; resource: PluginResourceView; action: PluginResourceAction;
  resourceAllowsScheduledRetry: boolean; disabled: boolean;
}) {
  const { locale } = useI18n();
  const { pendingAutomations } = useAppStore();
  const [error, setError] = useState<string | null>(null);
  if (!action.automation || action.automation.hidden) return null;
  const target = { pluginId, resourceType, resourceId: resource.id, createdAtMs: resource.createdAtMs, actionId: action.id };
  const pending = pendingAutomations.has(automationKey(target));
  const saved = resource.automations[action.id];
  const enabled = saved?.enabled ?? action.automation.defaultEnabled;
  const label = t("每日自动执行 {action}", { action: pluginText(action.displayName, locale) });
  const change = async (enabled: boolean) => {
    setError(null);
    try {
      await appStore.setPluginDailyActionEnabled(target, enabled);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <div className={styles.automation}>
    <Switch checked={enabled} disabled={disabled || pending} label={label} onChange={(enabled) => void change(enabled)} />
    <span>{label}</span>
    {resourceAllowsScheduledRetry && enabled && saved?.lastRunSucceeded === false && <span>{t("上次未完成，将自动重试")}</span>}
    {error && <span role="alert" className={styles.error}>{error}</span>}
  </div>;
}
