import assert from "node:assert/strict";
import {test} from "node:test";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";

const require=createRequire(import.meta.url);
const {Children,Fragment:fragment,createElement:el}=require("react");
const {transformWithOxc}=require("vite");
const file=new URL("../src/features/models/channels/useChannelControls.tsx",import.meta.url);
const original=await readFile(file,"utf8");
const {code}=await transformWithOxc(original,file.pathname,{jsx:{runtime:"classic",pragma:"el",pragmaFrag:"fragment"}});
const body=code.replace(/^import [^;]+;\s*$/gm,"").replace(/^export (?=(?:const|function|class)\b)/gm,"");
assert.doesNotMatch(body,/^(?:import|export)\s/m);
const walk=node=>node?.props?[node,...Children.toArray(node.props.children).flatMap(walk)]:[];
const demand=xs=>{assert.equal(xs.length,1);return xs[0];};
const stub=()=>null;
const [Modal,ModelSelect,Select,FormField,DestructiveConfirm,ChannelEditor]=Array.from({length:6},()=>stub.bind(null));
const forbid=()=>assert.fail("outside the fake move and its confirmation");
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const copy=xs=>[...xs];
const A={model_hash:"A",display_name:"A",type:"openai",created_at_ms:100};
const B={model_hash:"B",display_name:"B",type:"openai",created_at_ms:200};
const A2={...A,created_at_ms:300};
function deferred(){
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}

function fixture(){
  const state=[],calls=[],readbacks=[],notices=[];
  let ix=0;
  function render(fn){ix=0;return fn();}
  function useState(initial){
    const n=ix++;
    if(!(n in state)) state[n]=typeof initial==="function"?initial():initial;
    return [state[n],next=>{state[n]=typeof next==="function"?next(state[n]):next;}];
  }
  const status={models:[A,B],modelChannels:{channels:[{id:"alpha",name:"Alpha"},{id:"beta",name:"Beta"}],
    selection:{mode:"all"}},cursorBusy:false,error:null};
  const appStore={
    getSnapshot:()=>status,
    async changeChannels(task){
      status.cursorBusy=true;status.error=null;
      try{
        await task();
        const read=deferred();readbacks.push(read);
        await read.promise;return {error:null};
      }catch(error){
        status.error=error.message;return {error:error.message};
      }finally{
        status.cursorBusy=false;
      }
    },
  };
  const api=new Proxy({
    moveChannelModels(channel,hashes){
      const op=deferred();calls.push({...op,body:{channel,hashes:copy(hashes)},originalArgument:hashes});
      return op.promise;
    },
  },{get:(o,k)=>Object.hasOwn(o,k)?o[k]:forbid});
  const deps={
    el,fragment,useState,useId:()=>"move-target-test-hint",useMemo:compute=>compute(),useEffect:effect=>effect(),useLayoutEffect:effect=>effect(),useRef:x=>useState(()=>({current:x}))[0],api,appStore,useAppStore:()=>status,
    useMessage:()=>m=>notices.push(m),ModelSelect,Select,FormField,Modal,ChannelEditor,DestructiveConfirm,
    emptyChannelDraft:forbid,channelInput:forbid,modelProviderName:()=>"fake",
    t:(s,d={})=>s.replace(/\{(\w+)\}/g,(_,k)=>d[k]),styles:{},
  };
  const run=Function(...Object.keys(deps),body+"\nreturn useChannelControls")(...Object.values(deps));
  const controls=()=>render(run);
  function view(){
    const dialog=demand(walk(controls().dialogs).filter(x=>x.type===Modal&&x.props.title==="移动模型"));
    assert.equal(dialog.props.unmountOnHide,true);
    return {dialog:dialog.props, model:walk(dialog).find(x=>x.type===ModelSelect),
      target:walk(dialog).find(x=>x.type===Select&&x.props.ariaLabel==="目标渠道")};
  }
  function begin(){
    controls().move(A);
    view().target.props.onChange("alpha");
    const f=view();
    assert.deepEqual(f.model.props.value,["A"]);assert.equal(f.target.props.value,"alpha");
    return f;
  }
  async function fail(index){
    calls[index].reject(new Error("fake 503"));await flush();
  }
  function publishModels(models){status.models=[...models];}
  return {controls,view,begin,fail,calls,readbacks,notices,publishModels};
}
const originalBody={channel:"alpha",hashes:["A"]};

test("a late failure retries the initial models and target, not changes submitted during the pending window",async()=>{
  const f=fixture();const before=f.begin();before.dialog.onSubmit();
  before.model.props.onChange(["A","B"]);
  f.view().target.props.onChange("beta");
  await f.fail(0);
  const unlocked=f.view();
  assert.equal(unlocked.dialog.busy,false);
  unlocked.dialog.onSubmit();
  f.calls[1].resolve();await flush();
  assert.equal(f.view().dialog.open,true,"keep the same dialog through confirmation readback");
  f.readbacks[0].resolve();await flush();
  assert.equal(f.view().dialog.open,false);
  assert.deepEqual(f.calls.map(c=>c.body),[originalBody,originalBody]);
  assert.deepEqual(f.notices,["fake 503"]);
});

test("the pending window replaces both local pickers and rejects retained fast duplicate callbacks",async()=>{
  const f=fixture();const before=f.begin();const mutable=["A"];before.model.props.onChange(mutable);
  const ready=f.view();
  ready.dialog.onSubmit();ready.dialog.onSubmit();
  const pending=f.view();
  ready.dialog.onClose();f.controls().move(B);
  mutable.push("B");
  const stillOpen=f.view();
  const snapshot=f.calls[0].originalArgument.slice();
  const count=f.calls.length;
  for(const call of f.calls) call.reject(new Error("fake 503"));
  await flush();
  assert.equal(count,1,"even the previous submit closure cannot issue a second move");
  assert.deepEqual(snapshot,["A"],"the submitted array is an owned copy");
  assert.equal(stillOpen.dialog.open,true);
  assert.equal(pending.dialog.busy,true);
  assert.notEqual(pending.model.key,ready.model.key,"dispose the old model-picker instance");
  assert.notEqual(pending.target.key,ready.target.key,"dispose the old target-picker instance");
  assert.equal(pending.model.props.disabled,true);
  assert.deepEqual(pending.model.props.value,[],"no old clear-selection affordance");
  assert.equal(pending.model.props.emptyLabel,"已选 1 项");
  assert.equal(pending.target.props.disabled,true);
  assert.equal(pending.target.props.value,"alpha");
  assert.deepEqual(f.view().model.props.value,["A"]);
});

test("during delayed successful readback, old edit and close callbacks cannot replace the submitted draft",async()=>{
  const f=fixture();const before=f.begin();before.dialog.onSubmit();
  f.calls[0].resolve();await flush();
  assert.equal(f.readbacks.length,1);
  assert.equal(f.view().dialog.busy,true);
  before.model.props.onChange(["B"]);
  before.target.props.onChange("beta");
  before.dialog.onClose();
  assert.equal(f.view().dialog.open,true);
  assert.equal(f.view().target.props.value,"alpha");
  f.readbacks[0].resolve();await flush();
  assert.equal(f.view().dialog.open,false);
  assert.deepEqual(f.calls.map(c=>c.body),[originalBody]);
});

test("after failure the user can intentionally edit models and target before a new manual move",async()=>{
  const f=fixture();f.begin().dialog.onSubmit();await f.fail(0);
  const open=f.view();assert.equal(open.dialog.busy,false);
  assert.notEqual(open.model.props.disabled,true);
  assert.notEqual(open.target.props.disabled,true);
  open.model.props.onChange(["A","B"]);
  f.view().target.props.onChange("beta");f.view().dialog.onSubmit();
  assert.deepEqual(f.calls.map(c=>c.body),[originalBody,{channel:"beta",hashes:["A","B"]}]);
  await f.fail(1);
  f.view().dialog.onClose();
  assert.equal(f.view().dialog.open,false);
});

test("cancel while idle leaves the next move blank and empty selection cannot submit",()=>{
  const f=fixture();f.begin().dialog.onClose();
  f.controls().move();
  assert.deepEqual(f.view().model.props.value,[]);
  assert.equal(f.view().target.props.value,"");
  f.view().dialog.onSubmit();assert.deepEqual(f.calls,[]);
});

test("a stale row opener cannot authorize a recreated same-hash source",()=>{
  const f=fixture();
  f.publishModels([A2,B]);
  f.controls().move(A); // retained old row callback, not current A2
  const stale=f.view();
  assert.deepEqual(stale.model.props.value,[]);
  assert.equal(stale.dialog.submitDisabled,true);
  stale.dialog.onSubmit();
  assert.deepEqual(f.calls,[]);
  stale.dialog.onClose();
  f.controls().move(A2); // explicit current row
  assert.deepEqual(f.view().model.props.value,["A"]);
  assert.equal(f.view().dialog.submitDisabled,false);
  f.view().dialog.onClose();
});

test("a stale whole-list picker callback adding B must not rebind selected A to its replacement",async()=>{
  const f=fixture(), before=f.begin();
  // A remained selected in the actual prior rendered picker.
  f.publishModels([A2,B]);
  before.model.props.onChange(["A","B"]);
  const pruned=f.view();
  assert.deepEqual(pruned.model.props.value,["B"]);
  assert.equal(pruned.target.props.value,"alpha");
  assert.equal(pruned.dialog.submitDisabled,false);
  assert.deepEqual(f.calls,[],"no automatic movement after pruning");
  // Only now does a user explicitly submit B from the current review.
  pruned.dialog.onSubmit();
  assert.deepEqual(f.calls.map(c=>c.body),[{channel:"alpha",hashes:["B"]}]);
  await f.fail(0);
  assert.deepEqual(f.view().model.props.value,["B"]);
});

test("stale submit closure must not move an unreviewed subset before fresh confirmation",async()=>{
  const f=fixture();
  f.begin().model.props.onChange(["A","B"]);
  const stale=f.view();
  assert.deepEqual(stale.model.props.value,["A","B"]);
  f.publishModels([A2,B]); // accepted after render, before click handler
  stale.dialog.onSubmit();
  assert.deepEqual(f.calls,[],"must not silently submit B-only");
  const fresh=f.view();
  assert.deepEqual(fresh.model.props.value,["B"]);
  assert.equal(fresh.target.props.value,"alpha");
  assert.equal(fresh.dialog.submitDisabled,false);
  fresh.dialog.onSubmit();
  assert.deepEqual(f.calls.map(c=>c.body),[{channel:"alpha",hashes:["B"]}]);
  await f.fail(0);
});

test("a current visibly deselected replacement may be explicitly reselected",async()=>{
  const f=fixture();
  f.begin();
  f.publishModels([A2,B]);
  const gone=f.view();
  assert.deepEqual(gone.model.props.value,[]);
  assert.equal(gone.dialog.submitDisabled,true);
  assert.equal(gone.target.props.value,"alpha");
  assert.deepEqual(f.calls,[]);
  // This callback arises after the old selected entry has visibly retired.
  gone.model.props.onChange(["A"]);
  const current=f.view();
  assert.deepEqual(current.model.props.value,["A"]);
  assert.equal(current.target.props.value,"alpha");
  assert.equal(current.dialog.submitDisabled,false);
  current.dialog.onSubmit();
  assert.deepEqual(f.calls.map(c=>c.body),[{channel:"alpha",hashes:["A"]}]);
  await f.fail(0);
});

test("a pending reviewed request stays immutable; failed receipt retires only changed sources",async()=>{
  const f=fixture();
  f.begin().model.props.onChange(["A","B"]);
  const before=f.view();
  before.dialog.onSubmit();
  assert.deepEqual(f.calls.map(c=>c.body),[{channel:"alpha",hashes:["A","B"]}]);
  f.publishModels([A2,B]);
  const pending=f.view();
  assert.equal(pending.dialog.busy,true);
  assert.equal(pending.model.props.disabled,true);
  assert.equal(pending.target.props.disabled,true);
  // Old callbacks cannot alter the frozen submitted request.
  before.model.props.onChange(["A"]);
  before.target.props.onChange("beta");
  before.dialog.onSubmit();
  assert.deepEqual(f.calls.map(c=>c.body),[{channel:"alpha",hashes:["A","B"]}]);
  await f.fail(0);
  const after=f.view();
  assert.equal(after.dialog.busy,false);
  assert.deepEqual(after.model.props.value,["B"]);
  assert.equal(after.target.props.value,"alpha");
  assert.equal(f.calls.length,1,"no automatic resubmit");
  after.dialog.onSubmit();
  assert.deepEqual(f.calls.map(c=>c.body),[
    {channel:"alpha",hashes:["A","B"]},
    {channel:"alpha",hashes:["B"]},
  ]);
  await f.fail(1);
});
