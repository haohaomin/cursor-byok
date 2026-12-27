import assert from "node:assert/strict";
import { test } from "node:test";
import { rebaseModelOwnedDraft, projectModelOwnedReceipt } from "../src/features/models/modelOwnedDraftRebase.ts";

const base = { system_prompt_enabled: false, system_prompt: "old prompt", system_prompt_position: "after", max_completion_tokens: 10 };
const draft = (fields = {}, edits = {}) => ({ model: { ...base, display_name: "local", ...fields }, tokenLimitEdits: edits,
  customHeadersText:"unchanged", openAIExtraParamsText:"unchanged", anthropicExtraParamsText:"unchanged" });
test("an independent remote prompt tuple is adopted, but a local model name stays", () => {
  const latest = { ...base, system_prompt_enabled: true, system_prompt: "remote prompt", system_prompt_position: "before" };
  const result = rebaseModelOwnedDraft(base, draft(), latest);
  assert.deepEqual(result.model, { ...latest, display_name: "local" });
  assert.equal(result.customHeadersText, "unchanged");
});
test("a local prompt tuple is atomic and an independent remote token limit is adopted", () => {
  const local = draft({ system_prompt: "local prompt" });
  const result = rebaseModelOwnedDraft(base, local, { ...base, max_completion_tokens: 15 });
  assert.equal(result.model.system_prompt, "local prompt");
  assert.equal(result.model.max_completion_tokens, 15);
});
test("a valid user numeric edit is preserved when the remote prompt changes", () => {
  const local = draft({}, { max_completion_tokens: { value: "20", badInput: false } });
  const result = rebaseModelOwnedDraft(base, local, { ...base, system_prompt: "remote" });
  assert.equal(result.model.system_prompt, "remote");
  assert.deepEqual(result.tokenLimitEdits, local.tokenLimitEdits);
});
test("a numeric edit that equals the previous accepted limit does not pin the old configuration", () => {
  const local = draft({}, { max_completion_tokens: { value: "10", badInput: false }, context_window_tokens: { value: "99", badInput: false } });
  const result = rebaseModelOwnedDraft(base, local, { ...base, max_completion_tokens: 20 });
  assert.equal(result.model.max_completion_tokens, 20);
  assert.equal(result.tokenLimitEdits.max_completion_tokens, undefined);
  assert.deepEqual(result.tokenLimitEdits.context_window_tokens, local.tokenLimitEdits.context_window_tokens);
});
test("invalid numeric input is retained rather than silently erased by remote change", () => {
  const local = draft({}, { max_completion_tokens: { value: "", badInput: true } });
  const result = rebaseModelOwnedDraft(base, local, { ...base, max_completion_tokens: 20 });
  assert.equal(result, local);
});
test("clear-to-default null is an explicit numeric edit and is represented at dispatch", () => {
  const local = draft({}, { max_completion_tokens: { value: "", badInput: false } });
  const result = rebaseModelOwnedDraft(base, local, { ...base, max_completion_tokens: 20 });
  assert.equal(result, local);
  assert.equal(result.tokenLimitEdits.max_completion_tokens.value, "");
});
test("a later remote change follows a converged local token choice", () => {
  const local = draft({}, { max_completion_tokens: { value: "20", badInput: false } });
  const accepted = { ...base, max_completion_tokens: 20 };
  const first = rebaseModelOwnedDraft(base, local, accepted);
  const later = rebaseModelOwnedDraft(accepted, first, { ...accepted, max_completion_tokens: 30 });
  assert.equal(later.model.max_completion_tokens, 30);
  assert.equal(later.tokenLimitEdits.max_completion_tokens, undefined);
});
test("receipt projection preserves a late local prompt edit and adopts unrelated saved token", () => {
  const sent = draft({ system_prompt: "remote accepted" });
  const current = { ...sent, model: { ...sent.model, system_prompt: "late local" } };
  const receipt = { ...base, system_prompt: "remote accepted", max_completion_tokens: 22 };
  const next = projectModelOwnedReceipt(sent, current, receipt);
  assert.equal(next.model.system_prompt, "late local");
  assert.equal(next.model.max_completion_tokens, 22);
});
test("receipt after unrelated late editing keeps the actually accepted remote group", () => {
  const sent = draft({ system_prompt: "remote accepted", max_completion_tokens: 20 });
  const current = { ...sent, model: { ...sent.model, display_name: "late edit" } };
  const receipt = { ...base, system_prompt: "remote accepted", max_completion_tokens: 20 };
  const next = projectModelOwnedReceipt(sent, current, receipt);
  assert.equal(next.model.system_prompt, "remote accepted");
  assert.equal(next.model.max_completion_tokens, 20);
  assert.equal(next.model.display_name, "late edit");
});
test("no-op or explicitly edited same group is unchanged; no input mutation", () => {
  const current = draft({ system_prompt_position: "before" });
  Object.freeze(current.model); Object.freeze(current.tokenLimitEdits); Object.freeze(current);
  const result = rebaseModelOwnedDraft(base, current, { ...base, system_prompt: "other", system_prompt_enabled: true });
  assert.equal(result, current);
  assert.equal(result.model.system_prompt, "old prompt");
});
test("a same-hash successful receipt must not replace a later explicit revert to the old prompt", () => {
  const submitted = draft({ system_prompt: "submitted prompt" });
  const later = draft({ system_prompt: base.system_prompt });
  const receipt = { ...base, system_prompt: "submitted prompt" };
  const result = projectModelOwnedReceipt(submitted, later, receipt);
  assert.equal(result.model.system_prompt, base.system_prompt);
  assert.equal(result.model.system_prompt_enabled, base.system_prompt_enabled);
});


test("late prompt text keeps the receipt-confirmed position and enabled state if untouched", () => {
  const sent = draft({ system_prompt: "submitted", system_prompt_position: "after" });
  const later = draft({ system_prompt: "late", system_prompt_position: "after" });
  const receipt = { ...base, system_prompt: "submitted", system_prompt_position: "before", system_prompt_enabled: true };
  const result = projectModelOwnedReceipt(sent, later, receipt);
  assert.equal(result.model.system_prompt, "late");
  assert.equal(result.model.system_prompt_position, "before");
  assert.equal(result.model.system_prompt_enabled, true);
});
test("late invalid raw token edit stays visible but its untouched backing tracks the receipt", () => {
  const sent = draft({}, { max_completion_tokens: { value: "20", badInput: false } });
  const later = draft({}, { max_completion_tokens: { value: "", badInput: true } });
  const receipt = { ...base, max_completion_tokens: 20 };
  const result = projectModelOwnedReceipt(sent, later, receipt);
  assert.equal(result.model.max_completion_tokens, 20);
  assert.deepEqual(result.tokenLimitEdits.max_completion_tokens, { value: "", badInput: true });
});
test("a late explicit blank remains local while an untouched backing adopts the receipt", () => {
  const sent = draft({}, { max_completion_tokens: { value: "20", badInput: false } });
  const later = draft({}, { max_completion_tokens: { value: "", badInput: false } });
  const result = projectModelOwnedReceipt(sent, later, { ...base, max_completion_tokens: 20 });
  assert.equal(result.model.max_completion_tokens, 20);
  assert.deepEqual(result.tokenLimitEdits.max_completion_tokens, { value: "", badInput: false });
});
