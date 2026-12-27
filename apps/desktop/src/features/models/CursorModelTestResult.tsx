import { useRef, useState } from "react";
import type { ModelConnectivityResult } from "../../shared/api";
import { Icon } from "../../shared/ui/Icon";
import { Modal } from "../../shared/ui/Modal";
import { TooltipTrigger } from "../../shared/ui/TooltipTrigger";
import { informationOutlineIcon } from "../../shared/ui/icons";
import styles from "./CursorModelTestResult.module.scss";

export type ModelTestCancellationStatus = "cancel_pending" | "cancel_unconfirmed" | "cancel_requested";

export type CursorModelTestState =
  | { status: "success"; result: ModelConnectivityResult }
  | { status: "error"; error: string }
  | { status: "cancelled" }
  | { status: ModelTestCancellationStatus };

export function isModelTestCancellationState(state?: CursorModelTestState): state is { status: ModelTestCancellationStatus } {
  return state?.status === "cancel_pending" || state?.status === "cancel_unconfirmed" || state?.status === "cancel_requested";
}

export function CursorModelTestResult({ state, testing = false, compact = false }: {
  state?: CursorModelTestState;
  testing?: boolean;
  /** 列表行内的紧凑徽标形态:未测试时不渲染,详情放入悬浮提示。 */
  compact?: boolean;
}) {
  if (isModelTestCancellationState(state)) {
    const text = state.status === "cancel_pending" ? t("正在请求取消…")
      : state.status === "cancel_unconfirmed" ? t("取消未确认，可重试")
      : t("已请求取消，尚未确认结束");
    return compact
      ? <span className={`${styles.compact} ${styles.idle}`}>{text}</span>
      : <div className={`${styles.root} ${styles.idle}`}><span className={styles.summary}>{text}</span></div>;
  }

  if (testing) {
    return compact
      ? <span className={`${styles.compact} ${styles.testing}`}>{t("测试中…")}</span>
      : <div className={`${styles.root} ${styles.testing}`}><span className={styles.summary}>{t("测试中…")}</span></div>;
  }
  if (!state) {
    return compact ? null : <div className={`${styles.root} ${styles.idle}`}><span className={styles.summary}>{t("未测试")}</span></div>;
  }
  if (state.status === "cancelled") {
    return compact
      ? <span className={`${styles.compact} ${styles.idle}`}>{t("测试已取消")}</span>
      : <div className={`${styles.root} ${styles.idle}`}><span className={styles.summary}>{t("测试已取消")}</span></div>;
  }

  const success = state.status === "success";
  const summary = success
    ? t("速度：{speed} tokens/s", { speed: formatSpeed(state.result.tokens_per_second) })
    : t("错误：{error}", { error: state.error });
  const detail = success
    ? t("速度 {speed} tokens/s · 首字 {firstText} ms · 总耗时 {duration} ms · 输出 {tokens} tokens{estimated} · 返回：{output}", {
      speed: formatSpeed(state.result.tokens_per_second),
      firstText: state.result.first_valid_response_ms ?? "--",
      duration: state.result.duration_ms,
      tokens: state.result.output_tokens,
      estimated: state.result.tokens_estimated ? t("（估算）") : "",
      output: state.result.output || "--",
    })
    : t("测试失败：{error}", { error: state.error });

  if (compact) {
    return <TooltipTrigger label={detail}>
      <span tabIndex={0} className={`${styles.compact} ${success ? styles.success : styles.error}`}>
        {success ? `${formatSpeed(state.result.tokens_per_second)} tokens/s` : t("测试失败")}
        <Icon icon={informationOutlineIcon} size="1em" />
      </span>
    </TooltipTrigger>;
  }

  return <div className={`${styles.root} ${success ? styles.success : styles.error}`}>
    <span className={styles.summary}>{summary}</span>
    <ModelTestDetails detail={detail} />
  </div>;
}

function ModelTestDetails({ detail }: { detail: string }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const title = t("查看详情");

  return <>
    <TooltipTrigger label={detail} shouldShow={() => !open}>
      <button ref={opener} type="button" className={styles.details} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {title}<Icon icon={informationOutlineIcon} size="1.1em" />
      </button>
    </TooltipTrigger>
    <Modal open={open} unmountOnHide title={title} closeLabel={t("关闭")} scrollBody={false}
      returnFocus={() => opener.current} onClose={() => setOpen(false)}>
      <div className={styles.detailBody} role="region" aria-label={title} tabIndex={0}>{detail}</div>
    </Modal>
  </>;
}

function formatSpeed(value: number) {
  return Number.isFinite(value) ? value.toFixed(1) : "0.0";
}
