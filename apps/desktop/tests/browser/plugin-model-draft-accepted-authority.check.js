async page=>{
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback synthetic fixture only");
  const deniedTransport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[];
  const routeGuard=async route=>{
    const req=route.request(),u=new URL(req.url()),method=req.method().toUpperCase();
    const apiPath=/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname);
    if(u.origin!==origin||method!=="GET"||apiPath){
      deniedTransport.push({method,kind:u.origin!==origin?"external":apiPath?"actual-api":"nonget"});
      await route.abort("blockedbyclient");return;
    }
    await route.fallback();
  };
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>undefined)};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>undefined)};
  const onPicker=()=>pickers.push(true);
  const onError=()=>pageErrors.push(true);
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(true)};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push({status:r.status()})};
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  page.on("pageerror",onError);page.on("console",onConsole);page.on("response",onResponse);
  await page.route("**/*",routeGuard);
  await page.addInitScript(()=>{
    const b=window.pluginModelAuthorityBoundary={denied:[],blockedClicks:[],blockedSubmit:0,allowedClicks:[],openCalls:0,clipboardCalls:0,
      fileCalls:0,fetchAssignments:0,commitReads:0,ready:false};
    const deny=(e)=>{e.preventDefault();e.stopImmediatePropagation()};
    // All fixture wrappers, including bootstrap, inherit this boundary.
    b.isAllowedRead=(u,method)=>{
      const api=/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname);
      const operation=api&&/\/(?:discover|test|export|import|open-external-url|actions|refresh|oauth|oauth2|begin|poll|sync|enabled|selection|auto-switch)(?:\/|$)/i.test(u.pathname);
      return u.origin===location.origin&&method==="GET"&&!operation;
    };
    const wrap=fn=>function(input,init){
      const raw=input instanceof Request?input.url:input instanceof URL?input.href:input;
      const u=new URL(raw,location.href),method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(!b.isAllowedRead(u,method)){
        b.denied.push({method,kind:u.origin!==location.origin?"external":method!=="GET"?"nonget":"operation-get"});
        return Promise.resolve(Response.json({message:"GET-only model-authority boundary denies operation"},{status:403}));
      }
      if(u.pathname==="/__byok-api__/api/settings/commit"&&!u.search){
        b.commitReads++;
        return Promise.resolve(Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:"zh-CN",default_prompt:"FIXTURE ONLY"}));
      }
      return fn.call(window,input,init);
    };
    let wrapped=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,
      set:fn=>{b.fetchAssignments++;wrapped=wrap(fn)}});
    window.open=()=>{b.openCalls++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardCalls++;throw Error("Synthetic fixture prohibits clipboard")},
      async writeText(){b.clipboardCalls++;throw Error("Synthetic fixture prohibits clipboard")},
      async read(){b.clipboardCalls++;throw Error("Synthetic fixture prohibits clipboard")},
      async write(){b.clipboardCalls++;throw Error("Synthetic fixture prohibits clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,name,{configurable:true,value:async()=>{b.fileCalls++;throw Error("Synthetic fixture prohibits picker")}});
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.fileCalls++;return}return nativeClick.apply(this,args)};
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.fileCalls++;return}return nativePicker.apply(this,args);
    };
    const outerTitle="Account refresh fixture 账号管理",nestedTitle="Synthetic provider 模型管理";
    const titleOf=dialog=>{
      if(!dialog)return "";
      const id=dialog.getAttribute("aria-labelledby");
      return (dialog.getAttribute("aria-label")||document.getElementById(id??"")?.textContent||dialog.querySelector("header")?.textContent||"").trim();
    };
    document.addEventListener("click",event=>{
      const target=event.target instanceof Element?event.target:null;
      if(!target)return;
      if(target.closest("input[type=file]")){b.fileCalls++;deny(event);return}
      const el=target.closest('button,a,[role="button"],[role="switch"],[role="menuitem"]');
      if(!el)return;
      const text=(el.getAttribute("aria-label")||el.textContent||"").trim();
      const dialog=el.closest('[role="dialog"],[role="alertdialog"]'),title=titleOf(dialog);
      const opener=text==="账号管理"&&!dialog||text==="模型管理"&&title===outerTitle;
      const switchLocal=el.getAttribute("role")==="switch"&&title===nestedTitle&&
        (text==="启用 Synthetic Alpha"||text==="启用 Synthetic Beta");
      const cancel=text==="取消"&&(title===outerTitle||title===nestedTitle);
      // No same-name substitute control, background action, synthetic click
      // or confirmation can use this allowance.
      if(b.ready&&event.isTrusted&&(opener||switchLocal||cancel)){b.allowedClicks.push(text);return}
      b.blockedClicks.push({kind:text==="确定"||text==="确认"?"confirm":"other-control"});deny(event);
    },true);
    document.addEventListener("submit",event=>{b.blockedSubmit++;deny(event)},true);
    document.addEventListener("keydown",event=>{
      if(event.key!=="Enter"&&event.key!==" ")return;
      const target=event.target instanceof Element?event.target:null;
      if(target?.closest('[role="dialog"],[role="alertdialog"]')){
        b.blockedClicks.push({kind:"keyboard-activation"});deny(event);
      }
    },true);
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const outerTitle="Account refresh fixture 账号管理",nestedTitle="Synthetic provider 模型管理";
  const modes=["ordinary-hidden","failed-hidden","visible-absence-readd","hidden-absence-readd","hidden-return-absent","visible-convergence-reverse","hidden-convergence-reverse"];
  const targets=["hidden-absence-readd","hidden-convergence-reverse"];
  const results=[];
  try{
    for(const mode of modes){
      await page.goto(origin+"/__byok-api__/tests/browser/plugin-manager.html?locale=zh-CN&modelAuthorityV2="+mode+"#/calls",{waitUntil:"domcontentloaded"});
      await page.waitForFunction(()=>Boolean(window.managerFixture));
      await page.getByRole("heading",{name:"调用",exact:true}).waitFor();
      await page.waitForFunction(async()=>{
        if(!window.managerFixture||location.hash!=="#/calls")return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        const s=appStore.getSnapshot();
        return !s.busy&&s.pluginListRead.status==="ready"&&s.plugins.some(p=>p.id===window.managerFixture.plugin.id);
      },null,{timeout:10000});
      await page.evaluate(async()=>{
        const f=window.managerFixture,b=window.pluginModelAuthorityBoundary;
        if(!f||!b||"__TAURI_INTERNALS__" in window)throw Error("Synthetic Web demo only");
        const mod=await import("/__byok-api__/src/shared/store/appStore.ts"),priorState=mod.appStore.getSnapshot();
        const bootPriorReady=location.hash==="#/calls"&&!priorState.busy&&priorState.pluginListRead.status==="ready"&&
          priorState.plugins.some(p=>p.id===f.plugin.id);
        if(!bootPriorReady)throw Error("Actual original Calls store not settled before installing new synthetic wrapper");
        const group=f.plugin.resources[0];
        const resourceIds=["00000000-0000-4000-8000-0000000000a1","00000000-0000-4000-8000-0000000000b1","00000000-0000-4000-8000-0000000000c1"];
        if(f.plugin.resources.length!==1||group.resources.length!==3||new Set(resourceIds).size!==3||!resourceIds.every(id=>/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)))throw Error("Synthetic valid resource UUID fixture shape");
        group.resources=group.resources.map((r,i)=>({...r,id:resourceIds[i],enabled:true,createdAtMs:100+i,state:{status:"ready"}}));
        group.selection={resourceId:resourceIds[0],autoSwitch:false};
        group.canRefresh=false;group.actions=[];group.add=[];group.canExport=false;group.import=null;
        const providerId="synthetic-provider";
        const modelId=name=>"model-"+name;
        const stableId=name=>"plugin:"+f.plugin.id+"/"+providerId+"/"+modelId(name);
        const alphaId=stableId("Alpha"),betaId=stableId("Beta");
        const original={
          id:providerId,pluginId:f.plugin.id,displayName:"Synthetic provider",description:"Synthetic provider description",
          providerType:"openai",resourceType:"account",hasModels:true,configured:true,
          models:["Alpha","Beta"].map(name=>({
            id:stableId(name),modelId:modelId(name),pluginId:f.plugin.id,pluginName:f.plugin.name,
            providerId,displayName:"Synthetic "+name,
            description:name==="Beta"?"Synthetic publication 0":"Synthetic Alpha metadata",icon:f.plugin.icon,
            providerType:"openai",maxOutputTokens:null,images:false,enabled:name==="Alpha"
          }))
        };
        f.plugin.providers=[structuredClone(original)];
        const project=p=>p?.models.map(m=>({id:m.id,modelId:m.modelId,pluginId:m.pluginId,providerId:m.providerId,
          displayName:m.displayName,description:m.description,enabled:m.enabled}))??null;
        const marker=p=>p?.models.find(m=>m.id===betaId)?.description??null;
        const providerProjection=p=>p?{id:p.id,pluginId:p.pluginId,displayName:p.displayName,description:p.description,
          providerType:p.providerType,resourceType:p.resourceType,hasModels:p.hasModels,configured:p.configured}:null;
        const resourceProjection=p=>p?.resources.map(g=>({type:g.type,displayName:g.displayName,selection:g.selection,add:g.add,actions:g.actions,import:g.import,
          canRefresh:g.canRefresh,canExport:g.canExport,canRemove:g.canRemove,resources:g.resources.map(r=>({id:r.id,displayName:r.displayName,
            enabled:r.enabled,state:r.state,createdAtMs:r.createdAtMs}))}))??null;
        const equal=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
        const a=window.modelAuthorityAudit={phase:"initial",sequence:0,original,pluginId:f.plugin.id,pluginName:f.plugin.name,
          pluginVersion:f.plugin.version,alphaId,betaId,reads:[],blocked:[],pluginTokenTracked:false,providerTokenTracked:false,
          pluginToken:null,providerToken:null,project,marker,providerProjection,resourceProjection,resourceIds,bootPriorReady,
          acceptedMarker:marker(original),acceptedModels:project(original),expectedProvider:providerProjection(original),expectedResources:structuredClone(resourceProjection(f.plugin))};
        const prior=window.fetch;
        window.fetch=async(input,init)=>{
          const raw=input instanceof Request?input.url:input instanceof URL?input.href:input;
          const u=new URL(raw,location.href),method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(!b.isAllowedRead(u,method)){
            a.blocked.push({method,kind:u.origin!==location.origin?"external":method!=="GET"?"nonget":"operation-get"});
            return Response.json({message:"GET-only model-authority fixture denies operation"},{status:403});
          }
          if(u.pathname==="/__byok-api__/api/plugins"){
            if(u.search){a.blocked.push({method,kind:"unexpected-directory-query"});return Response.json({message:"Denied query"},{status:403})}
            const rec={phase:a.phase,marker:marker(f.plugin.providers[0]),hash:location.hash,models:project(f.plugin.providers[0]),status:null,parsed:null};
            a.reads.push(rec);
            const res=a.phase==="failed"?Response.json({message:"Synthetic catalogue unavailable"},{status:503}):await prior(input,init);
            rec.status=res.status;
            for(const kind of ["json","text"]){
              const parse=res[kind].bind(res);res[kind]=async(...args)=>{const v=await parse(...args);rec.parsed=kind;return v};
            }
            return res;
          }
          return prior(input,init);
        };
        await mod.appStore.refreshPlugins();
        const s=mod.appStore.getSnapshot(),p=s.plugins.find(x=>x.id===a.pluginId),provider=p?.providers[0];
        if(s.pluginListRead.status!=="ready"||s.plugins.length!==1||p?.name!==a.pluginName||p?.version!==a.pluginVersion||
           p?.providers.length!==1||!equal(resourceProjection(p),a.expectedResources)||!equal(providerProjection(provider),a.expectedProvider)||marker(provider)!==a.acceptedMarker||
           !equal(project(provider),a.acceptedModels)||!a.reads.some(r=>r.phase==="initial"&&r.hash==="#/calls"&&r.marker===a.acceptedMarker&&
             r.status===200&&r.parsed==="json"&&equal(r.models,a.acceptedModels)))throw Error("Initial backend-shaped accepted synthetic directory missing");
        a.pluginTokenTracked=s.pluginPresence instanceof Map;a.providerTokenTracked=s.pluginProviderPresence instanceof Map;
        if(a.pluginTokenTracked){a.pluginToken=s.pluginPresence.get(a.pluginId);if(!a.pluginToken)throw Error("Missing existing outer token");}
        if(a.providerTokenTracked){
          if(typeof mod.pluginProviderPresenceKey!=="function")throw Error("Missing existing provider token key");
          a.providerToken=s.pluginProviderPresence.get(mod.pluginProviderPresenceKey(a.pluginId,providerId));
          if(!a.providerToken)throw Error("Missing existing provider token");
        }
        b.ready=true;location.hash="/plugins";
      });
      const outer=page.getByRole("dialog",{name:outerTitle,exact:true,includeHidden:true});
      const nested=page.getByRole("dialog",{name:nestedTitle,exact:true,includeHidden:true});
      const manager=page.getByRole("button",{name:"账号管理",exact:true});
      const alpha=nested.getByRole("switch",{name:"启用 Synthetic Alpha",exact:true});
      const beta=nested.getByRole("switch",{name:"启用 Synthetic Beta",exact:true});
      const cancel=nested.getByRole("button",{name:"取消",exact:true});
      await manager.waitFor();await manager.click();await outer.waitFor();
      await outer.getByRole("button",{name:"模型管理",exact:true}).click();await nested.waitFor();
      check(await alpha.getAttribute("aria-checked")==="true"&&await beta.getAttribute("aria-checked")==="false",
        "Backend-shaped initial Alpha true/Beta false not rendered");
      await alpha.click();await beta.click();await frames();
      check(await alpha.getAttribute("aria-checked")==="false"&&await beta.getAttribute("aria-checked")==="true",
        "Independent local Alpha=false/Beta=true drafts not both rendered");
      const observe=async()=>{
        const v=await nested.isVisible();
        return {route:await page.evaluate(()=>location.hash),outer:await outer.isVisible(),nested:v,
          modelA:v&&await alpha.count()===1?await alpha.getAttribute("aria-checked"):null,
          modelB:v&&await beta.count()===1?await beta.getAttribute("aria-checked"):null};
      };
      const publications=[],observations=[{stage:"local-initial",...await observe()}];
      const publish=async(step,expectedHash)=>{
        const before=await observe();
        check(before.route===expectedHash&&(expectedHash!=="#/calls"||(!before.outer&&!before.nested)),
          "Expected actual route/hidden boundary BEFORE catalogue publication missing");
        const proof=await page.evaluate(async({step,expectedHash})=>{
          const f=window.managerFixture,a=window.modelAuthorityAudit,b=window.pluginModelAuthorityBoundary;
          const mod=await import("/__byok-api__/src/shared/store/appStore.ts");
          const next=structuredClone(a.original);const requestMarker="Synthetic publication "+(++a.sequence);
          next.models=next.models.map(m=>m.id===a.betaId?{...m,description:requestMarker}:m);
          if(step==="absent"||step==="failed")next.models=next.models.filter(m=>m.id!==a.alphaId);
          if(step==="converge")next.models=next.models.map(m=>m.id===a.alphaId?{...m,enabled:false}:m);
          f.plugin.providers=[next];a.phase=step;
          const targetModels=a.project(next),failed=step==="failed",expectedMarker=failed?a.acceptedMarker:requestMarker;
          const expectedModels=failed?a.acceptedModels:targetModels,prior=a.reads.length;
          await mod.appStore.refreshPlugins();
          const s=mod.appStore.getSnapshot(),p=s.plugins.find(x=>x.id===a.pluginId),provider=p?.providers[0];
          const modelList=a.project(provider),reads=a.reads.slice(prior);
          const equal=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
          const exactRead=reads.some(r=>r.phase===step&&r.marker===requestMarker&&r.hash===expectedHash&&
            r.status===(failed?503:200)&&r.parsed===(failed?"text":"json")&&equal(r.models,targetModels));
          const sameOuter=!a.pluginTokenTracked||s.pluginPresence.get(a.pluginId)===a.pluginToken;
          const sameProvider=!a.providerTokenTracked||s.pluginProviderPresence.get(mod.pluginProviderPresenceKey(a.pluginId,a.original.id))===a.providerToken;
          const sameResources=equal(a.resourceProjection(p),a.expectedResources);
          const valid=location.hash===expectedHash&&s.pluginListRead.status===(failed?"unavailable":"ready")&&
            s.plugins.length===1&&Boolean(p)&&p.name===a.pluginName&&p.version===a.pluginVersion&&p.providers.length===1&&sameResources&&
            equal(a.providerProjection(provider),a.expectedProvider)&&a.marker(provider)===expectedMarker&&equal(modelList,expectedModels)&&
            exactRead&&sameOuter&&sameProvider&&!!modelList?.find(m=>m.id===a.betaId&&m.modelId==="model-Beta"&&m.enabled===false)&&
            !b.denied.length&&!a.blocked.length;
          if(valid&&!failed){a.acceptedMarker=expectedMarker;a.acceptedModels=expectedModels;}
          return {step,hash:location.hash,expectedHash,status:s.pluginListRead.status,marker:a.marker(provider),expectedMarker,requestMarker,
            models:modelList,expectedModels,requestedModels:targetModels,exactRead,readCount:reads.length,consumedReads:reads,
            sameOuter,sameProvider,sameResources,providerUnchanged:equal(a.providerProjection(provider),a.expectedProvider),valid};
        },{step,expectedHash});
        check(proof.valid,"Exact actual accepted/retained catalogue + consumed response proof missing");
        await frames();await page.waitForTimeout(550);await frames();
        const after=await observe();
        check(after.route===expectedHash&&(expectedHash!=="#/calls"||(!after.outer&&!after.nested)),
          "Expected actual route/hidden boundary AFTER catalogue publication missing");
        publications.push({...proof,before,after});
      };
      const away=async()=>{
        await page.evaluate(()=>{location.hash="/calls"});await page.waitForFunction(()=>location.hash==="#/calls");
        await page.getByRole("heading",{name:"调用",exact:true}).waitFor();
        await nested.waitFor({state:"hidden"});await outer.waitFor({state:"hidden"});
        const start=await page.evaluate(()=>performance.now());await page.waitForTimeout(700);await frames();
        const ob=await observe(),elapsed=await page.evaluate(t=>performance.now()-t,start);
        check(ob.route==="#/calls"&&!ob.nested&&!ob.outer&&elapsed>=700,"Actual hidden route not established");
        observations.push({stage:"away",elapsedMs:elapsed,...ob});
      };
      const back=async()=>{
        await page.evaluate(()=>{location.hash="/plugins"});await page.waitForFunction(()=>location.hash==="#/plugins");
        await outer.waitFor();await frames();await page.waitForTimeout(150);await frames();
        observations.push({stage:"return",...await observe()});
      };
      const record=async stage=>{await frames();observations.push({stage,...await observe()})};
      const hidden=mode.includes("hidden");
      if(hidden)await away();
      if(mode==="ordinary-hidden")await publish("same","#/calls");
      if(mode==="failed-hidden"){await publish("failed","#/calls");await publish("same","#/calls");}
      if(mode==="visible-absence-readd"||mode==="hidden-absence-readd"||mode==="hidden-return-absent"){
        await publish("absent",hidden?"#/calls":"#/plugins");
        if(mode==="visible-absence-readd"){await alpha.waitFor({state:"hidden"});await record("visible-absent");}
        if(mode==="hidden-return-absent"){
          await back();await alpha.waitFor({state:"hidden"});await record("return-absent");
        }
        await publish("same",mode==="hidden-absence-readd"?"#/calls":"#/plugins");
      }
      if(mode==="visible-convergence-reverse"||mode==="hidden-convergence-reverse"){
        await publish("converge",hidden?"#/calls":"#/plugins");
        if(!hidden)await record("visible-converged");
        await publish("same",hidden?"#/calls":"#/plugins");
      }
      if(hidden&&mode!=="hidden-return-absent")await back();
      await record("final");
      const final=observations.at(-1);
      const expectedA=mode==="ordinary-hidden"||mode==="failed-hidden"?"false":"true";
      const intermediate=mode==="visible-absence-readd"?observations.find(x=>x.stage==="visible-absent"):
        mode==="hidden-return-absent"?observations.find(x=>x.stage==="return-absent"):
        mode==="visible-convergence-reverse"?observations.find(x=>x.stage==="visible-converged"):null;
      const goodIntermediate=!intermediate||(intermediate.route==="#/plugins"&&intermediate.outer&&intermediate.nested&&
        intermediate.modelB==="true"&&intermediate.modelA===(mode==="visible-convergence-reverse"?"false":null));
      const beforeCancel=await page.evaluate(async()=>{
        const a=window.modelAuthorityAudit,mod=await import("/__byok-api__/src/shared/store/appStore.ts");
        const s=mod.appStore.getSnapshot(),p=s.plugins.find(x=>x.id===a.pluginId),provider=p?.providers[0];
        const equal=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
        const sameOuter=!a.pluginTokenTracked||s.pluginPresence.get(a.pluginId)===a.pluginToken;
        const sameProvider=!a.providerTokenTracked||s.pluginProviderPresence.get(mod.pluginProviderPresenceKey(a.pluginId,a.original.id))===a.providerToken;
        const sameResources=equal(a.resourceProjection(p),a.expectedResources);
        return {status:s.pluginListRead.status,hash:location.hash,marker:a.marker(provider),expectedMarker:a.acceptedMarker,
          models:a.project(provider),expectedModels:a.acceptedModels,sameOuter,sameProvider,sameResources,bootPriorReady:a.bootPriorReady,
          resources:a.resourceProjection(p),expectedResources:a.expectedResources,pluginTokenTracked:a.pluginTokenTracked,
          providerTokenTracked:a.providerTokenTracked,
          acceptance:s.pluginListRead.status==="ready"&&location.hash==="#/plugins"&&s.plugins.length===1&&p?.providers.length===1&&
            p.name===a.pluginName&&p.version===a.pluginVersion&&sameOuter&&sameProvider&&sameResources&&a.bootPriorReady&&
            equal(a.providerProjection(provider),a.expectedProvider)&&a.marker(provider)===a.acceptedMarker&&equal(a.project(provider),a.acceptedModels)};
      });
      check(beforeCancel.acceptance,"Final actual accepted authority/continuity no longer valid");
      // Cancel only, no click on either Confirm at any point.
      if(await nested.isVisible()){await cancel.click();await nested.waitFor({state:"hidden"});}
      if(await outer.isVisible()){await outer.getByRole("button",{name:"取消",exact:true}).click();await outer.waitFor({state:"hidden"});}
      const audit=await page.evaluate(()=>{
        const a=window.modelAuthorityAudit,b=window.pluginModelAuthorityBoundary,f=window.managerFixture;
        return {allowedClicks:b.allowedClicks,blocked:a.blocked,bootBlocked:b.denied,blockedClicks:b.blockedClicks,blockedSubmit:b.blockedSubmit,
          openCalls:b.openCalls,clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls,fetchAssignments:b.fetchAssignments,
          commitReads:b.commitReads,reads:a.reads.length,snapshotEvents:f.events.filter(x=>x==="snapshot").length,
          otherFixtureEvents:f.events.filter(x=>x!=="snapshot").length};
      });
      const count=label=>audit.allowedClicks.filter(x=>x===label).length;
      check(count("账号管理")===1&&count("模型管理")===1&&count("启用 Synthetic Alpha")===1&&count("启用 Synthetic Beta")===1,
        "Expected exact two opener and two local draft pointer clicks not captured");
      const expectedCancels=(final.nested?1:0)+(final.outer?1:0);
      check(count("取消")===expectedCancels,"Expected Cancel-only closure count differs");
      const safe=!audit.blocked.length&&!audit.bootBlocked.length&&!audit.blockedClicks.length&&!audit.blockedSubmit&&
        !audit.openCalls&&!audit.clipboardCalls&&!audit.fileCalls&&!audit.otherFixtureEvents&&audit.snapshotEvents>0&&
        [deniedTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0);
      check(safe,"Unexpected real/fake operation, actual network or browser error; invalidate case");
      const exactSteps=mode==="ordinary-hidden"?["same"]:mode==="failed-hidden"?["failed","same"]:
        mode.includes("convergence")?["converge","same"]:["absent","same"];
      const exactRoutes=mode==="hidden-return-absent"?["#/calls","#/plugins"]:
        exactSteps.map(()=>hidden?"#/calls":"#/plugins");
      check(JSON.stringify(publications.map(x=>x.step))===JSON.stringify(exactSteps)&&
        JSON.stringify(publications.map(x=>x.hash))===JSON.stringify(exactRoutes),"Wrong catalogue publication sequence or actual route");
      check(publications.every(x=>x.valid&&x.sameOuter&&x.sameProvider&&x.sameResources&&x.providerUnchanged&&x.exactRead),"Accepted catalogue continuity missing");
      if(exactSteps.length===2)check(publications[0].requestMarker!==publications[1].requestMarker,"Publication markers not distinct");
      const passed=final.route==="#/plugins"&&final.outer&&final.nested&&final.modelA===expectedA&&final.modelB==="true"&&goodIntermediate&&safe;
      // A different UI failure does not qualify obsolete Alpha intent.
      const stale=targets.includes(mode)&&final.route==="#/plugins"&&final.outer&&final.nested&&
        final.modelA==="false"&&final.modelB==="true"&&publications.length===2&&publications.every(x=>x.hash==="#/calls"&&x.status==="ready"&&
          !x.before.outer&&!x.before.nested&&!x.after.outer&&!x.after.nested&&x.exactRead)&&safe;
      results.push({mode,expectedA,passed,stale,publications,observations,beforeCancel,audit,safe});
    }
    check(results.length===7,"All seven actual cases required");
    const failures=results.filter(x=>!x.passed).map(x=>({mode:x.mode,expected:x.expectedA,actual:x.observations.at(-1)}));
    const controlsHealthy=modes.filter(x=>!targets.includes(x)).every(mode=>results.some(r=>r.mode===mode&&r.passed&&r.safe));
    const boundarySafe=[deniedTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0)&&results.every(r=>r.safe);
    const qualifiedStale=controlsHealthy&&boundarySafe?results.filter(r=>r.stale).map(r=>r.mode):[];
    const result={passed:results.every(r=>r.passed)&&controlsHealthy&&boundarySafe,cases:results.length,passedCases:results.length-failures.length,
      failures,controlsHealthy,boundarySafe,qualifiedStale,results,deniedTransport,popups:popups.length,downloads:downloads.length,pickers:pickers.length,
      pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors,realAccounts:0,realOperations:0,confirmClicks:0};
    console.log("MODEL-DRAFT-AUTHORITY-V3",JSON.stringify(result));return result;
  } finally {
    await page.unroute("**/*",routeGuard);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
    page.off("pageerror",onError);page.off("console",onConsole);page.off("response",onResponse);
  }
}
