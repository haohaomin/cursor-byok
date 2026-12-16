import type { CompactionSettings } from "../../shared/api";
import { Button } from "../../shared/ui/Button";
import { TextInput } from "../../shared/ui/FormControls";
import { Select } from "../../shared/ui/Select";
import { TitledCard } from "../../shared/ui/TitledCard";
import styles from "./CompactionSettingsCard.module.scss";

export interface CompactionDraft {
  timeoutSecs: string;
  outputTokens: string;
  reserveTokens: string;
  promptFile: string;
}

function promptFileLabel(file: string) {
  return file || t("Cursor 原版（内置）");
}

export function CompactionSettingsCard({
  settings,
  draft,
  promptFiles,
  editing,
  saving,
  onDraftChange,
  onEdit,
  onCancel,
  onSave,
  onOpenPromptFolder,
}: {
  settings: CompactionSettings | null;
  draft: CompactionDraft;
  promptFiles: string[];
  editing: boolean;
  saving: boolean;
  onDraftChange: (draft: CompactionDraft) => void;
  onEdit: () => void;
  onCancel: () => void;
  onSave: () => void;
  onOpenPromptFolder: () => void;
}) {
  const action = editing ? (
    <div className={styles.actionGroup}>
      <Button size="small" disabled={saving} onClick={onCancel}>{t("取消")}</Button>
      <Button variant="primary" size="small" disabled={saving} onClick={onSave}>{saving ? t("保存中…") : t("保存")}</Button>
    </div>
  ) : (
    <button type="button" className={styles.headerAction} disabled={!settings} onClick={onEdit}>{t("编辑")}</button>
  );
  const options = [
    { value: "", label: promptFileLabel("") },
    ...promptFiles.map((file) => ({ value: file, label: file })),
  ];
  if (draft.promptFile && !promptFiles.includes(draft.promptFile)) {
    options.push({ value: draft.promptFile, label: `${draft.promptFile} ${t("（未列出，请检查文件）")}` });
  }

  return <TitledCard title={t("自动压缩设置")} action={action}>
    <div className={styles.content}>
      <p className={styles.notice}>{t("提示：点击“打开文件夹”可查看全部提示词文件；文件名就是下拉框选项名，新增文件后会自动扫描。切换文件或修改所选文件后，下一次压缩时生效，无需重启 BYOK。")}</p>
      {editing ? <>
        <div className={styles.row}>
          <div className={styles.description}>
            <strong>{t("压缩提示词文件")}</strong>
            <small>{t("下拉框最多显示 256 个提示词文件。默认使用内置 Cursor 原版。选中文件后读取其内容作为压缩提示词，支持 {placeholder} 占位符；文件缺失或为空时回退到 Cursor 原版。", { placeholder: "{{FAKE_MODEL_NAME}}" })}</small>
            {draft.promptFile !== "" && <button
              type="button"
              className={styles.linkButton}
              disabled={saving}
              onClick={() => onDraftChange({ ...draft, promptFile: "" })}
            >{t("恢复 Cursor 原版")}</button>}
          </div>
          <div className={styles.presetControl}>
            <Select
              value={draft.promptFile}
              ariaLabel={t("压缩提示词文件")}
              options={options}
              disabled={saving}
              onChange={(value) => onDraftChange({ ...draft, promptFile: value })}
            />
            <Button size="small" disabled={saving} onClick={onOpenPromptFolder}>{t("打开文件夹")}</Button>
          </div>
        </div>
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
            onKeyDown={(event) => { if (event.key === "Enter" && !saving) onSave(); }}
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
            onChange={(event) => onDraftChange({ ...draft, timeoutSecs: event.target.value.replace(/[^0-9]/g, "") })}
            onKeyDown={(event) => { if (event.key === "Enter" && !saving) onSave(); }}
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
            onChange={(event) => onDraftChange({ ...draft, outputTokens: event.target.value.replace(/[^0-9]/g, "") })}
            onKeyDown={(event) => { if (event.key === "Enter" && !saving) onSave(); }}
          /></div>
        </div>
      </> : <>
        <div className={styles.row}>
          <div className={styles.description}>
            <strong>{t("压缩提示词文件")}</strong>
            <small>{t("默认 Cursor 原版；在编辑中选择提示词文件夹里的文件。")}</small>
          </div>
          <div className={styles.presetValue}>
            <span className={styles.value}>{settings ? promptFileLabel(settings.auto_compaction_prompt_file) : t("加载中…")}</span>
            <Button size="small" disabled={!settings} onClick={onOpenPromptFolder}>{t("打开文件夹")}</Button>
          </div>
        </div>
        <div className={styles.row}>
          <strong>{t("自动压缩预留空间（token）")}</strong>
          <span className={styles.value}>{settings ? settings.auto_compaction_reserve_tokens === null ? t("自动（上下文的 10%）") : String(settings.auto_compaction_reserve_tokens) : t("加载中…")}</span>
        </div>
        <div className={styles.row}>
          <strong>{t("自动压缩超时（秒）")}</strong>
          <span className={styles.value}>{settings ? String(settings.auto_compaction_timeout_secs) : t("加载中…")}</span>
        </div>
        <div className={styles.row}>
          <strong>{t("自动压缩摘要输出上限（token）")}</strong>
          <span className={styles.value}>{settings ? String(settings.auto_compaction_output_tokens) : t("加载中…")}</span>
        </div>
      </>}
    </div>
  </TitledCard>;
}
