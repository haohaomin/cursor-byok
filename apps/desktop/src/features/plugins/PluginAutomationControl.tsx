import { useEffect, useState } from "react";
import { api, pluginText, type PluginDailyActionState, type PluginResourceAction } from "../../shared/api";
import { useI18n } from "../../i18n/store";
import { appStore } from "../../shared/store/appStore";
import { Switch } from "../../shared/ui/Switch";
import styles from "./PluginResourcePanels.module.scss";

export function PluginAutomationControl({ pluginId, resourceType, resourceId, action, state, resourceAllowsScheduledRetry, disabled }: {
  pluginId: string; resourceType: string; resourceId: string; action: PluginResourceAction;
  state: PluginDailyActionState | undefined; resourceAllowsScheduledRetry: boolean; disabled: boolean;
}) {
  const { locale } = useI18n();
  const [saved, setSaved] = useState(state);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setSaved(state), [state]);
  if (!action.automation || action.automation.hidden) return null;
  const enabled = saved?.enabled ?? action.automation.defaultEnabled;
  const label = t("每日自动执行 {action}", { action: pluginText(action.displayName, locale) });
  const change = async (enabled: boolean) => {
    setPending(true);
    setError(null);
    try {
      setSaved(await api.setPluginDailyActionEnabled(pluginId, resourceType, resourceId, action.id, enabled));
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
