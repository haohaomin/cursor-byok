// Inspect only the real confirmation UI with an invented account directory.
// All non-GET and external transport is blocked. Never confirm any operation.
async page => {
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Loopback only");
  const results=[];
  for(const kind of ["resource","delete"]){
    for(const mode of ["ordinary","metadata-only","replace-visible","remove-visible","replace-hidden"]){
      await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&confirmGeneration="+kind+"-"+mode+"#/plugins",{waitUntil:"domcontentloaded"});
      await page.waitForFunction(()=>Boolean(window.managerFixture));
      await page.evaluate(async()=>{
        const f=window.managerFixture,g=f.plugin.resources[0];
        g.canRefresh=false;
        g.resources.forEach((item,i)=>{item.createdAtMs=100+i});
        g.actions=[{id:"synthetic-account-review",displayName:"Synthetic account review",description:"Fixture confirmation only",target:"resource",destructive:true,automation:null}];
        const audit=window.confirmGenerationAudit={mode:"original",reads:[],blocked:[],original:structuredClone(g.resources.find(x=>x.id==="a"))};
        const fake=window.fetch;
        window.fetch=(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input,location.href);
          const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(u.origin!==location.origin||method!=="GET"){
            audit.blocked.push([method,u.pathname]);
            return Promise.resolve(Response.json({message:"Fixture blocks all non-read operations"},{status:403}));
          }
          if(u.pathname==="/__byok-api__/api/plugins")audit.reads.push(audit.mode);
          return fake(input,init);
        };
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        await appStore.refreshPlugins();
      });
      await page.getByRole("button",{name:"账号管理",exact:true}).click();
      const manager=page.getByRole("dialog",{name:"Account refresh fixture 账号管理",exact:true});
      const isDelete=kind==="delete";
      const trigger=name=>manager.getByText(name,{exact:true}).locator("../..").getByRole("button",{name:isDelete?"删除":"Synthetic account review",exact:true});
      const prompt=page.getByRole("alertdialog",{name:isDelete?"删除账号":"Synthetic account review",exact:true});
      const confirm=prompt.getByRole("button",{name:isDelete?"删除":"确认",exact:true}); // observe only
      const observe=async()=>{
        const visible=await prompt.isVisible();
        return {visible,enabled:visible&&await confirm.count()===1&&await confirm.isEnabled(),text:visible?await prompt.innerText():null};
      };
      const audit=()=>page.evaluate(()=>({reads:window.confirmGenerationAudit.reads.slice(),blocked:window.confirmGenerationAudit.blocked.slice()}));
      const cancel=async()=>{
        if(await prompt.isVisible())await prompt.getByRole("button",{name:"取消",exact:true}).click();
        await prompt.waitFor({state:"hidden"});await frames();
      };
      const change=async next=>{
        const publication=await page.evaluate(async next=>{
          const f=window.managerFixture,g=f.plugin.resources[0],a=window.confirmGenerationAudit;
          a.mode=next;
          if(next==="remove")g.resources=g.resources.filter(x=>x.id!=="a");
          else{
            const updated={...a.original,createdAtMs:next==="metadata"?100:901,
              displayName:next==="metadata"?"Renamed original a":"Replacement account a",
              metrics:a.original.metrics.map(m=>({...m,value:55}))};
            if(g.resources.some(x=>x.id==="a"))g.resources=g.resources.map(x=>x.id==="a"?updated:x);
            else g.resources.unshift(updated);
          }
          const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
          const s=appStore.getSnapshot(),g2=s.plugins.find(x=>x.id==="fixture.manager").resources[0],
            item=g2.resources.find(x=>x.id==="a");
          return {route:location.hash,read:s.pluginListRead.status,generation:item?.createdAtMs??null,name:item?.displayName??null};
        },next);
        check(publication.read==="ready"&&publication.generation===(next==="remove"?null:next==="metadata"?100:901),"Authoritative synthetic identity was not published");
        await frames();await frames();return publication;
      };
      await manager.waitFor();await trigger("Account a").click();await prompt.waitFor();await frames();
      const before=await observe();
      check(before.visible&&before.enabled&&before.text.includes("Account a")&&!(await audit()).blocked.length,"Initial confirmation did not own the original synthetic account");
      let publication=null,readded=null,hidden=null,afterReadd=null;
      if(mode==="metadata-only")publication=await change("metadata");
      else if(mode==="replace-visible")publication=await change("replace");
      else if(mode==="remove-visible")publication=await change("remove");
      else if(mode==="replace-hidden"){
        await page.evaluate(()=>location.hash="/calls");
        await page.getByRole("heading",{name:"调用",exact:true}).waitFor();
        await prompt.waitFor({state:"hidden"});await page.waitForTimeout(500);
        hidden=!await prompt.isVisible();
        publication=await change("replace");
        check(publication.route==="#/calls"&&hidden,"Synthetic replacement did not occur away from the manager");
        await page.evaluate(()=>location.hash="/plugins");await manager.waitFor();await frames();await frames();
      }
      const after=await observe();
      const expectedRetained=mode==="ordinary"||mode==="metadata-only";
      const safe=state=>!state.visible||!state.enabled;
      let correct=expectedRetained?after.visible&&after.enabled:safe(after);
      if(mode==="remove-visible"){
        // Same ID returns without any new click. An unavailable prompt must not
        // become actionable again. No confirm is ever dispatched even on baseline.
        readded=await change("replace");
        afterReadd=await observe();
        correct=correct&&safe(afterReadd);
      }
      await cancel();
      check(!await prompt.isVisible(),"Cancel did not end stale/current confirmation");
      const targetName=mode==="ordinary"?"Account a":mode==="metadata-only"?"Renamed original a":"Replacement account a";
      await trigger(targetName).click();await prompt.waitFor();await frames();
      const fresh=await observe();
      check(fresh.visible&&fresh.enabled&&fresh.text.includes(targetName)&&!fresh.text.includes("来源不可用"),
        "Fresh explicit confirmation did not target the current account without a stale error");
      await cancel();
      const evidence=await audit();
      check(evidence.blocked.length===0,"Any non-GET would violate the test boundary");
      results.push({kind,mode,passed:correct,before,publication,after,readded,afterReadd,hidden,fresh,audit:evidence});
    }
  }
  return {passed:results.every(r=>r.passed),results,realAccounts:0,realActions:0,confirmedDestructive:0};
}
