async function(page){
  const assert=(v,m,d)=>{if(!v)throw Error("Fixture precondition: "+m+(d===undefined?"":": "+JSON.stringify(d)))};
  const boot=new URL(page.url()),origin=boot.origin,marker="virtual-range-map-allocation-v1-2";
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&!window.rangeAllocationFixture&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral fixture marker");
  const rawDenied=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET"||req.postData()!==null||u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){
      rawDenied.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    requestfailed:r=>requestFailures.push([r.method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  const wait=async()=>{await page.waitForTimeout(180);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))))};
  const snapshot=()=>page.evaluate(()=>window.rangeAllocationFixture.snapshot());
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const fixedGeometry=s=>s.documentFocused&&s.scrollHeight===60000&&s.spacerHeight===60000&&s.viewportHeight===300&&
    s.mounted.length>0&&s.mounted.length<40&&s.mounted.every(r=>r.height===30&&Math.abs(r.top-(r.index*30-s.scrollTop))<=1)&&s.mounted.some(r=>r.fullyVisible);
  let initial,stable,scrolled,growth,grown,shrunk,reset,boundary;
  try{
    await page.setViewportSize({width:820,height:558});
    await page.evaluate(async marker=>{
      const a=window.rangeAllocationBoundary={events:[],wheels:[],armed:false,privileged:0};
      const forbidden=()=>{a.privileged++;throw Error("No privileged action")};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:forbidden,readText:forbidden,write:forbidden,writeText:forbidden}});
      window.open=forbidden;
      for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])if(typeof window[k]==="function")window[k]=forbidden;
      const stop=e=>{a.events.push([e.type,e.isTrusted]);e.preventDefault();e.stopImmediatePropagation()};
      for(const type of ["pointerdown","pointerup","click","dblclick","auxclick","contextmenu","copy","cut","paste","keydown","keyup","beforeinput","input","change","submit"])
        document.addEventListener(type,stop,true);
      document.addEventListener("wheel",e=>{
        const view=document.querySelector('[role="region"][aria-label="Synthetic range allocation viewport"]');
        const ok=a.armed&&e.isTrusted&&view?.contains(e.target)&&e.deltaX===0&&e.deltaY>0&&!e.ctrlKey&&!e.shiftKey&&!e.altKey&&!e.metaKey;
        a.wheels.push({trusted:e.isTrusted,actualTarget:!!view?.contains(e.target),dx:e.deltaX,dy:e.deltaY,ok:!!ok});
        if(!ok)stop(e);
      },{capture:true,passive:false});
      // Actual Vite production-built HTML has already loaded the test-only
      // entry and its real bundled stylesheet. No dev client or HMR.
      if(document.documentElement.dataset.fixtureBootstrap!==marker||
        typeof window.__rangeAllocationMount!=="function")throw Error("Exact built synthetic mount required");
      window.rangeAllocationFixture=window.__rangeAllocationMount();
    },marker);
    await wait();
    initial=await snapshot();
    assert(fixedGeometry(initial)&&initial.scrollTop===0&&initial.used.length===1&&initial.pulse===0,"Actual measured initial geometry and one used RangeMap",initial);
    await page.evaluate(()=>window.rangeAllocationFixture.pulses());
    await wait();
    stable=await snapshot();
    assert(fixedGeometry(stable)&&stable.pulse===60&&stable.commits-initial.commits===60&&stable.scrollTop===initial.scrollTop&&
      eq(stable.mounted,initial.mounted)&&eq(stable.used,initial.used)&&stable.resets===initial.resets&&stable.changedUpdates===initial.changedUpdates,
      "Sixty distinct actual commits, stable input/geometry and map identity",stable);
    await page.evaluate(()=>{window.rangeAllocationFixture.markScroll();window.rangeAllocationBoundary.armed=true});
    const view=page.getByRole("region",{name:"Synthetic range allocation viewport",exact:true});await view.waitFor();
    const point=await view.evaluate(el=>{const r=el.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
      if(!el.contains(document.elementFromPoint(x,y)))throw Error("Actual viewport wheel target covered");return {x,y}});
    await page.mouse.move(point.x,point.y);await page.mouse.wheel(0,720);await wait();
    await page.evaluate(()=>{window.rangeAllocationBoundary.armed=false});
    scrolled=await snapshot();
    assert(fixedGeometry(scrolled)&&scrolled.scrollTop>30&&eq(scrolled.used,initial.used)&&scrolled.resets===stable.resets,
      "Actual trusted wheel and fixed-row coordinate map",scrolled);
    growth=await page.evaluate(()=>window.rangeAllocationFixture.growAboveAnchor());await wait();
    grown=await snapshot();const anchored=grown.mounted.find(r=>r.id===growth.anchor),changed=grown.mounted.find(r=>r.id===growth.grown);
    assert(grown.documentFocused&&grown.anchorStillMounted&&anchored&&Math.abs(anchored.top-growth.anchorTop)<=1&&
      Math.abs(grown.scrollTop-scrolled.scrollTop-growth.delta)<=1&&grown.spacerHeight===60000+growth.delta&&grown.scrollHeight===60000+growth.delta&&
      changed&&changed.height===60&&grown.changedUpdates>scrolled.changedUpdates&&grown.changedDelta-scrolled.changedDelta===growth.delta&&
      grown.resets===scrolled.resets&&eq(grown.used,initial.used),"Actual growth measured and prior visible anchor physically preserved", {growth,grown});
    // Restore the synthetic changed height before the independent key
    // reset. Otherwise the old visible overscan row could be legitimately
    // remeasured during reset before scrollToTop and obscure the control.
    await page.evaluate(id=>window.rangeAllocationFixture.shrinkGrown(id),growth.grown);await wait();
    shrunk=await snapshot();const again=shrunk.mounted.find(r=>r.id===growth.anchor),restored=shrunk.mounted.find(r=>r.id===growth.grown);
    assert(fixedGeometry(shrunk)&&shrunk.anchorStillMounted&&again&&Math.abs(again.top-growth.anchorTop)<=1&&
      Math.abs(shrunk.scrollTop-scrolled.scrollTop)<=1&&restored&&restored.height===30&&
      shrunk.changedDelta-grown.changedDelta===-growth.delta&&shrunk.resets===grown.resets&&eq(shrunk.used,initial.used),
      "Actual measured shrink restores original geometry and anchor",shrunk);
    await page.evaluate(()=>window.rangeAllocationFixture.replaceFirst());await wait();
    reset=await snapshot();
    assert(reset.documentFocused&&reset.scrollTop===0&&reset.resets===shrunk.resets+1&&eq(reset.used,initial.used)&&
      reset.mounted.some(r=>r.index===0&&r.id==="row-replaced-zero"&&Math.abs(r.top)<=1)&&reset.viewportHeight===300&&
      reset.spacerHeight===60000&&reset.scrollHeight===60000,"Actual accepted key change resets geometry in same RangeMap instance",reset);
    boundary=await page.evaluate(()=>window.rangeAllocationBoundary);
    assert(!boundary.events.length&&!boundary.privileged&&!boundary.armed&&boundary.wheels.length===1&&boundary.wheels.every(w=>w.ok),
      "Only one actual trusted native wheel, no activation or business transport",boundary);
  }finally{
    await page.evaluate(()=>{window.rangeAllocationFixture?.dispose();delete window.rangeAllocationFixture}).catch(()=>{});
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const stableNew=stable.constructed-initial.constructed,stableDiscarded=stable.discarded-initial.discarded,
    stableDiscardedSlots=stable.discardedRowSlots-initial.discardedRowSlots,
    newAfterMount=reset.constructed-initial.constructed;
  const boundarySafe=[rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>x.length===0);
  const qualifiedWaste=boundarySafe&&stableNew>=60&&stableDiscarded===stableNew&&stableDiscardedSlots===stableNew*2000;
  const correct=boundarySafe&&stableNew===0&&stableDiscarded===0&&stableDiscardedSlots===0&&newAfterMount===0;
  return {passed:correct,complete:true,controlsHealthy:true,boundarySafe,decisive:qualifiedWaste||correct,
    qualifiedWaste,stableNew,stableDiscarded,stableDiscardedSlots,newAfterMount,initial,stable,scrolled,growth,grown,shrunk,reset,boundary,
    rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,realOperations:0,
    scope:"Pure synthetic React VirtualList, 2000 stable rows and 60 distinct actual render commits. Instrumented actual RangeMap object identities and geometry reads; actual native wheel, measured preceding-row growth/shrink anchor and key-change reset. Counts of constructor/discarded allocations only, no measured latency or overall complexity claim. No app, provider, account, live API, credential or operation."};
}
