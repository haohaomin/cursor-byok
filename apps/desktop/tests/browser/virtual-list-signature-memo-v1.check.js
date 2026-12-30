async page => {
  const check=(ok,msg,d)=>{if(!ok)throw Error("Fixture precondition: "+msg+(d===undefined?"":" "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,marker="virtual-list-signature-memo-v1",N=2000;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&!boot.search&&!boot.hash&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&typeof window.__signatureFixtureMount==="function"&&
      !document.querySelector("[data-signature-host]")&&!("__TAURI_INTERNALS__" in window),marker),"Exact isolated built fixture");
  const rawDenied=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[],sockets=[];
  const guard=route=>{const r=route.request(),u=new URL(r.url());
    if(r.method()!=="GET"||r.postData()!==null||u.origin!==origin||u.search||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){
      rawDenied.push([r.method(),u.origin,u.pathname]);return route.abort("blockedbyclient")}
    return route.fallback()
  };
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},requestfailed:r=>requestFailures.push([r.method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},filechooser:()=>pickers.push(true),websocket:()=>sockets.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  await page.setViewportSize({width:820,height:558});
  await page.evaluate(()=>{
    const b=window.signatureAudit={armed:null,wheels:[],blocked:[],fetch:0,xhr:0,socket:0,open:0,clipboard:0,files:0,submits:0,
      nativeMap:Object.getOwnPropertyDescriptor(Array.prototype,"map")};
    const stop=(e,why)=>{b.blocked.push({type:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    for(const type of ["pointerdown","pointerup","click","dblclick","auxclick","contextmenu","keydown","keyup","beforeinput","input","change","copy","cut","paste","drop"])
      document.addEventListener(type,e=>stop(e,"No activation, keyboard, editing or clipboard"),{capture:true,passive:false});
    document.addEventListener("wheel",e=>{
      const p=b.armed,view=document.querySelector('[data-signature-host] [role="region"][aria-label="Synthetic signature viewport"]');
      const ok=!!p&&e.isTrusted&&!!view?.contains(e.target)&&e.deltaX===0&&e.deltaY===p.dy&&!e.ctrlKey&&!e.altKey&&!e.shiftKey&&!e.metaKey;
      b.wheels.push({phase:p?.phase??null,dx:e.deltaX,dy:e.deltaY,trusted:e.isTrusted,actualTarget:!!view?.contains(e.target),ok});
      if(!ok)stop(e,"Only exact armed synthetic viewport wheel");
    },{capture:true,passive:false});
    document.addEventListener("submit",e=>{b.submits++;stop(e,"No submit")},true);
    window.fetch=()=>{b.fetch++;return Promise.reject(Error("No transport"))};
    window.XMLHttpRequest=function(){b.xhr++;throw Error("No XHR")};
    window.WebSocket=function(){b.socket++;throw Error("No socket")};
    window.EventSource=function(){b.socket++;throw Error("No event source")};
    window.open=()=>{b.open++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{b.clipboard++;throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,k,{configurable:true,value:async()=>{b.files++;throw Error("No file picker")}});
    const click=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.files++;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;
    if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file"){b.files++;return}return picker.apply(this,args)};
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
  const snap=()=>page.evaluate(()=>window.signatureFixture.snapshot());
  const quiet=async()=>{
    for(let i=0;i<10;i++){
      await frames();await page.waitForTimeout(180);const a=await snap();await frames();await page.waitForTimeout(180);const b=await snap();
      if(eq(a,b)){check(b.instrumented,"Isolated measurement descriptor still installed");return b;}
    }
    throw Error("Actual signature/geometry workload did not settle");
  };
  const geometry=(s,height,gap)=>{
    const stride=height+gap,total=N*height+(N-1)*gap;
    return s.documentFocused&&s.viewportHeight===300&&s.spacerHeight===total&&s.scrollHeight===total&&s.mounted.length>0&&s.mounted.length<40&&
      s.mounted.every(r=>r.height===height&&Math.abs(r.top-(r.index*stride-s.scrollTop))<=1)&&s.mounted.some(r=>r.fullyVisible);
  };
  const phaseDeltas=[];
  const delta=(name,before,after,changedSnapshot,itemChange,expectSize,expectKey)=>{
    check(eq(after.records.slice(0,before.records.length),before.records)&&after.estimateCalls-before.estimateCalls===(changedSnapshot?N:0)&&
      after.itemRevision-before.itemRevision===itemChange&&after.snapshotIds-before.snapshotIds===(changedSnapshot?1:0),
      "Actual immutable snapshot dependency and append-only signature measurement",{name,before:before.estimateCalls,after:after.estimateCalls,
        oldId:before.snapshotIds,newId:after.snapshotIds,oldRevision:before.itemRevision,newRevision:after.itemRevision});
    const records=after.records.slice(before.records.length),maps=after.signatureMaps-before.signatureMaps,slots=after.signatureSlots-before.signatureSlots;
    check(maps===records.length&&slots===maps*N&&records.every(r=>r.phase===name&&r.snapshot===after.snapshotIds&&r.slots===N),
      "Every measured result is actual current exact synthetic signature array",{name,maps,slots,records});
    const first=expectKey+":"+(expectSize.gap?expectSize.height+expectSize.gap:expectSize.height),
      middle="sig-row-1000:"+(expectSize.height+expectSize.gap),last="sig-row-1999:"+expectSize.height;
    check(records.every(r=>r.first===first&&r.middle===middle&&r.last===last),"Exact signature content for accepted current key/estimate/gap",{name,records,first,middle,last});
    const d={name,maps,slots,oldSnapshot:before.snapshotIds,newSnapshot:after.snapshotIds,estimateReads:after.estimateCalls-before.estimateCalls,
      itemRevisionDelta:after.itemRevision-before.itemRevision,records,scrollBefore:before.scrollTop,scrollAfter:after.scrollTop};
    phaseDeltas.push(d);return d;
  };
  const wheel=async(stage,dy)=>{
    await page.evaluate(({stage,dy})=>{
      const b=window.signatureAudit;if(b.armed)throw Error("Wheel already armed");
      window.signatureFixture.markWheel(stage);b.armed={phase:stage,dy};
    },{stage,dy});
    const view=page.getByRole("region",{name:"Synthetic signature viewport",exact:true});
    const point=await view.evaluate(el=>{const r=el.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
      if(!el.contains(document.elementFromPoint(x,y)))throw Error("Actual viewport wheel target covered");return{x,y}});
    await page.mouse.move(point.x,point.y);await page.mouse.wheel(0,dy);
    const result=await quiet();
    await page.evaluate(()=>{window.signatureAudit.armed=null});
    return result;
  };
  let initial,stable,scrolled,growth,grown,shrunk,keyReset,estimateScroll,estimateReset,gapScroll,gapReset,final;
  try{
    await page.evaluate(()=>{window.signatureFixture=window.__signatureFixtureMount()});
    initial=await quiet();
    check(geometry(initial,30,0)&&initial.scrollTop===0&&initial.estimate===30&&initial.gap===0&&initial.itemRevision===0&&
      initial.pulse===0&&initial.commits>=1&&initial.estimateCalls===N&&initial.snapshotIds===1&&initial.signatureMaps>=1&&
      initial.signatureSlots===initial.signatureMaps*N&&initial.records.every(r=>r.phase==="mount"&&r.snapshot===1&&
        r.first==="sig-row-0:30"&&r.middle==="sig-row-1000:30"&&r.last==="sig-row-1999:30"),
      "Initial actual fixed geometry and one immutable itemSnapshot",initial);
    await page.evaluate(()=>window.signatureFixture.pulses(60));
    stable=await quiet();
    check(geometry(stable,30,0)&&stable.pulse===60&&stable.commits-initial.commits===60&&stable.scrollTop===0&&eq(stable.mounted,initial.mounted),
      "60 real distinct commits, same visible rows and snapshot",stable);
    delta("stable-before",initial,stable,false,0,{height:30,gap:0},"sig-row-0");

    scrolled=await wheel("wheel-before",720);
    check(geometry(scrolled,30,0)&&scrolled.scrollTop>30,"Actual trusted wheel moves fixed rows",scrolled);
    delta("wheel-before",stable,scrolled,false,0,{height:30,gap:0},"sig-row-0");
    growth=await page.evaluate(()=>window.signatureFixture.growAboveAnchor());
    grown=await quiet();
    const anchor=grown.mounted.find(r=>r.id===growth.anchor),changed=grown.mounted.find(r=>r.id===growth.grown);
    check(grown.documentFocused&&grown.anchorStillMounted&&anchor&&changed&&changed.height===60&&
      Math.abs(anchor.top-growth.anchorTop)<=1&&Math.abs(grown.scrollTop-scrolled.scrollTop-growth.delta)<=1&&
      grown.spacerHeight===60000+growth.delta&&grown.scrollHeight===60000+growth.delta,
      "Measured preceding-row growth preserves actual physical anchor with same signature content",{growth,grown});
    delta("growth",scrolled,grown,true,1,{height:30,gap:0},"sig-row-0");
    await page.evaluate(id=>window.signatureFixture.shrinkGrown(id),growth.grown);
    shrunk=await quiet();
    const returned=shrunk.mounted.find(r=>r.id===growth.anchor),restored=shrunk.mounted.find(r=>r.id===growth.grown);
    check(geometry(shrunk,30,0)&&shrunk.anchorStillMounted&&returned&&restored?.height===30&&
      Math.abs(returned.top-growth.anchorTop)<=1&&Math.abs(shrunk.scrollTop-scrolled.scrollTop)<=1,
      "Measured shrink restores original anchor and total",shrunk);
    delta("shrink",grown,shrunk,true,1,{height:30,gap:0},"sig-row-0");

    await page.evaluate(()=>window.signatureFixture.replaceFirst());
    keyReset=await quiet();
    check(geometry(keyReset,30,0)&&keyReset.scrollTop===0&&keyReset.mounted.some(r=>r.index===0&&r.id==="sig-row-replaced-zero"&&Math.abs(r.top)<=1),
      "Actual changed key resets scroll with new first row",keyReset);
    delta("key-reset",shrunk,keyReset,true,1,{height:30,gap:0},"sig-row-replaced-zero");

    estimateScroll=await wheel("wheel-estimate",600);
    check(geometry(estimateScroll,30,0)&&estimateScroll.scrollTop>30,"Actual nonzero scroll before estimate change",estimateScroll);
    delta("wheel-estimate",keyReset,estimateScroll,false,0,{height:30,gap:0},"sig-row-replaced-zero");
    await page.evaluate(()=>window.signatureFixture.changeEstimate());
    estimateReset=await quiet();
    check(estimateReset.estimate===40&&estimateReset.gap===0&&geometry(estimateReset,40,0)&&estimateReset.scrollTop===0&&
      estimateReset.mounted.some(r=>r.index===0&&r.id==="sig-row-replaced-zero"&&Math.abs(r.top)<=1),
      "Actual changed estimateSize reference, same items, reset and 80000px content",estimateReset);
    delta("estimate-reset",estimateScroll,estimateReset,true,0,{height:40,gap:0},"sig-row-replaced-zero");

    gapScroll=await wheel("wheel-gap",800);
    check(geometry(gapScroll,40,0)&&gapScroll.scrollTop>40,"Actual nonzero scroll before gap change",gapScroll);
    delta("wheel-gap",estimateReset,gapScroll,false,0,{height:40,gap:0},"sig-row-replaced-zero");
    await page.evaluate(()=>window.signatureFixture.changeGap());
    gapReset=await quiet();
    check(gapReset.estimate===40&&gapReset.gap===4&&geometry(gapReset,40,4)&&gapReset.scrollTop===0&&
      gapReset.mounted.some(r=>r.index===0&&r.id==="sig-row-replaced-zero"&&Math.abs(r.top)<=1),
      "Actual changed itemGap, same items/estimate function, reset and 87996px content",gapReset);
    delta("gap-reset",gapScroll,gapReset,true,0,{height:40,gap:4},"sig-row-replaced-zero");

    await page.evaluate(()=>window.signatureFixture.pulses(12));
    final=await quiet();
    check(geometry(final,40,4)&&final.pulse===72&&final.commits-gapReset.commits===12&&eq(final.mounted,gapReset.mounted)&&final.scrollTop===0,
      "12 real distinct post-change stable commits and exact geometry",final);
    delta("stable-after",gapReset,final,false,0,{height:40,gap:4},"sig-row-replaced-zero");
    check(final.snapshotIds===6&&final.itemRevision===3&&final.estimateCalls===6*N&&
      final.signatureMaps===initial.signatureMaps+phaseDeltas.reduce((sum,d)=>sum+d.maps,0)&&
      final.signatureSlots===final.signatureMaps*N,"Whole actual signature ledger reconciles",final);
  }finally{
    await page.evaluate(()=>{if(window.signatureFixture){window.signatureFixture.dispose();delete window.signatureFixture}}).catch(()=>{});
    await frames();
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const boundary=await page.evaluate(()=>{
    const b=window.signatureAudit,d=Object.getOwnPropertyDescriptor(Array.prototype,"map"),o=b.nativeMap;
    return {armed:!!b.armed,wheels:b.wheels,blocked:b.blocked,fetch:b.fetch,xhr:b.xhr,socket:b.socket,open:b.open,clipboard:b.clipboard,files:b.files,submits:b.submits,
      descriptorRestored:d?.value===o?.value&&d?.enumerable===o?.enumerable&&d?.configurable===o?.configurable&&d?.writable===o?.writable,
      disposed:!document.querySelector("[data-signature-host]")};
  });
  const complete=phaseDeltas.length===10,controlsHealthy=complete&&phaseDeltas.every(d=>d.slots===d.maps*N),
    boundarySafe=[rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,sockets].every(a=>a.length===0)&&
      !boundary.armed&&!boundary.blocked.length&&boundary.descriptorRestored&&boundary.disposed&&
      boundary.wheels.length===3&&boundary.wheels.every((w,i)=>w.ok&&w.trusted&&w.actualTarget&&w.dx===0&&w.dy===[720,600,800][i]&&w.phase===["wheel-before","wheel-estimate","wheel-gap"][i])&&
      [boundary.fetch,boundary.xhr,boundary.socket,boundary.open,boundary.clipboard,boundary.files,boundary.submits].every(n=>n===0);
  const phases=Object.fromEntries(phaseDeltas.map(d=>[d.name,d]));
  const stableMaps=phases["stable-before"].maps+phases["stable-after"].maps,stableSlots=stableMaps*N;
  const wheelMaps=phases["wheel-before"].maps+phases["wheel-estimate"].maps+phases["wheel-gap"].maps;
  const changedMaps=["growth","shrink","key-reset","estimate-reset","gap-reset"].map(name=>phases[name].maps);
  const qualifiedSignatureWaste=controlsHealthy&&boundarySafe&&phases["stable-before"].maps>=60&&phases["stable-after"].maps>=12&&
    ["wheel-before","wheel-estimate","wheel-gap"].every(name=>phases[name].maps>=1)&&changedMaps.every(n=>n>=1);
  const correct=controlsHealthy&&boundarySafe&&initial.signatureMaps===1&&stableMaps===0&&wheelMaps===0&&
    changedMaps.every(n=>n===1)&&final.signatureMaps===6&&final.signatureSlots===12000;
  return {passed:correct,complete,controlsHealthy,boundarySafe,decisive:qualifiedSignatureWaste||correct,qualifiedSignatureWaste,
    stableMaps,stableSlots,wheelMaps,changedMaps,wholeMaps:final.signatureMaps,wholeSlots:final.signatureSlots,
    initial,stable,scrolled,growth,grown,shrunk,keyReset,estimateScroll,estimateReset,gapScroll,gapReset,final,phaseDeltas,boundary,
    rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,sockets,realOperations:0,
    scope:"Actual isolated ordinary VirtualListEngine, 2000 immutable synthetic rows, 72 real parent render commits, 3 trusted native wheels, actual grow/shrink anchor and key/estimate/gap reset geometry. Native map result arrays counted only when exact synthetic signature shape, stable itemSnapshot also verified independently via estimate function counts. Constructor/CPU/latency not measured. No app or service."};
}
