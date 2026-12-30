import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTimeInput, formatTimeInput } from "../src/shared/utils/parseTimeInput.ts";

function withZone(zone, run) {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  try { run(); }
  finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

test("valid four-digit local calendar years and minute display remain exact", () => {
  for (const zone of ["UTC", "America/New_York", "Asia/Kathmandu"]) withZone(zone, () => {
    for (const [text, iso] of [
      ["0000-02-29 09:32", "0000-02-29T09:32:00"],
      ["0001-01-01 00:00", "0001-01-01T00:00:00"],
      ["0099-12-31 23:59", "0099-12-31T23:59:00"],
      ["0100-02-28 09:32", "0100-02-28T09:32:00"],
      ["0999-12-31 12:00", "0999-12-31T12:00:00"],
      ["1000-01-01 00:00", "1000-01-01T00:00:00"],
      ["2024-02-29 09:32", "2024-02-29T09:32:00"],
    ]) {
      const expected = new Date(iso);
      assert.ok(Number.isFinite(expected.getTime()), zone + " " + text);
      assert.equal(expected.getFullYear(), Number(text.slice(0, 4)), zone + " " + text);
      assert.equal(parseTimeInput(text), expected.getTime(), zone + " " + text);
      assert.equal(parseTimeInput(iso), expected.getTime(), zone + " " + iso);
      assert.equal(parseTimeInput(iso + ".000"), expected.getTime(), zone + " fraction parity " + iso);
      assert.equal(formatTimeInput(expected), text, zone + " format " + text);
      assert.equal(parseTimeInput(formatTimeInput(expected)), expected.getTime(), zone + " roundtrip " + text);
    }
  });
});

test("seconds, milliseconds, invalid days and modern DST checks retain their contracts", () => {
  for (const zone of ["UTC", "America/New_York", "Asia/Kathmandu"]) withZone(zone, () => {
    for (const iso of ["0000-02-29T09:32:37", "0099-12-31T23:59:58", "0100-02-28T09:32:37", "2024-02-29T09:32:37"]) {
      const ms = new Date(iso + ".125").getTime();
      assert.equal(parseTimeInput(iso), new Date(iso).getTime(), zone + " seconds " + iso);
      assert.equal(parseTimeInput(iso + ".125"), ms, zone + " milliseconds " + iso);
      // This formatter deliberately displays whole minutes. The Overview retains
      // exactStartMs/exactEndMs separately; don't demand precision it never promised.
      assert.equal(formatTimeInput(new Date(ms)), iso.slice(0,16).replace("T", " "), zone + " minute display " + iso);
    }
    for (const invalid of ["0001-02-29 09:32", "0099-04-31 00:00", "0000-02-30 00:00", "0099-12-31 24:00", "0099-12-31 24:01", "0100-02-29 00:00"]) {
      assert.equal(parseTimeInput(invalid), null, zone + " " + invalid);
    }
    assert.equal(parseTimeInput("0000-02-29T00:00:00Z"), Date.parse("0000-02-29T00:00:00Z"));
  });
  withZone("America/New_York", () => {
    // Existing whole-second DST-gap check must remain unchanged. Fractional
    // nonexistent local times are protected by #483's own existing test, not
    // reconstructed here on a standalone base without #483.
    assert.equal(parseTimeInput("2026-03-08T02:30:00"), null);
    assert.equal(parseTimeInput("2026-03-08T03:30:00"), Date.parse("2026-03-08T07:30:00Z"));
  });
});
