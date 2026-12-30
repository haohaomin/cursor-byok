import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createElement: el, Fragment: fragment, Children, isValidElement } = require("react");
const { transformWithOxc } = require("vite");

// Evaluate the actual production hook in memory on both original and candidate
// trees. No DOM/native/services and no callback is invoked.
const file = new URL("../src/features/models/channels/useChannelSections.tsx", import.meta.url);
const source = await readFile(file, "utf8");
const helper = source.includes('from "./channelMembershipGroups"')
  ? (await import(new URL("../src/features/models/channels/channelMembershipGroups.ts", import.meta.url))).groupModelsByMembership
  : undefined;
const { code } = await transformWithOxc(source, file.pathname, { jsx: { runtime: "classic", pragma: "el", pragmaFrag: "fragment" } });
const body = code.replace(/^import [^;]+;\s*$/gm, "").replace(/^export (?=(?:const|function|class)\b)/gm, "");
assert.doesNotMatch(body, /^(?:import|export)\s/m);
const forbid = () => assert.fail("Read-only presentation must not dispatch an action or set state");
const stub = () => null;
const [Card, Icon, ModelListRow, PluginModelRow] = Array.from({ length: 4 }, () => stub.bind(null));
const deps = {
  el, fragment, Card, Icon, ModelListRow, PluginModelRow, dragIcon: "fixture",
  useKeepAliveContext: () => ({ active: true }),
  useRef: current => ({ current }),
  useLayoutEffect: stub,
  useState: initial => [typeof initial === "function" ? initial() : initial, forbid],
  t: (s, vars = {}) => s.replace(/\{(\w+)\}/g, (_, key) => String(vars[key])),
  styles: {}, groupModelsByMembership: helper,
};
const useChannelSections = Function(...Object.keys(deps), body + "\nreturn useChannelSections;")(...Object.values(deps));

function modelRows(node) {
  if (!isValidElement(node)) return [];
  return [...(node.type === ModelListRow ? [node] : []), ...Children.toArray(node.props.children).flatMap(modelRows)];
}

function observe(ids, membership) {
  let modelReads = 0, memberReads = 0;
  const models = Object.freeze(ids.map((id, i) => Object.freeze({
    get model_hash() { modelReads++; return id; },
    display_name: "Fictional row " + i,
    model_id: "public-row-" + i,
  })));
  const channels = Object.freeze(membership.map((members, i) => {
    const list = [];
    members.forEach((hash, index) => Object.defineProperty(list, index, {
      enumerable: true, configurable: false, get() { memberReads++; return hash; },
    }));
    return Object.freeze({ id: "fixture-group-" + i, name: "Fictional group " + i, model_hashes: Object.freeze(list) });
  }));
  const catalog = Object.freeze({ channels, selection: Object.freeze({ mode: "all" }) });
  const sections = useChannelSections({
    models, catalog, pluginModels: [], disabled: false, testing: new Set(), results: new Map(), measurements: {},
    onAdd: forbid, onEditChannel: forbid, onDeleteChannel: forbid, onReasoning: forbid, onMeasure: forbid,
    onReorderChannels: forbid, onReorderModels: forbid, onEdit: forbid, onDuplicate: forbid, onDelete: forbid,
    onMove: forbid, onTest: forbid, onTestPlugin: forbid, onPluginSettings: forbid,
  });
  // Capture actual getter accesses before any test-side verification.
  const counts = { modelReads, memberReads };
  const expected = [...membership.map(members => ids.flatMap((hash, i) => members.includes(hash) ? [i] : [])),
    ids.flatMap((hash, i) => membership.some(members => members.includes(hash)) ? [] : [i])];
  let cursor = 0;
  const actual = [];
  for (let g = 0; g < expected.length; g++) {
    const id = g === membership.length ? "unassigned" : "fixture-group-" + g;
    assert.equal(sections[cursor++]?.key, "header:" + id, "channel header order");
    if (!expected[g].length) assert.equal(sections[cursor++]?.key, "empty:" + id, "same empty group");
    const rows = [];
    for (const i of expected[g]) {
      const section = sections[cursor++];
      assert.equal(section?.key, ids[i], "global catalogue order within group");
      const found = modelRows(section.content);
      assert.equal(found.length, 1);
      assert.strictEqual(found[0].props.model, models[i], "exact input row object");
      rows.push(i);
    }
    actual.push(rows);
  }
  assert.equal(cursor, sections.length, "no dropped, repeated or extra sections");
  assert.deepEqual(actual, expected);
  return { actual, ...counts };
}

test("catalogue display grouping preserves membership, order, row identity and empty groups", () => {
  const cases = [
    { ids: ["u", "b", "a", "c"], memberships: [[], ["a","b"], ["c"]], expected: [[], [1,2], [3], [0]] },
    { ids: ["a", "u", "c", "a"], memberships: [["a","a","missing"], ["c","a"], []], expected: [[0,3], [0,2,3], [], [1]] },
    { ids: ["a","b"], memberships: [], expected: [[0,1]] },
    { ids: [], memberships: [["missing"], []], expected: [[],[],[]] },
    { ids: [], memberships: [], expected: [[]] },
    { ids: ["a","b"], memberships: [["b"], ["a"]], expected: [[1],[0],[]] },
  ];
  for (const { ids, memberships, expected } of cases) {
    assert.deepEqual(observe(ids, memberships).actual, expected);
  }
});

test("catalogue rendering does not rescan all channel membership arrays for every model", () => {
  const observed = [];
  for (const [size, channelCount] of [[128, 4], [2048, 16]]) {
    const ids = Array.from({ length: size }, (_, i) => "fictional-model-" + i);
    const perChannel = size / channelCount;
    // Legal disjoint catalogues. Reverse membership order deliberately to
    // assure the real section rendering follows model order, not member order.
    const memberships = Array.from({ length: channelCount }, (_, i) =>
      ids.slice(i * perChannel, (i + 1) * perChannel).reverse());
    const { modelReads, memberReads } = observe(ids, memberships);
    observed.push({ size, channelCount, modelReads, memberReads,
      memberBudget: 2 * size, modelBudget: 8 * size });
  }
  console.log("CATALOGUE-GROUPING-READ-COUNTS", JSON.stringify(observed));
  // Distinguish source work, not machine timing. Full hook also reads model
  // identities for row keys/actions, so its bounded model budget is generous.
  for (const item of observed) {
    assert.ok(item.memberReads <= item.memberBudget, "Membership scan not linear: " + JSON.stringify(item));
    assert.ok(item.modelReads <= item.modelBudget, "Model identity scan not linear: " + JSON.stringify(item));
  }
});
