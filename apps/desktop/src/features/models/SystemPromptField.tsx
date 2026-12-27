import { useId } from "react";
import type { ModelInput } from "../../shared/api";
import { FormField } from "../../shared/ui/FormControls";
import { Select } from "../../shared/ui/Select";
import { Switch } from "../../shared/ui/Switch";
import { maxSystemPromptBytes, systemPromptBytes } from "../../shared/utils/modelSystemPrompt";
import styles from "./SystemPromptField.module.scss";

type Settings = Pick<ModelInput, "system_prompt_enabled" | "system_prompt" | "system_prompt_position">;

export function SystemPromptField({ model, onChange }: { model: Settings; onChange: (value: Partial<Settings>) => void }) {
  const counterId = useId();
  const errorId = useId();
  const bytes = systemPromptBytes(model.system_prompt);
  const tooLong = bytes > maxSystemPromptBytes;
  return <div className={styles.field}>
    <div className={styles.heading}>
      <span>{t("自定义系统提示词")}</span>
      <Switch label={t("自定义系统提示词")} checked={model.system_prompt_enabled} onChange={(system_prompt_enabled) => onChange({ system_prompt_enabled })} />
    </div>
    {model.system_prompt_enabled && <>
      <p className={styles.hint}>{t("补充此模型的行为要求，保留内置 Agent 和工具规则。保存后新的 Agent 请求生效，正在运行的任务不变。")}</p>
      <FormField label={t("插入位置")}>
        <Select ariaLabel={t("插入位置")} describeSelectedValue value={model.system_prompt_position} options={[
          { value: "before", label: t("内置提示词之前") },
          { value: "after", label: t("内置提示词之后") },
        ]} onChange={(value) => onChange({ system_prompt_position: value as Settings["system_prompt_position"] })} />
      </FormField>
      <FormField label={t("提示词内容")}>
        <textarea className={styles.textarea} rows={7} aria-invalid={tooLong} spellCheck={false}
          aria-describedby={tooLong ? `${counterId} ${errorId}` : counterId}
          value={model.system_prompt} onChange={(event) => onChange({ system_prompt: event.target.value })} />
      </FormField>
      <span id={counterId} className={styles.hint}>{t("{used} / {limit} UTF-8 字节（去除首尾空白后）", { used: bytes, limit: maxSystemPromptBytes })}</span>
    </>}
    {tooLong && <span id={errorId} className={styles.error} role="alert">{t("自定义系统提示词不能超过 {limit} UTF-8 字节", { limit: maxSystemPromptBytes })}</span>}
  </div>;
}
