import assert from "node:assert/strict";
import { test } from "node:test";
import { unavailableOrdinaryModelFilterOptions as unavailable } from "../src/features/home/overview/unavailableOrdinaryModelFilterOptions.ts";

const A = "0a1b2c3d4e5f6789";
const B = "1a2b3c4d5e6f7890";
const C = "2a3b4c5d6e7f8901";
const label = "模型不可用";

test("only selected missing canonical ordinary identities gain presentation-only choices", () => {
  const options = [
    { value: B, label: "Known model", group: "Known" },
    { value: "plugin:fictional/model", label: "Known plugin", group: "Plugins" },
  ];
  const ids = [A, B, A, "plugin:fictional/absent", "10000000-0000-4000-8000-000000000000", A.toUpperCase(), "a", ""];
  const beforeOptions = structuredClone(options), beforeIds = [...ids];
  assert.deepEqual(unavailable(options, ids, label), [{ value: A, label: "#1 · " + label, group: label }]);
  assert.deepEqual(options, beforeOptions);
  assert.deepEqual(ids, beforeIds);
  assert.deepEqual(unavailable(options, [B], label), []);
});

test("multiple missing choices reserve normalized existing ordinal cues at the visible leading edge", () => {
  const options = [
    { value: B, label: "#1 · " + label, group: label },
    { value: "literal-compatibility", label: "＃１．１  ·  Literal", group: "Other" },
    { value: "literal-two", label: "#2 · unrelated literal", group: "Other" },
  ];
  const ids = [A, C, A, B];
  const expected = [
    { value: A, label: "#1.2 · " + label, group: "#1 · " + label },
    { value: C, label: "#2.1 · " + label, group: "#1 · " + label },
  ];
  assert.deepEqual(unavailable(options, ids, label), expected);
  assert.deepEqual(unavailable(options, ids, label), expected);
  assert.ok(expected.every(choice => ![A, B, C].some(hash => choice.label.includes(hash) || choice.group.includes(hash))));
});

test("known selected values stay untouched and no unselected catalogue absence is invented", () => {
  const options = [{ value: B, label: "Known", group: "Known" }];
  // The caller's applied/draft union is authoritative; no source of history
  // or unrelated catalogue IDs can introduce an extra option.
  assert.deepEqual(unavailable(options, [], label), []);
  assert.deepEqual(unavailable(options, [B], label), []);
  assert.deepEqual(unavailable(options, [C], label), [{ value: C, label: "#1 · " + label, group: label }]);
});

test("unavailable ordinary group is separate from existing group checkboxes only when the localized group is occupied", () => {
  const plugin = "plugin:fictional/provider/model";
  const options = [
    { value: B, label: "Current ordinary", group: label },
    { value: plugin, label: "Existing historical plugin option", group: label },
    { value: "known-group-compatibility", label: "Literal group one", group: "＃１  ·  Existing group" },
    { value: "known-group-literal", label: "Literal group two", group: "#2 · " + label },
  ];
  const before = structuredClone(options), retained = [A, C, B];
  const added = unavailable(options, retained, label);
  assert.deepEqual(added, [
    { value: A, label: "#1 · " + label, group: "#3 · " + label },
    { value: C, label: "#2 · " + label, group: "#3 · " + label },
  ]);
  const groups = new Map();
  for (const option of [...options, ...added]) {
    groups.set(option.group, [...(groups.get(option.group) ?? []), option.value]);
  }
  // ModelSelect's exact group key must retain known/plugin membership and
  // give only the two missing ordinary values to the separate new checkbox.
  assert.deepEqual(groups.get(label), [B, plugin]);
  assert.deepEqual(groups.get("#3 · " + label), [A, C]);
  assert.deepEqual(options, before);
  assert.deepEqual(retained, [A, C, B]);
  assert.deepEqual(unavailable([{ value: B, label: "Known", group: "Known" }], [A], label),
    [{ value: A, label: "#1 · " + label, group: label }]);
  assert.equal(unavailable([{ value: B, label: "Known", group: " " + label + " " }], [A], label)[0].group,
    "#1 · " + label);
});
