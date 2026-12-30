import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { api, type AppApiSettings, type AppApiSettingsInput } from "../../shared/api";
import { useMessage } from "../../shared/ui/message";

type OrdinaryDraft = Pick<AppApiSettingsInput, "enabled" | "auth_required" | "auth_method">;
type OrdinaryIntent = Partial<OrdinaryDraft>;

function ordinarySettings(settings: AppApiSettings): OrdinaryDraft {
  return { enabled: settings.enabled, auth_required: settings.auth_required, auth_method: settings.auth_method };
}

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
  // Only explicit, not-yet-submitted edits own local intent. Comparing the
  // visible draft to the last receipt would misclassify a failed Save attempt.
  const confirmed = useRef<OrdinaryDraft | null>(null);
  const ordinaryIntent = useRef<OrdinaryIntent>({});

  const acceptOrdinary = (settings: AppApiSettings) => {
    const latest = ordinarySettings(settings);
    confirmed.current = latest;
    const intent = ordinaryIntent.current;
    if (intent.enabled === latest.enabled) delete intent.enabled;
    if (intent.auth_required === latest.auth_required) delete intent.auth_required;
    if (intent.auth_method === latest.auth_method) delete intent.auth_method;
    setDraft({ ...latest, ...intent });
  };

  const changeOrdinary = (patch: OrdinaryIntent) => {
    if (pendingSave.current || !confirmed.current) return;
    const latest = confirmed.current;
    const intent = ordinaryIntent.current;
    if (patch.enabled !== undefined) {
      if (patch.enabled === latest.enabled) delete intent.enabled;
      else intent.enabled = patch.enabled;
    }
    if (patch.auth_required !== undefined) {
      if (patch.auth_required === latest.auth_required) delete intent.auth_required;
      else intent.auth_required = patch.auth_required;
    }
    if (patch.auth_method !== undefined) {
      if (patch.auth_method === latest.auth_method) delete intent.auth_method;
      else intent.auth_method = patch.auth_method;
    }
    setDraft(current => ({ ...current, ...patch }));
  };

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
      // A confirmed absence has already satisfied a pending local clear intent.
      if (!settings.has_api_key) setClearKey(false);
      acceptOrdinary(settings);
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
    // Explicit submission consumes ordinary unsent intent, but keeps a
    // visible failed draft available for immediate retry on this page.
    ordinaryIntent.current = {};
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
      confirmed.current = ordinarySettings(settings);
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
    onDraftChange: changeOrdinary,
    onKeyChange: changeKey,
    onClearKey: () => { setKeyDraft(""); setClearKey((current) => !current); },
    onGenerateKey: generateKey,
    onCopyKey: () => void copyKey(),
    onSave: () => void save(),
  };
}
