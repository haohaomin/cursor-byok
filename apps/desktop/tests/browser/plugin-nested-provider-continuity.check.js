// GET-only synthetic nested provider continuity. Never save any model/account change.
async page => {
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback fixture only");
  const results=[];
  for(const mode of ["ordinary-hidden","failed-hidden","visible-remove-readd","hidden-remove-readd","hidden-return-absent"]){
    await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&providerContinuity="+mode+"#/calls",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.managerFixture));
    await page.evaluate(async()=>{
      const f=window.managerFixture,g=f.plugin.resources[0];
      g.canRefresh=false;g.actions=[];g.add=[];
      const original={
        id:"synthetic-provider",pluginId:f.plugin.id,displayName:"Synthetic provider",description:"Original synthetic descriptor",
        providerType:"openai",resourceType:"account",hasModels:true,configured:true,
        models:["Alpha","Beta"].map(name=>({
          id:"synthetic-"+name,modelId:"model-"+name,pluginId:f.plugin.id,pluginName:f.plugin.name,
          providerId:"synthetic-provider",displayName:"Synthetic "+name,description:null,icon:"",
          providerType:"openai",maxOutputTokens:null,images:false,enabled:false
        }))
      };
      f.plugin.providers=[structuredClone(original)];
      const audit=window.providerContinuityAudit={mode:"original",original,pluginId:f.plugin.id,pluginName:f.plugin.name,pluginVersion:f.plugin.version,
        reads:[],blocked:[],hasPresence:false,presence:null};
      const prior=window.fetch;
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||method!=="GET"){
          audit.blocked.push([method,u.pathname]);return Promise.resolve(Response.json({message:"GET-only synthetic provider fixture blocks other operations"},{status:403}));
        }
        if(u.pathname==="/__byok-api__/api/plugins"){
          audit.reads.push({mode:audit.mode,route:location.hash,providers:f.plugin.providers.map(p=>p.id)});
          if(audit.mode==="failed")return Promise.resolve(Response.json({message:"Synthetic provider directory unavailable"},{status:503}));
        }
        return prior(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");await appStore.refreshPlugins();
      const s=appStore.getSnapshot(),p=s.plugins.find(p=>p.id===audit.pluginId);
      if(s.pluginListRead.status!=="ready"||s.plugins.length!==1||p?.providers.length!==1||p.providers[0].id!==original.id)throw Error("Original synthetic provider not accepted");
      audit.hasPresence=s.pluginPresence instanceof Map;
      if(audit.hasPresence)audit.presence=s.pluginPresence.get(audit.pluginId);
      if(audit.hasPresence&&!audit.presence)throw Error("Existing outer plugin presence was not recorded");
      location.hash="/plugins";
    });
    const outer=page.getByRole("dialog",{name:"Account refresh fixture 账号管理",exact:true,includeHidden:true});
    const managerOpen=page.getByRole("button",{name:"账号管理",exact:true});
    const nested=page.getByRole("dialog",{name:"Synthetic provider 模型管理",exact:true,includeHidden:true});
    const manage=outer.getByRole("button",{name:"模型管理",exact:true});
    const alpha=nested.getByRole("switch",{name:"启用 Synthetic Alpha",exact:true});
    const audit=()=>page.evaluate(()=>{const a=window.providerContinuityAudit;return {reads:a.reads,blocked:a.blocked,outerPresenceTracked:a.hasPresence}});
    const observation=async()=>{
      const visible=await nested.isVisible();
      return {visible,draft:visible&&await alpha.count()===1?await alpha.getAttribute("aria-checked"):null,
        outer:await outer.isVisible()};
    };
    const cancel=async()=>{
      if(await nested.isVisible())await nested.getByRole("button",{name:"取消",exact:true}).click();
      await nested.waitFor({state:"hidden"});await frames();
    };
    const publish=async step=>{
      const publication=await page.evaluate(async step=>{
        const a=window.providerContinuityAudit,f=window.managerFixture;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        a.mode=step;
        // The outer plugin stays present, unchanged, in every successful GET.
        // A failed GET intentionally represents an unknown directory, not an accepted absence.
        if(step==="absent"||step==="failed")f.plugin.providers=[];
        else if(step==="restored"){
          const restored=structuredClone(a.original);restored.description="Restored synthetic descriptor";
          f.plugin.providers=[restored];
        }else f.plugin.providers=[structuredClone(a.original)];
        const before=a.reads.length;
        await appStore.refreshPlugins();
        const s=appStore.getSnapshot(),p=s.plugins.find(x=>x.id===a.pluginId);
        return {step,route:location.hash,status:s.pluginListRead.status,pluginCount:s.plugins.length,
          pluginPresent:Boolean(p),sameOuter:p?.name===a.pluginName&&p?.version===a.pluginVersion,
          sameOuterPresence:a.hasPresence?s.pluginPresence?.get(a.pluginId)===a.presence:null,
          providers:p?.providers.map(x=>({id:x.id,description:x.description,models:x.models.map(m=>({id:m.id,enabled:m.enabled}))}))??null,
          reads:a.reads.slice(before)};
      },step);
      const expectedCount=step==="absent"?0:1;
      check(publication.status===(step==="failed"?"unavailable":"ready")&&publication.pluginCount===1&&publication.pluginPresent&&publication.sameOuter&&publication.sameOuterPresence!==false&&
        publication.providers?.length===expectedCount&&publication.reads.some(x=>x.mode===step),
      "Authoritative provider publication not verified: "+JSON.stringify(publication));
      if(expectedCount===1){
        check(publication.providers[0].id==="synthetic-provider"&&publication.providers[0].models.length===2&&publication.providers[0].models.every(m=>!m.enabled),"Synthetic model authority changed despite no Save");
        check(publication.providers[0].description===(step==="restored"?"Restored synthetic descriptor":"Original synthetic descriptor"),"Wrong synthetic provider descriptor published");
      }
      await frames();await frames();return publication;
    };
    const leave=async()=>{
      await page.evaluate(()=>location.hash="/calls");
      await page.getByRole("heading",{name:"调用",exact:true}).waitFor();
      await nested.waitFor({state:"hidden"});await outer.waitFor({state:"hidden"});await page.waitForTimeout(500);
      check(!await nested.isVisible()&&!await outer.isVisible(),"Nested and outer managers must actually be hidden before publishing");
    };
    const returnPage=async()=>{
      await page.evaluate(()=>location.hash="/plugins");await outer.waitFor();await frames();await frames();
    };
    await managerOpen.click();await outer.waitFor();await manage.click();await nested.waitFor();
    check(await alpha.getAttribute("aria-checked")==="false","Fresh synthetic model starts disabled");
    await alpha.click();check(await alpha.getAttribute("aria-checked")==="true","Unsaved local model draft was not changed");
    const initial=await observation(),publications=[];
    let away=null,returnedAbsent=null;
    if(mode==="ordinary-hidden"||mode==="failed-hidden"||mode==="hidden-remove-readd"||mode==="hidden-return-absent"){
      await leave();away={outer:await outer.isVisible(),nested:await nested.isVisible()};
      if(mode==="ordinary-hidden"){
        publications.push(await publish("ordinary"));
      }else if(mode==="failed-hidden"){
        publications.push(await publish("failed"));publications.push(await publish("restored"));
      }else{
        publications.push(await publish("absent"));
        if(mode==="hidden-remove-readd")publications.push(await publish("restored"));
      }
      check(publications.every(p=>p.route==="#/calls"),"A hidden publication actually occurred after returning");
      await returnPage();
      if(mode==="hidden-return-absent"){
        await nested.waitFor({state:"hidden"});await frames();
        returnedAbsent=await observation();
        publications.push(await publish("restored"));
      }
    }else{
      publications.push(await publish("absent"));
      await nested.waitFor({state:"hidden"});await frames();
      returnedAbsent=await observation();
      publications.push(await publish("restored"));
    }
    const retained=mode==="ordinary-hidden"||mode==="failed-hidden";
    if(retained)await nested.waitFor();
    // A wrong revived nested dialog can make its parent’s opener inert; do not
    // wait for that opener before recording whether the stale dialog revived.
    await frames();await frames();
    const returned=await observation();
    const correct=retained?returned.visible&&returned.draft==="true":!returned.visible;
    // If a baseline has improperly revived the obsolete editor, cancel it safely
    // before the explicit fresh opening; never press the submit/Save/Confirm button.
    await cancel();await manage.click();await nested.waitFor();await frames();
    const fresh=await observation();
    check(fresh.visible&&fresh.draft==="false","Fresh explicit provider editor inherited a discarded model draft");
    await cancel();
    const evidence=await audit();
    check(evidence.blocked.length===0,"Any non-GET or external request violates the fixture");
    const passed=initial.visible&&initial.draft==="true"&&correct&&(!away||!away.nested&&!away.outer)&&
      (!returnedAbsent||!returnedAbsent.visible&&returnedAbsent.outer)&&fresh.visible&&fresh.draft==="false";
    results.push({mode,passed,initial,away,publications,returnedAbsent,returned,fresh,evidence});
  }
  return {passed:results.every(r=>r.passed),results,realAccounts:0,realProviders:0,savedModels:0};
}
