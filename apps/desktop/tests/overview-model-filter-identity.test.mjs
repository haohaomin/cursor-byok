import assert from "node:assert/strict";
import { test } from "node:test";
import { distinguishOverviewModelFilterChoices as distinguish } from "../src/features/home/overview/overviewModelFilterIdentity.ts";

const make = (mode = "distinct") => {
  const options = [
    { value: "a", label: "Synthetic shared", group: "Route", iconSrc: "a-icon" },
    { value: "b", label: "Synthetic shared", group: "Route", iconSrc: "b-icon" },
    { value: "c", label: "Synthetic shared", group: "Other" },
    { value: "d", label: "Synthetic unique", group: "Route" },
    { value: "e", label: (mode === "same" ? "#1" : "alpha") + " · Synthetic shared", group: "Route" },
    { value: "alias", label: "Alias", group: "Routes" },
    { value: "plugin", label: "Plugin", group: "Route" },
    { value: "history", label: "History", group: "Route" },
  ];
  const models = options.slice(0, 5).map((option, index) => ({
    model_hash: option.value,
    model_id: [mode === "same" ? "same" : "alpha", mode === "same" ? "same" : "beta", "gamma", "delta", "epsilon"][index],
  }));
  return { options, models };
};

test("ordinary IDs distinguish colliding choices without taking a literal label", () => {
  const { options, models } = make();
  const before = structuredClone(options);
  const result = distinguish(options, models);
  assert.equal(result[0].label, "alpha.1 · Synthetic shared");
  assert.equal(result[1].label, "beta · Synthetic shared");
  assert.deepEqual(result.slice(2), options.slice(2));
  assert.deepEqual(options, before);
  assert.deepEqual(result.map(({ label, ...rest }) => rest), options.map(({ label, ...rest }) => rest));
});

test("repeated ID uses catalogue position and reserves literal prefixes", () => {
  const { options, models } = make("same");
  const result = distinguish(options, models);
  assert.equal(result[0].label, "#1.1 · Synthetic shared");
  assert.equal(result[1].label, "#2 · Synthetic shared");
  assert.deepEqual(distinguish(options, models), result);
  assert.deepEqual(result.slice(2), options.slice(2));
});

test("same display in a different actual group alone is unchanged", () => {
  const { options, models } = make();
  const distinctGroups = [options[0], options[2], ...options.slice(3)];
  const result = distinguish(distinctGroups, models);
  assert.deepEqual(result, distinctGroups);
  result.forEach((option, index) => assert.equal(option, distinctGroups[index]));
});

test("unsafe identifier forms use safe catalogue positions, not raw fields", () => {
  const { options, models } = make();
  for (const id of ["https://example.invalid/model", "sk-fictional-key", "ｓｋ-fictional-key", "6d7e8f90a1b2c3d4", "opaqueIdentifierOfLongLength", "www.example.invalid"]) {
    const next = models.map((model, index) => index === 0 ? { ...model, model_id: id } : model);
    const result = distinguish(options, next);
    assert.equal(result[0].label, "#1 · Synthetic shared");
    assert.equal(result[1].label, "beta · Synthetic shared");
    assert.ok(!result[0].label.includes(id));
  }
});

test("normalized visible duplicate labels get distinct prefixes, preserve literal chain", () => {
  const { options, models } = make();
  const input = options.map((option, index) => index === 1 ? { ...option, label: "Synthetic  shared" } : option);
  input.push({ value: "plugin-literal", label: "ALPHA.1 · Different literal", group: "Route" });
  const result = distinguish(input, models);
  assert.equal(result[0].label, "alpha.2 · Synthetic shared");
  assert.equal(result[1].label, "beta · Synthetic  shared");
  assert.equal(result.at(-1), input.at(-1));
});

test("shared leading public ID cue has a short visible catalogue position while retaining full safe IDs", () => {
  for (const [first, second] of [
    ["enterprise-large.v2-fast", "enterprise-large.v2-slow"],
    ["企业级高性能文本分析与多模态推理模型.V1A", "企业级高性能文本分析与多模态推理模型.V1B"],
  ]) {
    const { options, models } = make();
    const input = [...options, { value: "plugin-literal", label: "#1 · Unchanged literal", group: "Route" }];
    const catalog = models.map((model, index) => index === 0 ? { ...model, model_id: first } :
      index === 1 ? { ...model, model_id: second } : model);
    const result = distinguish(input, catalog);
    assert.equal(result[0].label, "#1.1 · " + first + " · Synthetic shared");
    assert.equal(result[1].label, "#2 · " + second + " · Synthetic shared");
    assert.deepEqual(result.slice(2), input.slice(2));
    assert.deepEqual(result.map(({ label, ...rest }) => rest), input.map(({ label, ...rest }) => rest));
    assert.deepEqual(distinguish(input, catalog), result);
  }
});
