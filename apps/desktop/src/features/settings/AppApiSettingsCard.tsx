import { useId } from "react";
import type { AppApiSettings, AppApiSettingsInput } from "../../shared/api";
import { Button } from "../../shared/ui/Button";
import { FormField, SecretTextInput } from "../../shared/ui/FormControls";
import { Select } from "../../shared/ui/Select";
import { Switch } from "../../shared/ui/Switch";
import { TitledCard } from "../../shared/ui/TitledCard";
import styles from "./AppApiSettingsCard.module.scss";

export function AppApiSettingsCard({ baseUrl, saved, draft, keyDraft, clearKey, saving, changed, keyError,
  readFailed, readRetrying, onRetryRead, onDraftChange, onKeyChange, onClearKey, onGenerateKey, onCopyKey, onSave,
}: {
  baseUrl: string;
  saved: AppApiSettings | null;
  draft: AppApiSettingsInput;
  keyDraft: string;
  clearKey: boolean;
  saving: boolean;
  changed: boolean;
  keyError: string;
  readFailed: boolean;
  readRetrying: boolean;
  onRetryRead: () => void;
  onDraftChange: (draft: Partial<Pick<AppApiSettingsInput, "enabled" | "auth_required" | "auth_method">>) => void;
  onKeyChange: (key: string) => void;
  onClearKey: () => void;
  onGenerateKey: () => void;
  onCopyKey: () => void;
  onSave: () => void;
}) {
  const keyErrorId = useId();
  const disabled = !saved || saving;
  return <TitledCard title={t("应用 API")} action={<Button size="small" variant="primary" disabled={disabled || !changed || Boolean(keyError)} onClick={onSave}>
    {saving ? t("保存中…") : t("保存")}
  </Button>}>
    <div className={styles.content}>
      {!saved && (readFailed || readRetrying) && <div className={styles.row}>
        <span role="status">{readFailed ? t("来源不可用") : t("加载中…")}</span>
        <Button size="small" disabled={readRetrying} onClick={onRetryRead}>{t("刷新")}</Button>
      </div>}
      <div className={styles.row}>
        <div className={styles.description}>
          <strong>{t("开启应用 API")}</strong>
          <small>{t("允许本机 Agent 通过 HTTP 管理模型、插件和设置。默认关闭。")}</small>
        </div>
        <Switch label={t("开启应用 API")} checked={draft.enabled} disabled={disabled}
          onChange={(enabled) => onDraftChange({ enabled })} />
      </div>
      <div className={styles.row}>
        <div className={styles.description}>
          <strong>{t("要求密钥验证")}</strong>
          <small>{t("仅接受本机请求。关闭密钥验证后，本机程序可直接调用此入口。")}</small>
        </div>
        <Switch label={t("要求密钥验证")} checked={draft.auth_required} disabled={disabled}
          onChange={(auth_required) => onDraftChange({ auth_required })} />
      </div>
      <div className={styles.method}>
        <strong>{t("验证方式")}</strong>
        <Select ariaLabel={t("应用 API 验证方式")} value={draft.auth_method} disabled={disabled}
          options={[{ value: "bearer", label: "Authorization: Bearer" }, { value: "x_api_key", label: "X-Api-Key" }]}
          onChange={(value) => onDraftChange({ auth_method: value === "x_api_key" ? "x_api_key" : "bearer" })} />
      </div>
      <FormField label={t("应用 API 密钥")}>
        <SecretTextInput aria-label={t("应用 API 密钥")} value={keyDraft} disabled={disabled || clearKey} autoComplete="off" spellCheck={false}
          aria-invalid={Boolean(keyError)} aria-describedby={keyError ? keyErrorId : undefined}
          placeholder={saved?.has_api_key ? t("留空保留已保存的密钥") : t("输入或生成密钥")}
          onChange={(event) => onKeyChange(event.target.value)} />
      </FormField>
      <div className={styles.keyActions}>
        <Button size="small" disabled={disabled} onClick={onGenerateKey}>{t("生成新密钥")}</Button>
        <Button size="small" disabled={disabled || !keyDraft} onClick={onCopyKey}>{t("复制新密钥")}</Button>
        {saved?.has_api_key && <Button size="small" disabled={disabled} onClick={onClearKey}>{clearKey ? t("取消清除") : t("清除已保存密钥")}</Button>}
      </div>
      <small className={styles.hint}>{clearKey ? t("保存后将清除密钥。") : t("保存前请复制新密钥；已保存的密钥不会再次显示。")}</small>
      {keyError && <small id={keyErrorId} role="alert" className={styles.error}>{keyError}</small>}
      <div className={styles.address}>
        <strong>{t("基础地址")}</strong>
        <code>{baseUrl}</code>
      </div>
    </div>
  </TitledCard>;
}
