import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {test} from "node:test";
import {currentModelChoice,modelAuthorityStamp,pluginModelAuthorityKey,reconcilePluginModelAuthority,retainCurrentModelChoices} from "../src/shared/store/pluginModelAuthority.ts";
const require=createRequire(import.meta.url);
const {Children,Fragment:fragment,createElement:el}=require("react");
const {transformWithOxc}=require("vite");
const src=new URL("../src/",import.meta.url);

async function lexical(path,results){
  const text=await readFile(new URL(path,src),"utf8");
  const {code}=await transformWithOxc(text,path,{jsx:{runtime:"classic",pragma:"el",pragmaFrag:"fragment"}});
  const body=code.replace(/^import [^;]+;\s*$/gm,"").replace(/^export (?=(?:const|function|class)\b)/gm,"");
  assert.doesNotMatch(body,/^(?:import|export)\s/m);
  return deps=>Function("el","fragment",...Object.keys(deps),body+"\nreturn "+results)(el,fragment,...Object.values(deps));
}
const style=Object.freeze({});
const load=await lexical("features/plugins/PluginResourcePanels.tsx","({PluginSettingsPanel,ProviderRow,ModelManagementModal})");
const Switch=(await lexical("shared/ui/Switch.tsx","Switch"))({styles:style});
const Button=(await lexical("shared/ui/Button.tsx","Button"))({controls:style});
const placeholder=()=>null;
const Modal=placeholder.bind(null);
const rejected=()=>assert.fail("unexpected real service, account action, timer, or write");
const walk=node=>node?.props?[node,...Children.toArray(node.props.children).flatMap(walk)]:[];
const one=(nodes)=>{assert.equal(nodes.length,1);return nodes[0];};
const flush=()=>new Promise(done=>setImmediate(done));
const item=(id,enabled)=>({id,modelId:"request-"+id,displayName:id,enabled});
const p=(id,models)=>({id,displayName:id,providerType:"fake",hasModels:true,configured:true,models});

function hooks(){
  const values=[],effects=new Map(),pending=[];
  let k=0;
  const same=(prev,deps)=>prev?.length===deps.length&&deps.every((value,i)=>Object.is(value,prev[i]));
  const bindings={
    useState(initial){
      const n=k++;
      if(!(n in values)) values[n]=typeof initial==="function"?initial():initial;
      return [values[n],next=>{values[n]=typeof next==="function"?next(values[n]):next;}];
    },
    useRef(initial){
      const n=k++;
      if(!(n in values)) values[n]={current:initial};
      return values[n];
    },
    useEffect(run,deps){
      const n=k++,old=effects.get(n);
      if(same(old?.deps,deps)) return;
      const next={deps,cleanup:undefined};
      effects.set(n,next);
      pending.push(()=>{old?.cleanup?.();next.cleanup=run();});
    },
  };
  return {
    bindings, render(fn){k=0;return fn();},
    flush(){for(const run of pending.splice(0)) run();},
  };
}

function fixture(){
  let catalogue=[
    p("P",[item("A",false),item("B",true)]),
    p("Q",[item("A",true),item("B",false)]),
  ];
  const pluginProviderPresenceKey=(plugin,provider)=>JSON.stringify([plugin,provider]);
  const pluginProviderPresence=new Map(catalogue.map(provider=>[pluginProviderPresenceKey("fixture-plugin",provider.id),Symbol()]));
  const plugins=()=>[{id:"fixture-plugin",providers:catalogue,resources:[]}];
  let pluginModelAuthority=reconcilePluginModelAuthority(new Map(),plugins());
  const providerSnapshot=()=>({plugins:plugins(),pluginProviderPresence,pluginModelAuthority});
  const operations=[];
  let receiveSaveRead,holdWriteModel,finishHeldWrite;
  const api=new Proxy({
    async setPluginModelEnabled(plugin,provider,model,enabled) {
      operations.push(["fake-write",plugin,provider,model,enabled]);
      if(model===holdWriteModel){
        holdWriteModel=undefined;
        await new Promise(done=>{finishHeldWrite=done;});
      }
    },
  },{get:(obj,attr)=>Object.hasOwn(obj,attr)?obj[attr]:rejected});
  const appStore={
    getSnapshot:providerSnapshot,
    refreshPlugins(){
      operations.push(["fake-confirmed-read"]);
      return new Promise(done=>{receiveSaveRead=done;});
    },
  };
  const noResources=()=>({refresh:rejected,pending:null,errors:[]});
  const base={api,appStore,pluginProviderPresenceKey,useAppStore:providerSnapshot,currentModelChoice,modelAuthorityStamp,pluginModelAuthorityKey,retainCurrentModelChoices,
    Modal,Button,Switch,styles:style,useResourceRefresh:noResources,useI18n:()=>({locale:"en-US"}),
    Card:placeholder,DestructiveConfirm:placeholder,pluginText:x=>x,t:(x,args={})=>x.replace(/\{(\w+)\}/g,(_,k)=>args[k])};
  const parent=hooks();
  const Panel=load({...base,...parent.bindings});
  let child,bundle,childKey;
  function readBoard(){
    const node=parent.render(()=>Panel.PluginSettingsPanel({plugin:{id:"fixture-plugin",providers:catalogue,resources:[]}}));
    parent.flush();return walk(node);
  }
  function modal(){
    const nodes=readBoard().filter(x=>x.type===Panel.ModelManagementModal);
    if(nodes.length===0){child=undefined;return null;}
    const props=one(nodes);
    if(!child||childKey!==props.key){child=hooks();bundle=load({...base,...child.bindings});childKey=props.key;}
    // Render the actual callback output again after the passive snapshot effect.
    child.render(()=>bundle.ModelManagementModal(props.props));
    child.flush();
    return child.render(()=>bundle.ModelManagementModal(props.props));
  }
  function models(){
    const tree=modal();assert(tree);
    return Object.fromEntries(walk(tree).filter(x=>x.type===Switch).map(node=>{
      const control=Switch(node.props);
      return [control.props["aria-label"].slice("启用 ".length),control.props["aria-checked"]];
    }));
  }
  function open(id){
    const row=one(readBoard().filter(x=>x.type===Panel.ProviderRow&&x.props.provider.id===id));
    const button=Button(one(walk(Panel.ProviderRow(row.props)).filter(n=>n.type===Button&&n.props.children==="模型管理")).props);
    assert.notEqual(button.props.disabled,true);button.props.onClick({currentTarget:{closest:()=>null}});assert(modal());
  }
  function toggle(id){
    const tree=modal();assert(tree);
    const control=Switch(one(walk(tree).filter(x=>x.type===Switch&&x.props.label==="启用 "+id)).props);
    assert.notEqual(control.props.disabled,true);control.props.onClick({defaultPrevented:false});
  }
  function project(models,id="P"){
    catalogue=catalogue.map(x=>x.id===id?p(id,models):x);
    pluginModelAuthority=reconcilePluginModelAuthority(pluginModelAuthority,plugins());
  }
  function poll(models){project(models);return f.models();}
  function press(text){
    const button=Button(one(walk(modal()).filter(x=>x.type===Button&&x.props.children===text)).props);
    assert.notEqual(button.props.disabled,true);button.props.onClick();
  }
  const f={models,open,toggle,poll,press,operations,modal,acceptWithoutRender:project,
    holdNextWrite(model){holdWriteModel=model;},
    releaseWrite(){assert.equal(typeof finishHeldWrite,"function");const done=finishHeldWrite;finishHeldWrite=undefined;done();},
    replaceProviderGeneration(id){pluginProviderPresence.set(pluginProviderPresenceKey("fixture-plugin",id),Symbol());},
    close(){modal().props.onClose();assert.equal(modal(),null);},
    confirm(){const current=modal();assert.equal(current.props.busy,false);current.props.onSubmit();},
    confirmRead(models){assert.equal(typeof receiveSaveRead,"function");project(models);receiveSaveRead();},
  };
  return f;
}

test("equivalent freshly decoded catalogue retains a real individual Switch choice",()=>{
  const f=fixture(); f.open("P");
  assert.deepEqual(f.models(),{A:false,B:true});
  f.toggle("A"); assert.deepEqual(f.models(),{A:true,B:true});
  assert.deepEqual(f.poll([item("A",false),item("B",true)]),{A:true,B:true});
  assert.deepEqual(f.operations,[]);
});

test("bulk draft survives polling while newly arrived models follow authority",()=>{
  const f=fixture(); f.open("P");f.press("全不选");
  assert.deepEqual(f.models(),{A:false,B:false});
  assert.deepEqual(f.poll([item("A",false),item("B",true),item("C",true)]),{A:false,B:false,C:true});
  assert.deepEqual(f.operations,[]);
});

test("one explicit fake confirmation sends only the current draft and a successful reread ends it",async()=>{
  const f=fixture();f.open("P");f.toggle("A");
  f.poll([item("A",false),item("B",false)]);
  f.confirm();await flush();
  assert.deepEqual(f.operations,[["fake-write","fixture-plugin","P","request-A",true],["fake-confirmed-read"]]);
  assert.equal(f.modal().props.busy,true);
  f.confirmRead([item("A",true),item("B",false)]);await flush();
  assert.equal(f.modal().props.busy,false);
  assert.deepEqual(f.models(),{A:true,B:false});
  assert.deepEqual(f.poll([item("A",false),item("B",false)]),{A:false,B:false});
  assert.equal(f.operations.length,2);
});

test("Cancel discards draft and a different provider never inherits identically named IDs",()=>{
  const f=fixture();f.open("P");f.toggle("A");f.close();
  f.open("P");assert.deepEqual(f.models(),{A:false,B:true});f.close();
  f.open("Q");assert.deepEqual(f.models(),{A:true,B:false});f.close();
  assert.deepEqual(f.operations,[]);
});

test("removed or manually undone choices follow authority if a model returns or changes",()=>{
  const f=fixture();f.open("P");f.toggle("B");
  assert.deepEqual(f.poll([item("A",false)]),{A:false});
  assert.deepEqual(f.poll([item("A",false),item("B",true)]),{A:false,B:true});
  f.toggle("A");f.toggle("A");
  assert.deepEqual(f.poll([item("A",true),item("B",true)]),{A:true,B:true});
  assert.deepEqual(f.operations,[]);
});


test("a missed accepted provider gap retires the old editor and rejects a captured stale submit",()=>{
  const f=fixture();f.open("P");f.toggle("A");
  const stale=f.modal();assert(stale);
  f.replaceProviderGeneration("P");
  stale.props.onSubmit();
  assert.equal(f.modal(),null);
  assert.deepEqual(f.operations,[]);
  f.open("P");assert.deepEqual(f.models(),{A:false,B:true});
});

test("accepted model absence unseen by render retires only that choice across same-ID return",()=>{
  const f=fixture();f.open("P");f.toggle("A");f.toggle("B");
  assert.deepEqual(f.models(),{A:true,B:false});
  f.acceptWithoutRender([item("B",true)]);
  f.acceptWithoutRender([item("A",false),item("B",true)]);
  assert.deepEqual(f.models(),{A:false,B:false});
  assert.deepEqual(f.operations,[]);
});

test("accepted convergence and reversal unseen by render retire only the satisfied choice",()=>{
  const f=fixture();f.open("P");f.toggle("A");f.toggle("B");
  f.acceptWithoutRender([item("A",true),item("B",true)]);
  f.acceptWithoutRender([item("A",false),item("B",true)]);
  assert.deepEqual(f.models(),{A:false,B:false});
  assert.deepEqual(f.operations,[]);
});

test("captured old submit after accepted model gap sends only the independent current choice",async()=>{
  const f=fixture();f.open("P");f.toggle("A");f.toggle("B");
  const stale=f.modal();assert(stale);
  f.acceptWithoutRender([item("B",true)]);
  f.acceptWithoutRender([item("A",false),item("B",true)]);
  stale.props.onSubmit();await flush();
  assert.deepEqual(f.operations,[["fake-write","fixture-plugin","P","request-B",false],["fake-confirmed-read"]]);
  f.confirmRead([item("A",false),item("B",false)]);await flush();
  assert.deepEqual(f.models(),{A:false,B:false});
});

test("a model choice retired while an earlier fake write awaits is never sent",async()=>{
  const f=fixture();f.open("P");f.toggle("A");f.toggle("B");
  f.holdNextWrite("request-A");f.confirm();await flush();
  assert.deepEqual(f.operations,[["fake-write","fixture-plugin","P","request-A",true]]);
  f.acceptWithoutRender([item("A",false)]);
  f.acceptWithoutRender([item("A",false),item("B",true)]);
  f.releaseWrite();await flush();
  assert.deepEqual(f.operations,[["fake-write","fixture-plugin","P","request-A",true],["fake-confirmed-read"]]);
  f.confirmRead([item("A",true),item("B",true)]);await flush();
  assert.deepEqual(f.models(),{A:true,B:true});
});

test("an explicit new choice after accepted model gap binds the new authority", async()=>{
  const f=fixture(); f.open("P"); f.toggle("A");f.toggle("B");
  f.acceptWithoutRender([item("B",true)]);
  f.acceptWithoutRender([item("A",false),item("B",true)]);
  assert.deepEqual(f.models(),{A:false,B:false});
  f.toggle("A");
  assert.deepEqual(f.models(),{A:true,B:false});
  f.confirm();await flush();
  assert.deepEqual(f.operations,[
    ["fake-write","fixture-plugin","P","request-A",true],
    ["fake-write","fixture-plugin","P","request-B",false],
    ["fake-confirmed-read"],
  ]);
  f.confirmRead([item("A",true),item("B",false)]);await flush();
  assert.deepEqual(f.models(),{A:true,B:false});
});

test("manually reverting a genuinely new choice after a model gap removes only that intent", async()=>{
  const f=fixture(); f.open("P"); f.toggle("A");f.toggle("B");
  f.acceptWithoutRender([item("B",true)]);
  f.acceptWithoutRender([item("A",false),item("B",true)]);
  assert.deepEqual(f.models(),{A:false,B:false});
  f.toggle("A"); f.toggle("A");
  f.confirm();await flush();
  assert.deepEqual(f.operations,[["fake-write","fixture-plugin","P","request-B",false],["fake-confirmed-read"]]);
  f.confirmRead([item("A",false),item("B",false)]);await flush();
  assert.deepEqual(f.models(),{A:false,B:false});
});
