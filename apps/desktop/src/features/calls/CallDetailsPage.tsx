import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { api, ApiRequestError, type CallDetail } from "../../shared/api";
import { CallDetails } from "./CallDetails";
import { Button } from "../../shared/ui/Button";
import { TitledCard } from "../../shared/ui/TitledCard";
import styles from "./CallDetailsPage.module.scss";
import { ScrollableContent } from "../../shared/virtual/ScrollableContent";

type CallRead =
  | { status: "loading" }
  | { status: "ready"; detail: CallDetail }
  | { status: "failed"; message: string; retryable: boolean };

export function CallDetailsPage() {
  const { callId = "" } = useParams();
  const [read, setRead] = useState<(CallRead & { callId: string }) | null>(null);
  const pending = useRef<{ callId: string } | null>(null);

  const load = useCallback((id: string) => {
    if (pending.current?.callId === id) return;
    const request = { callId: id };
    pending.current = request;
    setRead({ callId: id, status: "loading" });
    const publish = (result: CallRead) => {
      if (pending.current !== request) return;
      pending.current = null;
      setRead({ callId: id, ...result });
    };
    void api.call(id).then((detail) => publish({ status: "ready", detail }), (cause: unknown) => {
      publish({
        status: "failed",
        message: cause instanceof Error ? cause.message : String(cause),
        retryable: !(cause instanceof ApiRequestError && cause.status === 404),
      });
    });
  }, []);

  useLayoutEffect(() => {
    load(callId);
    return () => { pending.current = null; };
  }, [callId, load]);

  const current = read?.callId === callId ? read : null;
  const detail = current?.status === "ready" ? current.detail : null;
  const content = current?.status === "failed"
    ? <TitledCard title={t("无法加载调用详情")} action={current.retryable
      ? <Button size="small" onClick={() => load(callId)}>{t("重试")}</Button>
      : undefined}>
      <div role="alert" style={{ padding: 16 }}>{current.message}</div>
    </TitledCard>
    : detail
      ? <CallDetails key={callId} detail={detail} />
      : <TitledCard title={t("调用详情")}><div role="status" style={{ padding: 16 }}>{t("正在加载调用详情…")}</div></TitledCard>;

  return <main className={styles.root}>
    <ScrollableContent className={styles.scroller} contentClassName={styles.content}>
      <h1>{detail?.call.display_name ?? t("调用详情")}</h1>
      {content}
    </ScrollableContent>
  </main>;
}
