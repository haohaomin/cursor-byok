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
