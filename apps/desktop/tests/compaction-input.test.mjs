import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCompactionInteger } from "../src/features/settings/compactionInput.ts";

test("timeout accepts only decimal integers inside its inclusive range", () => {
  for (const input of ["30.5", "-300", "3e2", "0x20", "", "29", "3601"]) {
    assert.equal(parseCompactionInteger(input, 30, 3600), null, input);
  }
  for (const input of ["30", " 600 ", "3600"]) {
    assert.equal(parseCompactionInteger(input, 30, 3600), Number(input), input);
  }
});

test("summary output limit never turns a minus sign or decimal point into a higher limit", () => {
  for (const input of ["-2048", "1024.5", "2e3", "+4096", "1 024", "1023", "65537"]) {
    assert.equal(parseCompactionInteger(input, 1024, 65536), null, input);
  }
  for (const input of ["1024", "2048", "65536"]) {
    assert.equal(parseCompactionInteger(input, 1024, 65536), Number(input), input);
  }
});
