import { isValidOverviewTimestamp } from "../src/features/home/overview/overviewTimestamp.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { parseTimeInput } from "../src/shared/utils/parseTimeInput.ts";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const home = read("../src/features/home/HomePage.tsx");
const timeFilter = read("../src/features/home/overview/OverviewTimeRangeFilter.tsx");
const apply = home.match(/  const resolveCustomRange = \(\) => \{[\s\S]*?const applyCustom = [\s\S]*?\n  \};/)?.[0];
const validate = timeFilter.match(/  const \{ startMs: parsedStart, endMs: parsedEnd \} = customRange;\n  const customValid = [^\n]+;/)?.[0];
assert(apply && validate, "the overview test must use the actual validation and Apply callback");

function observe(customStart, customEnd) {
  const events = [];
  const selectedModels = ["fixture-model"];
  const scope = {
    appliedTimeText: null, setAppliedTimeText() {},
    isValidOverviewTimestamp, customRange: { startMs: parseTimeInput(customStart), endMs: parseTimeInput(customEnd) },
    customStart, customEnd, parseTimeInput, selectedModels,
    setCustomRange: ({ startMs, endMs }) => events.push(["range", startMs, endMs]),
    setAppliedModels: ids => events.push(["models", ...ids]),
    setQuick: value => events.push(["quick", value]),
    setPreset: value => events.push(["preset", value]),
    setCustomOpen: value => events.push(["open", value]),
  };
  const valid = vm.runInNewContext(validate + "\ncustomValid", scope);
  vm.runInNewContext(apply + "\napplyCustom();", scope);
  return { start: parseTimeInput(customStart), end: parseTimeInput(customEnd), valid, events };
}
const time = (year, month, day, ms) => new Date(year, month - 1, day, 12, 34, 56, ms).getTime();
const applied = (start, end) => ({
  start, end, valid: true,
  events: [["range", start, end], ["models", "fixture-model"], ["quick", null], ["preset", "custom"], ["open", false]],
});

test("non-leap February 29 with a local fraction cannot be applied", () => {
  assert.deepEqual(observe("2025-02-29T12:34:56.789", "2025-03-02T12:34:56.790"), {
    start: null, end: time(2025, 3, 2, 790), valid: false, events: [],
  });
});
test("April 31 with a local fraction cannot be applied", () => {
  assert.deepEqual(observe("2026-04-30 12:34:56.123", "2026-04-31 12:34:56.124"), {
    start: time(2026, 4, 30, 123), end: null, valid: false, events: [],
  });
});
test("the valid local leap day preserves a one millisecond range", () => {
  assert.deepEqual(observe("2024-02-29T12:34:56.789", "2024-02-29T12:34:56.790"),
    applied(time(2024, 2, 29, 789), time(2024, 2, 29, 790)));
});
test("valid April 30 retains the native short and long fraction interpretation", () => {
  assert.deepEqual(observe("2026-04-30 12:34:56.1", "2026-04-30 12:34:56.123456"),
    applied(time(2026, 4, 30, 100), time(2026, 4, 30, 123)));
});
