import type { KeyboardEvent } from "react";
import type { CompactionSettings } from "../../shared/api";
import { Button } from "../../shared/ui/Button";
import { TextInput } from "../../shared/ui/FormControls";
import { TitledCard } from "../../shared/ui/TitledCard";
import { CompactionPromptFile } from "./CompactionPromptFile";
import styles from "./CompactionSettingsCard.module.scss";

export interface CompactionDraft {
  promptFile: string;
  timeoutSecs: string;
  outputTokens: string;
  reserveTokens: string;
}

export function CompactionSettingsCard({
  settings,
  readPhase,
  onRetry,
  draft,
  editing,
  saving,
  onDraftChange,
  onEdit,
  onCancel,
  onSave,
}: {
  settings: CompactionSettings | null;
  readPhase: "loading" | "retrying" | "failed" | "ready";
  onRetry: () => void;
  draft: CompactionDraft;
  editing: boolean;
  saving: boolean;
  onDraftChange: (draft: CompactionDraft) => void;
  onEdit: () => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const saveOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing && !saving) onSave();
  };
  const action = editing ? (
    <div className={styles.actionGroup}>
      <Button size="small" disabled={saving} onClick={onCancel}>{t("取消")}</Button>
      <Button variant="primary" size="small" disabled={saving} onClick={onSave}>{saving ? t("保存中…") : t("保存")}</Button>
    </div>
  ) : !settings && (readPhase === "failed" || readPhase === "retrying") ? (
    <Button size="small" disabled={readPhase === "retrying"} onClick={onRetry}>{t("重试")}</Button>
  ) : (
    <button type="button" className={styles.headerAction} disabled={!settings} onClick={onEdit}>{t("编辑")}</button>
  );

  const unavailableValue = readPhase === "failed" ? t("来源不可用") : t("加载中…");

  return <TitledCard title={t("自动压缩设置")} action={action}>
    <div className={styles.content}>
      {editing ? <>
        <CompactionPromptFile value={draft.promptFile} disabled={saving} onChange={promptFile => onDraftChange({ ...draft, promptFile })} />
        <div className={styles.row}>
          <div className={styles.description}>
            <strong>{t("自动压缩预留空间（token）")}</strong>
            <small>{t("留空按模型上下文的 10% 自动预留；固定值范围 1–1000000，另保留模型输出额度。下一轮任务生效；若合计占满上下文，本轮会报错并保留历史。")}</small>
          </div>
          <div className={styles.control}><TextInput
            value={draft.reserveTokens}
            disabled={saving}
            inputMode="numeric"
            placeholder={t("自动（上下文的 10%）")}
            aria-label={t("自动压缩预留空间（token）")}
            onChange={(event) => onDraftChange({ ...draft, reserveTokens: event.target.value })}
            onKeyDown={saveOnEnter}
          /></div>
        </div>
        <div className={styles.row}>
          <div className={styles.description}>
            <strong>{t("自动压缩超时（秒）")}</strong>
            <small>{t("自动上下文压缩每批摘要调用的最长等待时间。上游响应较慢、压缩经常超时时可适当调大。")}</small>
          </div>
          <div className={styles.control}><TextInput
            value={draft.timeoutSecs}
            disabled={saving}
            inputMode="numeric"
            aria-label={t("自动压缩超时（秒）")}
            onChange={(event) => onDraftChange({ ...draft, timeoutSecs: event.target.value })}
            onKeyDown={saveOnEnter}
          /></div>
        </div>
        <div className={styles.row}>
          <div className={styles.description}>
            <strong>{t("自动压缩摘要输出上限（token）")}</strong>
            <small>{t("每批摘要的输出上限，范围 1024–65536。摘要被截断时可调大；实际额度还受模型上限和剩余上下文限制，部分服务也会计入思考 token。")}</small>
          </div>
          <div className={styles.control}><TextInput
            value={draft.outputTokens}
            disabled={saving}
            inputMode="numeric"
            aria-label={t("自动压缩摘要输出上限（token）")}
            onChange={(event) => onDraftChange({ ...draft, outputTokens: event.target.value })}
            onKeyDown={saveOnEnter}
          /></div>
        </div>
      </> : <>
        <div className={styles.row}>
          <strong>{t("压缩提示词文件")}</strong>
          <span className={styles.value} role={!settings ? "status" : undefined}>{settings ? settings.auto_compaction_prompt_file || t("内置默认提示词") : unavailableValue}</span>
        </div>
        <div className={styles.row}>
          <strong>{t("自动压缩预留空间（token）")}</strong>
          <span className={styles.value}>{settings ? settings.auto_compaction_reserve_tokens === null ? t("自动（上下文的 10%）") : String(settings.auto_compaction_reserve_tokens) : unavailableValue}</span>
        </div>
        <div className={styles.row}>
          <strong>{t("自动压缩超时（秒）")}</strong>
          <span className={styles.value}>{settings ? String(settings.auto_compaction_timeout_secs) : unavailableValue}</span>
        </div>
        <div className={styles.row}>
          <strong>{t("自动压缩摘要输出上限（token）")}</strong>
          <span className={styles.value}>{settings ? String(settings.auto_compaction_output_tokens) : unavailableValue}</span>
        </div>
      </>}
    </div>
  </TitledCard>;
}
