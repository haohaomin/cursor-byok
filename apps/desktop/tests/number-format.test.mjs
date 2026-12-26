import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCompactInteger, formatInteger, formatMetricCount, formatPercentageValue, setNumberFormatLocale } from "../src/shared/utils/numberFormat.ts";

test("plugin credits retain small amounts without displaying floating point noise", () => {
  try {
    for (const locale of ["zh-CN", "en-US", "pt-BR", "ru-RU"]) {
      setNumberFormatLocale(locale);
      const decimal = locale === "pt-BR" || locale === "ru-RU" ? "," : ".";
      assert.deepEqual(
        [0, 7, 0.25, 97.75, 0.1 + 0.2, 0.00000123].map(formatMetricCount),
        ["0", "7", "0.25", "97.75", "0.3", "0.00000123"].map((value) => value.replace(".", decimal)),
        locale,
      );
      assert.equal(formatMetricCount(1_234_567_890_123), formatInteger(1_234_567_890_123));
    }
  } finally {
    setNumberFormatLocale("en-US");
  }
});

test("remaining percentages preserve real endpoints and use the active decimal separator", () => {
  try {
    for (const locale of ["zh-CN", "en-US", "pt-BR", "ru-RU"]) {
      setNumberFormatLocale(locale);
      const decimal = locale === "pt-BR" || locale === "ru-RU" ? "," : ".";
      assert.deepEqual(
        [0, 0.001, 0.01, 0.4, 12.5, 100 - 99.9, 99.8, 99.99, 99.999, 100].map(formatPercentageValue),
        ["0", "<0.01", "0.01", "0.4", "12.5", "0.1", "99.8", "99.99", ">99.99", "100"]
          .map((value) => value.replace(".", decimal)),
        locale,
      );
    }
  } finally {
    setNumberFormatLocale("en-US");
  }
});

test("exact and compact counts follow the active display language", () => {
  try {
    for (const [locale, full, compact] of [
      ["en-US", "1,234,567", "1.2M"],
      ["pt-BR", "1.234.567", "1,2M"],
      ["ru-RU", "1\u00a0234\u00a0567", "1,2M"],
      ["zh-CN", "1,234,567", "1.2M"],
      ["pt-BR", "1.234.567", "1,2M"],
    ]) {
      setNumberFormatLocale(locale);
      assert.equal(formatInteger(1_234_567), full, locale);
      assert.equal(formatCompactInteger(1_234_567), compact, locale);
    }

    // Grouping applies to the full count, not the scaled portion.
    assert.equal(formatCompactInteger(999_999_999), "1000M");
    assert.equal(formatCompactInteger(143_900), "144K");
    assert.equal(formatCompactInteger(1_000_000_000), "1B");
    assert.equal(formatCompactInteger(1_250_000_000_000), "1,3T");
    assert.equal(formatCompactInteger(-1_234), "-1,2K");
    assert.equal(formatCompactInteger(999), "999");
    assert.equal(formatInteger(Infinity), "0");
  } finally {
    setNumberFormatLocale("en-US");
  }
});
