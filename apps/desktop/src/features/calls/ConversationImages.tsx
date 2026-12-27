import { useEffect, useId, useRef, useState } from "react";
import { api } from "../../shared/api";
import { Button } from "../../shared/ui/Button";
import styles from "./CallDetails.module.scss";

export function ConversationImages({ callId }: { callId: string }) {
  const [images, setImages] = useState<number[] | null>(null);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const [readAttempt, setReadAttempt] = useState(0);
  const retryPending = useRef(false);
  const region = useRef<HTMLElement>(null);
  const [failed, setFailed] = useState(false);
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const statusId = useId();
  const stage = useRef<HTMLDivElement>(null);
  const retryOriginalButton = useRef<HTMLButtonElement>(null);
  const [imageAttempts, setImageAttempts] = useState<Record<number, number>>({});
  const label = t("对话图片");
  useEffect(() => {
    let active = true;
    void api.generatedImages(callId).then((ids) => {
      if (active) {
        retryPending.current = false;
        setImages(ids);
      }
    }).catch((cause: unknown) => {
      if (active) {
        retryPending.current = false;
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    });
    return () => { active = false; };
  }, [callId, readAttempt]);

  // Use the same host type after loading; only the static state needs a Tab stop.
  const retry = () => {
    if (retryPending.current) return;
    retryPending.current = true;
    // Keep focus in the stable section while the retry button is absent.
    region.current?.focus({ preventScroll: true });
    setError("");
    setReadAttempt((attempt) => attempt + 1);
  };

  if (error || !images?.length) return <section ref={region} aria-label={label} aria-describedby={statusId} tabIndex={0}>
    {error ? <>
      <div id={statusId} className={styles.imageListError} role="alert">{error}</div>
      <Button size="small" onClick={retry}>{t("重试")}</Button>
    </> : <div id={statusId} className={styles.empty}>
      {images ? t("此对话暂无可下载的原图。请在官方生图设置中开启保留原图，再发起新的生图请求。") : t("加载中…")}
    </div>}
  </section>;

  const image = images[index];
  const attempt = imageAttempts[image] ?? 0;
  const retryOriginal = () => {
    // A fresh URL avoids a cached error while retaining the same image ID.
    stage.current?.focus({ preventScroll: true });
    setImageAttempts((attempts) => ({ ...attempts, [image]: (attempts[image] ?? 0) + 1 }));
    setFailed(false);
  };

  const move = (delta: number) => {
    if (images.length < 2) return;
    // Arrow navigation can start on the preview Retry button, which disappears
    // on a different image. Move only that control’s focus to the gallery stage.
    if (retryOriginalButton.current && document.activeElement === retryOriginalButton.current) {
      stage.current?.focus({ preventScroll: true });
    }
    setFailed(false);
    setIndex((current) => (current + delta + images.length) % images.length);
  };

  return <section ref={region} className={styles.gallery} aria-label={label} tabIndex={-1}
    onKeyDown={(event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        move(event.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
    <div className={styles.imageControls}>
      <Button size="small" disabled={images.length < 2} onClick={() => move(-1)}>{t("上一张")}</Button>
      <span aria-live="polite">{index + 1} / {images.length}</span>
      <Button size="small" disabled={images.length < 2} onClick={() => move(1)}>{t("下一张")}</Button>
      {failed && <Button ref={retryOriginalButton} size="small" onClick={retryOriginal}>{t("重试")}</Button>}
      <a href={api.generatedArchiveUrl(callId)} download="generated-images.zip">{t("下载全部原图 (ZIP)")}</a>
    </div>
    <div ref={stage} className={styles.imageStage} tabIndex={0}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onLostPointerCapture={() => { start.current = null; }}
      onPointerUp={(event) => {
        const from = start.current;
        if (!from || event.pointerId !== from.id) return;
        start.current = null;
        const dx = event.clientX - from.x;
        if (Math.abs(dx) > Math.max(40, Math.abs(event.clientY - from.y))) move(dx < 0 ? 1 : -1);
      }}>
      {failed
        ? <div role="alert">{t("对话图片")} · {t("来源不可用")}</div>
        : <img key={`${image}:${attempt}`} src={api.generatedImageUrl(callId, image) + (attempt ? `?retry=${attempt}` : "")}
            alt={t("对话图片")} draggable={false} onError={() => setFailed(true)} />}
    </div>
  </section>;
}
