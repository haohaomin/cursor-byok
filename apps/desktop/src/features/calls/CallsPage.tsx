import { useEffect } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { CallTable } from "./CallTable";
import { useManualRefreshRevision } from "../../shell/PageActions";
import { PageContent } from "../../shell/layout/PageContent";
import { appStore, useAppStore } from "../../shared/store/appStore";
import styles from "./CallsPage.module.scss";

const CALL_REFRESH_INTERVAL_MS = 2_000;

export function CallsPage() {
  const { calls, callsRead } = useAppStore();
  const { active } = useKeepAliveContext();
  const manualRefreshRevision = useManualRefreshRevision();

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    const refreshCalls = () => {
      if (!disposed && document.visibilityState === "visible") {
        void appStore.refreshCalls();
      }
    };

    refreshCalls();
    const interval = window.setInterval(refreshCalls, CALL_REFRESH_INTERVAL_MS);
    window.addEventListener("focus", refreshCalls);
    document.addEventListener("visibilitychange", refreshCalls);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshCalls);
      document.removeEventListener("visibilitychange", refreshCalls);
    };
  }, [active]);

  // Leaving this log view ends the reading session; do not pin stale rows across
  // navigation (including a visit to Settings to clear logs).
  const confirmedEmpty = callsRead === "ready" && calls.length === 0;
  const content = <div className={styles.page}>{active && <>
    <div className={[styles.readStatus, confirmedEmpty && styles.readyEmpty].filter(Boolean).join(" ")} role="status">
      {callsRead === "pending" ? t("正在加载…")
        : callsRead === "unavailable" ? <>{t("调用")} · {t("来源不可用")}</>
        : confirmedEmpty ? <>{t("调用")} · {t("暂无数据")}</> : null}
    </div>
    <div className={styles.table} hidden={callsRead !== "ready" && calls.length === 0}>
      <CallTable
        calls={calls}
        historyScope={`recent-calls:${manualRefreshRevision}`}
        onDetails={(call) => void appStore.openCallDetails(call.call_id)}
      />
    </div>
  </>}</div>;
  return <PageContent fixed title={t("调用")} contentClassName={styles.pageContent} sections={[{ key: "calls", estimatedHeight: 720, content }]} />;
}
