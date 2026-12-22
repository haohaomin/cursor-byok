import type { Overview } from "../../../shared/api";

const DAYS = 365;
const DAY_MS = 24 * 60 * 60_000;

export type AnnualUsageRange = { startMs: number; endMs: number; bucketMs: number };
export type AnnualUsageDay = { date: string; tokens: number };

export function annualUsageRange(endMs: number): AnnualUsageRange | null {
  if (!Number.isSafeInteger(endMs)) return null;
  // The API upper bound is exclusive. Midnight must not add an unqueried day.
  const lastDay = Math.floor((endMs - 1) / DAY_MS) * DAY_MS;
  const startMs = lastDay - (DAYS - 1) * DAY_MS;
  const firstYear = new Date(startMs).getUTCFullYear();
  const lastYear = new Date(lastDay).getUTCFullYear();
  if (!(firstYear >= 0 && lastYear <= 9999)) return null;
  return { startMs, endMs, bucketMs: DAY_MS };
}

export function annualUsageDays(
  overview: Pick<Overview, "token_usage_granularity" | "token_usage_series">,
  range: AnnualUsageRange,
): AnnualUsageDay[] | null {
  const buckets = overview.token_usage_series;
  if (overview.token_usage_granularity !== "day" || !Array.isArray(buckets) || buckets.length !== DAYS) return null;
  const result: AnnualUsageDay[] = [];
  for (const [offset, bucket] of buckets.entries()) {
    const start = range.startMs + offset * DAY_MS;
    if (bucket?.bucket_start_ms !== start) return null;
    const values = [bucket.input_tokens, bucket.cache_read_tokens, bucket.cache_write_tokens, bucket.output_tokens];
    if (values.some((value) => !Number.isFinite(value) || value < 0)) return null;
    result.push({ date: new Date(start).toISOString().slice(0, 10), tokens: values.reduce((total, value) => total + value, 0) });
  }
  return result;
}
