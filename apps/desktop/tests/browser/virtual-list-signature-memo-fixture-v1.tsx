// Isolated test-only VirtualList signature workload. No app or service code.
import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { VirtualList } from "../../src/shared/virtual/VirtualListEngine";

const MARKER = "virtual-list-signature-memo-v1";
const N = 2000;
type Row = { id: string; height: number };
type SignatureRecord = { phase: string; snapshot: number; slots: number; first: string; middle: string; last: string };
const rows: Row[] = Array.from({length:N},(_,i)=>Object.freeze({id:"sig-row-"+i,height:30}));
Object.freeze(rows);
const getKey = (item: Row) => item.id;
const render30 = (item: Row) => <div data-signature-row={item.id} style={{height:item.height,boxSizing:"border-box",margin:0,padding:0}}>{item.id}</div>;
const render40 = (item: Row) => <div data-signature-row={item.id} style={{height:40,boxSizing:"border-box",margin:0,padding:0}}>{item.id}</div>;

function requireNeutral() {
  if(location.pathname!=="/__byok-api__/__fixture_bootstrap__"||!/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin)||
    location.search||location.hash||document.documentElement.dataset.fixtureBootstrap!==MARKER||"__TAURI_INTERNALS__" in window||
    document.querySelector("[data-signature-host]")) throw Error("Exact neutral VirtualList signature fixture required");
}
function mount() {
  requireNeutral();
  const descriptor=Object.getOwnPropertyDescriptor(Array.prototype,"map");
  if(!descriptor||typeof descriptor.value!=="function"||!descriptor.configurable) throw Error("Native map descriptor required");
  const nativeMap=descriptor.value;
  const snapshotIds=new WeakMap<object,number>();
  const records: SignatureRecord[]=[];
  let nextSnapshot=0,phase="mount",estimateCalls=0,commits=0,itemRevision=0,mode=30,gap=0;
  // Count the real signature arrays created by the production expression.
  // Only this fresh synthetic page is instrumented; native map still does all
  // mapping. A full shape check recognizes only exact fictional snapshot keys,
  // sizes and output strings. Numeric estimate arrays and row maps are ignored.
  function measuredMap(this: unknown[],...args: unknown[]) {
    const result=Reflect.apply(nativeMap,this,args);
    if(Array.isArray(this)&&this.length===N&&Array.isArray(result)&&result.length===N&&
      typeof result[0]==="string"&&typeof this[0]==="object"&&this[0]!==null) {
      const first=this[0] as {key?:unknown;estimatedSize?:unknown};
      if(first.key==="sig-row-0"||first.key==="sig-row-replaced-zero") {
        for(let i=0;i<N;i++){
          const item=this[i] as {key?:unknown;estimatedSize?:unknown};
          const key=i===0&&first.key==="sig-row-replaced-zero"?"sig-row-replaced-zero":"sig-row-"+i;
          const size=item?.estimatedSize;
          if(item?.key!==key||(size!==30&&size!==40&&size!==44)||result[i]!==key+":"+size)
            throw Error("Recognized fictional signature array has unexpected shape");
        }
        let id=snapshotIds.get(this);
        if(id===undefined){id=++nextSnapshot;snapshotIds.set(this,id);}
        records.push({phase,snapshot:id,slots:result.length,first:result[0],middle:result[N/2],last:result[N-1]});
      }
    }
    return result;
  }
  Object.defineProperty(Array.prototype,"map",{...descriptor,value:measuredMap});
  let restored=false;
  const restore=()=>{if(!restored){Object.defineProperty(Array.prototype,"map",descriptor);restored=true;}};
  const estimate30=()=>{estimateCalls++;return 30};
  const estimate40=()=>{estimateCalls++;return 40};
  let pulseAction:(()=>void)|null=null,growAction:((id:string,height:number)=>void)|null=null,
    keyAction:(()=>void)|null=null,estimateAction:(()=>void)|null=null,gapAction:(()=>void)|null=null;
  let previousItems:Row[]|null=null,anchorNode:Element|null=null;
  const host=document.createElement("div");
  host.dataset.signatureHost="";
  Object.assign(host.style,{position:"relative",width:"420px",height:"300px",margin:"24px",fontSize:"13px"});
  document.body.appendChild(host);
  function Fixture() {
    const [items,setItems]=useState(rows);
    const [pulse,setPulse]=useState(0),[estimate,setEstimate]=useState(30),[itemGap,setItemGap]=useState(0);
    useLayoutEffect(()=>{
      commits++;mode=estimate;gap=itemGap;
      if(previousItems!==null&&previousItems!==items)itemRevision++;
      previousItems=items;
    });
    useLayoutEffect(()=>{
      pulseAction=()=>flushSync(()=>setPulse(v=>v+1));
      growAction=(id,height)=>flushSync(()=>setItems(prev=>Object.freeze(prev.map(item=>item.id===id?Object.freeze({...item,height}):item)) as Row[]));
      keyAction=()=>flushSync(()=>setItems(prev=>Object.freeze(prev.map((item,i)=>i===0?Object.freeze({...item,id:"sig-row-replaced-zero"}):item)) as Row[]));
      estimateAction=()=>flushSync(()=>setEstimate(40));
      gapAction=()=>flushSync(()=>setItemGap(4));
      return()=>{pulseAction=null;growAction=null;keyAction=null;estimateAction=null;gapAction=null};
    },[]);
    return <div data-signature-pulse={pulse}>
      <VirtualList items={items} getKey={getKey} estimateSize={estimate===30?estimate30:estimate40}
        renderItem={estimate===30?render30:render40} itemGap={itemGap}
        overscan={2} keyboardScrollLabel="Synthetic signature viewport"
        style={{height:300,width:420}}/>
    </div>;
  }
  const root=createRoot(host);
  try{flushSync(()=>root.render(<Fixture/>))}
  catch(error){restore();host.remove();throw error}
  const viewport=()=>{
    const found=[...host.querySelectorAll<HTMLElement>('[role="region"][aria-label="Synthetic signature viewport"]')];
    if(found.length!==1||getComputedStyle(found[0]).overflowY!=="auto"||found[0].clientHeight<=0)
      throw Error("Actual synthetic viewport required");
    return found[0];
  };
  const snapshot=()=>{
    const vp=viewport(),vr=vp.getBoundingClientRect();
    const mounted=[...vp.querySelectorAll<HTMLElement>("[data-index]")].map(node=>{
      const child=node.querySelector<HTMLElement>("[data-signature-row]"),r=node.getBoundingClientRect(),i=Number(node.dataset.index);
      if(!child||!Number.isInteger(i))throw Error("Actual virtual row");
      return {index:i,id:child.dataset.signatureRow,top:r.top-vr.top,bottom:r.bottom-vr.top,height:r.height,
        fullyVisible:r.top>=vr.top-1&&r.bottom<=vr.bottom+1,inViewport:r.bottom>vr.top&&r.top<vr.bottom};
    });
    const spacer=vp.querySelector<HTMLElement>("[data-index]")?.parentElement;
    return {commits,pulse:Number(host.querySelector<HTMLElement>("[data-signature-pulse]")?.dataset.signaturePulse),
      itemRevision,estimate:mode,gap,estimateCalls,signatureMaps:records.length,signatureSlots:records.reduce((sum,r)=>sum+r.slots,0),
      snapshotIds:nextSnapshot,records:records.map(r=>({...r})),instrumented:Object.getOwnPropertyDescriptor(Array.prototype,"map")?.value===measuredMap,
      scrollTop:vp.scrollTop,scrollHeight:vp.scrollHeight,viewportHeight:vp.clientHeight,spacerHeight:spacer?.getBoundingClientRect().height??null,
      viewportRect:{left:vr.left,top:vr.top,right:vr.right,bottom:vr.bottom},mounted,
      anchorStillMounted:anchorNode===null?null:anchorNode.isConnected&&vp.contains(anchorNode),documentFocused:document.hasFocus()};
  };
  return {
    snapshot,
    pulses(count:number){phase=count===60?"stable-before":"stable-after";if(!pulseAction||!(count===60||count===12))throw Error("Exact pulse batch");for(let i=0;i<count;i++)pulseAction();},
    markWheel(stage:string){if(!["wheel-before","wheel-estimate","wheel-gap"].includes(stage))throw Error("Exact wheel phase");phase=stage;},
    growAboveAnchor(){
      phase="growth";
      const s=snapshot(),anchor=s.mounted.find(r=>r.fullyVisible),above=anchor&&s.mounted.find(r=>r.index===anchor.index-1);
      if(!anchor?.id||!above?.id||above.height!==30||!growAction)throw Error("Actual overscan predecessor required");
      anchorNode=viewport().querySelector('[data-signature-row="'+anchor.id+'"]');
      if(!anchorNode)throw Error("Missing original anchor node");
      growAction(above.id,60);
      return {anchor:anchor.id,anchorIndex:anchor.index,anchorTop:anchor.top,grown:above.id,delta:30};
    },
    shrinkGrown(id:string){phase="shrink";if(!growAction)throw Error("Missing shrink handler");growAction(id,30);},
    replaceFirst(){phase="key-reset";if(!keyAction)throw Error("Missing key handler");keyAction();},
    changeEstimate(){phase="estimate-reset";if(!estimateAction||mode!==30||gap!==0)throw Error("Exact estimate transition");estimateAction();},
    changeGap(){phase="gap-reset";if(!gapAction||mode!==40||gap!==0)throw Error("Exact gap transition");gapAction();},
    dispose(){try{flushSync(()=>root.unmount());host.remove()}finally{restore();}}
  };
}
requireNeutral();
Object.defineProperty(window,"__signatureFixtureMount",{value:mount,writable:false,configurable:false});
