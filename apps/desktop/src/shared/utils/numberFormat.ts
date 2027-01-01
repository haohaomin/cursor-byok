import type { Locale } from "../../i18n/runtime";

function makeNumberFormatters(locale: Locale) {
  return {
    integer: new Intl.NumberFormat(locale),
    metric: new Intl.NumberFormat(locale, { maximumSignificantDigits: 12 }),
    percentage: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }),
    compact: new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false }),
  };
}

let formatters = makeNumberFormatters("en-US");

export function setNumberFormatLocale(locale: Locale) {
  formatters = makeNumberFormatters(locale);
}

const compactUnits = [
  { value: 1_000_000_000_000, suffix: "T" },
  { value: 1_000_000_000, suffix: "B" },
  { value: 1_000_000, suffix: "M" },
  { value: 1_000, suffix: "K" },
] as const;

function normalizeInteger(value: number) {
  return Number.isFinite(value) ? Math.round(value) : 0;
}

export function formatInteger(value: number) {
  return formatters.integer.format(normalizeInteger(value));
}

// Credits can be fractional. Suppress rounding noise without rounding tiny balances to zero.
export function formatMetricCount(value: number) {
  return Number.isInteger(value) ? formatInteger(value) : formatters.metric.format(value);
}

// The translated metric label supplies the percent sign.
export function formatPercentageValue(value: number) {
  const { percentage } = formatters;
  if (value > 0 && value < 0.01) return `<${percentage.format(0.01)}`;
  if (value > 99.99 && value < 100) return `>${percentage.format(99.99)}`;
  return percentage.format(value);
}

// Fixed precision for overview rates, without reporting a rounded interior
// value as an exact endpoint. Use the existing localized inequality markers.
export function formatFixedPercentage(value: number) {
  const fixed = value.toFixed(2);
  if ((value > 0 && fixed === "0.00") || (value < 100 && fixed === "100.00")) return `${formatPercentageValue(value)}%`;
  return `${fixed}%`;
}

export function formatCompactInteger(value: number) {
  const number = normalizeInteger(value);
  const unit = compactUnits.find(({ value: threshold }) => Math.abs(number) >= threshold);
  if (!unit) return formatInteger(number);

  const scaled = number / unit.value;
  const fractionDigits = Math.abs(scaled) < 100 ? 1 : 0;
  return `${formatters.compact.format(Number(scaled.toFixed(fractionDigits)))}${unit.suffix}`;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : value.toFixed(0)} ${units[unit]}`;
}
