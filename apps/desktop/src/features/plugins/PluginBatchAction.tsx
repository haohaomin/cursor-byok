import { useRef, useState } from "react";
import { api, pluginText, type PluginResourceAction, type PluginResourceDescriptor } from "../../shared/api";
import { useI18n } from "../../i18n/store";
import { appStore } from "../../shared/store/appStore";
import { Modal } from "../../shared/ui/Modal";
import { VirtualList } from "../../shared/virtual/VirtualList";
import { useKeepAliveContext } from "keepalive-for-react";
import styles from "./PluginResourcePanels.module.scss";

export type BatchActionTarget = { resource: PluginResourceDescriptor; action: PluginResourceAction };
type Result = { id: string; name: string; message: string; failed: boolean };

export function PluginBatchAction({ pluginId, target, onClose }: {
  pluginId: string; target: BatchActionTarget; onClose: () => void;
}) {
  const { locale } = useI18n();
  const { active, _cacheKey } = useKeepAliveContext();
  const routeActive = !_cacheKey || active;
  // Snapshot the entire resource list, independently of any account search or pagination.
  const accounts = useRef(target.resource.resources).current;
  const started = useRef(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (!routeActive) return;
    if (started.current) return;
    started.current = true;
    setBusy(true);
    try {
      for (const item of accounts) {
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
  // Keep the batch state and an explicitly started request above the
  // portal. Hiding the cached route must not expose its dialog or reset the
  // account snapshot/progress; returning simply shows the same batch.
  return <Modal open={routeActive} fullHeight scrollBody={false} busy={busy} onClose={onClose}
    returnFocus={routeActive ? undefined : () => null}
    title={t("批量 {action}", { action: pluginText(target.action.displayName, locale) })}
    onSubmit={started.current ? onClose : () => void run()} submitLabel={started.current ? t("完成") : t("开始执行")}
    banner={<div>
      {t("执行全部 {count} 个账号，已完成 {done}，失败 {failed}", { count: accounts.length, done: results.length, failed: results.filter((item) => item.failed).length })}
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
