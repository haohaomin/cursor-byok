import { useRef, useState } from "react";
import { api, pluginText } from "../../shared/api";
import { useI18n } from "../../i18n/store";
import { appStore, useAppStore, type AppSnapshot, type BatchActionTarget } from "../../shared/store/appStore";
import { Modal } from "../../shared/ui/Modal";
import { VirtualList } from "../../shared/virtual/VirtualList";
import styles from "./PluginResourcePanels.module.scss";

type Result = { id: string; name: string; message: string; failed: boolean };

function currentBatchResource(snapshot: AppSnapshot, pluginId: string, target: BatchActionTarget) {
  return snapshot.pluginBatches.get(pluginId)?.find((item) => item.identity === target.identity)?.resource;
}

export function batchActionLabel(target: BatchActionTarget, locale: string, qualified: boolean) {
  const label = t("批量 {action}", { action: pluginText(target.action.displayName, locale) });
  if (!qualified) return label;
  const group = pluginText(target.resource.displayName, locale).replace(/\s+/g, " ").trim() || target.resource.type;
  return `${label}: ${group} (${target.resource.type}/${target.action.id})`;
}

export function PluginBatchAction({ pluginId, target, qualified, onClose, returnFocus }: {
  pluginId: string; target: BatchActionTarget; qualified: boolean; onClose: () => void; returnFocus: () => HTMLElement | null;
}) {
  const { locale } = useI18n();
  // Snapshot the entire resource list, independently of any account search or pagination.
  const accounts = target.resource.resources;
  const started = useRef(false);
  const [stopped, setStopped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState<string | null>(null);
  const available = Boolean(currentBatchResource(useAppStore(), pluginId, target));
  const run = async () => {
    if (started.current || !currentBatchResource(appStore.getSnapshot(), pluginId, target)) return;
    started.current = true;
    setBusy(true);
    try {
      for (const item of accounts) {
        // Re-read the latest published capability between individual calls,
        // including while an already authorized batch is suspended off-route.
        // Let a sent request settle, but never send any remaining call when
        // its action becomes destructive, card-targeted, or unavailable.
        const resource = currentBatchResource(appStore.getSnapshot(), pluginId, target);
        if (!resource) {
          setStopped(true);
          break;
        }
        // Keep the original account snapshot, including its generation. The
        // currently published resource may reuse an ID for a replacement account.
        if (!resource.resources.some((account) => account.id === item.id && account.createdAtMs === item.createdAtMs)) {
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
  return <Modal unmountOnHide open fullHeight scrollBody={false} busy={busy} onClose={onClose} returnFocus={returnFocus}
    title={batchActionLabel(target, locale, qualified)}
    onSubmit={started.current ? onClose : () => void run()} submitLabel={started.current ? t("完成") : t("开始执行")}
    submitDisabled={!started.current && !available}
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
