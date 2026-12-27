// Cross-manager refresh slot generations: only in-memory synthetic refresh responses.
// No actual account, provider, credential, native operation, or API transport.
async (page,{includeClosedWait=false}={}) => {
  const check=(ok,m)=>{if(!ok)throw Error(m)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback fixture only");
  const results=[];
  for(const mode of ["same-generation-join","replacement-waits","replacement-waits-hidden",...(includeClosedWait?["replacement-waits-closed"]:[])]){
    await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&crossManagerGeneration="+mode+"#/calls",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async()=>{
      const f=window.managerFixture,g=f.plugin.resources[0];
      const original={...structuredClone(g.resources[0]),id:"a",createdAtMs:100,displayName:"Original account a"};
      g.resources=[structuredClone(original)];g.canRefresh=true;g.selection.resourceId="a";
      const a=window.crossManagerGenerationAudit={original,calls:[],receipts:[],events:[],blocked:[],reads:[],release:null,active:0,maxActive:0,oldRow:null,waitingRow:null};
      const prior=window.fetch;
      const current=()=>g.resources.find(x=>x.id==="a");
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin===location.origin&&method==="POST"&&u.pathname==="/__byok-api__/api/plugins/fixture.manager/resources/account/a/refresh"&&init?.body==null){
          const generation=current()?.createdAtMs??null;
          if(generation!==100&&generation!==901){a.blocked.push([method,u.pathname,generation]);return Response.json({message:"Fixture rejects unrecognized generation"},{status:403})}
          a.calls.push({generation,route:location.hash});
          a.active++;a.maxActive=Math.max(a.maxActive,a.active);a.events.push(["start",generation]);
          const ordinal=a.calls.filter(x=>x.generation===generation).length;
          let status=204;
          try{
            if(generation===100&&ordinal===1){
              await new Promise(resolve=>{a.release=()=>{a.release=null;resolve()}});
              status=503;
              return Response.json({message:"Synthetic old cross-manager refresh failed"},{status});
            }
            if(current()?.createdAtMs===generation)current().metrics[0].value=67;
            return new Response(null,{status});
          }finally{
            a.active--;a.receipts.push({generation,status});a.events.push(["settle",generation,status]);
          }
        }
        if(u.origin!==location.origin||method!=="GET"){
          a.blocked.push([method,u.pathname]);return Response.json({message:"Fixture blocks all other writes/external operations"},{status:403});
        }
        if(u.pathname==="/__byok-api__/api/plugins")a.reads.push({generation:current()?.createdAtMs??null,route:location.hash});
        return prior(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
      const s=appStore.getSnapshot(),item=s.plugins.find(p=>p.id==="fixture.manager")?.resources[0]?.resources[0];
      if(s.pluginListRead.status!=="ready"||item?.createdAtMs!==100)throw Error("Original generation not accepted");
      location.hash="/plugins";
    });
    const manager=page.getByRole("dialog",{name:"Account refresh fixture 账号管理",exact:true});
    const opener=page.getByRole("button",{name:"账号管理",exact:true});
    const row=name=>manager.getByText(name,{exact:true}).locator("../..");
    const refresh=name=>row(name).getByRole("button",{name:/^(正在刷新…|刷新)$/});
    const error=manager.getByRole("alert").filter({hasText:"Synthetic old cross-manager refresh failed"});
    const audit=()=>page.evaluate(()=>{const a=window.crossManagerGenerationAudit;return {calls:a.calls,receipts:a.receipts,events:a.events,blocked:a.blocked,reads:a.reads,active:a.active,maxActive:a.maxActive,held:a.release!==null}});
    const close=async()=>{
      const cancel=manager.getByRole("button",{name:"取消",exact:true});
      check(await cancel.isEnabled(),"Closing a manager with background refresh must remain available");
      await cancel.click();await manager.waitFor({state:"hidden"});await frames();
    };
    const release=async()=>{
      await page.evaluate(()=>{const a=window.crossManagerGenerationAudit;if(!a.release)throw Error("Missing old fake receipt");a.release()});
      await page.waitForFunction(()=>window.crossManagerGenerationAudit.receipts.some(r=>r.generation===100&&r.status===503));
      await frames();await frames();
    };
    await opener.click();await manager.waitFor();
    await page.waitForFunction(()=>typeof window.crossManagerGenerationAudit.release==="function");
    await row("Original account a").evaluate(el=>{window.crossManagerGenerationAudit.oldRow=el});
    check((await audit()).calls.length===1,"Expected one original in-flight fake request");
    await close();
    await page.waitForFunction(()=>!window.crossManagerGenerationAudit.oldRow.isConnected);
    const oldUnmounted=await page.evaluate(()=>!window.crossManagerGenerationAudit.oldRow.isConnected);
    check(oldUnmounted,"Original manager's actual row DOM was not removed");
    const same=mode==="same-generation-join";
    let publication=null;
    if(!same){
      publication=await page.evaluate(async()=>{
        const f=window.managerFixture,g=f.plugin.resources[0],a=window.crossManagerGenerationAudit,item=structuredClone(a.original);
        item.createdAtMs=901;item.displayName="Replacement account a";item.metrics[0].value=21;
        g.resources=[item];g.selection.resourceId="a";
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
        const s=appStore.getSnapshot(),actual=s.plugins.find(p=>p.id==="fixture.manager")?.resources[0]?.resources[0];
        return {read:s.pluginListRead.status,generation:actual?.createdAtMs,name:actual?.displayName,route:location.hash};
      });
      check(publication.read==="ready"&&publication.generation===901&&publication.name==="Replacement account a","Current synthetic replacement not accepted before reopening");
    }
    const name=same?"Original account a":"Replacement account a";
    await opener.click();await manager.waitFor();await row(name).waitFor();
    const freshRow=await row(name).evaluate(el=>{const a=window.crossManagerGenerationAudit;a.waitingRow=el;return el!==a.oldRow&&el.isConnected&&!a.oldRow.isConnected});
    check(freshRow,"Reopening reused the old manager row rather than a fresh component");
    await page.waitForFunction(()=>window.crossManagerGenerationAudit.calls.length>1||Array.from(document.querySelectorAll('[role="dialog"] button[aria-busy="true"]')).some(e=>e.textContent?.includes("正在刷新")));
    const heldAudit=await audit(),beforeRelease={calls:heldAudit.calls.map(r=>r.generation),active:heldAudit.active,maxActive:heldAudit.maxActive,busy:(await refresh(name).getAttribute("aria-busy"))==="true",held:heldAudit.held};
    const waited=JSON.stringify(beforeRelease.calls)===JSON.stringify([100])&&beforeRelease.active===1&&beforeRelease.maxActive===1&&beforeRelease.busy&&beforeRelease.held;
    let suspended=null;
    if(mode==="replacement-waits-hidden"){
      await page.evaluate(()=>location.hash="/calls");
      await page.getByRole("heading",{name:"调用",exact:true}).waitFor();
      await manager.waitFor({state:"hidden"});await page.waitForTimeout(500);
      check(!await manager.isVisible(),"Waiting manager must be hidden before releasing old request");
    }else if(mode==="replacement-waits-closed"){
      await close();
      await page.waitForFunction(()=>!window.crossManagerGenerationAudit.waitingRow.isConnected);
      check(await page.evaluate(()=>!window.crossManagerGenerationAudit.waitingRow.isConnected),"Waiting manager was not really closed");
    }
    await release();
    if(mode.endsWith("-hidden")||mode.endsWith("-closed")){
      await page.waitForTimeout(400);
      const inactive=await audit();
      suspended={calls:inactive.calls.map(r=>r.generation),active:inactive.active,maxActive:inactive.maxActive,managerHidden:!await manager.isVisible(),oldSettled:inactive.receipts.some(r=>r.generation===100&&r.status===503)};
      if(mode.endsWith("-hidden"))await page.evaluate(()=>location.hash="/plugins");
      else await opener.click();
      await manager.waitFor();await row(name).waitFor();await frames();
    }
    let retryControl=null;
    if(same){
      await error.waitFor();await frames();
      retryControl={oldError:await error.isVisible(),enabled:await refresh(name).isEnabled(),pending:(await refresh(name).getAttribute("aria-busy"))==="true",calls:(await audit()).calls.map(r=>r.generation)};
      if(retryControl.enabled&&!retryControl.pending&&JSON.stringify(retryControl.calls)===JSON.stringify([100])){
        await refresh(name).click();
        await page.waitForFunction(()=>window.crossManagerGenerationAudit.receipts.some(r=>r.generation===100&&r.status===204));
        await row(name).getByText("周额度 剩余 67%",{exact:true}).waitFor();
        await error.waitFor({state:"hidden"});
      }
    }else{
      try{
        await page.waitForFunction(()=>window.crossManagerGenerationAudit.receipts.some(r=>r.generation===901&&r.status===204),null,{timeout:1800});
        await row(name).getByText("周额度 剩余 67%",{exact:true}).waitFor({timeout:1600});
      }catch(cause){if(cause.name!=="TimeoutError")throw cause}
    }
    await frames();await frames();
    const final={oldError:await error.isVisible(),enabled:await refresh(name).isEnabled(),pending:(await refresh(name).getAttribute("aria-busy"))==="true",quota:await row(name).getByText("周额度 剩余 67%",{exact:true}).isVisible()};
    const evidence=await audit();
    const expectedGeneration=same?100:901;
    const expectedEvents=[["start",100],["settle",100,503],["start",expectedGeneration],["settle",expectedGeneration,204]];
    const expectedCalls=[100,expectedGeneration];
    const expectedReceipts=[{generation:100,status:503},{generation:expectedGeneration,status:204}];
    check(evidence.blocked.length===0,"Unexpected synthetic write/external access");
    const inactiveSafe=!suspended||suspended.managerHidden&&suspended.oldSettled&&suspended.active===0&&JSON.stringify(suspended.calls)===JSON.stringify([100]);
    const sameSafe=!same||Boolean(retryControl?.oldError&&retryControl.enabled&&!retryControl.pending&&JSON.stringify(retryControl.calls)===JSON.stringify([100]));
    const passed=oldUnmounted&&freshRow&&waited&&inactiveSafe&&sameSafe&&
      !final.oldError&&final.enabled&&!final.pending&&final.quota&&evidence.maxActive===1&&evidence.active===0&&
      JSON.stringify(evidence.calls.map(r=>r.generation))===JSON.stringify(expectedCalls)&&
      evidence.calls.every(r=>r.route==="#/plugins")&&JSON.stringify(evidence.events)===JSON.stringify(expectedEvents)&&
      JSON.stringify(evidence.receipts)===JSON.stringify(expectedReceipts);
    results.push({mode,passed,publication,oldUnmounted,freshRow,beforeRelease,suspended,retryControl,final,evidence});
  }
  return {passed:results.every(r=>r.passed),results,realAccounts:0,realRefreshes:0,realProviders:0};
}
