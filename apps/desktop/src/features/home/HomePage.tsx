import { useEffect, useMemo, useState } from "react";
import { api, pluginText, type Overview } from "../../shared/api";
import { ContributionCalendarChart } from "./charts/ContributionCalendarChart";
import { DailyTokenUsageChart } from "./charts/DailyTokenUsageChart";
import { ModelUsageDialog, type UsageMetric } from "./metrics/ModelUsageDialog";
import { HomeMetrics } from "./metrics/HomeMetrics";
import { PageContent } from "../../shell/layout/PageContent";
import type { VirtualPageSection } from "../../shell/layout/VirtualPage";
import { OverviewTimeRangeFilter, type QuickPreset } from "./overview/OverviewTimeRangeFilter";
import { presetRange, type OverviewRangePreset, type TimeRange } from "./overview/presetRange";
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

type OverviewRequest = TimeRange & { modelHashes: string[] };
type OverviewResult = { request: OverviewRequest } & ({ overview: Overview } | { error: string });

const CALENDAR_DAYS = 365;
const DAY_MS = 24 * 60 * 60_000;

function contributionCalendarData(overview: Overview, endMs: number) {
  const tokensByDate = new Map<string, number>();
  for (const bucket of overview.token_usage_series) {
    const date = new Date(bucket.bucket_start_ms).toISOString().slice(0, 10);
    const tokens = bucket.input_tokens + bucket.cache_read_tokens + bucket.cache_write_tokens + bucket.output_tokens;
    tokensByDate.set(date, (tokensByDate.get(date) ?? 0) + tokens);
  }
  const lastDay = new Date(Math.max(0, endMs - 1));
  lastDay.setUTCHours(0, 0, 0, 0);
  const firstDayMs = lastDay.getTime() - (CALENDAR_DAYS - 1) * DAY_MS;
  return Array.from({ length: CALENDAR_DAYS }, (_, offset) => {
    const date = new Date(firstDayMs + offset * DAY_MS).toISOString().slice(0, 10);
    return { date, tokens: tokensByDate.get(date) ?? 0 };
  });
}

export function HomePage() {
  const { overview: globalOverview, busy, models, plugins, aliases, pricing, modelPricing } = useAppStore();
  const { locale } = useI18n();
  const [usageMetric, setUsageMetric] = useState<UsageMetric | null>(null);
  const [preset, setPreset] = useState<OverviewRangePreset>("month");
  const [quick, setQuick] = useState<QuickPreset | null>(null);
  const [customRange, setCustomRange] = useState<TimeRange | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [appliedModels, setAppliedModels] = useState<string[]>([]);
  const [rangeResult, setRangeResult] = useState<OverviewResult | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  // Global refreshes invalidate the range query but never supply its data.
  const request = useMemo(() => {
    const range = preset === "custom" ? customRange : presetRange(preset);
    return range && { ...range, modelHashes: appliedModels };
  }, [preset, customRange, appliedModels, globalOverview, refreshVersion]);

  useEffect(() => {
    if (!request) return;
    let active = true;
    setUsageMetric(null);
    void api.overview(request).then((overview) => {
      if (active) setRangeResult({ request, overview });
    }).catch((cause: unknown) => {
      if (active) setRangeResult({ request, error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => { active = false; };
  }, [request]);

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
    if (open && !customStart && !customEnd) {
      const now = new Date();
      setCustomEnd(formatTimeInput(now));
      setCustomStart(formatTimeInput(new Date(now.getTime() - 60 * 60_000)));
    }
    setCustomOpen(open);
  };
  const applyCustom = () => {
    const startMs = parseTimeInput(customStart);
    const endMs = parseTimeInput(customEnd);
    if (startMs === null || endMs === null || startMs >= endMs) return;
    setCustomRange({ startMs, endMs });
    setAppliedModels(selectedModels);
    setQuick(null);
    setPreset("custom");
    setCustomOpen(false);
  };
  const selectQuick = (durationMs: number) => {
    const end = new Date();
    const start = new Date(end.getTime() - durationMs);
    setCustomStart(formatTimeInput(start));
    setCustomEnd(formatTimeInput(end));
    setCustomRange({ startMs: start.getTime(), endMs: end.getTime() });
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
      estimatedHeight: 240,
      content: <DailyTokenUsageChart
        data={dailyTokenUsage}
        granularity={filteredOverview.token_usage_granularity}
      />,
    },
    {
      key: "metrics",
      estimatedHeight: 130,
      content: <HomeMetrics
        data={metrics}
        refreshVersion={refreshVersion}
        onOpen={setUsageMetric}
      />,
    },

    {
      key: "activity",
      estimatedHeight: 106,
      content: <ContributionCalendarChart data={contributionCalendarData(filteredOverview, request.endMs)} />,
    },
  ] : [{
    key: "overview-status",
    estimatedHeight: 56,
    content: <Card className={styles.status}>
      {rangeError !== null
        ? <>
          <span role="alert">{t("无法加载概览：{error}", { error: rangeError })}</span>
          <button type="button" className={controls.secondary} onClick={retryOverview}>{t("重试")}</button>
        </>
        : <span role="status">{t("正在加载概览…")}</span>}
    </Card>,
  }];

  return <>
    <PageActions><OverviewTimeRangeFilter
      value={preset}
      quick={quick}
      customOpen={customOpen}
      customStart={customStart}
      customEnd={customEnd}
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
    <PageContent title={t("概览")} sections={sections} />
    <ModelUsageDialog
      metric={filteredOverview ? usageMetric : null}
      rows={modelUsage}
      pricing={pricing}
      modelPricing={modelPricing}
      onClose={() => setUsageMetric(null)}
    />
  </>;
}
