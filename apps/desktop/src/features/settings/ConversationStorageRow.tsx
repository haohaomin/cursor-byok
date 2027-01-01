import { useLayoutEffect, useRef, useState } from "react";
import { api, ApiRequestError, type ConversationStorage } from "../../shared/api";
import { Checkbox } from "../../shared/ui/Checkbox";
import { DestructiveConfirm } from "../../shared/ui/DestructiveConfirm";
import { useMessage } from "../../shared/ui/message";
import { formatBytes, formatInteger } from "../../shared/utils/numberFormat";
import styles from "./SettingsPage.module.scss";

export function ConversationStorageRow({ disabled }: { disabled: boolean }) {
  const message = useMessage();
  const [preview, setPreview] = useState<ConversationStorage | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const read = useRef<symbol | null>(null);
  const pending = useRef(false);

  // A late read must never open a confirmation on a later visit.
  useLayoutEffect(() => {
    setLoading(false);
    return () => { read.current = null; };
  }, []);

  async function inspect() {
    if (disabled || read.current || pending.current) return;
    const request = Symbol();
    read.current = request;
    setLoading(true);
    try {
      const result = await api.conversationStorage();
      if (read.current !== request) return;
      if (!result.conversation_count) {
        message(t("没有可清理的本地会话"));
        return;
      }
      setAccepted(false);
      setPreview(result);
    } catch (error) {
      if (read.current === request) message(error instanceof Error ? error.message : String(error));
    } finally {
      if (read.current === request) {
        read.current = null;
        setLoading(false);
      }
    }
  }

  async function clear() {
    if (disabled || pending.current || !preview || !accepted) return;
    pending.current = true;
    setClearing(true);
    try {
      await api.clearConversations(preview);
      message(t("本地会话和检查点已清理"));
    } catch (error) {
      message(error instanceof ApiRequestError && error.status === 409
        ? t("会话正在使用或数据已变化。请结束任务后重新预览。")
        : error instanceof Error ? error.message : String(error));
    } finally {
      pending.current = false;
      setClearing(false);
      setPreview(null);
    }
  }

  return <div className={styles.storageRow}>
    <div>
      <strong>{t("本地会话和检查点")}</strong>
      <small>{t("清理前可查看会话数量和内容大小。")}</small>
    </div>
    <button type="button" className={styles.textButton} disabled={disabled || loading || clearing} onClick={() => void inspect()}>
      {loading ? t("计算中…") : t("预览会话清理")}
    </button>
    <DestructiveConfirm
      open={preview !== null}
      title={t("永久清理全部本地会话？")}
      busy={clearing}
      confirmDisabled={!accepted || disabled}
      confirmLabel={t("清理全部本地会话")}
      onCancel={() => { if (!pending.current) setPreview(null); }}
      onConfirm={() => void clear()}
    >
      {preview && <div className={styles.confirmContent}>
        <strong>{t("{count} 个会话 · {checkpoints} 个检查点 · 约 {size}", {
          count: formatInteger(preview.conversation_count),
          checkpoints: formatInteger(preview.checkpoint_count),
          size: formatBytes(preview.content_bytes),
        })}</strong>
        <small>{t("估算包含消息、检查点、附件和生成的图片。实际释放空间可能不同。")}</small>
        <p>{t("删除 BYOK 的全部本地会话、分支和图片副本。旧会话可能无法续接或回滚。此操作不会删除 Cursor 客户端的历史。")}</p>
        <small>{t("保留模型配置、统计和追踪记录。旧调用与会话的关联将移除。")}</small>
        <Checkbox checked={accepted} disabled={clearing} onChange={setAccepted} label={t("我了解此操作无法撤销")} />
      </div>}
    </DestructiveConfirm>
  </div>;
}
