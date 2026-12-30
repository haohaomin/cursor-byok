import assert from "node:assert/strict";
import { test } from "node:test";
import { createCursorPromptDraft, rebaseCursorPromptDraft } from "../src/features/settings/cursorPromptDraftRebase.ts";

const s = (modes = { agent: "old-agent", ask: "old-ask", plan: "plan" }, common_prefix = "prefix", enabled = false) =>
  ({ enabled, common_prefix, modes });
const local = (initial, draft) => ({ ...createCursorPromptDraft(initial), draft });
const merge = (initial, draft, latest) => rebaseCursorPromptDraft(local(initial, draft), latest);

test("new session and its rebases do not alias or mutate any supplied settings", () => {
  const initial = s();
  const latest = s({ ...initial.modes, ask: "remote-ask" });
  Object.freeze(initial.modes); Object.freeze(initial);
  Object.freeze(latest.modes); Object.freeze(latest);
  const session = createCursorPromptDraft(initial);
  assert.notEqual(session.base, initial);
  assert.notEqual(session.draft, initial);
  assert.notEqual(session.base.modes, session.draft.modes);
  Object.freeze(session.base.modes); Object.freeze(session.base);
  Object.freeze(session.draft.modes); Object.freeze(session.draft);
  const result = rebaseCursorPromptDraft(session, latest);
  assert.deepEqual(result.draft, latest);
  assert.deepEqual(result.base, latest);
  assert.notEqual(result.base.modes, latest.modes);
  assert.notEqual(result.draft.modes, latest.modes);
  assert.notEqual(result.base.modes, result.draft.modes);
  assert.equal(initial.modes.ask, "old-ask");
});

test("local Agent replacement and remote Ask replacement are independent", () => {
  const initial = s();
  const draft = s({ ...initial.modes, agent: "local-agent" });
  const latest = s({ ...initial.modes, ask: "remote-ask" });
  assert.deepEqual(merge(initial, draft, latest), {
    base: latest, draft: s({ agent: "local-agent", ask: "remote-ask", plan: "plan" }),
  });
});

test("local common prefix and remote Agent document are independent", () => {
  const initial = s();
  const latest = s({ ...initial.modes, agent: "remote-agent" });
  assert.deepEqual(merge(initial, s(initial.modes, "local-prefix"), latest).draft,
    s(latest.modes, "local-prefix"));
});

test("local Agent edit and remote Ask removal omit the old Ask override", () => {
  const initial = s();
  const draft = s({ ...initial.modes, agent: "local-agent" });
  const latest = s({ agent: "old-agent", plan: "plan" });
  const result = merge(initial, draft, latest);
  assert.deepEqual(result.draft, s({ agent: "local-agent", plan: "plan" }));
  assert.equal(Object.hasOwn(result.draft.modes, "ask"), false);
});

test("an absent untouched Ask adopts a new explicitly empty override", () => {
  const initial = s({ agent: "old-agent", plan: "plan" });
  const draft = s({ ...initial.modes, agent: "local-agent" });
  const latest = s({ ...initial.modes, ask: "" });
  const result = merge(initial, draft, latest);
  assert.deepEqual(result.draft, s({ agent: "local-agent", plan: "plan", ask: "" }));
  assert.equal(Object.hasOwn(result.draft.modes, "ask"), true);
});

test("local Restore removes Agent while untouched Ask adopts the latest value", () => {
  const initial = s();
  const latest = s({ ...initial.modes, ask: "remote-ask" });
  const result = merge(initial, s({ ask: "old-ask", plan: "plan" }), latest);
  assert.deepEqual(result.draft, s({ ask: "remote-ask", plan: "plan" }));
  assert.equal(Object.hasOwn(result.draft.modes, "agent"), false);
});

test("local literal empty Agent is distinct from Restore", () => {
  const initial = s();
  const latest = s({ ...initial.modes, ask: "remote-ask" });
  const result = merge(initial, s({ ...initial.modes, agent: "" }), latest);
  assert.deepEqual(result.draft, s({ agent: "", ask: "remote-ask", plan: "plan" }));
  assert.equal(Object.hasOwn(result.draft.modes, "agent"), true);
});

test("explicit local enable and independent document edit are separate pure atoms", () => {
  // Boolean arithmetic on invented data only: no UI toggle or API invocation.
  const initial = s();
  const latest = s({ ...initial.modes, ask: "remote-ask" });
  const draft = s(initial.modes, initial.common_prefix, true);
  assert.deepEqual(merge(initial, draft, latest).draft, s(latest.modes, "prefix", true));
});

test("untouched enabled preference and common prefix follow accepted authority", () => {
  // Pure data only; no service enabling or saving operation is performed.
  const initial = s();
  const draft = s({ ...initial.modes, agent: "local-agent" });
  const latest = s(initial.modes, "remote-prefix", true);
  assert.deepEqual(merge(initial, draft, latest).draft, s(draft.modes, "remote-prefix", true));
});

test("multiple independently edited and refreshed documents are preserved", () => {
  const initial = s({ ...s().modes, debug: "old-debug" });
  const draft = s({ ...initial.modes, agent: "local-agent", debug: "local-debug" }, "local-prefix");
  const latest = s({ ...initial.modes, ask: "remote-ask", plan: "remote-plan" });
  assert.deepEqual(merge(initial,draft,latest).draft,
    s({ agent: "local-agent", ask: "remote-ask", plan: "remote-plan", debug: "local-debug" }, "local-prefix"));
});

test("unchanged remote data preserves ordinary edits exactly, including whitespace", () => {
  const initial = s();
  const draft = s({ ...initial.modes, agent: " \nlocal\t " }, " ");
  assert.deepEqual(merge(initial, draft, initial).draft, draft);
});

test("same-document convergence retires ordinary inequality against the accepted base", () => {
  const initial = s();
  const converged = s({ ...initial.modes, agent: "local-agent" });
  const first = merge(initial, converged, converged);
  assert.deepEqual(first.draft, first.base);
  const later = s({ ...converged.modes, agent: "later-remote" });
  assert.deepEqual(rebaseCursorPromptDraft(first, later).draft, later);
});

test("repeated accepted reads keep local edits and do not revive an older untouched field", () => {
  const initial = s();
  const draft = s({ ...initial.modes, agent: "local-agent" });
  const latest = s({ ...initial.modes, ask: "remote-ask" });
  const first = merge(initial, draft, latest);
  const repeated = rebaseCursorPromptDraft(first, latest);
  assert.deepEqual(repeated, first);
  // Subsequent explicit edit is defined against the newest accepted draft.
  const laterLocal = { ...repeated, draft: s({ ...repeated.draft.modes, plan: "local-plan" }) };
  const laterRemote = s({ ...latest.modes, ask: "next-remote-ask" });
  assert.deepEqual(rebaseCursorPromptDraft(laterLocal, laterRemote).draft,
    s({ agent: "local-agent", ask: "next-remote-ask", plan: "local-plan" }));
});

test("no local changes means newer accepted additions, deletions and empty values win", () => {
  const initial = s();
  const latest = s({ ask: "", debug: "new-debug" }, "");
  const result = rebaseCursorPromptDraft(createCursorPromptDraft(initial), latest);
  assert.deepEqual(result.draft, latest);
  assert.equal(Object.hasOwn(result.draft.modes, "agent"), false);
  assert.equal(Object.hasOwn(result.draft.modes, "ask"), true);
});

test("same-document divergence retains explicit local text without claiming a new conflict-resolution policy", () => {
  // This is a compatibility control for existing local edit ownership,
  // not proof of server conflict prevention or new ordinary Save semantics.
  const initial = s();
  const draft = s({ ...initial.modes, agent: "local-agent" });
  const latest = s({ ...initial.modes, agent: "remote-agent", ask: "remote-ask" });
  const result = merge(initial, draft, latest);
  assert.deepEqual(result.draft, s({ agent: "local-agent", ask: "remote-ask", plan: "plan" }));
  assert.deepEqual(result.base, latest);
});
