import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCompactInteger, formatInteger, setNumberFormatLocale } from "../src/shared/utils/numberFormat.ts";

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
