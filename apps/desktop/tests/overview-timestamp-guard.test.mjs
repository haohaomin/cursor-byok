import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { parseTimeInput } from "../src/shared/utils/parseTimeInput.ts";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const home = read("../src/features/home/HomePage.tsx");
const filter = read("../src/features/home/overview/OverviewTimeRangeFilter.tsx");
const applySource = home.match(/const resolveCustomRange = \(\) => \{[\s\S]*?const applyCustom = [\s\S]*?\n  \};/)?.[0];
const validSource = filter.match(/const \{ startMs: parsedStart, endMs: parsedEnd \} = customRange;\n  const customValid = [^\n]+;/)?.[0];
assert(applySource && validSource && filter.includes("disabled={!customValid}"));
const usesGuard = applySource.includes("isValidOverviewTimestamp(");
assert.equal(usesGuard, validSource.includes("isValidOverviewTimestamp("));
const guard = usesGuard
  ? (await import("../src/features/home/overview/overviewTimestamp.ts")).isValidOverviewTimestamp
  : undefined;

const now = new Date("2026-04-30T12:00:00.000Z");
const parse = text => parseTimeInput(text, now);
const maxDate = 8_640_000_000_000_000;
const blocked = { enabled: false, ranges: [], models: [] };

function inspect(customStart, customEnd, parser = parse) {
  const ranges = [], models = [];
  const scope = {
    appliedTimeText: null, setAppliedTimeText() {},
    customRange: { startMs: parser(customStart), endMs: parser(customEnd) },
    customStart, customEnd, parseTimeInput: parser, isValidOverviewTimestamp: guard,
    selectedModels: ["fixture-model"],
    setCustomRange: ({ startMs, endMs }) => ranges.push([startMs, endMs]),
    setAppliedModels: ids => models.push([...ids]),
    setQuick() {}, setPreset() {}, setCustomOpen() {},
  };
  const enabled = vm.runInNewContext(validSource + "\ncustomValid", scope);
  vm.runInNewContext(applySource + "\napplyCustom()", scope);
  return { enabled, ranges, models };
}

const numbers = (start, end) => inspect("start", "end", key => key === "start" ? start : end);
const accepted = (start, end) => ({ enabled: true, ranges: [[start, end]], models: [["fixture-model"]] });

test("a relative time outside the JavaScript Date range cannot be applied", () => {
  const raw = "100050000 days ago";
  const parsed = parse(raw);
  assert(Number.isSafeInteger(parsed) && Number.isNaN(new Date(parsed).getTime()));
  assert.deepEqual(inspect(raw, "now"), blocked);
});

test("a relative time with fractional milliseconds cannot be applied as the start", () => {
  const raw = "0.000001 min ago";
  const parsed = parse(raw);
  assert(Number.isFinite(parsed) && !Number.isInteger(parsed));
  assert.deepEqual(numbers(0.1, 1), blocked);
  assert.deepEqual(inspect(raw, "now"), blocked);
});

test("a relative time with fractional milliseconds cannot be applied as the end", () => {
  assert.deepEqual(inspect("1 min ago", "0.000001 min ago"), blocked);
});

test("both Date endpoints and epoch zero are accepted exactly", () => {
  assert.deepEqual(numbers(-maxDate, maxDate), accepted(-maxDate, maxDate));
  assert.deepEqual(numbers(0, 1), accepted(0, 1));
});

test("one millisecond outside either Date boundary is rejected", () => {
  assert.deepEqual([numbers(-maxDate - 1, 0), numbers(0, maxDate + 1)], [blocked, blocked]);
});

test("valid relative values, a one-millisecond local range and range order are preserved", () => {
  assert.deepEqual(inspect("1 min ago", "now"), accepted(+now - 60_000, +now));
  const start = "2026-04-30T12:34:56.125";
  const end = "2026-04-30T12:34:56.126";
  assert.equal(parse(end) - parse(start), 1);
  assert.deepEqual(inspect(start, end), accepted(parse(start), parse(end)));
  assert.deepEqual([numbers(1, 1), numbers(2, 1)], [blocked, blocked]);
});
