import assert from "node:assert/strict";
import { test } from "node:test";
import { cloneAliasInput, rebaseAliasDraft } from "../src/features/aliases/aliasDraftRebase.ts";
const A = { id: "00000000-0000-4000-8000-000000000001", source: { type: "api", model_hash: "abcdef0123456789" }, enabled: true };
const B = { id: "00000000-0000-4000-8000-000000000002", source: { type: "api", model_hash: "abcdef0123456788" }, enabled: true };
const base = { display_name: "Synthetic group", description: "Original", enabled: false, sticky: true, return_mode: "new_sessions", targets: [A] };
test("local metadata edit adopts a remotely appended target", () => {
  const latest = { ...base, targets: [A, B] };
  assert.deepEqual(rebaseAliasDraft(base, { ...base, description: "Local" }, latest), { ...latest, description: "Local" });
});
test("remote ordering or enabled state is retained when the local draft only edits metadata", () => {
  const initial = { ...base, targets: [A, B] };
  const latest = { ...base, targets: [{ ...B, enabled: false }, A] };
  assert.deepEqual(rebaseAliasDraft(initial, { ...initial, display_name: "Local" }, latest), { ...latest, display_name: "Local" });
});
test("local target changes preserve remote independent metadata", () => {
  const local = { ...base, targets: [A, { source: B.source, enabled: false }] };
  const latest = { ...base, description: "Remote", sticky: false, return_mode: "immediate" };
  assert.deepEqual(rebaseAliasDraft(base, local, latest), { ...latest, targets: local.targets });
});
test("explicit removals and reordered local sequence retain existing explicit Save semantics", () => {
  const b = { ...base, targets: [A, B] };
  assert.deepEqual(rebaseAliasDraft(b, { ...b, targets: [B] }, b).targets, [B]);
  assert.deepEqual(rebaseAliasDraft(b, { ...b, targets: [B, A] }, b).targets, [B, A]);
});
test("all scalar fields merge independently, including false and empty values", () => {
  const local = { ...base, enabled: true, description: "" };
  const latest = { ...base, sticky: false, return_mode: "immediate", display_name: "Remote" };
  assert.deepEqual(rebaseAliasDraft(base, local, latest), { ...latest, enabled: true, description: "" });
});
test("target equality is independent of object key order", () => {
  const local = { ...base, targets: [{ enabled: true, source: { model_hash: A.source.model_hash, type: "api" }, id: A.id }] };
  assert.deepEqual(rebaseAliasDraft(base, local, { ...base, targets: [A, B] }).targets, [A, B]);
});
test("cloning and rebasing never alias mutable target or source objects", () => {
  const original = cloneAliasInput(base);
  const latest = cloneAliasInput({ ...base, targets: [A, B] });
  const result = rebaseAliasDraft(original, cloneAliasInput(original), latest);
  result.targets[0].source.model_hash = "changed";
  assert.equal(original.targets[0].source.model_hash, A.source.model_hash);
  assert.equal(latest.targets[0].source.model_hash, A.source.model_hash);
  assert.notEqual(result.targets, latest.targets);
});
test("a later accepted converged target list becomes the baseline for the next read", () => {
  const local = { ...base, targets: [A, B] };
  const accepted = { ...base, targets: [A, B] };
  const first = rebaseAliasDraft(base, local, accepted);
  const latest = { ...base, targets: [B, A] };
  assert.deepEqual(rebaseAliasDraft(accepted, first, latest), latest);
});
