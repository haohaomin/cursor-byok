import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { parse } from "@babel/parser";
import { transformWithOxc } from "vite";
import { costsForUsage } from "../src/shared/utils/tokenPricing.ts";
import { formatInteger } from "../src/shared/utils/numberFormat.ts";
import { modelProviderName } from "../src/shared/utils/modelProvider.ts";

// Actual product JSX function and actual shared pricing implementation; no
// duplicate heading arithmetic. This is a lexical element-tree check, not DOM.
const src=await readFile(new URL("../src/features/home/metrics/ModelUsageDialog.tsx",import.meta.url),"utf8");
const {program}=parse(src,{sourceType:"module",plugins:["typescript","jsx"]});
const fn=program.body.map(n=>n.type==="ExportNamedDeclaration"?n.declaration:n)
  .find(n=>n?.type==="FunctionDeclaration"&&n.id?.name==="ModelUsageDialog");
assert.ok(fn,"Exact actual ModelUsageDialog function");
const identifiers=program.body.find(n=>n.type==="FunctionDeclaration"&&n.id?.name==="usageModelIdentifiers");
assert.ok(identifiers);
const {code}=await transformWithOxc(src.slice(identifiers.start,identifiers.end)+"\n"+src.slice(fn.start,fn.end)+"\nresult = ModelUsageDialog;","usage-heading-lexical.tsx",{
  jsx:{runtime:"classic",pragma:"React.createElement",pragmaFrag:"React.Fragment"},
});
const script=new vm.Script(code);
const Modal=Symbol("Modal"),VirtualList=Symbol("VirtualList");
const React={Fragment:Symbol("Fragment"),createElement(type,props,...children){return {type,props:props??{},children}}};
const styles=new Proxy({},{get:(_o,k)=>String(k)});
const prices=(a,b,c,d)=>({input_per_million:a,output_per_million:b,cache_read_per_million:c,cache_write_per_million:d});
const hash=i=>i.toString(16).padStart(16,"0");
const global=prices(2,3,4,5);
const overrides=[{model_hash:hash(2),...prices(Number.MAX_VALUE,0,0,0)},
  {model_hash:hash(3),...prices(1e308,1e308,1e308,1e308)}];
function row(id,name,tokens){
  const [input,output,read,write]=tokens,prompt=input+read+write;
  return {model_hash:hash(id),model_id:"fictional-cost-"+id,display_name:name,
    provider_type:"openai-responses",provider_url:"https://fictional.invalid/v1/responses",
    metrics:{llm_calls:1,successful_calls:1,failed_calls:0,token_usage:prompt+output,prompt_tokens:prompt,
      input_tokens:input,output_tokens:output,cache_read_tokens:read,cache_write_tokens:write}};
}
const ordinary=row(1,"Fictional ordinary cost",[1_000_000,2_000_000,250_000,0]);
const overflow=row(2,"Fictional genuine overflow",[2_000_000,0,0,0]);
const finite=row(3,"Fictional finite heading",[1,1,1,1]);
function walk(node,predicate,out=[]){
  if(Array.isArray(node)){for(const n of node)walk(n,predicate,out);return out}
  if(node&&typeof node==="object"){
    if(predicate(node))out.push(node);
    if(Array.isArray(node.children))walk(node.children,predicate,out);
  }
  return out;
}
function text(node){
  if(typeof node==="string"||typeof node==="number")return String(node);
  if(Array.isArray(node))return node.map(text).join("");
  return node&&typeof node==="object"?text(node.children):"";
}
function rendered(row,modelPrices=overrides){
  const ctx=vm.createContext({React,Modal,VirtualList,styles,t:s=>s,result:undefined,
    useMemo:factory=>factory(),useKeepAliveContext:()=>({active:true}),useRef:value=>({current:value}),useLayoutEffect:()=>{},
    costsForUsage,formatInteger,modelProviderName});
  script.runInContext(ctx,{timeout:1000});
  const modal=ctx.result({metric:"cost",rows:[row],pricing:global,modelPricing:modelPrices,onClose:()=>{}});
  assert.equal(modal.type,Modal);assert.equal(modal.props.open,true);
  const lists=walk(modal,n=>n.type===VirtualList);assert.equal(lists.length,1);
  const render=lists[0].children.find(n=>typeof n==="function");assert.equal(typeof render,"function");
  const article=render(row);assert.equal(article.type,"article");assert.equal(article.props["aria-label"],row.display_name);
  const headings=walk(article,n=>n.type==="span"&&n.props?.title==="价值估算");
  const details=walk(article,n=>n.type==="dd");
  assert.equal(headings.length,1);assert.equal(details.length,4);
  return {heading:text(headings[0]),details:details.map(text)};
}
test("ordinary model-cost heading and all detail values keep the existing four-digit formatting",()=>{
  assert.deepEqual(rendered(ordinary),{heading:"$9.0000",details:["$2.0000","$6.0000","$1.0000","$0.0000"]});
});
test("a genuinely unrepresentable model cost remains nonfinite, never clamped or presented as zero",()=>{
  assert.equal(costsForUsage(overflow,global,overrides).input,Infinity);
  assert.deepEqual(rendered(overflow),{heading:"$Infinity",details:["$Infinity","$0.0000","$0.0000","$0.0000"]});
});
test("finite component products and finite model total must have a finite heading, without multiplying by a million again",()=>{
  const exact=costsForUsage(finite,global,overrides);
  assert.deepEqual(exact,{input:1e302,output:1e302,cacheRead:1e302,cacheWrite:1e302});
  assert.ok([1e308,1e302,4e302].every(Number.isFinite));
  const actual=rendered(finite);
  assert.deepEqual(actual.details,["$1e+302","$1e+302","$1e+302","$1e+302"]);
  assert.equal(actual.heading,"$4e+302","actual product model-cost heading must format the already calculated finite total");
});

test("ordinary finite-scaled heading keeps its historical four-place rounding boundary",()=>{
  const small=row(4,"Fictional rounding boundary",[1,1,0,0]);
  const modelPrices=[...overrides,{model_hash:hash(4),...prices(50,100,0,0)}];
  const actualCosts=costsForUsage(small,global,modelPrices);
  assert.deepEqual(actualCosts,{input:0.00005,output:0.0001,cacheRead:0,cacheWrite:0});
  const total=Object.values(actualCosts).reduce((a,b)=>a+b,0);
  assert.equal(total,0.00015000000000000001);
  assert.equal(total*1_000_000,150);
  assert.equal((total*1_000_000/1_000_000).toFixed(4),"0.0001");
  assert.equal(total.toFixed(4),"0.0002");
  assert.deepEqual(rendered(small,modelPrices),{
    heading:"$0.0001",details:["$0.0001","$0.0001","$0.0000","$0.0000"],
  });
});

test("per-million products stay finite in the displayed breakdown as well as the total",()=>{
  const extreme=row(2,"Fictional finite detail",[1_000_000,0,0,0]);
  const amount="$"+Number.MAX_VALUE.toFixed(4);
  assert.deepEqual(rendered(extreme),{heading:amount,details:[amount,"$0.0000","$0.0000","$0.0000"]});
});
