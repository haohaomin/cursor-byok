import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";

const require=createRequire(import.meta.url);
const React=require("react");
const { transformWithOxc }=require("vite");
const { createElement:el, Fragment:fragment, isValidElement }=React;
// Load the production JSX in memory. No DOM, Server, API or Save path.
const editorPath="src/features/models/channels/ChannelEditor.tsx";
const selectPath="src/shared/ui/Select.tsx";
const [editorText,selectText]=await Promise.all([
  readFile(new URL("../"+editorPath,import.meta.url),"utf8"),
  readFile(new URL("../"+selectPath,import.meta.url),"utf8"),
]);
async function lexical(text,file,returned) {
  const { code }=await transformWithOxc(text,file,{jsx:{runtime:"classic",pragma:"el",pragmaFrag:"fragment"}});
  const body=code.replace(/^import [^;]+;$/gm,"").replace(/^export (?=(?:class|const|function)\b)/gm,"");
  assert.doesNotMatch(body,/^(?:import|export)\s/m);
  return (binding)=>Function(...Object.keys(binding),body+"\nreturn {"+returned+"};")(...Object.values(binding));
}
const [realSelect, realEditor]=await Promise.all([
  lexical(selectText,selectPath,"Select"),
  lexical(editorText,editorPath,"ChannelEditor,emptyChannelDraft"),
]);

const Stub=()=>null, VirtualList=Stub.bind(null), Portal=Stub.bind(null);
const t=(s)=>s;
const styles=new Proxy({}, {get:(_,k)=>String(k)});
const common={el,fragment,t,styles};
const forbidden=()=>assert.fail("this probe does not run layout, service, native or DOM side effects");
const chat="/v1/chat/completions", responses="/v1/responses";

function nodes(tree,predicate) {
  if (Array.isArray(tree)) return tree.flatMap((x)=>nodes(x,predicate));
  if (!isValidElement(tree)) return [];
  return [...(predicate(tree)?[tree]:[]), ...nodes(tree.props.children,predicate)];
}
function one(tree,predicate) {
  const found=nodes(tree,predicate);
  assert.equal(found.length,1);
  return found[0];
}

function caseFor() {
  let states=[],refs=[],k=0,j=0,changes=0;
  const onlyBody={};
  const {Select}=realSelect({
    ...common, VirtualList, createPortal:(child,container)=>{assert.strictEqual(container,onlyBody);return el(Portal,{},child);},
    useId:()=>"model-type-fixture",useEffect:()=>{},useLayoutEffect:()=>{},useImperativeHandle:()=>{},
    useKeepAliveContext:()=>({active:false,_cacheKey:""}),
    useMemo:(compute)=>compute(),forwardRef:(component)=>component,Icon:Stub,chevronDownIcon:"fixture",
    useState:(start)=>{
      const index=k++;
      if (!(index in states)) states[index]=start;
      return [states[index],(next)=>{states[index]=typeof next==="function"?next(states[index]):next;}];
    },
    useRef:(start)=>{const index=j++;return refs[index]??=( {current:start} );},
    autoUpdate:forbidden,computePosition:forbidden,flip:forbidden,offset:forbidden,shift:forbidden,size:forbidden,
    document:{body:onlyBody},
  });
  const {ChannelEditor,emptyChannelDraft}=realEditor({...common, Select, FormField:Stub,SecretTextInput:Stub,
    TextInput:Stub,Checkbox:Stub,JsonEditor:Stub});
  let draft=emptyChannelDraft();
  // Provider and protocol are ordinary UI values. The key remains the
  // empty production default; no user record or Save callback is accessed.
  draft={...draft,config:{...draft.config,name:"Fictional channel",base_url:"https://provider-fixture.invalid",
    openai_endpoint:chat}};
  const editor=()=>ChannelEditor({value:draft,onChange:(next)=>{draft=next;changes++;}});
  const input=(aria)=>one(editor(),(e)=>e.type===Select&&e.props.ariaLabel===aria);
  const render=(aria)=>{k=0;j=0;return Select(input(aria).props);};
  const trigger=(area)=>one(area,(e)=>e.type==="button"&&e.props["aria-haspopup"]==="listbox");
  const open=(aria="模型类型")=>{
    const closed=trigger(render(aria));
    assert.notEqual(closed.props.disabled,true);
    assert.equal(closed.props["aria-expanded"],false);
    closed.props.onClick();
    const popup=render(aria);
    assert.equal(trigger(popup).props["aria-expanded"],true);
    const items=one(popup,(e)=>e.type===VirtualList);
    const row=(name)=>{
      const index=items.props.items.findIndex((x)=>x.value===name);
      assert(index>=0,"fixture option must exist");
      return items.props.children(items.props.items[index],index);
    };
    return {popup,row};
  };
  const typeOption=(type)=>{
    const {row}=open();
    return row(type);
  };
  const clickType=(type)=>typeOption(type).props.onClick();
  const enterCurrent=()=>{
    const {popup,row}=open();
    assert.equal(row("openai").props["aria-selected"],true);
    assert.equal(row("openai").props["data-active"],true);
    let prevented=0;
    trigger(popup).props.onKeyDown({key:"Enter",preventDefault:()=>{prevented++;},stopPropagation:()=>{}});
    assert.equal(prevented,1);
  };
  const status=()=>{
    const proto=nodes(editor(),(e)=>e.type===Select&&e.props.ariaLabel==="请求协议");
    return {type:draft.config.type, endpoint:draft.config.openai_endpoint,
      renderedProtocol:proto.length===0?null:proto[0].props.options.find((o)=>o.value===proto[0].props.value).label,
      ordinaryFields:{name:draft.config.name,address:draft.config.base_url}, changes};
  };
  return {open,typeOption,clickType,enterCurrent,trigger,status};
}

test("reselecting the current OpenAI row by pointer preserves Chat Completions",()=>{
  const form=caseFor();
  const before=form.status();
  const row=form.typeOption("openai");
  assert.equal(row.props.role,"option");
  assert.equal(row.props["aria-selected"],true);
  row.props.onClick();
  const after=form.status();
  assert.equal(after.type,before.type);
  assert.equal(after.endpoint,chat);
  assert.equal(after.renderedProtocol,"Chat Completions API");
  assert.deepEqual(after.ordinaryFields,before.ordinaryFields);
  assert.equal(after.changes,0);
});

test("confirming the current highlighted OpenAI with Enter preserves Chat Completions",()=>{
  const form=caseFor();
  form.enterCurrent();
  assert.equal(form.status().endpoint,chat);
  assert.equal(form.status().renderedProtocol,"Chat Completions API");
  assert.equal(form.status().changes,0);
});

test("opening then dismissing the model type menu does not change the draft",()=>{
  const form=caseFor();
  const {popup}=form.open();
  let stopped=0;
  form.trigger(popup).props.onKeyDown({key:"Escape",preventDefault:()=>{},stopPropagation:()=>{stopped++;}});
  assert.equal(stopped,1);
  assert.equal(form.status().endpoint,chat);
  assert.equal(form.status().changes,0);
});

test("actual switches to Anthropic and back still use the target provider defaults",()=>{
  const form=caseFor();
  const other=form.typeOption("anthropic");
  assert.equal(other.props["aria-selected"],false);
  other.props.onClick();
  assert.deepEqual([form.status().type,form.status().endpoint,form.status().renderedProtocol],["anthropic","",null]);
  const openai=form.typeOption("openai");
  assert.equal(openai.props["aria-selected"],false);
  openai.props.onClick();
  assert.deepEqual([form.status().type,form.status().endpoint,form.status().renderedProtocol],["openai",responses,"Responses API"]);
  assert.equal(form.status().changes,2);
});

test("choosing a different request protocol directly still changes it",()=>{
  const form=caseFor();
  const row=form.open("请求协议").row(responses);
  assert.equal(row.props["aria-selected"],false);
  row.props.onClick();
  assert.equal(form.status().endpoint,responses);
  assert.equal(form.status().changes,1);
});
