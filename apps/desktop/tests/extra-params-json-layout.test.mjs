import assert from "node:assert/strict";
import { test } from "node:test";
import { formatJsonLayout } from "../src/shared/ui/formatJsonLayout.ts";

test("extra-parameter JSON can reindent without touching strings, arrays or literals", () => {
  const raw = ' { "outer":[true,null,{"text":"two  spaces, \\"quotes\\", a tab: \\t, a slash: \\\\"}] }\n';
  assert.equal(formatJsonLayout(raw), JSON.stringify(JSON.parse(raw), null, 2));
});

test("extra-parameter formatting keeps original tokens and unfinished text", () => {
  for (const raw of [
    '{"n":9007199254740993}',
    '{"n":1.0000000000000001}',
    '{"n":1.0}',
    '{"n":1e3}',
    '{"n":-0}',
    '{"n":1e400}',
    '{"escaped":"\\u0061"}',
    '{"escaped":"a\\/b"}',
    '{"\\u0061":1}',
    '{"2":0,"1":1}',
    '{"duplicate":1,"duplicate":2}',
    '{"unfinished":[1,',
    '{"trailing":true,}',
    'data: {"payload":1}',
    '',
  ]) {
    assert.equal(formatJsonLayout(raw), raw);
  }
});
