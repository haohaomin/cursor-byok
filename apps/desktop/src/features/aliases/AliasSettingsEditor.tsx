import { useState } from "react";
import type { AliasSettings } from "../../shared/api";
import { FormField, TextInput } from "../../shared/ui/FormControls";
import { Modal } from "../../shared/ui/Modal";
import styles from "./Aliases.module.scss";

export function AliasSettingsEditor({ settings, busy, error, onSave, onClose }: {
  settings: AliasSettings; busy: boolean; error: string | null;
  onSave: (settings: AliasSettings) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(settings);
  const fields: { key: keyof AliasSettings; label: string; min: number; max: number }[] = [
    { key: "rate_limit_seconds", label: t("限流冷却（秒）"), min: 1, max: 2592000 },
    { key: "transient_seconds", label: t("临时故障冷却（秒）"), min: 1, max: 2592000 },
    { key: "authorization_seconds", label: t("授权失败冷却（秒）"), min: 600, max: 2592000 },
    { key: "connect_timeout_seconds", label: t("连接超时（秒）"), min: 1, max: 86400 },
    { key: "first_token_timeout_seconds", label: t("首响应超时（秒）"), min: 1, max: 86400 },
  ];
  const valid = fields.every(({ key, min, max }) => Number.isInteger(draft[key]) && draft[key] >= min && draft[key] <= max);
  return <Modal open title={t("模型组设置")} busy={busy} onClose={onClose} onSubmit={() => onSave(draft)} submitDisabled={!valid}>
    <div className={styles.editor}>
      <small>{t("适用于所有模型组。冷却期间跳过故障来源；正在输出的任务不会更换模型。")}</small>
      {error && <p role="alert">{error}</p>}
      {fields.map(({ key, label, min, max }) => <FormField key={key} label={label}>
        <TextInput type="number" min={min} max={max} step={1} value={Number.isNaN(draft[key]) ? "" : draft[key]} disabled={busy} onChange={(event) => setDraft({ ...draft, [key]: event.target.valueAsNumber })} />
        <small>{t("范围：{min}–{max}", { min, max })}</small>
      </FormField>)}
    </div>
  </Modal>;
}
