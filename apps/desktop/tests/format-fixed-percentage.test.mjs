import assert from "node:assert/strict";
import { test } from "node:test";
import { formatFixedPercentage, setNumberFormatLocale } from "../src/shared/utils/numberFormat.ts";

test("overview fixed percentages preserve real endpoints and qualify only false rounded endpoints", () => {
  try {
    for (const locale of ["zh-CN", "en-US", "pt-BR", "ru-RU"]) {
      setNumberFormatLocale(locale);
      const decimal = locale === "pt-BR" || locale === "ru-RU" ? "," : ".";
      assert.deepEqual([0, 0.00499975, 0.006, 0.01, 25, 99.99, 99.994, 99.99500025, 100].map(formatFixedPercentage),
        ["0.00%", `<0${decimal}01%`, "0.01%", "0.01%", "25.00%", "99.99%", "99.99%", `>99${decimal}99%`, "100.00%"], locale);
    }
  } finally {
    setNumberFormatLocale("en-US");
  }
});
