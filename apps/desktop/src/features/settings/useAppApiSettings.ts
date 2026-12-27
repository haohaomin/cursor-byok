import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { api, type AppApiSettings, type AppApiSettingsInput } from "../../shared/api";
import { useMessage } from "../../shared/ui/message";

export function useAppApiSettings() {
  const message = useMessage();
  const [saved, setSaved] = useState<AppApiSettings | null>(null);
  const [draft, setDraft] = useState<AppApiSettingsInput>({ enabled: false, auth_required: false, auth_method: "bearer" });
  const [keyDraft, setKeyDraft] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const mounted = useRef(false);
  const pendingSave = useRef(false);
  const saveRevision = useRef(0);

  useEffect(() => {
    mounted.current = true;
    // A save may have settled while this cached page was hidden.
    setSaving(pendingSave.current);
    let active = true;
    // A return visit can read a pre-save snapshot. It must not replace the
    // submitted draft while saving, or undo the receipt if it arrives later.
    const revision = saveRevision.current;
    const current = () => active && !pendingSave.current && revision === saveRevision.current;
    void api.appApiSettings().then((settings) => {
      if (!current()) return;
      setReadFailed(false);
      setSaved(settings);
      setDraft({ enabled: settings.enabled, auth_required: settings.auth_required, auth_method: settings.auth_method });
    }).catch((cause: unknown) => {
      if (!current()) return;
      setReadFailed(true);
      message(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { active = false; mounted.current = false; };
  }, [message, readAttempt]);

  const retryRead = () => {
    if (saved || !readFailed) return;
    setReadFailed(false);
    setReadAttempt((attempt) => attempt + 1);
  };

  const hasKey = keyDraft.length > 0 || Boolean(saved?.has_api_key && !clearKey);
  const keyError = /[^\x21-\x7e]/.test(keyDraft) ? t("密钥只能包含可见的 ASCII 字符，不能包含空格。")
    : draft.enabled && draft.auth_required && !hasKey ? t("开启密钥验证前，请输入或生成密钥。") : "";
  const changed = Boolean(saved && (saved.enabled !== draft.enabled || saved.auth_required !== draft.auth_required
    || saved.auth_method !== draft.auth_method || keyDraft.length > 0 || clearKey));

  const save = async () => {
    if (!saved || !changed || keyError || pendingSave.current) return;
    pendingSave.current = true;
    setSaving(true);
    const submittedKey = keyDraft;
    const submittedClear = clearKey;
    try {
      const input: AppApiSettingsInput = { ...draft };
      if (submittedClear || submittedKey.length > 0) input.api_key = submittedClear ? "" : submittedKey;
      const settings = await api.setAppApiSettings(input);
      // A hidden Activity still owns its form state. Settle the accepted draft
      // even there; only the transient notification needs an active page.
      setSaved(settings);
      setKeyDraft((current) => current === submittedKey ? "" : current);
      setClearKey((current) => current === submittedClear ? false : current);
      if (mounted.current) message(t("应用 API 设置已保存"));
    } catch (cause) {
      if (mounted.current) message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      saveRevision.current++;
      pendingSave.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  const changeKey = (key: string) => { setKeyDraft(key); setClearKey(false); };
  const generateKey = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    changeKey(Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""));
  };
  const copyKey = async () => {
    if (!keyDraft) return;
    try {
      if (isTauri()) await api.copyCursorText(keyDraft);
      else await navigator.clipboard.writeText(keyDraft);
      message(t("已复制"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return {
    saved, draft, keyDraft, clearKey, saving, changed, keyError,
    readFailed, readRetrying: !saved && !readFailed && readAttempt > 0, onRetryRead: retryRead,
    onDraftChange: setDraft,
    onKeyChange: changeKey,
    onClearKey: () => { setKeyDraft(""); setClearKey((current) => !current); },
    onGenerateKey: generateKey,
    onCopyKey: () => void copyKey(),
    onSave: () => void save(),
  };
}
