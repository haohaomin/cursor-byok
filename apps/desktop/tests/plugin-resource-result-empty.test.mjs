import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createElement, Fragment, useEffect, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";

// Render the production modal markup with React's real server renderer. The
// shell/widgets are inert stand-ins; plug-in RPCs are never invoked.
const name = "PluginResourcePanels.tsx";
const source = await readFile(new URL("../src/features/plugins/" + name, import.meta.url), "utf8");
const { code } = await transformWithOxc(source, name, { jsx: { runtime: "classic", pragma: "el", pragmaFrag: "fragment" } });
const body = code.replace(/^import [^;]+;\s*$/gm, "").replace(/^export function /gm, "function ");
const t = (text, params = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(params[key]));
const deps = {
  useState, useEffect, useI18n: () => ({ locale:"zh-CN" }), styles: new Proxy({}, { get:(_, x) => String(x) }),
  pluginText: text => { assert.equal(typeof text, "string"); return text; },
  Modal: ({ title, children }) => createElement("section", { role:"dialog", "aria-label":title }, children),
  Card: ({ children, className }) => createElement("article", { className }, children),
  Button: ({ children, disabled }) => createElement("button", { disabled }, children),
  DestructiveConfirm: () => assert.fail("Confirmation must not open just by rendering a result"),
  api: new Proxy({}, { get:(_, x) => assert.fail("Unexpected plugin RPC: " + String(x)) }),
};
const Modal = Function("el", "fragment", "t", ...Object.keys(deps), body + "\nreturn ResourceActionModal")(
  createElement, Fragment, t, ...Object.values(deps)
);
const resource = { id:"synthetic-view", target:"resource", displayName:"Synthetic resource action", description:null, destructive:false, automation:null };
const cardAction = { ...resource, id:"synthetic-card-action", target:"card", displayName:"Synthetic card action", destructive:true };
const emptyResult = { title:"Synthetic report", description:null, cards:[] };
const render = options => renderToStaticMarkup(createElement(Modal, {
  action:resource, cardActions:[], result:emptyResult, busy:false, error:null,
  onClose:() => assert.fail("Render may not close the dialog"),
  onCardAction:() => assert.fail("Render may not run a card action"),
  ...options,
}));
const resetText = "没有可用的重置卡。", emptyText = "暂无数据";

test("empty generic output does not pretend the resource has reset cards", () => {
  for (const description of [null, "", " \t "]) {
    const html = render({ result:{ ...emptyResult, description } });
    assert.doesNotMatch(html, /没有可用的重置卡。/);
    assert.match(html, /role="status">暂无数据<\/span>/);
    assert.doesNotMatch(html, /class="actionCardList"/);
  }
});
test("a description-only result is useful output, not a failure or an empty card list", () => {
  const html = render({ result:{ ...emptyResult, description:"Synthetic report provided only a message" } });
  assert.match(html, /Synthetic report provided only a message/);
  assert.ok(!html.includes(resetText) && !html.includes(emptyText));
  assert.doesNotMatch(html, /class="actionCardList"/);
});
test("known card-action empty copy, displaying nonempty cards and control state are preserved", () => {
  assert.ok(render({ cardActions:[{...cardAction, id:"consume-reset-card"}] }).includes(resetText));
  const result = { ...emptyResult, cards:[
    { id:"ready", title:"Synthetic ready card", status:"available", grantedAtMs:null, expiresAtMs:null,
      fields:[{id:"summary",label:"Synthetic field",value:"example"}] },
    { id:"expired", title:"Synthetic expired card", status:"expired", grantedAtMs:null, expiresAtMs:null, fields:[] },
  ]};
  const displayOnly = render({ result });
  assert.match(displayOnly, /Synthetic ready card/);
  assert.match(displayOnly, /Synthetic field: example/);
  assert.match(displayOnly, /Synthetic expired card/);
  assert.doesNotMatch(displayOnly, /<button/);
  assert.ok(!displayOnly.includes(resetText) && !displayOnly.includes(emptyText));
  const withAction = render({ cardActions:[cardAction], result });
  assert.match(withAction, /<button>Synthetic card action<\/button>/);
  assert.match(withAction, /<button disabled="">Synthetic card action<\/button>/);
});
test("pending or failed reads never show successful empty-result copy", () => {
  const loading = render({ busy:true });
  const error = render({ error:"Synthetic result read failed" });
  assert.match(loading, /正在加载…/);
  assert.match(error, /role="alert">Synthetic result read failed/);
  for (const html of [loading,error]) assert.ok(!html.includes(resetText) && !html.includes(emptyText));
});
test("a single unrelated card action does not claim that reset cards are missing", () => {
  const html = render({ cardActions: [{...cardAction, id:"archive"}] });
  assert.ok(html.includes(emptyText) && !html.includes(resetText));
});
test("all declared card actions appear per card without reset-only empty copy", () => {
  const read = { ...cardAction, id:"inspect", displayName:"Synthetic inspect", destructive:false };
  const result = { ...emptyResult, cards:[
    { id:"ready", title:"Synthetic ready", status:"available", grantedAtMs:null, expiresAtMs:null, fields:[] },
    { id:"expired", title:"Synthetic expired", status:"expired", grantedAtMs:null, expiresAtMs:null, fields:[] },
  ]};
  for (const actions of [[read,cardAction],[cardAction,read]]) {
    const html=render({cardActions:actions,result});
    for (const label of [read.displayName,cardAction.displayName]) {
      assert.ok(html.includes(`<button>${label}</button>`));
      assert.ok(html.includes(`<button disabled="">${label}</button>`));
    }
    const empty=render({cardActions:actions});
    assert.ok(empty.includes(emptyText) && !empty.includes(resetText));
  }
});
