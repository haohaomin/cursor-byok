import { useCallback, useEffect, useState } from "react";
import { api, type CursorPromptSettings, type CursorPromptView } from "../../shared/api";
import { useMessage } from "../../shared/ui/message";

export function useCursorPrompts() {
  const message = useMessage();
  const [view, setView] = useState<CursorPromptView | null>(null);
  const [draft, setDraft] = useState<CursorPromptSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const report = useCallback((cause: unknown) => message(cause instanceof Error ? cause.message : String(cause)), [message]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    void api.cursorPrompts().then((next) => { if (active) setView(next); }).catch((cause) => { if (active) report(cause); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [report]);
  const open = async () => {
    setLoading(true);
    try {
      const next = await api.cursorPrompts();
      setView(next);
      setDraft({ ...next.settings, modes: { ...next.settings.modes } });
    } catch (cause) { report(cause); }
    finally { setLoading(false); }
  };
  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      setView(await api.setCursorPrompts(draft));
      setDraft(null);
      message(t("提示词设置已保存，新任务生效"));
    } catch (cause) { report(cause); }
    finally { setSaving(false); }
  };
  return { view, draft, setDraft, loading, saving, open, save, close: () => setDraft(null) };
}
