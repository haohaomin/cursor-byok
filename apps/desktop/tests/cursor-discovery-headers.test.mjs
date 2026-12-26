import assert from "node:assert/strict";
import { test } from "node:test";
import { discoveryHeadersKey as key } from "../src/features/models/cursorDiscoveryHeaders.ts";

test("equivalent valid header maps ignore JSON layout, escaping and key order", () => {
  const compact = '{"X-A":"fixture-ok","X-B":"other"}';
  assert.equal(key(compact), key('{\n "X-B": "other",\n "X-A": "fixture-ok"\n}'));
  assert.equal(key(compact), key('{"X-A":"fixture\\u002dok","X-B":"other"}'));
  assert.equal(key(''), key('{}'));
  assert.equal(key('{"X-A":"ignored","X-A":"fixture-ok","X-B":"other"}'), key(compact));
});

test("changes to names or exact value bytes remain distinct", () => {
  const before = '{"X-A":"value"}';
  for (const text of ['{"X-A":"value "}', '{"X-A":"Value"}', '{"x-a":"value"}',
    '{"X-A":"value","X-B":"new"}', '{}']) {
    assert.notEqual(key(before), key(text), text);
  }
});

test("changed invalid text cannot share a valid or different invalid signature", () => {
  for (const [a, b] of [
    ['{"X-A":', '{"X-A": '],
    ['{"X-A":7}', '{"X-A": 7}'],
    ['["X-A"]', '[ "X-A" ]'],
    ['{"bad name":"value"}', '{ "bad name": "value" }'],
    ['{"X-A":"bad\\nvalue"}', '{ "X-A": "bad\\nvalue" }'],
    ['{"X-A":"\\ud800"}', '{ "X-A": "\\ud800" }'],
    [' ', '{}'],
  ]) {
    assert.notEqual(key(a), key(b), a);
    assert.equal(key(a), key(a));
  }
});

test("case-colliding HTTP names conservatively retain their value order", () => {
  assert.equal(key('{"X-A":"first","x-a":"second"}'), key('{ "X-A": "first", "x-a": "second" }'));
  assert.notEqual(key('{"X-A":"first","x-a":"second"}'), key('{"x-a":"second","X-A":"first"}'));
});
