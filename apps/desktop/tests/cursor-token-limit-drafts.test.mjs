import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCursorTokenLimit } from "../src/features/models/cursorTokenLimitDrafts.ts";

const parse = (value, badInput = false) => parseCursorTokenLimit({ value, badInput });

test("a genuinely cleared token field is distinct from incomplete browser input", () => {
  assert.equal(parse(""), null);
  assert.equal(parse("", true), undefined);
  assert.equal(parse("512", true), undefined);
});

test("only positive, exactly integral, safely representable token limits are valid", () => {
  for (const [text, value] of [
    ["1", 1], ["0001", 1], ["8.00", 8], ["1e3", 1000], ["120e-1", 12],
    [".125E+3", 125], ["9.007199254740991e15", Number.MAX_SAFE_INTEGER],
    ["9007199254740991", Number.MAX_SAFE_INTEGER],
  ]) assert.equal(parse(text), value, text);
  for (const text of [
    "0", "-1", "-0", "-", "1e", "1e-", "1.25", "121e-1", "0.75",
    "9007199254740990.9", "1.0000000000000001", "9007199254740992",
    "1e300000", "1e-300000", "Infinity", "NaN", "0x10", "1,000", " ",
  ]) assert.equal(parse(text), undefined, text);
});
