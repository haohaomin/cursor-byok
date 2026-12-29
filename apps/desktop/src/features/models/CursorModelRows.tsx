import { useId } from "react";
import type { Model, PluginModelDescriptor } from "../../shared/api";
import { TruncatedButton } from "../../shared/ui/TruncatedButton";
import { CursorModelTestResult, type CursorModelTestState } from "./CursorModelTestResult";
import styles from "./CursorSettings.module.scss";

export function ModelListRow({ model, disabled, testing, result, onTest, onEdit, onDuplicate, onDelete, onMove }: {
  model: Model;
  disabled: boolean;
  testing: boolean;
  result: CursorModelTestState | undefined;
  onTest: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onMove: () => void;
}) {
  const cancellationPending = testing && (result?.status === "cancel_pending" || result?.status === "cancel_requested");
  const identityId = useId();
  const displayNameId = `${identityId}-display-name`;
  const modelIdId = `${identityId}-model-id`;
  const identityDescription = `${displayNameId} ${modelIdId}`;
  return <div className={styles.modelRow}>
    <span id={displayNameId} className={styles.modelRowNameText} title={model.display_name}>{model.display_name}</span>
    <span id={modelIdId} className={styles.modelRowModelId} title={model.model_id}>{model.model_id}</span>
    <div className={styles.modelRowResult}>
      <CursorModelTestResult compact state={result} testing={testing} />
    </div>
    <div className={styles.modelCardActions}>
      <TruncatedButton size="small" aria-describedby={identityDescription} disabled={cancellationPending || (disabled && !testing)} label={testing ? t("取消测试") : t("测试")} onClick={onTest} />
      <TruncatedButton size="small" aria-describedby={identityDescription} disabled={disabled} label={t("编辑")} onClick={onEdit} />
      <TruncatedButton size="small" aria-describedby={identityDescription} disabled={disabled} label={t("复制")} onClick={onDuplicate} />
      <TruncatedButton size="small" aria-describedby={identityDescription} disabled={disabled} label={t("移动")} onClick={onMove} />
      <TruncatedButton size="small" aria-describedby={identityDescription} className={styles.deleteButton} disabled={disabled} label={t("删除")} onClick={onDelete} />
    </div>
  </div>;
}

export function PluginModelRow({ model, disabled, testing, result, onTest, onSettings }: {
  model: PluginModelDescriptor;
  disabled: boolean;
  testing: boolean;
  result: CursorModelTestState | undefined;
  onTest: () => void;
  onSettings: () => void;
}) {
  const cancellationPending = testing && (result?.status === "cancel_pending" || result?.status === "cancel_requested");
  return <div className={styles.modelRow}>
    <span className={styles.modelRowNameText} title={model.displayName}>{model.displayName}</span>
    <span className={styles.modelRowModelId} title={model.modelId}>{model.modelId}</span>
    <div className={styles.modelRowResult}>
      <CursorModelTestResult compact state={result} testing={testing} />
    </div>
    <div className={styles.modelCardActions}>
      <TruncatedButton size="small" disabled={cancellationPending || (disabled && !testing)} label={testing ? t("取消测试") : t("测试")} onClick={onTest} />
      <TruncatedButton size="small" disabled={disabled} label={t("设置")} onClick={onSettings} />
    </div>
  </div>;
}
