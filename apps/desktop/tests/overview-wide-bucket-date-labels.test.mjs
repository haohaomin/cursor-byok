import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import vm from "node:vm";
import { parseTimeInput } from "../src/shared/utils/parseTimeInput.ts";
import { isValidOverviewTimestamp } from "../src/features/home/overview/overviewTimestamp.ts";
import { annualUsageRange } from "../src/features/home/overview/annualUsage.ts";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const chart = read("../src/features/home/charts/DailyTokenUsageChart.tsx");
const A = "function colorMark(", B = "\nexport function totalTokens(";
for (const anchor of [A, B]) assert.equal(chart.split(anchor).length, 2, "exact actual formatter source anchor");
assert.ok(chart.indexOf(A) < chart.indexOf(B));
const formatterSource = stripTypeScriptTypes(chart.slice(chart.indexOf(A), chart.indexOf(B))
  .replace(/^export function /gm, "function ")) + "\n({createDateLabels, formatAxisLabel})";

// Exercise the actual runtime translator and locale dictionaries, following
// overview-date-field-feedback.test.mjs. No React, canvas or network is involved.
const runtimeSource = stripTypeScriptTypes(read("../src/i18n/runtime.ts"))
  .replace(/^import [^\n]+;\s*$/gm, "").replace(/^export function /gm, "function ")
  + "\n({setRuntimeLocale, t})";
const locales = ["zh-CN", "en-US", "pt-BR", "ru-RU"];
const dictionaries = Object.fromEntries(locales.map((locale, i) => [
  ["zhCN", "enUS", "ptBR", "ruRU"][i],
  JSON.parse(read("../src/i18n/locales/" + locale + ".json")),
]));
const fallback = {
  "zh-CN": "日期超出显示范围",
  "en-US": "Date outside display range",
  "pt-BR": "Data fora do intervalo de exibição",
  "ru-RU": "Дата вне диапазона отображения",
};
function createActual(locale) {
  const runtime = vm.runInNewContext(runtimeSource, { ...dictionaries });
  runtime.setRuntimeLocale(locale);
  return vm.runInNewContext(formatterSource, { t: runtime.t });
}

const minText = "-271821-04-20T00:00:00.000Z";
const maxText = "+275760-09-13T00:00:00.000Z";
const min = -8_640_000_000_000_000;
const max = 8_640_000_000_000_000;
const DAY = 86_400_000n;
const usageBucket = bucketStartMs => ({bucketStartMs, inputTokens:0, cacheReadTokens:0, cacheWriteTokens:0, outputTokens:0});

// Mirrors only the backend's exact no-explicit-bucket wide day range alignment
// in server/src/store/overview.rs, token_usage_buckets. Integer BigInt arithmetic
// ensures no binary rounding; empty records are the real zero-bucket response.
const floor = (a, b) => a < 0n && a % b !== 0n ? a / b - 1n : a / b;
function emptyDaySeries(start, end) {
  let width = DAY, first, count;
  for (;;) {
    const lo = floor(BigInt(start), width);
    const hi = floor(BigInt(end) - 1n, width);
    first = lo * width;
    count = hi - lo + 1n;
    if (count <= 1440n) break;
    width *= 2n;
  }
  const starts = Array.from({length: Number(count)}, (_, i) => first + BigInt(i) * width);
  assert.ok(starts.every(stamp => BigInt(Number(stamp)) === stamp));
  return {
    width: Number(width),
    buckets: starts.map(stamp => ({
      bucket_start_ms: Number(stamp), input_tokens: 0, cache_read_tokens: 0,
      cache_write_tokens: 0, output_tokens: 0,
    })),
  };
}

test("legal exact Date endpoints imply one wider aligned zero bucket outside Date", () => {
  assert.equal(parseTimeInput(minText), min);
  assert.equal(parseTimeInput(maxText), max);
  assert.equal(isValidOverviewTimestamp(min), true);
  assert.equal(isValidOverviewTimestamp(max), true);
  assert.equal(isValidOverviewTimestamp(min - 1), false);
  assert.equal(isValidOverviewTimestamp(max + 1), false);
  assert.equal(annualUsageRange(max), null); // pre-existing annual year-domain behavior
  const { width, buckets } = emptyDaySeries(min, max);
  assert.equal(width, 22_649_241_600_000);
  assert.equal(buckets.length, 764);
  assert.equal(buckets[0].bucket_start_ms, -8_652_010_291_200_000);
  assert.equal(buckets[1].bucket_start_ms, -8_629_361_049_600_000);
  assert.equal(buckets.at(-1).bucket_start_ms, 8_629_361_049_600_000);
  assert.ok(buckets.every(b => Number.isSafeInteger(b.bucket_start_ms)));
  assert.equal(Number.isNaN(new Date(buckets[0].bucket_start_ms).getTime()), true);
  assert.ok(buckets.slice(1).every(b => isValidOverviewTimestamp(b.bucket_start_ms)));
  assert.ok(buckets[0].bucket_start_ms < min && buckets[1].bucket_start_ms > min);
});

test("actual date, tooltip, keyboard-shared and axis formatter paths use honest localized out-of-domain label", () => {
  const { buckets } = emptyDaySeries(min, max);
  const first = buckets[0].bucket_start_ms, second = buckets[1].bucket_start_ms;
  for (const locale of locales) {
    const actual = createActual(locale);
    const labels = actual.createDateLabels(locale, [usageBucket(first), usageBucket(second)]);
    assert.equal(labels.formatDay(new Date(first)), fallback[locale], locale + ": direct day");
    for (const granularity of ["day", "hour", "minute"]) {
      assert.equal(labels.formatTooltipTime(first, granularity), fallback[locale], locale + ": " + granularity + " tooltip and keyboard readout");
      assert.equal(actual.formatAxisLabel(first, granularity, labels.formatDay), fallback[locale], locale + ": " + granularity + " axis");
    }
    const nextLabel = labels.formatTooltipTime(second, "day");
    assert.equal(nextLabel, new Intl.DateTimeFormat(locale, {month:"numeric",day:"numeric",timeZone:"UTC"}).format(second));
    assert.notEqual(nextLabel, fallback[locale]);
    const trailing = actual.createDateLabels(locale, [usageBucket(second), usageBucket(first)]);
    assert.equal(trailing.formatTooltipTime(second, "day"), nextLabel);
    const crossYear = actual.createDateLabels(locale, [second, first, max].map(usageBucket));
    const dated = new Intl.DateTimeFormat(locale, {year:"numeric",month:"numeric",day:"numeric",timeZone:"UTC"});
    assert.equal(crossYear.formatTooltipTime(second, "day"), dated.format(second));
    assert.equal(crossYear.formatTooltipTime(max, "day"), dated.format(max));
    const all = buckets.map(({bucket_start_ms}) => usageBucket(bucket_start_ms));
    const valid = all.slice(1);
    const withAligned = actual.createDateLabels(locale, all);
    const withoutAligned = actual.createDateLabels(locale, valid);
    assert.equal(withAligned.formatTooltipTime(first, "day"), fallback[locale]);
    for (const b of [valid[0], valid.at(-1)]) {
      assert.equal(withAligned.formatTooltipTime(b.bucketStartMs, "day"), withoutAligned.formatTooltipTime(b.bucketStartMs, "day"));
    }
  }
});

test("valid short dates, exact min-aligned day and local clock preserve actual format contract", () => {
  const stamp = Date.UTC(2026, 11, 8, 12, 34);
  const padded = n => String(n).padStart(2, "0");
  for (const locale of locales) {
    const actual = createActual(locale);
    const labels = actual.createDateLabels(locale, [usageBucket(stamp)]);
    const dayExpected = new Intl.DateTimeFormat(locale, {month:"numeric",day:"numeric",timeZone:"UTC"}).format(stamp);
    assert.equal(labels.formatDay(new Date(stamp)), dayExpected);
    assert.equal(labels.formatTooltipTime(stamp, "day"), dayExpected);
    assert.equal(actual.formatAxisLabel(stamp, "day", labels.formatDay), dayExpected);
    const boundary = actual.createDateLabels(locale, [usageBucket(min)]);
    assert.equal(boundary.formatTooltipTime(min, "day"),
      new Intl.DateTimeFormat(locale, {month:"numeric",day:"numeric",timeZone:"UTC"}).format(min));
    const date = new Date(stamp);
    const localClock = padded(date.getHours()) + ":" + padded(date.getMinutes());
    const localDay = date.toLocaleDateString(locale, {month:"numeric",day:"numeric"});
    for (const granularity of ["hour", "minute"]) {
      assert.equal(labels.formatTooltipTime(stamp, granularity), localDay + " " + localClock);
      assert.equal(actual.formatAxisLabel(stamp, granularity, labels.formatDay), localClock);
    }
  }
});
