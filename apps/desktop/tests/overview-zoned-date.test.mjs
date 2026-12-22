import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTimeInput } from "../src/shared/utils/parseTimeInput.ts";

test("explicit timezone does not hide an impossible calendar date", () => {
  for (const input of [
    "2026-02-30T10:00:00+08:00",
    "2025-02-29T10:00:00Z",
    "2026-04-31 10:00-0700",
    "2026-02-30T24:00:00Z",
    "+002026-02-30T10:00:00Z",
  ]) {
    assert.equal(parseTimeInput(input), null, input);
  }
});

test("valid timezone, precise milliseconds, and 24:00 keep their original meaning", () => {
  for (const [input, utc] of [
    ["2024-02-29T10:00:00.123+08:00", "2024-02-29T02:00:00.123Z"],
    ["2024-02-29T23:30:15.007-03:30", "2024-03-01T03:00:15.007Z"],
    ["2024-02-29 03:04+0800", "2024-02-28T19:04:00.000Z"],
    ["2024-02-29T24:00:00Z", "2024-03-01T00:00:00.000Z"],
    ["0000-02-29T00:00:00Z", "0000-02-29T00:00:00.000Z"],
  ]) {
    assert.equal(parseTimeInput(input), Date.parse(utc), input);
  }
  assert.equal(parseTimeInput("2024-02-29T24:01:00Z"), null);
});

test("local, relative, and other previously accepted timestamps are unchanged", () => {
  const now = new Date("2026-12-18T15:00:00Z");
  assert.equal(parseTimeInput("2026-02-30 10:00", now), null);
  assert.equal(parseTimeInput("2024/02/29 09:32", now), +new Date(2024, 1, 29, 9, 32));
  assert.equal(parseTimeInput("1小时前", now), +now - 3_600_000);
  assert.equal(parseTimeInput("Fri, 18 Dec 2026 15:00:00 GMT", now), +now);
  assert.equal(parseTimeInput(String(+now), now), +now);
});
