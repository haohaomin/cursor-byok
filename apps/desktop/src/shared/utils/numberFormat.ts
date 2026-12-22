import type { Locale } from "../../i18n/runtime";

function makeNumberFormatters(locale: Locale) {
  return {
    integer: new Intl.NumberFormat(locale),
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

export function formatCompactInteger(value: number) {
  const number = normalizeInteger(value);
  const unit = compactUnits.find(({ value: threshold }) => Math.abs(number) >= threshold);
  if (!unit) return formatInteger(number);

  const scaled = number / unit.value;
  const fractionDigits = Math.abs(scaled) < 100 ? 1 : 0;
  return `${formatters.compact.format(Number(scaled.toFixed(fractionDigits)))}${unit.suffix}`;
}
