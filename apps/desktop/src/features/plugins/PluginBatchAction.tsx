import { useEffect, useRef, useState } from "react";
import { api, pluginText, type PluginDescriptor, type PluginResourceAction, type PluginResourceDescriptor } from "../../shared/api";
import { useI18n } from "../../i18n/store";
import { appStore, useAppStore } from "../../shared/store/appStore";
import { Modal } from "../../shared/ui/Modal";
import { VirtualList } from "../../shared/virtual/VirtualList";
import styles from "./PluginResourcePanels.module.scss";

export type BatchActionTarget = { resource: PluginResourceDescriptor; action: PluginResourceAction };
type Result = { id: string; name: string; message: string; failed: boolean };

function currentBatchResource(plugins: readonly PluginDescriptor[], pluginId: string, target: BatchActionTarget): PluginResourceDescriptor | null {
  if (target.action.target !== "resource" || target.action.destructive) return null;
  const resource = plugins.find((plugin) => plugin.id === pluginId)?.resources
    .find((resource) => resource.type === target.resource.type);
  return resource?.actions.some((action) =>
    action.id === target.action.id && action.target === "resource" && !action.destructive) ? resource : null;
}

export function PluginBatchAction({ pluginId, target, onClose }: {
  pluginId: string; target: BatchActionTarget; onClose: () => void;
}) {
  const { locale } = useI18n();
  // Snapshot the entire resource list, independently of any account search or pagination.
  const accounts = useRef(target.resource.resources).current;
  const started = useRef(false);
  const retired = useRef(false);
  const processed = useRef(0);
  const [stopped, setStopped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState<string | null>(null);
  const available = currentBatchResource(useAppStore().plugins, pluginId, target) !== null;
  const retire = () => {
    retired.current = true;
    setStopped(true);
  };
  useEffect(() => {
    // A prompt for a retired capability must not become actionable again
    // without reopening it from the current plugin descriptor.
    // Do not mislabel a completed batch when its definition changes after
    // the final request has already been sent.
    if (!available && !retired.current && (!started.current || processed.current < accounts.length)) retire();
  }, [available, accounts.length]);
  const authorizedResource = () => retired.current ? null : currentBatchResource(appStore.getSnapshot().plugins, pluginId, target);
  const run = async () => {
    if (started.current) return;
    if (!authorizedResource()) {
      retire();
      return;
    }
    started.current = true;
    setBusy(true);
    try {
      for (const item of accounts) {
        // Re-read the latest published capability between individual calls,
        // including while an already authorized batch is suspended off-route.
        // Let a sent request settle, but never send any remaining call when
        // its action becomes destructive, card-targeted, or unavailable.
        const resource = authorizedResource();
        if (!resource) {
          retire();
          break;
        }
        processed.current += 1;
        // Keep the original account snapshot, but never send an old account
        // ID that no longer belongs to the currently published resource.
        if (!resource.resources.some((account) => account.id === item.id)) {
          setResults((previous) => [...previous, {
            id: item.id, name: item.displayName, message: t("来源不可用"), failed: true,
          }]);
          continue;
        }
        let result: Result;
        try {
          const response = await api.pluginResourceAction(pluginId, target.resource.type, item.id, target.action.id);
          result = { id: item.id, name: item.displayName, message: pluginText(response.title, locale), failed: false };
        } catch (cause) {
          result = { id: item.id, name: item.displayName, message: cause instanceof Error ? cause.message : String(cause), failed: true };
        }
        setResults((previous) => [...previous, result]);
      }
      await appStore.refreshPlugins();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <Modal open fullHeight scrollBody={false} busy={busy} onClose={onClose}
    title={t("批量 {action}", { action: pluginText(target.action.displayName, locale) })}
    onSubmit={started.current ? onClose : () => void run()} submitLabel={started.current ? t("完成") : t("开始执行")}
    submitDisabled={!started.current && (!available || retired.current)}
    banner={<div>
      {t("执行全部 {count} 个账号，已完成 {done}，失败 {failed}", { count: accounts.length, done: results.length, failed: results.filter((item) => item.failed).length })}
      {(stopped || (!started.current && !available)) && <span className={styles.error} role="alert">{t("来源不可用")}</span>}
      {error && <span className={styles.error} role="alert">{error}</span>}
    </div>}>
    <VirtualList className={styles.batchResults} items={results} itemKey="id" estimatedItemHeight={64}>
      {(item) => <div className={styles.batchResult}>
        <strong>{item.name}</strong>
        <span className={item.failed ? styles.error : undefined}>{item.message}</span>
      </div>}
    </VirtualList>
  </Modal>;
}
