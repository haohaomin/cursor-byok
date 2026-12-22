import assert from "node:assert/strict";
import { test } from "node:test";
import { modelOverrides, overrideDrafts, toDraft, toSettings } from "../src/features/settings/pricingDrafts.ts";

// The app normally supplies translated field labels at build time.
globalThis.t = key => key;
const base = { input_per_million: 5, output_per_million: 25, cache_read_per_million: 0.5, cache_write_per_million: 6.25 };
const inherited = { ...base, input_per_million: 7 };
const custom = { model_hash: "custom", ...base, input_per_million: 13 };

test("editing only global pricing leaves inherited models unpinned and saved overrides intact", () => {
  const drafts = overrideDrafts([custom]);
  assert.equal(Object.hasOwn(drafts, "inherited"), false);
  assert.deepEqual(toSettings(drafts.inherited ?? toDraft(inherited)), inherited);
  assert.deepEqual(modelOverrides(drafts), [custom]);
  assert.deepEqual(modelOverrides(overrideDrafts([])), []);
});

test("editing a previously inherited row materializes its new effective prices", () => {
  const drafts = overrideDrafts([custom]);
  drafts.inherited = { ...toDraft(inherited), cache_read_per_million: "0" };
  assert.deepEqual(modelOverrides(drafts), [
    custom,
    { model_hash: "inherited", ...inherited, cache_read_per_million: 0 },
  ]);
});

test("matching the global price does not turn an explicit override into inheritance", () => {
  const matches = { model_hash: "matches", ...base };
  const drafts = overrideDrafts([custom, matches]);
  assert.deepEqual(modelOverrides(drafts), [custom, matches]);

  delete drafts.matches;
  assert.deepEqual(modelOverrides(drafts), [custom]);
});

test("empty and whitespace-only prices block both global pricing and model overrides", () => {
  for (const field of Object.keys(base)) {
    for (const blank of ["", " \t", "\u00a0\u2003\u3000"]) {
      const draft = { ...toDraft(base), [field]: blank };
      assert.throws(() => toSettings(draft), /必须是非负数/);
      assert.throws(() => modelOverrides({ custom: draft }), /必须是非负数/);
      assert.equal(draft[field], blank, "validation must not replace the draft");
    }
  }
});

test("an explicit zero and fractional prices still save without changing inheritance", () => {
  const draft = { ...toDraft(base), input_per_million: "0", output_per_million: "0.125" };
  const prices = { ...base, input_per_million: 0, output_per_million: 0.125 };
  const drafts = { custom: draft };
  assert.deepEqual(toSettings(draft), prices);
  assert.deepEqual(modelOverrides(drafts), [{ model_hash: "custom", ...prices }]);
  delete drafts.custom;
  assert.deepEqual(modelOverrides(drafts), []);
});
