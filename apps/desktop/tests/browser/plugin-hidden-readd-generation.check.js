// Existing synthetic plugin manager entry. GET-only descriptor publication;
// no authorization, account mutation, filesystem, copy, or provider call.
async page => {
  const check=(ok,message)=>{if(!ok)throw Error(message)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Loopback only");
  const results=[];
  const cases=[
    {name:"hidden-remove-readd-manager",kind:"manager",path:"both-hidden"},
    {name:"hidden-remove-readd-add",kind:"add",path:"both-hidden"},
    {name:"hidden-absence-visible-before-readd",kind:"manager",path:"return-absent"},
    {name:"retained-manager-control",kind:"manager",path:"retained"},
    {name:"retained-add-control",kind:"add",path:"retained"},
    {name:"failed-list-retains-manager-control",kind:"manager",path:"failed-read"},
  ];
  for(const test of cases){
    await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?hiddenGeneration="+test.name+"#/calls",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async()=>{
      const fixture=window.managerFixture;
      fixture.plugin.resources[0].canRefresh=false;
      const previous=window.fetch;
      const replacement=structuredClone(fixture.plugin);
      replacement.version="0.0.1";
      replacement.resources[0].resources.forEach(account=>{account.createdAtMs=1000});
      const audit=window.hiddenGenerationAudit={mode:"original",reads:[],blocked:[]};
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||method!=="GET"){
          audit.blocked.push([method,u.pathname]);throw Error("Only isolated synthetic GET permitted");
        }
        if(u.pathname==="/__byok-api__/api/plugins"){
          audit.reads.push(audit.mode);
          if(audit.mode==="absent")return Response.json([]);
          if(audit.mode==="failed")return Response.json({message:"Synthetic descriptor failure"},{status:503});
          if(audit.mode==="replacement")return Response.json([replacement]);
        }
        return previous(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      await appStore.refreshPlugins();location.hash="/plugins";
    });
    const add=test.kind==="add";
    const opener=page.getByRole("button",{name:add?"添加账号":"账号管理",exact:true});
    const dialog=page.getByRole("dialog",{name:add?"添加 Account refresh fixture 账号":"Account refresh fixture 账号管理",exact:true});
    const snapshot=()=>page.evaluate(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const p=appStore.getSnapshot();return {
        route:location.hash,read:p.pluginListRead.status,
        descriptors:p.plugins.map(plugin=>({id:plugin.id,version:plugin.version}))
      };
    });
    const change=async mode=>{
      await page.evaluate(async mode=>{
        window.hiddenGenerationAudit.mode=mode;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        await appStore.refreshPlugins();
      },mode);
      return snapshot();
    };
    async function away(){
      await page.goBack();
      await page.waitForFunction(()=>location.hash==="#/calls");
      await dialog.waitFor({state:"hidden"});await page.waitForTimeout(650);
    }
    async function comeBack(){
      await page.goForward();
      await page.waitForFunction(()=>location.hash==="#/plugins");await frames();
    }
    const close=()=>dialog.getByRole("button",{name:"取消",exact:true}).click();
    const settle=async()=>{await frames();await frames();await page.waitForTimeout(300)};
    await page.waitForFunction(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const s=appStore.getSnapshot();
      return s.pluginListRead.status==="ready"&&s.plugins.length===1&&s.plugins[0].version==="0.0.0";
    });
    await opener.click();await dialog.waitFor();await frames();
    await away();
    let absent=null,replacement=null,failed=null;
    if(test.path==="both-hidden"||test.path==="return-absent"){
      absent=await change("absent");
      check(absent.route==="#/calls"&&absent.read==="ready"&&absent.descriptors.length===0,"Absent descriptor not confirmed during hidden visit");
      await settle();
      if(test.path==="return-absent"){
        await comeBack();await opener.waitFor({state:"hidden"});await dialog.waitFor({state:"hidden"});await settle();
      }
      replacement=await change("replacement");
      check(replacement.read==="ready"&&replacement.descriptors.length===1&&replacement.descriptors[0].id==="fixture.manager"&&replacement.descriptors[0].version==="0.0.1","Same-ID replacement descriptor not confirmed");
      if(test.path==="both-hidden"){
        check(replacement.route==="#/calls"&&!await dialog.isVisible(),"Replacement unexpectedly navigated or activated dialog");
        await settle();await comeBack();
      }
    }else{
      if(test.path==="failed-read"){
        failed=await change("failed");
        check(failed.route==="#/calls"&&failed.read==="unavailable"&&failed.descriptors[0]?.version==="0.0.0","Failed read did not retain original metadata");
        const original=await change("original");
        check(original.route==="#/calls"&&original.read==="ready"&&original.descriptors[0]?.version==="0.0.0","Original descriptor did not recover");
      }
      await comeBack();
    }
    await opener.waitFor();
    await page.waitForFunction(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const s=appStore.getSnapshot();
      return s.pluginListRead.status==="ready"&&s.plugins.length===1;
    });
    await settle();
    const reopened=await dialog.isVisible();
    const shouldRetain=test.path==="retained"||test.path==="failed-read";
    const correct=reopened===shouldRetain;
    if(reopened)await close();
    await dialog.waitFor({state:"hidden"});
    await opener.click();await dialog.waitFor();const fresh=await dialog.isVisible();
    await close();await dialog.waitFor({state:"hidden"});
    const audit=await page.evaluate(()=>({reads:window.hiddenGenerationAudit.reads,blocked:window.hiddenGenerationAudit.blocked}));
    check(fresh&&audit.blocked.length===0,"Fresh synthetic interaction failed or attempted mutation");
    results.push({case:test.name,correct,expectedRetained:shouldRetain,reopened,fresh,absent,replacement,failed,audit});
  }
  return {passed:results.every(x=>x.correct),results,realAccounts:0};
}
