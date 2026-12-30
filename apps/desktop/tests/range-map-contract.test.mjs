import assert from "node:assert/strict";
import { test } from "node:test";
import { RangeMap } from "../src/shared/virtual/rangeMap.ts";

// Independent linear oracle. Retain constructor/reset's finite fractional
// estimates; only measured updates are rounded up, with minimum size one.
// Sequential floating addition is intentional: this records current
// observable behavior at exact boundaries, not a proposed data structure.
const normalize=(sizes)=>sizes.map(x=>Math.max(1,x));
const prefix=sizes=>{
  const p=[0];
  for(const size of sizes)p.push(p[p.length-1]+size);
  return p;
};
function at(sizes,p,offset){
  if(!sizes.length||offset<=0)return 0;
  if(offset>=p[p.length-1])return sizes.length-1;
  for(let i=0;i<sizes.length;i++)if(p[i+1]>offset)return i;
  throw Error("linear reference offset not found");
}
function after(sizes,p,offset){
  if(!sizes.length||offset<0)return 0;
  if(offset>=p[p.length-1])return sizes.length;
  return at(sizes,p,offset)+1;
}
function measured(sizes,index,size){
  if(index<0||index>=sizes.length)return 0;
  const next=Math.max(1,Math.ceil(size)),old=sizes[index];
  if(next===old)return 0;
  sizes[index]=next;
  return next-old;
}
function checkReaders(runtime,sizes,context,extra=[]){
  const p=prefix(sizes),n=sizes.length,total=p[n];
  assert.equal(runtime.count,n,context+" count");
  assert.equal(runtime.totalSize,total,context+" total exact sequential sum");
  for(let i=-2;i<=n+2;i++){
    const clamped=Math.min(Math.max(i,0),n-1);
    assert.equal(runtime.sizeAt(i),sizes[clamped]??0,context+" sizeAt "+i);
    const pos=i<=0?0:i>=n?total:p[i];
    assert.equal(runtime.positionAt(i),pos,context+" positionAt "+i);
  }
  const offsets=new Set([-4,-0.5,0,0.25,1,total/2,total,total+0.25,total+20,...extra]);
  for(const x of p){
    const epsilon=Number.EPSILON*Math.max(1,Math.abs(x))*4;
    offsets.add(x);offsets.add(x-epsilon);offsets.add(x+epsilon);
  }
  for(const x of offsets){
    assert.equal(runtime.indexAt(x),at(sizes,p,x),context+" indexAt "+x);
    assert.equal(runtime.indexAfter(x),after(sizes,p,x),context+" indexAfter "+x);
  }
}
function change(runtime,sizes,index,size,context){
  const delta=measured(sizes,index,size);
  assert.equal(runtime.updateSize(index,size),delta,context+" measured delta");
  checkReaders(runtime,sizes,context);
}

test("range map empty, clamped indices, singleton and exact boundary semantics",()=>{
  const empty=new RangeMap([]);checkReaders(empty,[],"empty");
  assert.equal(empty.updateSize(0,55),0);
  empty.reset([7]);checkReaders(empty,[7],"reset singleton");
  assert.equal(empty.indexAt(7),0);
  assert.equal(empty.indexAfter(7),1);
  assert.equal(empty.indexAt(-1),0);
  assert.equal(empty.indexAfter(-1),0);
  const data=[2,3,5],map=new RangeMap(data);
  assert.deepEqual([0,1,2,3].map(i=>map.positionAt(i)),[0,2,5,10]);
  assert.deepEqual([0,1,2,4,5,9,10,11].map(i=>map.indexAt(i)),[0,0,1,1,2,2,2,2]);
  assert.deepEqual([-1,0,1,2,4,5,9,10,11].map(i=>map.indexAfter(i)),[0,1,1,2,2,3,3,3,3]);
  checkReaders(map,data,"integer boundaries");
});

test("range map constructor owns estimates, reset discards previous measurements",()=>{
  const data=[0,-4,.9,2.5,30.2],sizes=normalize(data),map=new RangeMap(data);
  data[0]=999;
  checkReaders(map,sizes,"owned finite estimates");
  change(map,sizes,3,32.2,"ceil measured");
  change(map,sizes,3,32.2,"same measurement no-op");
  change(map,sizes,4,-12,"floor one");
  change(map,sizes,-1,10,"out of bounds negative");
  change(map,sizes,sizes.length,44,"out of bounds length");
  const sameLength=[1.1,2.2,3.3,4.4,5.5],replacement=normalize(sameLength);
  map.reset(sameLength);sameLength[2]=999;
  checkReaders(map,replacement,"same-length reset owns data");
  map.reset([]);checkReaders(map,[],"drop all measurements");
  map.reset([64,16]);checkReaders(map,[64,16],"different-length regrowth");
});

test("range map varying virtual-row estimates retain exact positions after every measured update",()=>{
  // Real current Publication controls observed alternating 58/90 measured
  // row heights versus a flat prior estimate. Pure synthetic data only.
  const sizes=Array.from({length:48},()=>30),map=new RangeMap(sizes);
  for(let i=0;i<sizes.length;i++)change(map,sizes,i,i%2?58:90,"sequential "+i);
  for(let i=sizes.length-1;i>=0;i--)change(map,sizes,i,i%3?32.2:74.1,"reverse "+i);
  checkReaders(map,sizes,"final varied geometry");
});

test("range map deterministic differential finite integer and fractional contract",()=>{
  let seed=0x4f3a218d;
  const random=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0};
  const randInt=n=>random()%n;
  const make=(n,kind)=>Array.from({length:n},()=>{
    const value=randInt(300)-10;
    return kind==="integer"?value:kind==="binary-fraction"?value/4:value/10;
  });
  let operations=0;
  for(let scene=0;scene<48;scene++){
    const kind=["integer","binary-fraction","decimal-fraction"][scene%3];
    let data=make(randInt(48),kind),sizes=normalize(data);
    const map=new RangeMap(data);
    checkReaders(map,sizes,"seed scene "+scene+" "+kind);
    for(let step=0;step<32;step++){
      if(step===7||step===21){
        data=make(randInt(48),kind);sizes=normalize(data);map.reset(data);
        checkReaders(map,sizes,scene+" reset "+step);
      }else{
        const index=randInt(sizes.length+4)-2,value=(randInt(400)-20)/7;
        change(map,sizes,index,value,scene+" measured "+step);
      }
      operations++;
    }
  }
  assert.equal(operations,1536,"all frozen independent operations checked");
});
