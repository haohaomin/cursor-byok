import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api, type CursorPromptSettings, type CursorPromptView } from "../../shared/api";
import { useMessage } from "../../shared/ui/message";

export function useCursorPrompts() {
  const { active: pageActive } = useKeepAliveContext();
  const message = useMessage();
  const [view, setView] = useState<CursorPromptView | null>(null);
  const [draft, setDraft] = useState<CursorPromptSettings | null>(null);
  const [loadingView, setLoadingView] = useState(true);
  const [opening, setOpening] = useState(false);
  const pendingOpen = useRef<symbol | null>(null);
  const [saving, setSaving] = useState(false);
  const report = useCallback((cause: unknown) => message(cause instanceof Error ? cause.message : String(cause)), [message]);
  useEffect(() => {
    let active = true;
    setLoadingView(true);
    void api.cursorPrompts().then((next) => { if (active) setView(next); }).catch((cause) => { if (active) report(cause); }).finally(() => { if (active) setLoadingView(false); });
    return () => { active = false; };
  }, [report]);
  useLayoutEffect(() => {
    // A hidden cached page can't open a dialog even though its request may finish.
    // Reset opening on activation as well: a hidden Activity may skip this setup.
    setOpening(false);
    return () => { pendingOpen.current = null; };
  }, [pageActive]);
  const open = async () => {
    if (!pageActive || loadingView || pendingOpen.current !== null) return;
    const request = Symbol();
    pendingOpen.current = request;
    setOpening(true);
    try {
      const next = await api.cursorPrompts();
      if (pendingOpen.current !== request) return;
      setView(next);
      setDraft({ ...next.settings, modes: { ...next.settings.modes } });
    } catch (cause) {
      if (pendingOpen.current === request) report(cause);
    } finally {
      if (pendingOpen.current === request) {
        pendingOpen.current = null;
        setOpening(false);
      }
    }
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
  return { active: pageActive, view, draft, setDraft, loading: loadingView || opening, saving, open, save, close: () => setDraft(null) };
}
