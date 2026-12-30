import { getInstanceByDom, type EChartsCoreOption } from "echarts/core";
import { useMemo, useRef, type MouseEvent } from "react";
import { useI18n } from "../../../i18n/store";
import type { TokenUsageGranularity } from "../../../shared/api";
import { formatCompactInteger } from "../../../shared/utils/numberFormat";
import { DailyUsageEChart as EChart } from "./DailyUsageEChart";
import styles from "./DailyTokenUsageChart.module.scss";

export type DailyTokenUsage = {
  bucketStartMs: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
};

type TooltipItem = {
  dataIndex: number;
};

const seriesColors = {
  input: "#0091ff",
  cacheRead: "#40c463",
  cacheWrite: "#3A62BA",
  output: "#E7B40B",
} as const;
const levelLineColor = "#E7B40B";
const emptyBarColor = "rgba(139, 148, 158, 0.20)";
const EMPTY_BAR_RATIO = 1;
const DATA_HEIGHT_RATIO = 1;

const seriesFocus = {
  emphasis: { focus: "series" },
  blur: { itemStyle: { opacity: 0.2 } },
} as const;

function colorMark(color: string): string {
  return `<span style="display:inline-block;width:8px;height:8px;margin-right:6px;border-radius:50%;background-color:${color};vertical-align:middle"></span>`;
}

function outsideDateRangeLabel() {
  return t("日期超出显示范围");
}

export function createDateLabels(locale: string, buckets: readonly DailyTokenUsage[]) {
  const options = { month: "numeric", day: "numeric" } as const;
  const utcDay = new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
  let firstYear: number | undefined;
  const spansYears = buckets.some(({ bucketStartMs }) => {
    const year = new Date(bucketStartMs).getUTCFullYear();
    if (!Number.isFinite(year)) return false;
    firstYear ??= year;
    return year !== firstYear;
  });
  const utcDate = spansYears ? new Intl.DateTimeFormat(locale, { ...options, year: "numeric", timeZone: "UTC" }) : utcDay;
  return {
    formatDay: (value: Date) => Number.isFinite(value.getTime()) ? utcDay.format(value) : outsideDateRangeLabel(),
    formatTooltipTime(bucketStartMs: number, granularity: TokenUsageGranularity) {
      const value = new Date(bucketStartMs);
      if (!Number.isFinite(value.getTime())) return outsideDateRangeLabel();
      if (granularity === "day") return utcDate.format(value);
      // Unlike a cached local formatter, Date follows timezone changes while the window is open.
      const local = `${value.toLocaleDateString(locale, options)} ${pad(value.getHours())}:${pad(value.getMinutes())}`;
      const offset = value.getTimezoneOffset();
      // A fall-back clock change can give distinct buckets the same local minute.
      // Recompute using the current timezone, rather than caching old offsets.
      const repeated = buckets.some(({ bucketStartMs: otherStamp }) => {
        const other = new Date(otherStamp);
        return other.getTimezoneOffset() !== offset
          && other.getFullYear() === value.getFullYear()
          && other.getMonth() === value.getMonth() && other.getDate() === value.getDate()
          && other.getHours() === value.getHours() && other.getMinutes() === value.getMinutes();
      });
      if (!repeated) return local;
      const magnitude = Math.abs(offset);
      return `${local} UTC${offset > 0 ? "-" : "+"}${pad(Math.floor(magnitude / 60))}:${pad(magnitude % 60)}`;
    },
  };
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function formatAxisLabel(bucketStartMs: number, granularity: TokenUsageGranularity, formatDay: (value: Date) => string) {
  const value = new Date(bucketStartMs);
  if (!Number.isFinite(value.getTime())) return outsideDateRangeLabel();
  if (granularity === "minute" || granularity === "hour") {
    return `${pad(value.getHours())}:${pad(value.getMinutes())}`;
  }
  const day = value.getUTCDay();
  if (day === 6) return t("周六");
  if (day === 0) return t("周日");
  return formatDay(value);
}

export function totalTokens(day: DailyTokenUsage) {
  return day.inputTokens + day.cacheReadTokens + day.cacheWriteTokens + day.outputTokens;
}

export function DailyTokenUsageChart({
  data,
  granularity,
  averageSummaryId,
}: {
  data: DailyTokenUsage[];
  granularity: TokenUsageGranularity;
  averageSummaryId?: string;
}) {
  const { locale } = useI18n();
  const { formatDay, formatTooltipTime } = useMemo(() => createDateLabels(locale, data), [locale, data]);
  const hovered = useRef(false);
  const updateHover = (event: MouseEvent<HTMLDivElement>, active: boolean) => {
    hovered.current = active;
    // Merge only the hover decoration; replacing the chart options clears the first axis tooltip.
    getInstanceByDom(event.currentTarget)?.setOption({
      series: [{ id: "usage-output", markLine: {
        lineStyle: { opacity: active ? 1 : 0 },
        label: { show: active },
      } }],
    });
  };
  const { axisMaximum, emptyBarHeight, averageLevel, nonZeroCount } = useMemo(() => {
    let maximumTotal = 0;
    let nonZeroSum = 0;
    let nonZeroCount = 0;
    data.forEach((day) => {
      const total = totalTokens(day);
      maximumTotal = Math.max(maximumTotal, total);
      if (total !== 0) {
        nonZeroSum += total;
        nonZeroCount += 1;
      }
    });
    const axisMaximum = Math.max(1, maximumTotal / DATA_HEIGHT_RATIO);
    return {
      axisMaximum,
      emptyBarHeight: axisMaximum * EMPTY_BAR_RATIO,
      nonZeroCount,
      averageLevel: nonZeroCount === 0 ? 0 : nonZeroSum / nonZeroCount,
    };
  }, [data]);

  const option = useMemo<EChartsCoreOption>(() => ({
    animationDuration: 450,
    animationEasing: "cubicOut",
    // Leave room above the maximum bucket for the average mark-line label.
    grid: { top: 28, right: 0, bottom: 0, left: 0 },
    tooltip: {
      trigger: "axis",
      confine: true,
      backgroundColor: "var(--vscode-editorHoverWidget-background)",
      borderColor: "var(--vscode-editorHoverWidget-border)",
      textStyle: { color: "var(--vscode-foreground)", fontFamily: "PingFang-Medium" },
      extraCssText: "border-radius: 8px; box-shadow: 0 12px 32px rgb(0 0 0 / 30%); font-size: var(--daily-token-tooltip-font-size); line-height: 1.5;",
      axisPointer: {
        type: "shadow",
        shadowStyle: { color: "rgba(139, 148, 158, 0.14)" },
      },
      formatter: (params: unknown) => {
        const first = (params as TooltipItem[])[0];
        const day = data[first.dataIndex];
        return [
          formatTooltipTime(day.bucketStartMs, granularity),
          t("Token 用量：{tokens}", { tokens: formatCompactInteger(totalTokens(day)) }),
          `${colorMark(seriesColors.input)}${t("输入（非缓存）")}：${formatCompactInteger(day.inputTokens)}`,
          `${colorMark(seriesColors.cacheRead)}${t("缓存输入")}：${formatCompactInteger(day.cacheReadTokens)}`,
          `${colorMark(seriesColors.cacheWrite)}${t("缓存写入")}：${formatCompactInteger(day.cacheWriteTokens)}`,
          `${colorMark(seriesColors.output)}${t("模型输出")}：${formatCompactInteger(day.outputTokens)}`,
        ].join("<br/>");
      },
    },
    xAxis: {
      type: "category",
      data: data.map(({ bucketStartMs }) => bucketStartMs),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: "rgba(139, 148, 158, 0.32)" } },
      axisLabel: {
        interval: "auto",
        hideOverlap: true,
        formatter: (_value: string, index: number) => formatAxisLabel(data[index].bucketStartMs, granularity, formatDay),
        color: "#8c8c8c",
        fontFamily: "HFKos",
        margin: 14,
      },
    },
    yAxis: {
      type: "value",
      show: false,
      min: 0,
      max: axisMaximum,
    },
    series: [
      {
        name: t("无用量"),
        type: "bar",
        stack: "empty-placeholder",
        data: data.map((day) => totalTokens(day) === 0 ? emptyBarHeight : 0),
        barMaxWidth: 18,
        silent: true,
        z: 0,
        itemStyle: { color: emptyBarColor, borderRadius: [2, 2, 0, 0] },
        emphasis: { disabled: true },
      },
      {
        name: t("输入（非缓存）"),
        type: "bar",
        stack: "tokens",
        data: data.map(({ inputTokens }) => inputTokens),
        barMaxWidth: 18,
        itemStyle: { color: seriesColors.input },
        ...seriesFocus,
      },
      {
        name: t("缓存输入"),
        type: "bar",
        stack: "tokens",
        data: data.map(({ cacheReadTokens }) => cacheReadTokens),
        barMaxWidth: 18,
        itemStyle: { color: seriesColors.cacheRead },
        ...seriesFocus,
      },
      {
        name: t("缓存写入"),
        type: "bar",
        stack: "tokens",
        data: data.map(({ cacheWriteTokens }) => cacheWriteTokens),
        barMaxWidth: 18,
        itemStyle: { color: seriesColors.cacheWrite },
        ...seriesFocus,
      },
      {
        id: "usage-output",
        name: t("模型输出"),
        type: "bar",
        stack: "tokens",
        data: data.map(({ outputTokens }) => outputTokens),
        barMaxWidth: 18,
        barGap: "-100%",
        itemStyle: { color: seriesColors.output, borderRadius: [2, 2, 0, 0] },
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: levelLineColor, opacity: hovered.current ? 1 : 0, type: "dashed", width: 2 },
          label: {
            show: hovered.current,
            position: "insideStartTop",
            formatter: t("平均"),
            color: levelLineColor,
            distance: 8,
          },
          data: [{ yAxis: averageLevel }],
        },
        ...seriesFocus,
      },
    ],
  }), [averageLevel, axisMaximum, data, emptyBarHeight, formatDay, formatTooltipTime, granularity]);

  return <>
    <EChart
      option={option}
      className={styles.root}
      onMouseEnter={event => updateHover(event, true)}
      onMouseLeave={event => updateHover(event, false)}
    />
    {averageSummaryId && data.length > 0 && <span id={averageSummaryId} className={styles.averageSummary}>
      {nonZeroCount > 0
        ? t("非零用量时段的平均 Token 用量：{tokens}（{active}/{total} 个时段）", {
          tokens: averageLevel.toLocaleString(locale, { maximumFractionDigits: 2 }),
          active: nonZeroCount.toLocaleString(locale), total: data.length.toLocaleString(locale),
        })
        : t("没有非零用量时段（0/{total}；平均线为 0）", { total: data.length.toLocaleString(locale) })}
    </span>}
  </>;
}
