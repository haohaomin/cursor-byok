import assert from "node:assert/strict";
import { test } from "node:test";
import {
  currentModelChoice, modelAuthorityStamp, pluginModelAuthorityKey,
  reconcilePluginModelAuthority, retainCurrentModelChoices,
} from "../src/shared/store/pluginModelAuthority.ts";

const item=(id,enabled,modelId=id)=>({id,modelId,enabled});
const catalogue=(models,plugin="fixture.plugin",provider="fixture-provider")=>[{id:plugin,providers:[{id:provider,models}]}];
const id=(name,plugin="fixture.plugin",provider="fixture-provider")=>pluginModelAuthorityKey(plugin,provider,name);
const A=item("A",true),B=item("B",false);
const fresh=()=>reconcilePluginModelAuthority(new Map(),catalogue([A,B]));

test("metadata-only accepted snapshots preserve each model authority and independent choice",()=>{
  const original=fresh(),copy=reconcilePluginModelAuthority(original,catalogue([{...A,displayName:"renamed"}, {...B,description:"metadata"}]));
  assert.equal(copy,original);
  const choices=new Map([["A",{enabled:false,token:original.get(id("A")).token}],["B",{enabled:true,token:original.get(id("B")).token}]]);
  assert.equal(retainCurrentModelChoices("fixture.plugin","fixture-provider",[A,B],copy,choices),choices);
});

test("absence and same-id reappearance retire only that model and preserve prior immutable state",()=>{
  const original=fresh(),missing=reconcilePluginModelAuthority(original,catalogue([B]));
  const next=reconcilePluginModelAuthority(missing,catalogue([A,B]));
  assert.equal(missing.has(id("A")),false);
  assert.equal(original.has(id("A")),true);
  assert.notEqual(next.get(id("A")).token,original.get(id("A")).token);
  assert.equal(next.get(id("B")),original.get(id("B")));
  const oldA={enabled:false,token:original.get(id("A")).token},oldB={enabled:true,token:original.get(id("B")).token};
  const choices=new Map([["A",oldA],["B",oldB]]);
  assert.deepEqual([...retainCurrentModelChoices("fixture.plugin","fixture-provider",[A,B],next,choices)],[["B",oldB]]);
  assert.equal(choices.size,2);
});

test("accepted convergence then reversal cannot revive an old equal-looking choice",()=>{
  const original=fresh(),converged=reconcilePluginModelAuthority(original,catalogue([{...A,enabled:false},B]));
  const reversed=reconcilePluginModelAuthority(converged,catalogue([A,B]));
  const choices=new Map([["A",{enabled:false,token:original.get(id("A")).token}]]);
  assert.notEqual(converged.get(id("A")).token,original.get(id("A")).token);
  assert.notEqual(reversed.get(id("A")).token,converged.get(id("A")).token);
  assert.equal(currentModelChoice("fixture.plugin","fixture-provider",A,reversed,choices),undefined);
  assert.equal(currentModelChoice("fixture.plugin","fixture-provider",A,original,choices),choices.get("A"));
  assert.equal(modelAuthorityStamp("fixture.plugin","fixture-provider",A,converged),undefined);
});

test("wire identity change and independent provider/plugin namespace cannot inherit a token",()=>{
  const original=fresh(),renamed=reconcilePluginModelAuthority(original,catalogue([item("A",true,"new-wire"),B]));
  assert.notEqual(renamed.get(id("A")).token,original.get(id("A")).token);
  const expanded=reconcilePluginModelAuthority(original,[{id:"fixture.plugin",providers:[{id:"fixture-provider",models:[A,B]},{id:"other-provider",models:[A]}]},...catalogue([A],"other.plugin")]);
  assert.notEqual(expanded.get(id("A","other.plugin")).token,expanded.get(id("A")).token);
  assert.notEqual(expanded.get(id("A","fixture.plugin","other-provider")).token,expanded.get(id("A")).token);
  assert.notEqual(pluginModelAuthorityKey("a/b","c","d"),pluginModelAuthorityKey("a","b/c","d"));
});

test("a confirmed-equal choice is not pending and successful full empty directory retires all entries",()=>{
  const original=fresh(),choices=new Map([["A",{enabled:true,token:original.get(id("A")).token}]]);
  assert.equal(currentModelChoice("fixture.plugin","fixture-provider",A,original,choices),undefined);
  const empty=reconcilePluginModelAuthority(original,[]);
  assert.equal(empty.size,0);assert.equal(original.size,2);
  assert.notEqual(reconcilePluginModelAuthority(empty,catalogue([A])).get(id("A")).token,original.get(id("A")).token);
});
