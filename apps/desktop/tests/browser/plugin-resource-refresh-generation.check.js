// Synthetic account refresh generations; no real account/refresh/provider/API transport.
async page => {
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback fixture only");
  const results=[];
  for(const mode of ["ordinary","metadata-only","replace-after","replace-during","replace-hidden","remove-readd"]){
    await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&refreshGeneration="+mode+"#/calls",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async()=>{
      const f=window.managerFixture,g=f.plugin.resources[0];
      const original={...structuredClone(g.resources[0]),id:"a",createdAtMs:100,displayName:"Original account a"};
      g.resources=[structuredClone(original)];g.canRefresh=true;g.selection.resourceId="a";
      const audit=window.refreshGenerationAudit={original,calls:[],receipts:[],reads:[],blocked:[],release:null};
      const fake=window.fetch;
      const current=()=>g.resources.find(x=>x.id==="a");
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin===location.origin&&method==="POST"&&u.pathname==="/__byok-api__/api/plugins/fixture.manager/resources/account/a/refresh"&&init?.body==null){
          const item=current(),generation=item?.createdAtMs??null;
          if(generation!==100&&generation!==901){audit.blocked.push([method,u.pathname,"generation",generation]);return Response.json({message:"Fixture unavailable identity"},{status:403})}
          audit.calls.push({generation,route:location.hash});
          const ordinal=audit.calls.filter(x=>x.generation===generation).length;
          if(generation===100&&ordinal===1){
            await new Promise(resolve=>{audit.release=()=>{audit.release=null;resolve()}});
            audit.receipts.push({generation,status:503});
            return Response.json({message:"Synthetic original refresh failed"},{status:503});
          }
          if(current()?.createdAtMs===generation)current().metrics[0].value=67;
          audit.receipts.push({generation,status:204});
          return new Response(null,{status:204});
        }
        if(u.origin!==location.origin||method!=="GET"){
          audit.blocked.push([method,u.pathname]);return Response.json({message:"Fixture blocks all non-refresh writes/external access"},{status:403});
        }
        if(u.pathname==="/__byok-api__/api/plugins"){
          audit.reads.push({generation:current()?.createdAtMs??null,route:location.hash,afterOldReceipt:audit.receipts.some(r=>r.generation===100&&r.status===503)});
        }
        return fake(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      await appStore.refreshPlugins();
      const s=appStore.getSnapshot(),actual=s.plugins.find(p=>p.id==="fixture.manager")?.resources[0]?.resources[0];
      if(s.pluginListRead.status!=="ready"||actual?.createdAtMs!==100)throw Error("Fixture original identity not published");
      location.hash="/plugins";
    });
    const opener=page.getByRole("button",{name:"账号管理",exact:true});
    const manager=page.getByRole("dialog",{name:"Account refresh fixture 账号管理",exact:true});
    const error=manager.getByRole("alert").filter({hasText:"Synthetic original refresh failed"});
    await opener.click();await manager.waitFor();
    await page.waitForFunction(()=>typeof window.refreshGenerationAudit.release==="function");
    const getAudit=()=>page.evaluate(()=>{const a=window.refreshGenerationAudit;return {calls:a.calls,receipts:a.receipts,reads:a.reads,blocked:a.blocked,held:a.release!==null}});
    const row=name=>manager.getByText(name,{exact:true}).locator("../..");
    const refresh=name=>row(name).getByRole("button",{name:/^(正在刷新…|刷新)$/});
    check((await getAudit()).calls.length===1,"Original automatic refresh did not begin exactly once");
    const change=async next=>{
      const publication=await page.evaluate(async next=>{
        const f=window.managerFixture,g=f.plugin.resources[0],a=window.refreshGenerationAudit;
        if(next==="remove"){g.resources=[];g.selection.resourceId=null}
        else{
          const item=structuredClone(a.original);
          item.createdAtMs=next==="metadata"?100:901;
          item.displayName=next==="metadata"?"Renamed original a":"Replacement account a";
          item.metrics[0].value=next==="metadata"?12:21;
          g.resources=[item];g.selection.resourceId="a";
        }
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
        const s=appStore.getSnapshot(),item=s.plugins.find(x=>x.id==="fixture.manager")?.resources[0]?.resources[0];
        return {read:s.pluginListRead.status,generation:item?.createdAtMs??null,name:item?.displayName??null,route:location.hash};
      },next);
      check(publication.read==="ready"&&publication.generation===(next==="remove"?null:next==="metadata"?100:901),"Synthetic authoritative publication was not accepted");
      await frames();await frames();return publication;
    };
    const release=async()=>{
      await page.evaluate(()=>{const a=window.refreshGenerationAudit;if(!a.release)throw Error("Missing held old fake refresh");a.release()});
      await page.waitForFunction(()=>window.refreshGenerationAudit.receipts.some(r=>r.generation===100&&r.status===503));
      await frames();await frames();
    };
    const visibleReceipt=async()=>{
      await error.waitFor();await frames();
      check((await getAudit()).receipts.some(r=>r.generation===100&&r.status===503),"Old fake 503 receipt did not settle");
    };
    const observe=async name=>({oldError:await error.isVisible(),nameVisible:await row(name).isVisible(),
      enabled:await row(name).isVisible()&&await refresh(name).isEnabled(),
      pending:await row(name).isVisible()&&(await refresh(name).getAttribute("aria-busy"))==="true",
      quotaUpdated:await row(name).getByText("周额度 剩余 67%",{exact:true}).isVisible()});
    let publication=null,readded=null,hidden=null,beforeReplacement=null,absence=null;
    const control=mode==="ordinary"||mode==="metadata-only";
    if(mode==="metadata-only")publication=await change("metadata");
    else if(mode==="replace-during"){
      publication=await change("replace");
      check((await getAudit()).calls.length===1,"Fixture new refresh ran before previously submitted same-ID fake receipt settled");
    }
    else if(mode==="replace-hidden"){
      await page.evaluate(()=>location.hash="/calls");
      await page.getByRole("heading",{name:"调用",exact:true}).waitFor();
      await manager.waitFor({state:"hidden"});await page.waitForTimeout(500);
      publication=await change("replace");
      check(publication.route==="#/calls"&&!await manager.isVisible(),"Replacement was not actually published while manager hidden");
      await release();await page.waitForTimeout(350);
      hidden={noNewBeforeReturn:(await getAudit()).calls.length===1,oldSettled:(await getAudit()).receipts.some(r=>r.generation===100&&r.status===503)};
      await page.evaluate(()=>location.hash="/plugins");await manager.waitFor();await frames();
    }
    if(mode!=="replace-hidden")await release();
    if(control||mode==="replace-after"||mode==="remove-readd"){
      await visibleReceipt();
      const originalName=mode==="metadata-only"?"Renamed original a":"Original account a";
      await page.waitForFunction(()=>window.refreshGenerationAudit.reads.some(x=>x.afterOldReceipt));
      await frames();
      beforeReplacement=await observe(originalName);
      check(beforeReplacement.oldError&&beforeReplacement.enabled&&!beforeReplacement.pending,"Same-generation failed fake receipt must remain visible/retryable");
      if(control){
        check((await getAudit()).calls.length===1,"Same-generation metadata triggered a redundant automatic refresh");
        await refresh(originalName).click();
        await page.waitForFunction(()=>window.refreshGenerationAudit.receipts.some(r=>r.generation===100&&r.status===204));
        await row(originalName).getByText("周额度 剩余 67%",{exact:true}).waitFor();
        await error.waitFor({state:"hidden"});
      }else if(mode==="replace-after")publication=await change("replace");
      else{
        publication=await change("remove");await error.waitFor({state:"hidden"});
        absence={oldError:await error.isVisible(),calls:(await getAudit()).calls.length};
        readded=await change("replace");
      }
    }
    const finalName=control?(mode==="metadata-only"?"Renamed original a":"Original account a"):"Replacement account a";
    // Require actual post-503 snapshot progress before evaluating no-new-call
    // baseline outcomes; the new refresh may complete immediately or never occur.
    await page.waitForFunction(()=>window.refreshGenerationAudit.reads.some(x=>x.afterOldReceipt));
    if(!control){
      try{
        await page.waitForFunction(()=>window.refreshGenerationAudit.receipts.some(r=>r.generation===901&&r.status===204),null,{timeout:1600});
        await row(finalName).getByText("周额度 剩余 67%",{exact:true}).waitFor({timeout:1600});
      }catch(cause){if(cause.name!=="TimeoutError")throw cause}
    }
    await frames();await frames();
    const final=await observe(finalName),audit=await getAudit();
    const expected=control?[{generation:100,status:503},{generation:100,status:204}]:[{generation:100,status:503},{generation:901,status:204}];
    const actualCalls=audit.calls.map(x=>x.generation),expectedCalls=control?[100,100]:[100,901];
    const noHiddenNew=audit.calls.every(x=>x.route==="#/plugins");
    check(audit.blocked.length===0,"Unexpected synthetic write/external access");
    const passed=!final.oldError&&final.nameVisible&&final.enabled&&!final.pending&&final.quotaUpdated&&
      JSON.stringify(audit.receipts)===JSON.stringify(expected)&&JSON.stringify(actualCalls)===JSON.stringify(expectedCalls)&&
      noHiddenNew&&(!hidden||hidden.noNewBeforeReturn&&hidden.oldSettled)&&(!absence||!absence.oldError&&absence.calls===1);
    results.push({mode,passed,publication,readded,hidden,beforeReplacement,absence,final,audit});
  }
  return {passed:results.every(r=>r.passed),results,realAccounts:0,realRefreshes:0,realProviders:0};
}
