import assert from "node:assert/strict";
import { test } from "node:test";
import { buildModelSelectLookup } from "../src/shared/ui/modelSelectLookup.ts";

const group = label => Object.freeze({ kind: "group", label });
const choice = (value, label) => Object.freeze({ kind: "option", option: Object.freeze({ value, label }) });
function check(items) {
  const { orderedOptions, firstByValue } = buildModelSelectLookup(items);
  const reference = items.flatMap(item => item.kind === "option" ? [item.option] : []);
  assert.equal(orderedOptions.length, reference.length);
  reference.forEach((option, i) => assert.strictEqual(orderedOptions[i], option));
  for (const value of new Set(["", "missing", ...reference.map(option => option.value)])) {
    const itemIndex = items.findIndex(item => item.kind === "option" && item.option.value === value);
    const orderIndex = reference.findIndex(option => option.value === value);
    assert.equal(firstByValue.get(value)?.itemIndex ?? -1, itemIndex);
    assert.equal(firstByValue.get(value)?.orderIndex ?? -1, orderIndex);
  }
  return { orderedOptions, firstByValue };
}
test("virtual model lookup keeps group offsets, first duplicate, empty identity and changed roster", () => {
  const a = choice("a", "first A"), b = choice("a", "second A"), direct = choice("", "Direct");
  const initial = Object.freeze([group("G1"), a, direct, group("G2"), b, group("Empty")]);
  const first = check(initial);
  assert.deepEqual(first.firstByValue.get("a"), { itemIndex: 1, orderIndex: 0 });
  assert.deepEqual(first.firstByValue.get(""), { itemIndex: 2, orderIndex: 1 });
  const changed = check(Object.freeze([group("G2"), b, group("G1"), direct, a]));
  assert.strictEqual(changed.orderedOptions[0], b.option);
  assert.deepEqual(changed.firstByValue.get("a"), { itemIndex: 1, orderIndex: 0 });
  assert.deepEqual(changed.firstByValue.get(""), { itemIndex: 3, orderIndex: 1 });
  assert.strictEqual(first.orderedOptions[0], a.option);
  assert.deepEqual(check(Object.freeze([])).orderedOptions, []);
});
test("deterministic mixed group and option layouts match original first-index lookup", () => {
  let seed = 0x385ac77;
  const next = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  for (let scene = 0; scene < 100; scene++) {
    const items = Object.freeze(Array.from({ length: next(60) }, (_, i) =>
      next(4) === 0 ? group("Group " + i) : choice(next(7) === 0 ? "" : "value-" + next(12), "Public " + i)));
    check(items);
  }
});
