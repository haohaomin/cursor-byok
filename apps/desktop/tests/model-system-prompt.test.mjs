import assert from "node:assert/strict";
import { test } from "node:test";
import { maxSystemPromptBytes, systemPromptBytes, trimSystemPrompt } from "../src/shared/utils/modelSystemPrompt.ts";

test("system prompt byte count matches UTF-8 storage after Unicode whitespace trimming", () => {
  assert.equal(systemPromptBytes(" \n中文🙂\u2003"), 10);
  assert.equal(systemPromptBytes("中".repeat(10922)), 32766);
  assert.ok(systemPromptBytes("中".repeat(10923)) > maxSystemPromptBytes);
  assert.equal(systemPromptBytes("x".repeat(maxSystemPromptBytes)), maxSystemPromptBytes);
  assert.equal(trimSystemPrompt("\ufeffkeep\ufeff"), "\ufeffkeep\ufeff");
  assert.equal(systemPromptBytes("\ufeff"), 3);
  assert.equal(systemPromptBytes(" \r\n\t"), 0);
});
