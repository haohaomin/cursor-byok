import assert from "node:assert/strict";
import { test } from "node:test";
import { distinguishCommitModelChoices } from "../src/features/settings/commitModelChoiceIdentity.ts";

const ordinary = (value, label, group, position) => ({ value, label, group, cataloguePosition: position });
const direct = { value: "", label: "Direct", group: "Cursor" };

test("only colliding ordinary same-group identities get safe current-position prefixes", () => {
  const input = [direct, ordinary("opaque-a", "Shared (model)", "Group", 1),
    ordinary("opaque-b", "Shared (model)", "Group", 2),
    ordinary("opaque-c", "Distinct", "Group", 3), { value: "alias", label: "Alias", group: "Group" }];
  const result = distinguishCommitModelChoices(input);
  assert.deepEqual(result.map(x => x.value), input.map(x => x.value));
  assert.deepEqual(result.map(x => x.group), input.map(x => x.group));
  assert.deepEqual(result.map(x => x.label),
    ["Direct", "#1 · Shared (model)", "#2 · Shared (model)", "Distinct", "Alias"]);
  assert.deepEqual(result.map(x => x.identityPrefix ?? null), [null, "#1 · ", "#2 · ", null, null]);
  assert.equal(input[1].label, "Shared (model)");
  assert.deepEqual(distinguishCommitModelChoices(input), result);
});

test("same label in distinct groups and repeated same identity are outside this scope", () => {
  const input = [ordinary("a", "Shared", "One", 1), ordinary("b", "Shared", "Two", 2),
    ordinary("c", "Repeat", "One", 3), ordinary("c", "Repeat", "One", 3)];
  assert.deepEqual(distinguishCommitModelChoices(input), input);
});

test("literal existing prefixes stay intact and do not hide generated identities", () => {
  const input = [ordinary("a", "Shared", "Group", 1), ordinary("b", "Shared", "Group", 2),
    { value: "literal-alias", label: "#1 · Shared", group: "Other" },
    ordinary("literal-model", "#1.1 · unrelated", "Group", 3)];
  const result = distinguishCommitModelChoices(input);
  assert.equal(result[0].identityPrefix, "#1.2 · ");
  assert.equal(result[0].label, "#1.2 · Shared");
  assert.equal(result[1].label, "#2 · Shared");
  assert.equal(result[2], input[2]);
  assert.equal(result[3], input[3]);
  assert.equal(new Set(result.map(x => x.label)).size, result.length);
});

test("separate colliding groups use distinct accepted positions in closed labels", () => {
  const input = [ordinary("a","Shared","One",1), ordinary("b","Shared","One",2),
    ordinary("c","Shared","Two",3), ordinary("d","Shared","Two",4)];
  const result = distinguishCommitModelChoices(input);
  assert.deepEqual(result.map(x=>x.label), ["#1 · Shared","#2 · Shared","#3 · Shared","#4 · Shared"]);
  assert.equal(new Set(result.map(x=>x.label)).size, 4);
});

test("compatibility-equivalent literal prefixes are reserved without changing existing labels", () => {
  const input = [ordinary("a", "Shared", "Group", 1), ordinary("b", "Shared", "Group", 2),
    { value: "literal-alias", label: "＃１ · Shared", group: "Other" }];
  const result = distinguishCommitModelChoices(input);
  assert.equal(result[0].identityPrefix, "#1.1 · ");
  assert.equal(result[1].identityPrefix, "#2 · ");
  assert.equal(result[2], input[2]);
});
