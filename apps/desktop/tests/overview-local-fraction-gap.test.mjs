import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTimeInput } from "../src/shared/utils/parseTimeInput.ts";

// Node runs each test file in its own process. Restore the timezone even on failure.
function withZone(zone, run) {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

test("nonexistent local fractional ISO clock times cannot bypass the strict wall-clock check", () => {
  withZone("America/New_York", () => {
    assert.equal(new Date("2026-03-08T06:59:00Z").getHours(), 1);
    assert.equal(new Date("2026-03-08T07:00:00Z").getHours(), 3);
    for (const input of [
      "2026-03-08T02:30:00",
      "2026-03-08T02:30:00.123",
      "2026-03-08 02:30:00.123",
      "2026-03-08T02:30:00.12345",
    ]) assert.equal(parseTimeInput(input), null, input);
  });
});

test("valid local fractional precision, repeated hour, explicit offsets and ISO midnight stay unchanged", () => {
  withZone("America/New_York", () => {
    for (const [input, utc] of [
      ["2026-03-08T01:30:00.123", "2026-03-08T06:30:00.123Z"],
      ["2026-03-08 01:30:00.123", "2026-03-08T06:30:00.123Z"],
      ["2026-03-08T01:30:00.1", "2026-03-08T06:30:00.100Z"],
      ["2026-03-08T03:30:00.12345", "2026-03-08T07:30:00.123Z"],
      ["2026-11-01T01:30:00.123", "2026-11-01T05:30:00.123Z"],
      ["2026-03-08T02:30:00.123-05:00", "2026-03-08T07:30:00.123Z"],
      ["2026-03-08T02:30:00.123Z", "2026-03-08T02:30:00.123Z"],
      ["2026-03-08T24:00:00.000", "2026-03-09T04:00:00.000Z"],
    ]) assert.equal(parseTimeInput(input), Date.parse(utc), input);
    assert.equal(parseTimeInput("2026-03-08T24:00:00.001"), null);
  });
  withZone("Asia/Kathmandu", () => {
    assert.equal(parseTimeInput("2026-03-08T02:30:00.123"), Date.parse("2026-03-07T20:45:00.123Z"));
  });
  withZone("UTC", () => {
    assert.equal(parseTimeInput("0000-02-29T00:00:00.123"), Date.parse("0000-02-29T00:00:00.123Z"));
  });
});
