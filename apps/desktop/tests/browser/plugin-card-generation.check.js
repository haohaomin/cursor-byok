// All list/inspect operations are intercepted non-destructive fixture reports.
// No real card, account, provider, reset, credential, file, or network action.
async page => {
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Loopback fixture only");
  const results=[];
  for(const mode of ["ordinary","metadata-only","replace-after","replace-during","replace-hidden","remove-after"]){
    await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&cardGeneration="+mode+"#/plugins",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async mode=>{
      const f=window.managerFixture,g=f.plugin.resources[0];
      g.canRefresh=false;
      g.resources.forEach((item,i)=>{item.createdAtMs=100+i});
      g.actions=[
        {id:"synthetic-list-card",displayName:"Synthetic list card",description:null,target:"resource",destructive:false,automation:null},
        {id:"synthetic-inspect-card",displayName:"Synthetic inspect card",description:null,target:"card",destructive:false,automation:null},
      ];
      const old=structuredClone(g.resources.find(item=>item.id==="a"));
      const audit=window.cardGenerationAudit={calls:[],blocked:[],release:null,old};
      const fake=window.fetch;
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),
          method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        const action=u.pathname.match(/^\/__byok-api__\/api\/plugins\/fixture\.manager\/resources\/account\/a\/actions\/(synthetic-list-card|synthetic-inspect-card)$/)?.[1];
        if(u.origin===location.origin&&method==="POST"&&action){
          const body=JSON.parse(String(init?.body??"{}"));
          const valid=action==="synthetic-list-card"?JSON.stringify(body)==="{}":
            Object.keys(body).length===1&&["fixture-card-100","fixture-card-901"].includes(body.cardId);
          const generation=g.resources.find(item=>item.id==="a")?.createdAtMs??null;
          if(valid&&generation!==null){
            audit.calls.push({action,body,generation});
            const response=()=>Response.json({title:"Synthetic cards result",description:null,cards:[
              {id:"fixture-card-"+generation,title:"Synthetic card "+generation,status:"available",grantedAtMs:null,expiresAtMs:null,fields:[]}
            ]});
            // The first list response owns the generation captured at send.
            if(mode==="replace-during"&&action==="synthetic-list-card"&&audit.calls.length===1){
              return new Promise(resolve=>{audit.release=()=>{audit.release=null;resolve(response())}});
            }
            return Promise.resolve(response());
          }
        }
        if(u.origin!==location.origin||method!=="GET"){
          audit.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:"Nonfixture operation blocked"},{status:403}));
        }
        return fake(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
    },mode);
    const opener=page.getByRole("button",{name:"账号管理",exact:true});
    await opener.click();
    const manager=page.getByRole("dialog",{name:"Account refresh fixture 账号管理",exact:true});
    const result=page.getByRole("dialog",{name:"Synthetic cards result",exact:true});
    const row=name=>manager.getByText(name,{exact:true}).locator("../..");
    const list=name=>row(name).getByRole("button",{name:"Synthetic list card",exact:true});
    const inspect=()=>result.getByRole("button",{name:"Synthetic inspect card",exact:true});
    const calls=()=>page.evaluate(()=>window.cardGenerationAudit.calls.slice());
    const change=async kind=>{
      const publication=await page.evaluate(async kind=>{
        const f=window.managerFixture,g=f.plugin.resources[0],a=window.cardGenerationAudit;
        if(kind==="remove")g.resources=g.resources.filter(item=>item.id!=="a");
        else {
          const updated={...a.old,createdAtMs:kind==="metadata"?100:901,displayName:kind==="metadata"?"Renamed original a":"Replacement account a",metrics:a.old.metrics.map(m=>({...m,value:55}))};
          if(g.resources.some(item=>item.id==="a"))g.resources=g.resources.map(item=>item.id==="a"?updated:item);
          else g.resources.unshift(updated);
        }
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
        const s=appStore.getSnapshot(),g2=s.plugins.find(x=>x.id==="fixture.manager").resources[0],item=g2.resources.find(x=>x.id==="a");
        return {route:location.hash,read:s.pluginListRead.status,generation:item?.createdAtMs??null,name:item?.displayName??null};
      },kind);
      check(publication.read==="ready"&&publication.generation===(kind==="remove"?null:kind==="metadata"?100:901),"Fixture failed to publish target identity");
      await frames();return publication;
    };
    await manager.waitFor();
    await list("Account a").click();
    let publication=null;
    if(mode==="replace-during"){
      await page.waitForFunction(()=>typeof window.cardGenerationAudit.release==="function");
      publication=await change("replace");
      await page.evaluate(()=>window.cardGenerationAudit.release());
    }
    await result.getByText("Synthetic card 100",{exact:true}).waitFor();
    await page.waitForFunction(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const s=appStore.getSnapshot();return s.pluginListRead.status==="ready";
    });
    await frames();
    if(mode==="replace-after"||mode==="metadata-only"||mode==="remove-after"){
      publication=await change(mode==="metadata-only"?"metadata":mode==="remove-after"?"remove":"replace");
    }
    if(mode==="replace-hidden"){
      await page.evaluate(()=>location.hash="/calls");
      await page.getByRole("heading",{name:"调用",exact:true}).waitFor();
      await result.waitFor({state:"hidden"});await page.waitForTimeout(500);
      publication=await change("replace");
      check(publication.route==="#/calls","Replacement was not published entirely off-route");
      await page.evaluate(()=>location.hash="/plugins");await manager.waitFor();await frames();
    }
    const shouldPermit=mode==="ordinary"||mode==="metadata-only";
    const cardVisible=await result.isVisible();
    const actionable=cardVisible&&await inspect().count()===1&&await inspect().isEnabled();
    if(actionable){
      // A stale action, if offered by baseline, receives only an invented report.
      // It cannot reach any real operation; report identity and card ID are audited.
      await inspect().click();
      await page.waitForFunction(()=>window.cardGenerationAudit.calls.length===2);
      await frames();
    }
    const beforeFresh=await calls();
    const expectedOld=shouldPermit?[
      {action:"synthetic-list-card",body:{},generation:100},
      {action:"synthetic-inspect-card",body:{cardId:"fixture-card-100"},generation:100}
    ]:[{action:"synthetic-list-card",body:{},generation:100}];
    const oldCorrect=actionable===shouldPermit&&JSON.stringify(beforeFresh)===JSON.stringify(expectedOld);
    if(await result.isVisible()){
      const close=result.getByRole("button",{name:"关闭",exact:true});
      await close.waitFor();
      await page.waitForFunction(()=>[...document.querySelectorAll('[role="dialog"] button')].some(el=>el.textContent.trim()==="关闭"&&!el.disabled));
      await close.click();await result.waitFor({state:"hidden"});
    }
    let fresh=null;
    if(!shouldPermit){
      if(mode==="remove-after")await change("replace");
      await list("Replacement account a").click();
      await result.getByText("Synthetic card 901",{exact:true}).waitFor();
      await inspect().waitFor();check(await inspect().isEnabled(),"Fresh new-generation card unavailable");
      await inspect().click();
      await page.waitForFunction(previous=>window.cardGenerationAudit.calls.length===previous+2,beforeFresh.length);
      const complete=await calls();
      fresh=complete.slice(beforeFresh.length);
      check(JSON.stringify(fresh)===JSON.stringify([
        {action:"synthetic-list-card",body:{},generation:901},
        {action:"synthetic-inspect-card",body:{cardId:"fixture-card-901"},generation:901}
      ]),"Fresh explicitly authorized report used wrong generation");
      await frames();
      const close=result.getByRole("button",{name:"关闭",exact:true});
      await page.waitForFunction(()=>[...document.querySelectorAll('[role="dialog"] button')].some(el=>el.textContent.trim()==="关闭"&&!el.disabled));
      await close.click();await result.waitFor({state:"hidden"});
    }
    const audit=await page.evaluate(()=>({calls:window.cardGenerationAudit.calls,blocked:window.cardGenerationAudit.blocked,held:Boolean(window.cardGenerationAudit.release)}));
    check(!audit.held&&!audit.blocked.length,"Unexpected synthetic operation");
    results.push({mode,passed:oldCorrect,publication,cardVisible,actionable,beforeFresh,fresh,audit});
  }
  return {passed:results.every(r=>r.passed),results,realAccounts:0,realActions:0};
}
