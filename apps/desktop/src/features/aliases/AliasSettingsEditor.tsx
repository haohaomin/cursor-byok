import { useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { ALIAS_TIMING_RANGES, type AliasSettings, type AliasSettingsPatch } from "../../shared/api";
import { FormField, TextInput } from "../../shared/ui/FormControls";
import { Modal } from "../../shared/ui/Modal";
import styles from "./Aliases.module.scss";

export function AliasSettingsEditor({ settings, busy, error, returnFocus, onSave, onClose }: {
  settings: AliasSettings; busy: boolean; error: string | null;
  returnFocus?: () => HTMLElement | null;
  onSave: (settings: AliasSettingsPatch) => void; onClose: () => void;
}) {
  const { active } = useKeepAliveContext();
  // Keep the baseline from when this modal opened, even if props refresh.
  const [baseline] = useState(settings);
  const [draft, setDraft] = useState(settings);
  const labels: Record<keyof AliasSettings, string> = {
    rate_limit_seconds: t("限流冷却（秒）"),
    transient_seconds: t("临时故障冷却（秒）"),
    authorization_seconds: t("授权失败冷却（秒）"),
    connect_timeout_seconds: t("连接超时（秒）"),
    first_token_timeout_seconds: t("首响应超时（秒）"),
  };
  const fields = (Object.keys(labels) as (keyof AliasSettings)[]).map((key) => {
    const [min, max] = ALIAS_TIMING_RANGES[key];
    return { key, label: labels[key], min, max };
  });
  const valid = fields.every(({ key, min, max }) => Number.isInteger(draft[key]) && draft[key] >= min && draft[key] <= max);
  const submit = () => {
    if (!active) return;
    const changes: AliasSettingsPatch = {};
    for (const { key } of fields) {
      if (draft[key] !== baseline[key]) changes[key] = draft[key];
    }
    if (Object.keys(changes).length) onSave(changes);
    else onClose();
  };
  return <Modal open={active} returnFocus={active ? returnFocus : () => null} title={t("模型组设置")} busy={busy} onClose={onClose} onSubmit={submit} submitDisabled={!valid}>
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
