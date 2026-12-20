import assert from "node:assert/strict";
import { test } from "node:test";
import { presetRange } from "../src/features/home/overview/presetRange.ts";

for (const [end, start] of [
  ["2025-03-31", "2025-02-28"],
  ["2024-03-30", "2024-02-29"],
  ["2026-05-31", "2026-04-30"],
  ["2026-01-31", "2025-12-31"],
  ["2026-12-20", "2026-11-20"],
]) {
  test(`monthly usage ending on ${end} starts on ${start} at the same local time`, () => {
    const time = "T12:30:35.678";
    const now = new Date(end + time);
    const endMs = now.getTime();
    const range = presetRange("month", now);
    assert.deepEqual(range, { startMs: new Date(start + time).getTime(), endMs });
    assert.equal(now.getTime(), endMs);
  });
}
