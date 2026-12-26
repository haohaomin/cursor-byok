import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEventHandler, type ReactNode, type RefObject } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api, ApiRequestError, type LegacyModelImportPreview } from "../../shared/api";
import { appStore } from "../../shared/store/appStore";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { useMessage } from "../../shared/ui/message";
import styles from "./LegacyModelImport.module.scss";

type LegacyModelImportControl = {
  busy: boolean;
  previewing: boolean;
  open: MouseEventHandler<HTMLButtonElement>;
};

export function LegacyModelImport({ children, afterImportFocusRef }: { children: (control: LegacyModelImportControl) => ReactNode; afterImportFocusRef?: RefObject<HTMLElement | null> }) {
  const { active: pageActive } = useKeepAliveContext();
  const message = useMessage();
  const [review, setReview] = useState<LegacyModelImportPreview | "stale" | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const requestPending = useRef(false);
  const pendingPreview = useRef<symbol | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const previewFailed = useRef(false);
  const returnFocus = useCallback(() => trigger.current?.isConnected ? trigger.current : afterImportFocusRef?.current ?? null, [afterImportFocusRef]);

  useLayoutEffect(() => {
    setPreviewing(false);
    return () => {
      previewFailed.current = false;
      // An already submitted import keeps its lock and can still finish.
      if (pendingPreview.current === null) return;
      pendingPreview.current = null;
      requestPending.current = false;
    };
  }, [pageActive]);

  useLayoutEffect(() => {
    // Navigation retires a review that has not been confirmed, or an import
    // failure which settled on an inactive page. An already authorized
    // import retains its request lock until its own response settles.
    if (!pageActive && !importing && !(requestPending.current && pendingPreview.current === null)) {
      setReview(null);
    }
  }, [pageActive, importing]);

  useEffect(() => {
    if (previewing || !previewFailed.current) return;
    previewFailed.current = false;
    if (pageActive && document.activeElement === document.body) returnFocus()?.focus();
  }, [pageActive, previewing, returnFocus]);

  const staleMessage = t("旧版配置预览已失效，请重新预览后再确认导入。");
  const stale = review === "stale";
  const preview = stale ? null : review;

  const readPreview = async (button?: HTMLButtonElement) => {
    if (!pageActive || requestPending.current) return;
    const request = Symbol();
    pendingPreview.current = request;
    requestPending.current = true;
    if (button) trigger.current = button;
    setPreviewing(true);
    try {
      const next = await api.previewV0049Models();
      if (pendingPreview.current !== request) return;
      if (typeof next.preview_ticket !== "string" || !next.preview_ticket.trim()) {
        throw new Error(staleMessage);
      }
      setReview(next);
    } catch (cause) {
      if (pendingPreview.current !== request) return;
      if (button) previewFailed.current = true;
      message(errorText(cause));
    } finally {
      if (pendingPreview.current === request) {
        pendingPreview.current = null;
        requestPending.current = false;
        setPreviewing(false);
      }
    }
  };

  const confirm = async () => {
    if (!pageActive || !preview || requestPending.current) return;
    requestPending.current = true;
    setImporting(true);
    try {
      const result = await appStore.confirmV0049Models(preview.preview_ticket);
      setReview(null);
      message(result.imported > 0
        ? t("导入完成：新增 {imported} 个模型，跳过 {skipped} 个已存在模型", { imported: result.imported, skipped: result.skipped })
        : t("配置中的 {count} 个模型均已存在，无需重复导入", { count: result.skipped }));
    } catch (cause) {
      // A confirmation attempt can consume its ticket even if no success reaches the UI.
      setReview("stale");
      if (!(cause instanceof ApiRequestError && cause.status === 409 && cause.code === "legacy_import_preview_stale")) {
        message(errorText(cause));
      }
    } finally {
      requestPending.current = false;
      setImporting(false);
    }
  };

  return <>
    {children({ busy: previewing || importing, previewing, open: (event) => void readPreview(event.currentTarget) })}
    <ConfirmDialog
      open={pageActive && review !== null}
      title={t("确认导入旧版模型配置")}
      busy={previewing || importing}
      returnFocus={returnFocus}
      wide
      cancelLabel={t("取消")}
      confirmLabel={stale ? t("重新预览") : t("确认导入")}
      onCancel={() => setReview(null)}
      onConfirm={() => void (stale ? readPreview() : confirm())}
    >
      {stale && <div className={styles.content}><p role="alert">{staleMessage}</p></div>}
      {preview && <div className={styles.content}>
        <div className={styles.source}>
          <strong>{t("配置文件")}</strong>
          <code>{preview.source}</code>
        </div>
        <div className={styles.counts}>
          <div><strong>{preview.total}</strong><small>{t("配置模型")}</small></div>
          <div><strong>{preview.new_models}</strong><small>{t("将新增")}</small></div>
          <div><strong>{preview.existing_models}</strong><small>{t("已存在")}</small></div>
        </div>
        <div className={styles.models}>
          {preview.models.map((model) => <div className={styles.model} key={model.row_id}>
            <div>
              <strong>{model.display_name}</strong>
              <small>{model.model_id} · {model.type === "openai" ? "OpenAI" : "Anthropic"}</small>
            </div>
            <span className={model.existing ? styles.existing : styles.new}>
              {model.existing ? t("已存在，跳过") : t("新增")}
            </span>
          </div>)}
        </div>
        <small className={styles.hint}>{t("重复导入相同配置不会创建重复模型；已经存在的模型会自动跳过。")}</small>
      </div>}
    </ConfirmDialog>
  </>;
}

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}
