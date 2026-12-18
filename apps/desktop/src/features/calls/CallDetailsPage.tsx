import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, type CallDetail, type CursorHistoryLookup } from "../../shared/api";
import { CallDetails } from "./CallDetails";
import { needsCursorHistory } from "./cursorHistory";
import { TitledCard } from "../../shared/ui/TitledCard";
import styles from "./CallDetailsPage.module.scss";
import { ScrollableContent } from "../../shared/virtual/ScrollableContent";

export function CallDetailsPage() {
  const { callId = "" } = useParams();
  const [detail, setDetail] = useState<CallDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursorHistory, setCursorHistory] = useState<CursorHistoryLookup | null>(null);
  const [cursorHistoryLoading, setCursorHistoryLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    setError(null);
    setCursorHistory(null);
    setCursorHistoryLoading(false);
    void api.call(callId).then((value) => {
      if (cancelled) return;
      setDetail(value);
      if (value.call.call_kind !== "provider_llm" || !needsCursorHistory(value)) return;
      setCursorHistoryLoading(true);
      void api.callCursorHistory(callId).then((history) => {
        if (!cancelled) setCursorHistory(history);
      }).catch(() => {
        // Cursor history is best-effort and never blocks the call details view.
      }).finally(() => {
        if (!cancelled) setCursorHistoryLoading(false);
      });
    }).catch((cause) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => {
      cancelled = true;
    };
  }, [callId]);

  const content = error
    ? <TitledCard title={t("无法加载调用详情")}><div style={{ padding: 16 }}>{error}</div></TitledCard>
    : detail
      ? <CallDetails detail={detail} cursorHistory={cursorHistory} cursorHistoryLoading={cursorHistoryLoading} />
      : <TitledCard title={t("调用详情")}><div style={{ padding: 16 }}>{t("正在加载调用详情…")}</div></TitledCard>;

  return <main className={styles.root}>
    <ScrollableContent className={styles.scroller} contentClassName={styles.content}>
      <h1>{detail?.call.display_name ?? t("调用详情")}</h1>
      {content}
    </ScrollableContent>
  </main>;
}
