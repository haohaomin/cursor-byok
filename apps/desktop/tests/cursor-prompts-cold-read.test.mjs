import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Children, Fragment, createElement } from "react";
import { transformWithOxc } from "vite";
import { createCursorPromptDraft, rebaseCursorPromptDraft } from "../src/features/settings/cursorPromptDraftRebase.ts";

const root = new URL("../src/features/settings/", import.meta.url);
async function load(name, exported, dependencies) {
  const src = await readFile(new URL(name, root), "utf8");
  const { code } = await transformWithOxc(src, name, { jsx: { runtime: "classic", pragma: "element", pragmaFrag: "fragment" } });
  const script = code.replace(/^import [^;]+;\s*$/gm, "").replace(/^export function /gm, "function ");
  return Function("element", "fragment", "t", ...Object.keys(dependencies), script + "\nreturn " + exported)(
    createElement, Fragment, source => source, ...Object.values(dependencies)
  );
}

// Explicit hook scheduling and leaf controls are substitutes. Each test runs
// the real CursorPromptsCard render and useCursorPrompts async handlers.
function hookFixture() {
  const slots = [];
  const passive = [];
  let index = 0;
  const same = (prev, next) => prev?.length === next.length && next.every((v, i) => Object.is(v, prev[i]));
  const useState = initial => {
    const i = index++;
    if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
    return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
  };
  const useCallback = (fn, deps) => {
    const i = index++;
    if (!same(slots[i]?.deps, deps)) slots[i] = { deps, fn };
    return slots[i].fn;
  };
  const effect = queue => (fn, deps) => {
    const i = index++;
    const previous = slots[i];
    if (!same(previous?.deps, deps)) {
      const record = slots[i] = { deps, dispose: undefined };
      queue.push(() => { previous?.dispose?.(); record.dispose = fn(); });
    }
  };
  return {
    useState, useCallback, useEffect: effect(passive), useLayoutEffect: effect(passive),
    useKeepAliveContext: () => ({ active: true }), useRef: current => useState({ current })[0],
    useId: () => useState("fixture-current-document-description")[0],
    render(Card) { index = 0; const tree = Card(); for (const runEffect of passive.splice(0)) runEffect(); return tree; },
    unmount() { for (const slot of slots) slot?.dispose?.(); }
  };
}
const all = node => node?.props ? [node, ...Children.toArray(node.props.children).flatMap(all)] : [];
const flush = () => new Promise(done => setImmediate(done));
const value = enabled => ({
  settings: { enabled, common_prefix: "Synthetic prefix", modes: {} },
  defaults: { agent: "Synthetic default document" }, max_document_bytes: 65536
});
async function fixture() {
  const hooks = hookFixture(), reads = [], unexpected = [], messages = [];
  const message = text => messages.push(text);
  const api = new Proxy({}, { get(_, method) {
    if (method !== "cursorPrompts") { unexpected.push(method); throw new Error("Only synthetic prompt GET is allowed"); }
    return () => new Promise((resolve, reject) => reads.push({ resolve, reject }));
  }});
  const useCursorPrompts = await load("useCursorPrompts.ts", "useCursorPrompts", {
    ...hooks, api, useMessage: () => message, createCursorPromptDraft, rebaseCursorPromptDraft
  });
  const leaves = Object.fromEntries(["Button", "Modal", "Select", "Switch", "TitledCard"].map(name => [name, () => null]));
  const page = await load("CursorPromptsCard.tsx", "CursorPromptsCard", {
    ...leaves, useCursorPrompts, useState: hooks.useState, useId: hooks.useId, useRef: hooks.useRef,
    useLayoutEffect: hooks.useLayoutEffect, styles: {}
  });
  const render = () => {
    const [card, dialog] = hooks.render(page).props.children;
    const status = all(card).find(node => node.type === "span");
    return { card, dialog, status, action: card.props.action, editor: all(dialog).find(node => node.type === "textarea") };
  };
  return { render, reads, messages, unexpected, unmount: hooks.unmount };
}

test("a failed first prompt GET stops the loading label; retry opens only the confirmed document", async () => {
  const f = await fixture();
  try {
    const initial = f.render();
    assert.equal(initial.status.props.children, "加载中…");
    assert.equal(initial.action.props.disabled, true);
    assert.equal(initial.dialog.props.open, false);
    assert.equal(f.reads.length, 1);
    f.reads[0].reject(new Error("Synthetic first prompt GET failed"));
    await flush();
    const failed = f.render();
    assert.equal(failed.action.props.disabled, false);
    assert.equal(failed.action.props.children, "编辑提示词");
    assert.equal(failed.dialog.props.open, false);
    failed.action.props.onClick();
    assert.equal(f.reads.length, 2, "one explicit retry must issue one additional synthetic read");
    const retrying = f.render();
    assert.equal(retrying.action.props.disabled, true);
    assert.equal(retrying.dialog.props.open, false);
    f.reads[1].resolve(value(false));
    await flush();
    const ready = f.render();
    assert.equal(ready.dialog.props.open, true);
    assert.equal(ready.editor.props.value, "Synthetic default document");
    ready.dialog.props.onClose();
    assert.equal(f.render().dialog.props.open, false);
    assert.deepEqual(f.messages, ["Synthetic first prompt GET failed"]);
    assert.deepEqual(f.unexpected, []);
    assert.equal(f.reads.length, 2);
    assert.equal(failed.status.props.children, "来源不可用", "the first GET settled with an error, not an endless spinner");
    assert.equal(retrying.status.props.children, "加载中…");
    assert.equal(ready.status.props.children, "使用默认提示词");
    assert.equal(failed.status.props.role, "status");
  } finally { f.unmount(); }
});

test("a failed editor refresh does not discard an already confirmed prompt mode", async () => {
  const f = await fixture();
  try {
    f.render();
    f.reads[0].resolve(value(true));
    await flush();
    const ready = f.render();
    assert.equal(ready.status.props.children, "自定义注入已启用");
    ready.action.props.onClick();
    assert.equal(f.render().status.props.children, "自定义注入已启用");
    assert.equal(f.reads.length, 2);
    f.reads[1].reject(new Error("Synthetic editor GET failed"));
    await flush();
    const failed = f.render();
    assert.equal(failed.status.props.children, "自定义注入已启用");
    assert.equal(failed.dialog.props.open, false);
    assert.equal(failed.action.props.disabled, false);
    assert.deepEqual(f.messages, ["Synthetic editor GET failed"]);
    assert.deepEqual(f.unexpected, []);
    assert.equal(f.reads.length, 2);
    assert.deepEqual(f.unexpected, []);
  } finally { f.unmount(); }
});

test("a confirmed default first read is not mistaken for an unavailable source", async () => {
  const f = await fixture();
  try {
    const initial = f.render();
    assert.equal(initial.status.props.children, "加载中…");
    assert.equal(initial.action.props.disabled, true);
    f.reads[0].resolve(value(false));
    await flush();
    const ready = f.render();
    assert.equal(ready.status.props.children, "使用默认提示词");
    assert.equal(ready.action.props.disabled, false);
    assert.equal(ready.dialog.props.open, false);
    assert.equal(f.reads.length, 1);
    assert.deepEqual(f.messages, []);
    assert.deepEqual(f.unexpected, []);
  } finally { f.unmount(); }
});
