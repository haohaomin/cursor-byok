import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import vm from "node:vm";

// Exercise the actual DailyTokenUsageChart summary block and totalTokens
// function. No canvas, network or product state. A persistent dependency
// slot models the warm-owner useMemo identity contract, not React runtime.
const chart=readFileSync(new URL("../src/features/home/charts/DailyTokenUsageChart.tsx",import.meta.url),"utf8");
function unique(anchor) {
  assert.equal(chart.split(anchor).length,2,"exact actual source anchor "+anchor);
  return chart.indexOf(anchor);
}
const totalStart=unique("export function totalTokens(");
const totalEnd=unique("\n\nexport function DailyTokenUsageChart(");
assert.ok(totalStart<totalEnd);
const totalSource=chart.slice(totalStart,totalEnd).replace(/^export function /,"function ");
const hover=unique("  const updateHover = ");
const hoverClose=chart.indexOf("\n  };\n",hover);
const option=unique("\n\n  const option = ");
assert.ok(hoverClose>hover&&option>hoverClose);
const block=chart.slice(hoverClose+"\n  };\n".length,option);
assert.ok(block.startsWith("  const ")&&block.includes("averageLevel")&&block.includes("axisMaximum")&&block.includes("emptyBarHeight"));
const constants=["EMPTY_BAR_RATIO","DATA_HEIGHT_RATIO"].map(name=>{
  const matches=chart.match(new RegExp("^const "+name+" = .+;$","gm"))??[];
  assert.equal(matches.length,1,"actual chart ratio "+name);
  return matches[0];
}).join("\n");
const actual=stripTypeScriptTypes(constants+"\n"+totalSource+`\n(function summary(data){
${block}
return {axisMaximum,emptyBarHeight,averageLevel}
})`);
const plain=value=>JSON.parse(JSON.stringify(value));

// Legal 1440 aligned UTC day buckets: server range bound, no explicit
// smaller bucket. Four component values are nonnegative integer counts.
const DAY=86_400_000,start=Date.UTC(2022,0,1);
const values=[[0,0,0,0],[3,1,2,4],[20,15,5,40],[0,0,0,0]];
const fields=["inputTokens","cacheReadTokens","cacheWriteTokens","outputTokens"];
const measured=(n,trace)=>Array.from({length:n},(_,i)=>{
  const row={bucketStartMs:start+i*DAY};
  for(const [f,k] of fields.entries()) {
    const value=values[i%values.length][f];
    Object.defineProperty(row,k,{enumerable:true,get(){
      trace.reads++;trace.fields[k]++;return value;
    }});
  }
  return row;
});
const rows=totals=>totals.map((n,i)=>({bucketStartMs:start+i*DAY,inputTokens:n,cacheReadTokens:0,cacheWriteTokens:0,outputTokens:0}));
const expected=(axisMaximum,averageLevel)=>({axisMaximum,emptyBarHeight:axisMaximum,averageLevel});
function owner() {
  let index=0;
  const slots=[];
  const useMemo=(fn,deps)=>{
    const i=index++,old=slots[i];
    if(old&&old.deps.length===deps.length&&deps.every((v,k)=>Object.is(v,old.deps[k])))return old.value;
    const value=fn();slots[i]={deps:[...deps],value};return value;
  };
  const renderActual=vm.runInNewContext(actual,{useMemo});
  return data=>{index=0;return plain(renderActual(data))};
}

test("actual Daily summary does one token-total pass for unchanged accepted chart data",()=>{
  const trace={reads:0,fields:Object.fromEntries(fields.map(k=>[k,0]))};
  const data=measured(1440,trace),render=owner();
  assert.equal(data.length,1440);
  assert.equal(data.at(-1).bucketStartMs,start+1439*DAY);
  const summaries=Array.from({length:21},()=>render(data));
  // Entire 1+20 warm sequence has already executed before budget assertion.
  // Each repeating four-day group is 0,10,80,0; average of nonzero is 45.
  assert.ok(summaries.every(s=>JSON.stringify(s)===JSON.stringify(expected(80,45))));
  assert.equal(trace.reads,1440*4,`actual Daily token component reads across stable data: ${trace.reads}; fields ${JSON.stringify(trace.fields)}`);
  assert.deepEqual(trace.fields,Object.fromEntries(fields.map(k=>[k,1440])));
});

test("actual changed accepted Daily data must recompute the maximum and nonzero average",()=>{
  const render=owner();
  const first=rows([0,10,80,0]),next=rows([38,38,0,0]),third=rows([20,0,5,0]);
  assert.deepEqual(render(first),expected(80,45));
  assert.deepEqual(render(next),expected(38,38));
  assert.deepEqual(render(third),expected(20,12.5));
  assert.deepEqual(render(first),expected(80,45));
});

test("actual Daily summary preserves empty and zero semantics and prior average cases",()=>{
  const render=owner();
  for(const [totals,out] of [
    [[],expected(1,0)],
    [[0,0,0],expected(1,0)],
    [[38],expected(38,38)],
    [[38,38,0],expected(38,38)],
    [[10,80,0],expected(80,45)],
    [[1,0],expected(1,1)],
    [[0,1,2,3],expected(3,2)],
  ])assert.deepEqual(render(rows(totals)),out);
});

test("actual Daily summary retains component sum and nonzero-denominator arithmetic",()=>{
  const render=owner();
  const data=[
    {bucketStartMs:start,inputTokens:3,cacheReadTokens:5,cacheWriteTokens:7,outputTokens:11},
    {bucketStartMs:start+DAY,inputTokens:0,cacheReadTokens:0,cacheWriteTokens:0,outputTokens:0},
    {bucketStartMs:start+2*DAY,inputTokens:13,cacheReadTokens:17,cacheWriteTokens:19,outputTokens:23},
  ];
  assert.deepEqual(render(data),expected(72,49));
  // Compatibility control only: the old array reduce/map/filter skip sparse
  // slots. Real server series are dense; preserve rather than broaden domain.
  const sparse=[];sparse[1]=data[0];sparse[3]=data[1];sparse[5]=data[2];
  assert.deepEqual(render(sparse),expected(72,49));
});
