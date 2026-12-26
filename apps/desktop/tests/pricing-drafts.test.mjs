import assert from "node:assert/strict";
import { test } from "node:test";
import { modelOverrides, overrideDrafts, rebasePricingDraft, toDraft, toSettings } from "../src/features/settings/pricingDrafts.ts";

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


test("rebasing a pricing edit keeps independent refreshed global fields and overrides", () => {
  const before = { global: toDraft(base), models: overrideDrafts([custom]) };
  const local = { global: { ...before.global, cache_read_per_million: "0" },
    models: { custom: { ...before.models.custom, output_per_million: "30" } } };
  const latest = { global: toDraft({ ...base, input_per_million: 9 }),
    models: overrideDrafts([{ ...custom, input_per_million: 20 }, { ...custom, model_hash: "other" }]) };
  const rebased = rebasePricingDraft(before, local, latest);
  assert.deepEqual(toSettings(rebased.global), { ...base, input_per_million: 9, cache_read_per_million: 0 });
  assert.deepEqual(modelOverrides(rebased.models), [{ ...custom, input_per_million: 20, output_per_million: 30 }, { ...custom, model_hash: "other" }]);
});

test("rebasing retains explicit clear and intentional newly pinned override", () => {
  const old = { global: toDraft(base), models: overrideDrafts([custom]) };
  const local = { global: old.global, models: { inherited: toDraft(base) } };
  const latest = { global: toDraft({ ...base, input_per_million: 7 }), models: overrideDrafts([{ ...custom, input_per_million: 18 }]) };
  assert.deepEqual(modelOverrides(rebasePricingDraft(old, local, latest).models), [{ model_hash: "inherited", ...base }]);
});

test("rebasing does not recreate an untouched override deleted by a refresh", () => {
  const old = { global: toDraft(base), models: overrideDrafts([custom]) };
  assert.deepEqual(rebasePricingDraft(old, old, { global: old.global, models: {} }).models, {});
  const edited = { global: old.global, models: { custom: { ...old.models.custom, output_per_million: "40" } } };
  assert.deepEqual(modelOverrides(rebasePricingDraft(old, edited, { global: old.global, models: {} }).models), [{ ...custom, output_per_million: 40 }]);
});

test("rebasing retains invalid draft input but ignores a formatting-only unchanged price", () => {
  const old = { global: toDraft(base), models: {} };
  const edited = { global: { ...old.global, input_per_million: "5.0", output_per_million: "" }, models: {} };
  assert.equal(rebasePricingDraft(old, edited, old).global.input_per_million, "5.0");
  const latest = { global: toDraft({ ...base, input_per_million: 7 }), models: {} };
  const rebased = rebasePricingDraft(old, edited, latest);
  assert.equal(rebased.global.input_per_million, "7");
  assert.equal(rebased.global.output_per_million, "");
  assert.throws(() => toSettings(rebased.global), /必须是非负数/);
});
