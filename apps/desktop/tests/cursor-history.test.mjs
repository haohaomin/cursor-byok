import assert from "node:assert/strict";
import { test } from "node:test";
import { cursorHistoryView, needsCursorHistory } from "../src/features/calls/cursorHistory.ts";

const request = {
  request_id: "req-1",
  model_name: "model",
  reconstructed_from: "conversation_state",
  messages: [{ role: "user", content: "hi" }],
};
const response = {
  provider_call_index: 0,
  reconstructed_from: "conversation_state",
  truncated: false,
  parts: [{ type: "text", text: "hello" }],
};

test("cursor history is only requested when request or response content is missing", () => {
  assert.equal(needsCursorHistory({ request: null, response_chunks: [] }), true);
  assert.equal(needsCursorHistory({ request: {}, response_chunks: [] }), true);
  assert.equal(needsCursorHistory({ request: null, response_chunks: [{ data: "x" }] }), true);
  assert.equal(needsCursorHistory({ request: {}, response_chunks: [{ data: "x" }] }), false);
});

test("cursor history fills only missing sides and never overrides BYOK data", () => {
  const matched = { status: "matched", reason: null, match_kind: "request_id", request, response };
  assert.deepEqual(
    cursorHistoryView({ request: null, response_chunks: [] }, matched),
    { request, response },
  );
  assert.deepEqual(
    cursorHistoryView({ request: {}, response_chunks: [] }, matched),
    { request: null, response },
  );
  assert.deepEqual(
    cursorHistoryView({ request: null, response_chunks: [{ data: "byok" }] }, matched),
    { request, response: null },
  );
  assert.deepEqual(
    cursorHistoryView({ request: {}, response_chunks: [{ data: "byok" }] }, matched),
    { request: null, response: null },
  );
});

test("unmatched or unavailable cursor history leaves both sides empty", () => {
  for (const status of ["not_found", "unavailable", "byok_available"]) {
    const history = { status, reason: null, match_kind: null, request, response };
    assert.deepEqual(
      cursorHistoryView({ request: null, response_chunks: [] }, history),
      { request: null, response: null },
    );
  }
  assert.deepEqual(
    cursorHistoryView({ request: null, response_chunks: [] }, null),
    { request: null, response: null },
  );
});
