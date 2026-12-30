import { useId, useMemo, useState } from "react";
import { useI18n } from "../../../i18n/store";
import type { TokenUsageGranularity } from "../../../shared/api";
import { createDateLabels, totalTokens, type DailyTokenUsage } from "./DailyTokenUsageChart";
import styles from "./DailyTokenBucketExplorer.module.scss";

export function DailyTokenBucketExplorer({ data, granularity, averageSummaryId }: {
  data: DailyTokenUsage[];
  granularity: TokenUsageGranularity;
  averageSummaryId?: string;
}) {
  const { locale } = useI18n();
  const { formatTooltipTime } = useMemo(() => createDateLabels(locale, data), [locale, data]);
  const id = useId();
  const readoutId = `${id}-readout`;
  const [viewedBucket, setViewedBucket] = useState<number | null>(null);
  const formatNumber = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  if (data.length === 0) return null;
  const match = viewedBucket === null ? -1 : data.findIndex((bucket) => bucket.bucketStartMs === viewedBucket);
  const index = match < 0 ? data.length - 1 : match;
  const bucket = data[index];
  const readout = [
    formatTooltipTime(bucket.bucketStartMs, granularity) + (granularity === "day" ? " UTC" : ""),
    t("Token 用量：{tokens}", { tokens: formatNumber.format(totalTokens(bucket)) }),
    `${t("输入（非缓存）")}：${formatNumber.format(bucket.inputTokens)}`,
    `${t("缓存输入")}：${formatNumber.format(bucket.cacheReadTokens)}`,
    `${t("缓存写入")}：${formatNumber.format(bucket.cacheWriteTokens)}`,
    `${t("模型输出")}：${formatNumber.format(bucket.outputTokens)}`,
  ].join(" · ");

  return <div className={styles.bucketExplorer}>
    <label htmlFor={id}>{t("Token 消耗")}</label>
    <input id={id} className={styles.bucketRange} type="range" min={0} max={data.length - 1} step={1}
      value={index} aria-describedby={averageSummaryId ? `${readoutId} ${averageSummaryId}` : readoutId} aria-valuetext={readout}
      onChange={(event) => {
        const next = data[event.currentTarget.valueAsNumber];
        if (next) setViewedBucket(next.bucketStartMs);
      }} />
    <span id={readoutId} aria-hidden="true" className={styles.bucketReadout}>{readout}</span>
  </div>;
}
