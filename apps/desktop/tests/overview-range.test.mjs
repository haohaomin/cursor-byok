import assert from "node:assert/strict";
import { test } from "node:test";
import { presetRange } from "../src/features/home/overview/presetRange.ts";

for (const [label, end, start] of [
  ["non-leap February", [2025, 3, 31], [2025, 2, 28]],
  ["leap February before month end", [2024, 3, 30], [2024, 2, 29]],
  ["leap February", [2024, 3, 31], [2024, 2, 29]],
  ["30-day month", [2025, 5, 31], [2025, 4, 30]],
  ["ordinary day", [2025, 3, 15], [2025, 2, 15]],
  ["January crosses the year", [2025, 1, 31], [2024, 12, 31]],
]) {
  test(`last month keeps local wall time and clamps the day: ${label}`, () => {
    const at = ([year, month, day]) => new Date(year, month - 1, day, 15, 12, 44, 700);
    const now = at(end);
    assert.deepEqual(presetRange("month", now), { startMs: +at(start), endMs: +at(end) });
    assert.equal(+now, +at(end));
  });
}

test("the remaining range presets retain their original durations", () => {
  const now = new Date(2025, 2, 10, 15, 12);
  const midnight = new Date(2025, 2, 10);
  assert.equal(presetRange("today", now).startMs, +midnight);
  for (const [preset, minutes] of [["ten-minutes", 10], ["hour", 60], ["week", 7 * 24 * 60]]) {
    assert.deepEqual(presetRange(preset, now), { startMs: +now - minutes * 60000, endMs: +now });
  }
});
