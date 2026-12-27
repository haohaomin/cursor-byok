import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api, pluginText, type Overview } from "../../shared/api";
import { ContributionCalendarChart } from "./charts/ContributionCalendarChart";
import { DailyTokenUsageChart } from "./charts/DailyTokenUsageChart";
import { DailyTokenBucketExplorer } from "./charts/DailyTokenBucketExplorer";
import { ModelUsageDialog, type UsageMetric } from "./metrics/ModelUsageDialog";
import { HomeMetrics } from "./metrics/HomeMetrics";
import { PageContent } from "../../shell/layout/PageContent";
import type { VirtualPageSection } from "../../shell/layout/VirtualPage";
import { OverviewTimeRangeFilter, type QuickPreset } from "./overview/OverviewTimeRangeFilter";
import { annualUsageDays, annualUsageRange, type AnnualUsageDay, type AnnualUsageRange } from "./overview/annualUsage";
import { presetRange, type OverviewRangePreset, type TimeRange } from "./overview/presetRange";
import { isValidOverviewTimestamp } from "./overview/overviewTimestamp";
import { PageActions } from "../../shell/PageActions";
import { appStore, useAppStore } from "../../shared/store/appStore";
import { formatTimeInput, parseTimeInput } from "../../shared/utils/parseTimeInput";
import { modelProviderName } from "../../shared/utils/modelProvider";
import { claudeIcon, flatColorOrganizationIcon, openAiIcon } from "../../shared/ui/icons";
import { Card } from "../../shared/ui/Card";
import controls from "../../shared/ui/Controls.module.scss";
import { useI18n } from "../../i18n/store";
import { aggregateUsageCosts, costsForMetrics } from "../../shared/utils/tokenPricing";
import styles from "./HomePage.module.scss";

type AppliedTimeText = {
  start: string;
  end: string;
  exactStartMs?: number;
  exactEndMs?: number;
};

function timeText({ startMs, endMs }: TimeRange): AppliedTimeText {
  return {
    start: formatTimeInput(new Date(startMs)),
    end: formatTimeInput(new Date(endMs)),
    exactStartMs: startMs,
    exactEndMs: endMs,
  };
}

type OverviewRequest = TimeRange & { modelHashes: string[] };
type OverviewResult = { request: OverviewRequest; attempt: symbol } & ({ overview: Overview } | { error: string });

type CalendarRequest = AnnualUsageRange & { modelHashes: string[] };
type CalendarResult = { request: CalendarRequest; attempt: symbol } & ({ days: AnnualUsageDay[] } | { error: string | null });

export function HomePage() {
  const { overview: globalOverview, overviewModels, busy, models, plugins, aliases, pricing, modelPricing } = useAppStore();
  const { applied: appliedModels, draft: selectedModels } = overviewModels;
  const { applyOverviewModels: setAppliedModels, selectOverviewModels: setSelectedModels } = appStore;
  const { locale } = useI18n();
  const [usageMetric, setUsageMetric] = useState<UsageMetric | null>(null);
  const [preset, setPreset] = useState<OverviewRangePreset>("month");
  const [quick, setQuick] = useState<QuickPreset | null>(null);
  const [customRange, setCustomRange] = useState<TimeRange | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const { active, _cacheKey } = useKeepAliveContext();
  const routeAvailable = !_cacheKey || active;
  useLayoutEffect(() => {
    // PageActions removes the portal on route exit, but this cached owner
    // still holds the unapplied draft. History navigation need not emit an
    // outside pointer/focus event. Activity also disconnects effects while
    // hidden, so retire the transient opening in the visit cleanup itself.
    if (!routeAvailable) setCustomOpen(false);
    return () => { if (routeAvailable) setCustomOpen(false); };
  }, [routeAvailable]);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [appliedTimeText, setAppliedTimeText] = useState<AppliedTimeText | null>(null);
  const [rangeResult, setRangeResult] = useState<OverviewResult | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [calendarVersion, setCalendarVersion] = useState(0);
  const [calendarResult, setCalendarResult] = useState<CalendarResult | null>(null);
  const rangeAttempt = useRef<symbol | null>(null);
  const calendarAttempt = useRef<symbol | null>(null);
  // Global refreshes invalidate the range query but never supply its data.
  const request = useMemo(() => {
    const range = preset === "custom" ? customRange : presetRange(preset);
    return range && { ...range, modelHashes: appliedModels };
  }, [preset, customRange, appliedModels, globalOverview, refreshVersion]);

  useEffect(() => {
    if (!request) return;
    // Returning to a cached route can start a new read of the same query.
    // Retire the previous failure, while preserving any confirmed success.
    const attempt = Symbol();
    rangeAttempt.current = attempt;
    setRangeResult(previous => previous?.request === request && "error" in previous ? null : previous);
    setUsageMetric(null);
    void api.overview(request).then((overview) => {
      if (rangeAttempt.current === attempt) setRangeResult({ request, attempt, overview });
    }).catch((cause: unknown) => {
      if (rangeAttempt.current === attempt) setRangeResult({ request, attempt, error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => { if (rangeAttempt.current === attempt) rangeAttempt.current = null; };
  }, [request]);

  const calendarEndMs = request?.endMs;
  const calendarRequest = useMemo(() => {
    if (calendarEndMs === undefined) return null;
    const range = annualUsageRange(calendarEndMs);
    return range && { ...range, modelHashes: appliedModels };
  }, [calendarEndMs, appliedModels, globalOverview, refreshVersion, calendarVersion]);

  useEffect(() => {
    if (!calendarRequest) return;
    const attempt = Symbol();
    calendarAttempt.current = attempt;
    setCalendarResult(previous => previous?.request === calendarRequest && "error" in previous ? null : previous);
    void api.overview(calendarRequest).then((overview) => {
      if (calendarAttempt.current !== attempt) return;
      const days = annualUsageDays(overview, calendarRequest);
      setCalendarResult(days ? { request: calendarRequest, attempt, days } : { request: calendarRequest, attempt, error: null });
    }).catch((cause: unknown) => {
      if (calendarAttempt.current === attempt) setCalendarResult({ request: calendarRequest, attempt, error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => { if (calendarAttempt.current === attempt) calendarAttempt.current = null; };
  }, [calendarRequest]);

  const calendar = calendarResult?.request === calendarRequest ? calendarResult : null;
  const result = rangeResult?.request === request ? rangeResult : null;
  const rangeBusy = request !== null && result === null;
  const rangeError = result && "error" in result ? result.error : null;
  const filteredOverview = result && "overview" in result ? result.overview : null;
  const modelUsage = filteredOverview?.model_usage ?? [];
  const dailyTokenUsage = filteredOverview?.token_usage_series.map((bucket) => ({
    bucketStartMs: bucket.bucket_start_ms,
    inputTokens: bucket.input_tokens,
    cacheReadTokens: bucket.cache_read_tokens,
    cacheWriteTokens: bucket.cache_write_tokens,
    outputTokens: bucket.output_tokens,
  })) ?? [];
  const metrics = filteredOverview ? {
    llmCalls: filteredOverview.metrics.llm_calls,
    successfulCalls: filteredOverview.metrics.successful_calls,
    failedCalls: filteredOverview.metrics.failed_calls,
    tokenUsage: filteredOverview.metrics.token_usage,
    promptTokens: filteredOverview.metrics.prompt_tokens,
    cacheReadTokens: filteredOverview.metrics.cache_read_tokens,
    cacheWriteTokens: filteredOverview.metrics.cache_write_tokens,
    costs: modelUsage.length > 0
      ? aggregateUsageCosts(modelUsage, pricing, modelPricing)
      : costsForMetrics(filteredOverview.metrics, pricing),
  } : null;
  const openCustom = (open: boolean) => {
    if (open) {
      // Until a range is applied, each opening gets a fresh hour including the current minute.
      const time = customRange && appliedTimeText ? appliedTimeText : timeText(presetRange("hour"));
      setAppliedTimeText(time);
      setCustomStart(time.start);
      setCustomEnd(time.end);
      setSelectedModels(appliedModels);
    }
    setCustomOpen(open);
  };
  const resolveCustomRange = () => {
    // Shortcut text may omit seconds or refer to a repeated minute during a clock change.
    const exactStartMs = customStart === appliedTimeText?.start ? appliedTimeText?.exactStartMs : undefined;
    const exactEndMs = customEnd === appliedTimeText?.end ? appliedTimeText?.exactEndMs : undefined;
    const now = new Date();
    const startMs = exactStartMs ?? parseTimeInput(customStart, now);
    const endMs = exactEndMs ?? parseTimeInput(customEnd, now);
    return { startMs, endMs, exactStartMs, exactEndMs };
  };
  const applyCustom = () => {
    const { startMs, endMs, exactStartMs, exactEndMs } = resolveCustomRange();
    if (!isValidOverviewTimestamp(startMs) || !isValidOverviewTimestamp(endMs) || startMs >= endMs) return;
    setCustomRange({ startMs, endMs });
    setAppliedTimeText({ start: customStart, end: customEnd, exactStartMs, exactEndMs });
    setAppliedModels(selectedModels);
    setQuick(null);
    setPreset("custom");
    setCustomOpen(false);
  };
  const selectQuick = (durationMs: number) => {
    const endMs = Date.now();
    const range = { startMs: endMs - durationMs, endMs };
    setAppliedTimeText(timeText(range));
    setCustomRange(range);
    setAppliedModels(selectedModels);
    setQuick(durationMs === 4 * 60 * 60_000 ? "four-hours" : "twenty-four-hours");
    setPreset("custom");
    setCustomOpen(false);
  };
  const selectPreset = (value: Exclude<OverviewRangePreset, "custom">) => {
    setPreset(value);
    setQuick(null);
    setCustomOpen(false);
  };
  const retryOverview = () => setRefreshVersion((version) => version + 1);
  const canRetryRange = () => Boolean(result && "error" in result && result.attempt === rangeAttempt.current);
  const canRetryCalendar = () => Boolean(calendar && "error" in calendar && calendar.attempt === calendarAttempt.current);
  const retryRange = () => { if (canRetryRange()) retryOverview(); };
  const retryCalendar = () => { if (canRetryCalendar()) setCalendarVersion((version) => version + 1); };
  const refresh = async () => {
    await appStore.refresh();
    retryOverview();
  };
  const iconFor = (type: string) => type === "anthropic" ? claudeIcon : openAiIcon;
  const modelOptions = [
    ...aliases.map((alias) => ({ value: alias.id, label: alias.display_name, group: t("模型组") })),
    ...models.map((model) => ({
      value: model.model_hash,
      label: model.display_name,
      group: modelProviderName(model),
      icon: iconFor(model.type),
    })),
    ...plugins.flatMap((plugin) => plugin.providers.flatMap((provider) =>
      provider.configured ? provider.models.filter((model) => model.enabled).map((model) => ({
        value: model.id,
        label: model.displayName,
        group: pluginText(provider.displayName, locale) || model.pluginName,
        iconSrc: model.icon || undefined,
        icon: model.icon ? undefined : flatColorOrganizationIcon,
      })) : [],
    )),
  ];
  const sections: VirtualPageSection[] = filteredOverview && metrics && request ? [
    {
      key: "daily-token-usage",
      estimatedHeight: dailyTokenUsage.length > 0 ? 300 : 240,
      content: <>
        <DailyTokenUsageChart data={dailyTokenUsage} granularity={filteredOverview.token_usage_granularity} />
        <DailyTokenBucketExplorer data={dailyTokenUsage} granularity={filteredOverview.token_usage_granularity} />
      </>,
    },
    {
      key: "metrics",
      estimatedHeight: 130,
      content: <HomeMetrics
        data={metrics}
        suspendTooltips={customOpen}
        refreshVersion={refreshVersion}
        onOpen={setUsageMetric}
      />,
    },

    {
      key: "activity",
      estimatedHeight: 106,
      content: calendar && "days" in calendar
        ? <ContributionCalendarChart data={calendar.days} />
        : <Card as="section" aria-label={t("过去一年的 Token 用量")} className={styles.status}>
          {!calendarRequest
            ? <span role="alert">{t("年度用量数据不完整")}</span>
            : calendar && "error" in calendar
            ? <>
              <span role="alert">{calendar.error === null
                ? t("年度用量数据不完整")
                : t("无法加载年度用量：{error}", { error: calendar.error })}</span>
              <button type="button" className={controls.secondary} onClick={retryCalendar}>{t("重试")}</button>
            </>
            : <span role="status">{t("正在加载…")}</span>}
        </Card>,
    },
  ] : [{
    key: "overview-status",
    estimatedHeight: 56,
    content: <Card className={styles.status}>
      {rangeError !== null
        ? <>
          <span role="alert">{t("无法加载概览：{error}", { error: rangeError })}</span>
          <button type="button" className={controls.secondary} onClick={retryRange}>{t("重试")}</button>
        </>
        : <span role="status">{t("正在加载概览…")}</span>}
    </Card>,
  }];

  return <>
    <PageActions><OverviewTimeRangeFilter
      value={preset}
      quick={quick}
      customOpen={routeAvailable && customOpen}
      customStart={customStart}
      customEnd={customEnd}
      customRange={resolveCustomRange()}
      modelOptions={modelOptions}
      selectedModels={selectedModels}
      busy={busy || rangeBusy}
      onSelect={selectPreset}
      onQuickSelect={selectQuick}
      onCustomOpenChange={openCustom}
      onCustomStartChange={setCustomStart}
      onCustomEndChange={setCustomEnd}
      onSelectedModelsChange={setSelectedModels}
      onCustomApply={applyCustom}
      onRefresh={() => void refresh()}
    /></PageActions>
    <PageContent title={t("概览")} sections={appliedModels.length === 0 ? sections : [{
      key: "applied-model-filter",
      estimatedHeight: 36,
      content: <Card className={styles.appliedFilter} role="status">
        {t("筛选项：{label}，{summary}", { label: t("模型"), summary: t("已选 {count} 项", { count: appliedModels.length }) })}
      </Card>,
    }, ...sections]} />
    <ModelUsageDialog
      metric={filteredOverview ? usageMetric : null}
      rows={modelUsage}
      pricing={pricing}
      modelPricing={modelPricing}
      onClose={() => setUsageMetric(null)}
    />
  </>;
}
