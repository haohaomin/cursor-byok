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
  const draftOwner = useRef<symbol | null>(null);
  const [failedOwner, setFailedOwner] = useState<symbol | null>(null);
  const [saving, setSaving] = useState(false);
  const pendingSave = useRef(false);
  const saveRevision = useRef(0);
  const report = useCallback((cause: unknown) => message(cause instanceof Error ? cause.message : String(cause)), [message]);
  useEffect(() => {
    let active = true;
    const revision = saveRevision.current;
    const ownsView = () => active && !pendingSave.current && revision === saveRevision.current;
    setLoadingView(true);
    // Returning to a cached page can read a snapshot from before its pending
    // save. Neither the old snapshot nor its error may replace the receipt.
    void api.cursorPrompts().then((next) => {
      if (ownsView()) setView(next);
    }).catch((cause) => {
      if (ownsView()) report(cause);
    }).finally(() => {
      if (ownsView()) setLoadingView(false);
    });
    return () => { active = false; };
  }, [report]);
  useLayoutEffect(() => {
    // A hidden cached page can't open a dialog even though its request may finish.
    // Reset opening on activation as well: a hidden Activity may skip this setup.
    setOpening(false);
    return () => { pendingOpen.current = null; };
  }, [pageActive]);
  const open = async () => {
    if (!pageActive || loadingView || pendingSave.current || pendingOpen.current !== null) return;
    const request = Symbol();
    pendingOpen.current = request;
    setOpening(true);
    try {
      const next = await api.cursorPrompts();
      if (pendingOpen.current !== request) return;
      setView(next);
      draftOwner.current = request;
      setFailedOwner(null);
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
    const owner = draftOwner.current;
    if (!draft || owner === null || pendingSave.current) return;
    pendingSave.current = true;
    setFailedOwner(null);
    saveRevision.current++;
    setSaving(true);
    try {
      setView(await api.setCursorPrompts(draft));
      if (draftOwner.current === owner) {
        draftOwner.current = null;
        setFailedOwner(null);
        setDraft(null);
      }
      message(t("提示词设置已保存，新任务生效"));
    } catch (cause) {
      // Store only the failed editor visit, never the raw error body or prompt.
      if (draftOwner.current === owner) setFailedOwner(owner);
      report(cause);
    }
    finally {
      // An obsolete activation read must not keep the editor locked, even
      // if it never returns. A later visit will start a fresh read.
      saveRevision.current++;
      pendingSave.current = false;
      setLoadingView(false);
      setSaving(false);
    }
  };
  const close = () => {
    if (pendingSave.current) return;
    draftOwner.current = null;
    setFailedOwner(null);
    setDraft(null);
  };
  return { active: pageActive, view, draft, setDraft, loading: loadingView || opening, saving, open, save, close,
    saveFailed: draft !== null && failedOwner !== null && failedOwner === draftOwner.current };
}
