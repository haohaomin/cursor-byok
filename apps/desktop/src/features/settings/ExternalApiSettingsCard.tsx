import { useEffect, useRef, useState } from "react";
import { api, type ExternalApiSettings } from "../../shared/api";
import { Button } from "../../shared/ui/Button";
import { FormField, SecretTextInput } from "../../shared/ui/FormControls";
import { Switch } from "../../shared/ui/Switch";
import { TitledCard } from "../../shared/ui/TitledCard";
import { useMessage } from "../../shared/ui/message";
import styles from "./ExternalApiSettingsCard.module.scss";

export function externalApiAddress(page: Pick<Location, "hostname" | "protocol" | "origin">, servicePort: number) {
  // The desktop console is served by the bound listener. The saved port is
  // only a preference for the next start (zero requests a random port).
  const loopback = page.hostname === "localhost" || page.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(page.hostname);
  return loopback && (page.protocol === "http:" || page.protocol === "https:")
    ? new URL("/byok/v1", page.origin).href
    : `http://127.0.0.1:${servicePort}/byok/v1`;
}

export function ExternalApiSettingsCard({ servicePort }: { servicePort: number }) {
  const message = useMessage();
  const [form, setForm] = useState<{
    saved: ExternalApiSettings | null; enabledDraft: boolean | null; keyDraft: string | null;
  }>({ saved: null, enabledDraft: null, keyDraft: null });
  const { saved, enabledDraft, keyDraft } = form;
  const draft: ExternalApiSettings = {
    enabled: enabledDraft ?? saved?.enabled ?? false,
    api_key: keyDraft ?? saved?.api_key ?? "",
  };
  const changed = saved && (saved.enabled !== draft.enabled || saved.api_key !== draft.api_key);
  const [saving, setSaving] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const retryPending = useRef(false);
  const pendingSave = useRef(false);
  const saveRevision = useRef(0);

  useEffect(() => {
    if (pendingSave.current) return;
    let active = true;
    const revision = saveRevision.current;
    const current = () => active && !pendingSave.current && revision === saveRevision.current;
    void api.externalApiSettings().then((settings) => {
      if (!current()) return;
      retryPending.current = false;
      setReadFailed(false);
      // Refresh only confirmed values and preserve the user's field edits.
      setForm(previous => ({
        saved: settings,
        enabledDraft: previous.enabledDraft === settings.enabled ? null : previous.enabledDraft,
        keyDraft: previous.keyDraft === settings.api_key ? null : previous.keyDraft,
      }));
    }).catch((cause: unknown) => {
      if (!current()) return;
      retryPending.current = false;
      setReadFailed(true);
      message(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { active = false; };
  }, [message, readAttempt]);

  const retryRead = () => {
    if (!readFailed || retryPending.current || pendingSave.current) return;
    // Reserve synchronously before the aria-disabled render.
    retryPending.current = true;
    setReadFailed(false);
    setReadAttempt((attempt) => attempt + 1);
  };

  const save = async () => {
    if (!changed || pendingSave.current) return;
    pendingSave.current = true;
    saveRevision.current++;
    try {
      setSaving(true);
      const settings = await api.setExternalApiSettings(draft);
      setForm({ saved: settings, enabledDraft: null, keyDraft: null });
      message(t("外部 API 设置已保存"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pendingSave.current = false;
      setSaving(false);
    }
  };

  const address = externalApiAddress(window.location, servicePort);

  return <TitledCard title={t("外部 API")} action={<Button size="small" variant="primary" disabled={!changed || saving} onClick={() => void save()}>
    {saving ? t("保存中…") : t("保存")}
  </Button>}>
    <div className={styles.content}>
      {!saved && (readFailed || readAttempt > 0) && <div className={styles.row}>
        <span role="status">{readFailed ? t("来源不可用") : t("加载中…")}</span>
        <Button size="small" className={styles.retryButton} aria-disabled={!readFailed || undefined}
          tabIndex={!readFailed ? -1 : undefined} aria-busy={!readFailed || undefined} onClick={retryRead}>{t("刷新")}</Button>
      </div>}
      <div className={styles.row}>
        <div className={styles.description}>
          <strong>{t("开启外部 API")}</strong>
          <small>{t("允许本机应用使用密钥调用已配置的模型，包括插件模型。")}</small>
        </div>
        <Switch label={t("开启外部 API")} checked={draft.enabled} disabled={!saved || saving}
          onChange={(enabled) => setForm(current => ({ ...current, enabledDraft: enabled === current.saved?.enabled ? null : enabled }))} />
      </div>
      <FormField label={t("API 密钥")} hint={t("开启后，所有外部请求都必须提供此密钥。")}>
        <SecretTextInput value={draft.api_key} autoComplete="off" disabled={!saved || saving}
          onChange={(event) => {
            const key = event.target.value;
            setForm(current => ({ ...current, keyDraft: key === current.saved?.api_key ? null : key }));
          }} />
      </FormField>
      <div className={styles.address}>
        <strong>{t("基础地址")}</strong>
        <code>{address}</code>
      </div>
    </div>
  </TitledCard>;
}
