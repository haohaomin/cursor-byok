import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";

// Exercise the actual pure calendar layout and date helpers, without React,
// canvas, network, or a duplicate production implementation. The read counter
// is test-only: elapsed time is deliberately not an assertion.
const source = readFileSync(new URL("../src/features/home/charts/ContributionCalendarChart.tsx", import.meta.url), "utf8");
function unique(anchor) {
  assert.equal(source.split(anchor).length, 2, "exact calendar source anchor " + anchor);
  return source.indexOf(anchor);
}
const helperStart = unique("function parseDate(");
const helperEnd = unique("\n\nfunction cellOffset(");
const layoutStart = unique("function buildCalendarLayout(");
const layoutEnd = unique("\n\nfunction dayIndex(");
const dayConstants = source.match(/^const DAY_IN_MS = .+;$/gm) ?? [];
assert.equal(dayConstants.length, 1);
assert.ok(helperStart < helperEnd && layoutStart < layoutEnd);
const helper = source.slice(helperStart, helperEnd);
const layout = source.slice(layoutStart, layoutEnd);
const parseAnchor = "function parseDate(date: string) {";
assert.equal(helper.split(parseAnchor).length, 2);
const instrumented = helper.replace(parseAnchor, parseAnchor + " parseReads++;");
const actual = new Function("let parseReads = 0;\n" + stripTypeScriptTypes(dayConstants[0] + "\n" + instrumented + "\n" + layout, { mode: "strip" }) +
  "\nreturn (data, locale) => { parseReads = 0; return { value: buildCalendarLayout(data, locale), parseReads }; };")();

const dayMs = 86400000;
const locales = ["zh-CN", "en-US", "pt-BR", "ru-RU"];
const tokens = [0, 1, 25, 26, 50, 51, 75, 76, 100];
function rows(start, count, value = i => tokens[i % tokens.length]) {
  return Array.from({ length: count }, (_, i) => ({
    date: new Date(start + i * dayMs).toISOString().slice(0, 10), tokens: value(i),
  }));
}

// Independent timestamp/weekday oracle; use raw UTC timestamps rather than
// production parseDate or layout helpers. Preserve the existing relative
// column origin, order of month transitions and last-cell column count.
function expected(data, locale) {
  if (!data.length) return null;
  const timestamps = data.map(row => Date.parse(row.date + "T00:00:00Z"));
  const start = timestamps[0];
  const firstRow = (new Date(start).getUTCDay() + 6) % 7;
  const max = Math.max(1, ...data.map(row => row.tokens));
  const month = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  const cells = timestamps.map((time, i) => {
    const offset = Math.round((time - start) / dayMs) + firstRow;
    const row = data[i];
    return { ...row, column: Math.floor(offset / 7), row: ((offset % 7) + 7) % 7,
      level: row.tokens === 0 ? 0 : Math.max(1, Math.ceil(row.tokens / max * 4)) };
  });
  const monthTicks = [];
  timestamps.forEach((stamp, i) => {
    const date = new Date(stamp);
    const key = date.getUTCFullYear() + "-" + date.getUTCMonth();
    if (monthTicks.at(-1)?.key !== key) monthTicks.push({ key, text: month.format(stamp), column: cells[i].column });
  });
  return { cells, columnCount: cells.at(-1).column + 1, monthTicks };
}

test("calendar layout retains UTC positions, token levels and localized month boundaries", () => {
  const dense = rows(Date.UTC(2023, 2, 4), 365);
  assert.ok(dense.some(row => row.date === "2024-02-29"), "the real 365-day fixture crosses leap day");
  const cases = [dense, rows(Date.UTC(2025, 11, 28), 365), rows(Date.UTC(2026, 0, 1), 365, () => 0),
    dense.slice(0, 7), [{ date: "0000-02-29", tokens: 5 }], [{ date: "9999-12-31", tokens: 100 }], []];
  for (const data of cases) for (const locale of locales) {
    assert.deepEqual(actual(data, locale).value, expected(data, locale), locale);
  }
});

test("calendar layout retains sparse and repeated input representation", () => {
  const dense = rows(Date.UTC(2024, 0, 1), 365);
  const sparse = dense.filter((_, i) => i % 2 === 0);
  const hole = dense.slice(0, 10); delete hole[3];
  const duplicateUnsorted = rows(Date.UTC(2024, 1, 27), 4).reverse();
  duplicateUnsorted.push({ ...duplicateUnsorted.at(-1), tokens: 80 });
  for (const data of [sparse, hole, duplicateUnsorted]) for (const locale of locales) {
    assert.deepEqual(actual(data, locale).value, expected(data, locale), locale);
  }
});

test("calendar layout retains original malformed-input failure staging", () => {
  const beforeTailHole = [{ date: "not-date", tokens: 1 }, { date: "2024-01-02", tokens: 2 }];
  delete beforeTailHole[1];
  // The last-cell column calculation and the cell construction must still
  // happen before any month label formatting of an earlier invalid Date.
  assert.throws(() => actual(beforeTailHole, "en-US"), TypeError);
  assert.throws(() => actual([{ date: "not-date", tokens: 1 }, { date: Symbol("synthetic invalid date"), tokens: 2 }], "en-US"), TypeError);
  assert.throws(() => actual([{ date: "not-date", tokens: 1 }], "en-US"), RangeError);
  assert.throws(() => actual([{ date: "2024-02-29", tokens: 1 }], "bad_locale"), RangeError);
});

test("calendar layout reuses parsed cell dates for month labels", () => {
  const dense = rows(Date.UTC(2023, 2, 4), 365);
  const sparse = dense.filter((_, i) => i % 2 === 0);
  const hole = dense.slice(0, 10); delete hole[3];
  // Keep the original initial parse, then one Date parse per occupied cell.
  // No second per-cell parse when constructing the month ticks.
  for (const [data, count] of [[dense, 366], [sparse, 184], [hole, 10], [dense.slice(0, 1), 2], [[], 0]]) {
    const result = actual(data, "en-US");
    assert.deepEqual(result.value, expected(data, "en-US"));
    assert.equal(result.parseReads, count, "actual parseDate calls for " + data.length + " slots");
  }
});
