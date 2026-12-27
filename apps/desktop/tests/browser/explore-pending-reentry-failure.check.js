async page => {
  const assert = (ok,m,v) => { if(!ok) throw Error(m+(v===undefined?"":": "+JSON.stringify(v))); };
  const origin = new URL(page.url()).origin;
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated fixture loopback only");
  const actualTransport=[],pageErrors=[],consoleErrors=[],results=[];
  const onError=e=>pageErrors.push(String(e));
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  page.on("pageerror",onError);page.on("console",onConsole);
  const routeGuard=route=>{
    const req=route.request(),u=new URL(req.url());
    // All API responses in this fixture are in-memory. Only local development assets can use transport.
    const apiPath=u.pathname==="/api"||u.pathname.startsWith("/api/")||u.pathname==="/__byok-api__/api"||u.pathname.startsWith("/__byok-api__/api/");
    if(u.origin!==origin||req.method()!=="GET"||apiPath){
      actualTransport.push([req.method(),u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.route("**/*",routeGuard);
  const card=page.getByText("搜索子代理",{exact:true}).locator("xpath=ancestor::section[1]");
  const toggle=card.getByRole("switch",{name:"为 Explore 自动选择单价更低的模型",exact:true});
  const retry=card.getByRole("button",{name:"重试",exact:true});
  const writeFailure="Synthetic pending Explore save refused";
  const readFailure="Synthetic owed Explore refresh failed";
  const frames=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const ready=value=>toggle.locator('xpath=self::button[not(@disabled) and @aria-checked="'+value+'"]').waitFor({timeout:4000});
  const state=()=>page.evaluate(()=>{
    const f=window.explorePendingReturn;
    return {value:f.value,reads:f.reads,writes:f.writes,changedAuthority:f.changedAuthority,
      releasePending:!!f.releasePut,released:f.released,failNextRead:f.failNextRead,
      blocked:f.blocked,hash:location.hash,modelWrites:window.modelJsonDraftFixture?.writes??null};
  });
  const view=async()=>({
    visible:await toggle.isVisible(),count:await toggle.count(),enabled:await toggle.count()===1&&await toggle.isEnabled(),
    checked:await toggle.count()===1?await toggle.getAttribute("aria-checked"):null,
    localReadError:await card.getByRole("alert").filter({hasText:readFailure}).isVisible(),
    retry:await retry.isVisible()
  });
  function safe(s){
    assert(s.blocked.length===0&&s.modelWrites===0&&actualTransport.length===0&&pageErrors.length===0&&consoleErrors.length===0,
      "Unexpected fixture traffic/error; not qualified RED",{s,actualTransport,pageErrors,consoleErrors});
  }
  async function away(){
    await page.getByRole("link",{name:/^Cursor/}).click({noWaitAfter:true});
    await page.waitForURL(u=>u.hash==="#/harness/cursor");await frames();await page.waitForTimeout(700);
    await toggle.waitFor({state:"hidden"});
  }
  async function back(){
    await page.getByRole("link",{name:"系统设置",exact:true}).click({noWaitAfter:true});
    await page.waitForURL(u=>u.hash==="#/settings");await frames();await page.waitForTimeout(700);
    await card.waitFor();
  }
  async function setup(mode){
    await page.setViewportSize({width:980,height:720});
    await page.goto(origin+"/__byok-api__/tests/browser/model-json-drafts.html?explore-pending-return="+mode+"#/harness/cursor");
    await page.getByText("Synthetic JSON fixture model",{exact:true}).waitFor({timeout:60000});
    await page.evaluate(({writeFailure,readFailure})=>{
      const old=window.fetch,base="/__byok-api__/api",endpoint=base+"/settings/cheaper-explore";
      const f=window.explorePendingReturn={value:true,reads:[],writes:[],changedAuthority:null,
        releasePut:null,released:false,failNextRead:false,blocked:[]};
      function consume(response,receipt){
        for(const key of ["json","text"]){
          const fn=response[key].bind(response);
          response[key]=async()=>{const v=await fn();receipt.consumed=true;return v};
        }
        return response;
      }
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin){f.blocked.push([method,u.origin,u.pathname]);throw Error("Unexpected external operation")}
        if(u.pathname===endpoint&&!u.search){
          if(method==="GET"){
            const failure=f.failNextRead;f.failNextRead=false;
            const receipt={status:failure?503:200,value:failure?null:f.value,afterRelease:f.released,hash:location.hash,consumed:false};
            f.reads.push(receipt);
            return consume(failure?Response.json({message:readFailure},{status:503}):Response.json(f.value),receipt);
          }
          if(method==="PUT"){
            let value;try{value=JSON.parse(String(init?.body))}catch{}
            if(value!==false||f.writes.length){f.blocked.push([method,u.pathname,value]);throw Error("Unexpected synthetic preference write")}
            const receipt={value,status:null,consumed:false,hash:location.hash};
            f.writes.push(receipt);
            return new Promise(resolve=>{
              f.releasePut=ok=>{
                if(f.released)throw Error("Duplicate synthetic release");
                f.releasePut=null;f.released=true;receipt.status=ok?200:503;
                if(ok)f.value=value;
                resolve(consume(ok?Response.json(value):Response.json({message:writeFailure},{status:503}),receipt));
              };
            });
          }
        }
        if(method==="GET"){
          const response=await old(input,init);
          // The existing model fixture uses zh-CN. The demo initially has an en-US built-in Commit prompt.
          // Return already-matching fictional locale, rather than allowing automatic Commit PATCH.
          if(u.pathname===base+"/settings/commit"&&response.ok){
            const json=await response.json();return Response.json({...json,prompt_locale:"zh-CN"});
          }
          return response;
        }
        f.blocked.push([method,u.pathname]);throw Error("Nonfixture write prohibited");
      };
    },{writeFailure,readFailure});
    await back();await ready(true);
  }
  try{
    for(const mode of ["same-page-failure","return-success","return-failure","return-failure-read503","return-failure-leave-again"]){
      let phase="initial",initial=null,held=null,returned=null,leftAgain=null;
      try{
        await setup(mode);initial=await state();safe(initial);
        assert(initial.value===true&&initial.hash==="#/settings"&&initial.reads.length===1&&
          initial.reads[0].status===200&&initial.reads[0].value===true&&initial.reads[0].consumed&&
          initial.writes.length===0&&(await view()).checked==="true","Initial acknowledged state missing",initial);
        phase="held";
        await toggle.click();await page.waitForFunction(()=>typeof window.explorePendingReturn.releasePut==="function");
        held=await state();safe(held);
        assert(held.reads.length===1&&held.writes.length===1&&held.writes[0].value===false&&held.writes[0].status===null&&
          held.releasePending&&!held.released&&await toggle.isDisabled()&&(await view()).checked==="true","Actual held PUT missing",held);
        if(mode!=="same-page-failure"){
          phase="reentry";
          await away();
          if(mode.startsWith("return-failure")){
            await page.evaluate(mode=>{
              const f=window.explorePendingReturn;
              if(!f.releasePut||f.released||location.hash!=="#/harness/cursor")throw Error("Missing actual away/pending precondition");
              f.changedAuthority={before:f.value,after:false,hash:location.hash};f.value=false;
              f.failNextRead=mode==="return-failure-read503";
            },mode);
          }
          await back();returned=await state();safe(returned);
          assert(returned.releasePending&&!returned.released&&returned.reads.length===1&&returned.writes.length===1&&
            returned.hash==="#/settings"&&await toggle.isDisabled()&&(await view()).checked==="true",
            "Pending reentry already started competing read or lost original lock",returned);
          if(mode.startsWith("return-failure"))assert(returned.changedAuthority?.before===true&&returned.changedAuthority?.after===false&&
            returned.value===false,"External fictional authority change absent",returned);
          if(mode==="return-failure-leave-again"){
            await away();leftAgain=await state();safe(leftAgain);
            assert(leftAgain.hash==="#/harness/cursor"&&leftAgain.reads.length===1&&leftAgain.releasePending,"Actual second departure before receipt missing",leftAgain);
          }
        }
      }catch(e){
        const observed=await state().catch(()=>null);
        results.push({mode,eligible:false,phase,reason:String(e),initial,held,returned,observed});continue;
      }
      await page.evaluate(ok=>window.explorePendingReturn.releasePut(ok),mode==="return-success");
      await page.waitForFunction(()=>window.explorePendingReturn.writes[0]?.consumed===true,null,{timeout:4000});
      const expectedStatus=mode==="return-success"?200:503;
      let failureToast=false,toastGone=false;
      if(expectedStatus===503){
        try{
          const toast=page.getByText(writeFailure,{exact:true}).first();
          await toast.waitFor({timeout:4000});failureToast=true;
          await toast.waitFor({state:"hidden",timeout:10000});toastGone=true;
        }catch{}
      }
      await frames();await page.waitForTimeout(700);
      const settled=await state(),display=await view();safe(settled);
      const receiptOK=settled.released&&!settled.releasePending&&settled.writes.length===1&&
        settled.writes[0].status===expectedStatus&&settled.writes[0].consumed;
      let followup=null,correct=false;
      if(mode==="same-page-failure"||mode==="return-success"){
        const desired=mode==="return-success"?false:true;
        correct=receiptOK&&settled.value===desired&&settled.reads.length===1&&display.visible&&display.enabled&&
          display.checked===String(desired)&&(expectedStatus===200||(failureToast&&toastGone));
      }else if(mode==="return-failure-leave-again"){
        // No deferred read while the visit is retired/hidden; the next actual
        // activation should perform one ordinary confirmation instead.
        const hiddenOK=receiptOK&&failureToast&&toastGone&&settled.hash==="#/harness/cursor"&&settled.reads.length===1&&!display.visible;
        await back();await ready(false);await frames();
        const after=await state(),afterView=await view();safe(after);
        const reread=after.reads[1];followup={after,afterView,hiddenOK};
        correct=hiddenOK&&after.writes.length===1&&after.reads.length===2&&reread?.afterRelease&&reread.status===200&&reread.value===false&&reread.consumed&&reread.hash==="#/settings"&&afterView.visible&&afterView.enabled&&afterView.checked==="false";
      }else if(mode==="return-failure"){
        const reread=settled.reads[1];
        correct=receiptOK&&failureToast&&toastGone&&settled.reads.length===2&&reread?.afterRelease&&reread.status===200&&
          reread.value===false&&reread.consumed&&display.visible&&display.enabled&&display.checked==="false";
      }else{
        const reread=settled.reads[1];
        // Only a real consumed 503 qualifies as the read-failure control. If no GET happened, do not invent it.
        const actual503=settled.reads.length===2&&reread?.afterRelease&&reread.status===503&&reread.consumed;
        if(receiptOK&&failureToast&&toastGone&&actual503&&display.localReadError&&display.retry&&!display.visible){
          await retry.click();await ready(false);await frames();
          const after=await state(),afterView=await view();safe(after);
          const retryRead=after.reads[2];
          followup={after,afterView};
          correct=after.writes.length===1&&after.reads.length===3&&retryRead?.afterRelease&&retryRead.status===200&&
            retryRead.value===false&&retryRead.consumed&&afterView.visible&&afterView.enabled&&afterView.checked==="false"&&!afterView.retry;
        }
      }
      const missingOwedRead=mode.startsWith("return-failure")&&mode!=="return-failure-leave-again"&&receiptOK&&failureToast&&toastGone&&settled.reads.length===1;
      const staleInteractive=missingOwedRead&&settled.value===false&&display.visible&&display.enabled&&display.checked==="true";
      const actualFailedRead=settled.reads.slice(1).some(x=>x.status===503&&x.consumed&&x.afterRelease);
      const observationComplete=receiptOK&&(expectedStatus===200||(failureToast&&toastGone));
      results.push({mode,eligible:true,observationComplete,correct,receiptOK,failureToast,toastGone,missingOwedRead,staleInteractive,
        actualFailedRead,initial,held,returned,leftAgain,settled,display,followup});
    }
  }finally{
    await page.unroute("**/*",routeGuard);page.off("pageerror",onError);page.off("console",onConsole);
  }
  const controlsHealthy=["same-page-failure","return-success"].every(mode=>{
    const r=results.find(x=>x.mode===mode);return r?.eligible&&r.correct;
  });
  const boundarySafe=actualTransport.length===0&&pageErrors.length===0&&consoleErrors.length===0&&
    results.every(r=>{const s=r.followup?.after??r.settled??r.observed;return s&&!s.blocked.length&&s.modelWrites===0;});
  const coverageComplete=results.length===5&&results.every(r=>r.eligible&&r.observationComplete);
  const read503ActuallyConsumed=!!results.find(r=>r.mode==="return-failure-read503")?.actualFailedRead;
  // Missing GET plus actual mismatching visible state, not a hypothetical 503, is the only proposed RED.
  const qualifiedRed=boundarySafe&&controlsHealthy&&results.some(r=>r.eligible&&r.staleInteractive);
  return {passed:boundarySafe&&coverageComplete&&controlsHealthy&&results.every(r=>r.correct),
    qualifiedRed,controlsHealthy,coverageComplete,read503ActuallyConsumed,inconclusive:!boundarySafe||!coverageComplete||!controlsHealthy,
    results,actualTransport,pageErrors,consoleErrors,realWrites:0,
    boundary:"Only fake boolean API; actual API transport blocked, no real Explore task/model/configuration or write"};
}
