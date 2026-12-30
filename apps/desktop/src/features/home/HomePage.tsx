import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { distinguishOverviewModelFilterChoices } from "./overview/overviewModelFilterIdentity";
import { claudeIcon, flatColorOrganizationIcon, openAiIcon } from "../../shared/ui/icons";
import { Card } from "../../shared/ui/Card";
import controls from "../../shared/ui/Controls.module.scss";
import { useI18n } from "../../i18n/store";
import { aggregateUsageCosts, costsForMetrics } from "../../shared/utils/tokenPricing";
import { unavailableOrdinaryModelFilterOptions } from "./overview/unavailableOrdinaryModelFilterOptions";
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

type RangeRetryIntent = {
  version: number;
  preset: OverviewRangePreset;
  customRange: TimeRange | null;
  models: string[];
  global: Overview;
};

type CalendarRetryIntent = {
  version: number;
  endMs: number;
  models: string[];
  global: Overview;
  refreshVersion: number;
};

export function HomePage() {
  const { overview: globalOverview, overviewModels, busy, models, plugins, aliases, pricing, modelPricing } = useAppStore();
  const { applied: appliedModels, draft: selectedModels } = overviewModels;
  const { applyOverviewModels: setAppliedModels, selectOverviewModels: setSelectedModels } = appStore;
  const { locale } = useI18n();
  const averageSummaryId = useId();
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
  const [rangeRetryIntent, setRangeRetryIntent] = useState<RangeRetryIntent | null>(null);
  const [calendarRetryIntent, setCalendarRetryIntent] = useState<CalendarRetryIntent | null>(null);
  const rangeRetryArmed = useRef<number | null>(null);
  const calendarRetryArmed = useRef<number | null>(null);
  useLayoutEffect(() => {
    const retire = () => {
      rangeRetryArmed.current = null;
      calendarRetryArmed.current = null;
      setRangeRetryIntent(null);
      setCalendarRetryIntent(null);
    };
    if (!routeAvailable) retire();
    return () => { if (routeAvailable) retire(); };
  }, [routeAvailable]);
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
  const rangeRetryPending = routeAvailable && rangeBusy && rangeRetryIntent?.version === refreshVersion
    && rangeRetryIntent.preset === preset && rangeRetryIntent.customRange === customRange
    && rangeRetryIntent.models === appliedModels && rangeRetryIntent.global === globalOverview;
  const calendarFailed = calendar !== null && "error" in calendar;
  const calendarError = calendarFailed ? calendar.error : undefined;
  const calendarRetryPending = routeAvailable && calendarRequest !== null && calendar === null
    && calendarRetryIntent?.version === calendarVersion && calendarRetryIntent.endMs === calendarEndMs
    && calendarRetryIntent.models === appliedModels && calendarRetryIntent.global === globalOverview
    && calendarRetryIntent.refreshVersion === refreshVersion;
  // A retry belongs to one continuous pending request, not a later return
  // to the same query values. Retire it as soon as it is superseded or settles.
  useLayoutEffect(() => {
    if (rangeRetryIntent && !rangeRetryPending) setRangeRetryIntent(null);
    if (calendarRetryIntent && !calendarRetryPending) setCalendarRetryIntent(null);
  }, [rangeRetryIntent, rangeRetryPending, calendarRetryIntent, calendarRetryPending]);
  const filteredOverview = result && "overview" in result ? result.overview : null;
  const modelUsage = filteredOverview?.model_usage ?? [];
  const dailyTokenUsage = useMemo(() => filteredOverview?.token_usage_series.map((bucket) => ({
    bucketStartMs: bucket.bucket_start_ms,
    inputTokens: bucket.input_tokens,
    cacheReadTokens: bucket.cache_read_tokens,
    cacheWriteTokens: bucket.cache_write_tokens,
    outputTokens: bucket.output_tokens,
  })) ?? [], [filteredOverview?.token_usage_series]);
  const metrics = useMemo(() => filteredOverview ? {
    llmCalls: filteredOverview.metrics.llm_calls,
    successfulCalls: filteredOverview.metrics.successful_calls,
    failedCalls: filteredOverview.metrics.failed_calls,
    tokenUsage: filteredOverview.metrics.token_usage,
    promptTokens: filteredOverview.metrics.prompt_tokens,
    cacheReadTokens: filteredOverview.metrics.cache_read_tokens,
    cacheWriteTokens: filteredOverview.metrics.cache_write_tokens,
    costs: filteredOverview.model_usage?.length
      ? aggregateUsageCosts(filteredOverview.model_usage, pricing, modelPricing)
      : costsForMetrics(filteredOverview.metrics, pricing),
  } : null, [filteredOverview, pricing, modelPricing]);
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
    const { startMs, endMs } = resolveCustomRange();
    if (!isValidOverviewTimestamp(startMs) || !isValidOverviewTimestamp(endMs) || startMs >= endMs) return;
    setCustomRange({ startMs, endMs });
    // Confirm the actual endpoints even for typed relative expressions. A
    // later model-only edit must query the same range, not a new "now".
    setAppliedTimeText({ start: customStart, end: customEnd, exactStartMs: startMs, exactEndMs: endMs });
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
  const requestRangeRetry = () => {
    if (!result || !("error" in result) || result.attempt !== rangeAttempt.current || rangeRetryArmed.current === refreshVersion + 1) return;
    rangeRetryArmed.current = refreshVersion + 1;
    setRangeRetryIntent({ version: refreshVersion + 1, preset, customRange, models: appliedModels, global: globalOverview });
    retryOverview();
  };
  const requestCalendarRetry = () => {
    if (!calendarFailed || calendar.attempt !== calendarAttempt.current || calendarEndMs === undefined || calendarRetryArmed.current === calendarVersion + 1) return;
    calendarRetryArmed.current = calendarVersion + 1;
    setCalendarRetryIntent({ version: calendarVersion + 1, endMs: calendarEndMs, models: appliedModels, global: globalOverview, refreshVersion });
    setCalendarVersion((version) => version + 1);
  };
  const refresh = async () => {
    const before = appStore.getSnapshot().overview;
    await appStore.refresh();
    if (appStore.getSnapshot().overview === before) retryOverview();
  };
  const iconFor = (type: string) => type === "anthropic" ? claudeIcon : openAiIcon;
  // Disabled models can still own calls selected in the historical filter.
  // Keep already applied or actively edited historical IDs removable.
  const retainedHistoryModels = new Set([
    ...appliedModels,
    ...(routeAvailable && customOpen ? selectedModels : []),
  ]);
  const modelOptions = [
    ...aliases.map((alias) => ({ value: alias.id, label: alias.display_name, group: t("模型组") })),
    ...models.map((model) => ({
      value: model.model_hash,
      label: model.display_name,
      group: modelProviderName(model),
      icon: iconFor(model.type),
    })),
    ...plugins.flatMap((plugin) => plugin.providers.flatMap((provider) =>
      provider.configured ? provider.models.filter((model) =>
        model.enabled || retainedHistoryModels.has(model.id)
      ).map((model) => ({
        value: model.id,
        label: model.enabled ? model.displayName : `${model.displayName} · ${t("已停用")}`,
        group: pluginText(provider.displayName, locale) || model.pluginName,
        iconSrc: model.icon || undefined,
        icon: model.icon ? undefined : flatColorOrganizationIcon,
      })) : [],
    )),
  ];
  // Keep only already selected plugin history removable after its catalogue entry disappears.
  // The aggregate is unfiltered and accepted independently of the current range.
  if (retainedHistoryModels.size) {
    const knownModelIds = new Set([
      ...modelOptions.map((option) => option.value),
      ...plugins.flatMap((plugin) => plugin.providers.flatMap((provider) => provider.models.map((model) => model.id))),
    ]);
    const unavailable = t("模型不可用");
    for (const row of globalOverview.model_usage) {
      const id = row.model_hash;
      if (row.provider_type !== "plugin" || !id?.startsWith("plugin:") ||
          !retainedHistoryModels.has(id) || knownModelIds.has(id) || !row.display_name.trim()) continue;
      modelOptions.push({ value: id, label: `${row.display_name} · ${unavailable}`, group: unavailable });
      knownModelIds.add(id);
    }
  }
  const sections: VirtualPageSection[] = filteredOverview && metrics && request ? [
    {
      key: "daily-token-usage",
      estimatedHeight: dailyTokenUsage.length > 0 ? 324 : 240,
      content: <>
        <DailyTokenUsageChart data={dailyTokenUsage} granularity={filteredOverview.token_usage_granularity} averageSummaryId={averageSummaryId} />
        <DailyTokenBucketExplorer data={dailyTokenUsage} granularity={filteredOverview.token_usage_granularity} averageSummaryId={averageSummaryId} />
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
          <span role={!calendarRequest || calendarFailed ? "alert" : "status"}>{
            !calendarRequest || calendarError === null ? t("年度用量数据不完整")
              : calendarError !== undefined ? t("无法加载年度用量：{error}", { error: calendarError })
              : t("正在加载…")
          }</span>
          {(calendarFailed || calendarRetryPending) && <button type="button" className={controls.secondary}
            aria-disabled={calendarRetryPending || undefined} aria-busy={calendarRetryPending || undefined}
            onClick={requestCalendarRetry}>{t("重试")}</button>}
        </Card>,
    },
  ] : [{
    key: "overview-status",
    estimatedHeight: 56,
    content: <Card className={styles.status}>
      <span role={rangeError !== null ? "alert" : "status"}>{rangeError !== null
        ? t("无法加载概览：{error}", { error: rangeError }) : t("正在加载概览…")}</span>
      {(rangeError !== null || rangeRetryPending) && <button type="button" className={controls.secondary}
        aria-disabled={rangeRetryPending || undefined} aria-busy={rangeRetryPending || undefined}
        onClick={requestRangeRetry}>{t("重试")}</button>}
    </Card>,
  }];

  // Keep already selected ordinary catalogue absences removable without
  // changing the confirmed query or exposing old internal identities.
  modelOptions.push(...unavailableOrdinaryModelFilterOptions(
    modelOptions,
    [...retainedHistoryModels],
    t("模型不可用"),
  ));

  return <>
    <PageActions><OverviewTimeRangeFilter
      value={preset}
      quick={quick}
      customOpen={routeAvailable && customOpen}
      customStart={customStart}
      customEnd={customEnd}
      customRange={resolveCustomRange()}
      modelOptions={distinguishOverviewModelFilterChoices(modelOptions, models)}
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
