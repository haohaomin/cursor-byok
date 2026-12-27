// External API cold Retry keyboard lifecycle; GET-only, no credential content.
async page => {
  const boot=new URL(page.url()),origin=boot.origin;
  const check=(ok,why)=>{if(!ok)throw Error("Fixture precondition: "+why)};
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated local source fixture only");
  check(boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="external-retry-focus-v1"&&
      !("compactionFixture" in window)&&!("__TAURI_INTERNALS__" in window)),
    "Actual in-memory neutral bootstrap required before app/demo startup");
  const modes=[
    {id:"owned-second-failure",initial:503,second:503,move:false,target:true},
    {id:"owned-success",initial:503,second:200,move:false,target:true},
    {id:"moved-second-failure",initial:503,second:503,move:true,target:false},
    {id:"moved-success",initial:503,second:200,move:true,target:false},
    {id:"healthy-initial-success",initial:200,second:null,move:true,target:false},
  ];
  const network=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[];
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),method=req.method();
    if(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||!["GET","HEAD"].includes(method)||
      /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname))){
      network.push({method,kind:u.origin!==origin?"external":"actual-api-or-write",path:u.pathname});
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const onPageError=e=>pageErrors.push(String(e));
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})};
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  page.on("pageerror",onPageError);page.on("console",onConsole);page.on("response",onResponse);
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  await page.setViewportSize({width:1100,height:900});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
  const statusError="Synthetic External API retry read unavailable";
  const cases=[];
  let cdp=null;
  try{
    await page.addInitScript(({modes,statusError})=>{
      if(window!==window.top)return;
      const initial=new URL(location.href),id=initial.searchParams.get("externalRetryFocus");
      const scenario=modes.find(m=>m.id===id);
      if(initial.pathname!=="/__byok-api__/tests/browser/compaction.html"||initial.hash!=="#/settings"||
        initial.searchParams.get("locale")!=="en-US"||!scenario||"__TAURI_INTERNALS__" in window||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(initial.origin))throw Error("Unexpected source fixture document");
      const root="/__byok-api__/api",rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set([
        "/models","/channels","/aliases","/aliases/metrics","/aliases/settings",
        "/overview","/llm-calls","/settings/observability","/settings/ports",
        "/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
        "/settings/theme","/settings/desktop","/settings/storage/statistics",
        "/settings/proxy","/settings/tab","/settings/compaction","/settings/cursor-prompts",
        "/settings/commit","/settings/cheaper-explore","/settings/image-generation",
        "/settings/app-api","/settings/external-api"
      ]);
      const a=window.externalRetryFocusAudit={scenario,denied:[],allowedPaths:new Set(),reads:[],pending:null,arm:null,
        activations:[],keys:[],blockedActivation:[],inputEvents:0,submissions:0,
        cardNode:null,retryNode:null,portEditNode:null,appSwitchNode:null,movedNode:null,privilegedAttempts:[]};
      const refusePrivilege=name=>{a.privilegedAttempts.push(name);throw Error("Forbidden synthetic privileged operation");};
      // Do not inspect any clipboard text, file arguments, or secret content.
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
        read:()=>refusePrivilege("clipboard-read"),readText:()=>refusePrivilege("clipboard-read-text"),
        write:()=>refusePrivilege("clipboard-write"),writeText:()=>refusePrivilege("clipboard-write-text")}});
      window.open=()=>refusePrivilege("window-open");
      for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
        if(typeof window[name]==="function")window[name]=()=>refusePrivilege(name);
      const nodeIDs=new WeakMap();let sequence=0;
      const nodeID=e=>{
        if(!(e instanceof Element))return 0;
        if(!nodeIDs.has(e))nodeIDs.set(e,++sequence);
        return nodeIDs.get(e);
      };
      const isRetry=e=>e instanceof HTMLButtonElement&&a.cardNode?.contains(e)&&e.textContent?.trim()==="Refresh";
      const visible=e=>e instanceof HTMLElement&&e.isConnected&&e.getClientRects().length>0&&
        getComputedStyle(e).visibility!=="hidden"&&!e.closest("[inert],[aria-hidden=true]");
      const nativeControl=e=>e instanceof HTMLButtonElement||e instanceof HTMLInputElement||e instanceof HTMLSelectElement||
        e instanceof HTMLTextAreaElement||e instanceof HTMLAnchorElement;
      const available=e=>visible(e)&&!(e.disabled===true)&&e.getAttribute("aria-disabled")!=="true";
      a.focus=()=>{
        const e=document.activeElement,inside=e instanceof Element&&!!a.cardNode?.contains(e);
        const category=e===document.body?"body":e===document.documentElement?"root":
          isRetry(e)?"retry":e===a.portEditNode?"port-edit":e===a.appSwitchNode?"app-switch":
          inside?"external-other":e?"outside":"none";
        return {node:nodeID(e),category,inside:!!inside,connected:!!e?.isConnected,visible:visible(e),
          native:!!nativeControl(e),available:available(e),appropriateReady:!!inside&&!isRetry(e)&&nativeControl(e)&&available(e),
          appropriateRetry:isRetry(e)&&available(e),movedSame:!!a.movedNode&&a.movedNode===e};
      };
      const deny=(method,u,why)=>{
        a.denied.push({method,path:u.pathname,why});
        return Promise.resolve(Response.json({message:"Strict synthetic GET-only boundary"},{status:403}));
      };
      a.release=(number,status)=>{
        if(!a.pending||a.pending.entry.number!==number||![200,503].includes(status))
          throw Error("Unexpected synthetic retry release order");
        const exp=number===1?scenario.initial:scenario.second;
        if(status!==exp)throw Error("Unexpected scripted receipt");
        const p=a.pending;a.pending=null;
        // Backend response holds no content. Never read any DOM input value,
        // even this empty fictional field. Only service closed/type/disabled.
        const response=status===200?Response.json({enabled:false,api_key:""}):
          Response.json({message:statusError},{status:503});
        p.entry.status=status;p.entry.response=response;p.resolve(response);
      };
      const wrap=implementation=>async function(input,init){
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||method!=="GET")return deny(method,u,"unexpected transport");
        if(rawApi.test(u.pathname)){
          if(!u.pathname.startsWith(root+"/"))return deny(method,u,"raw API forbidden");
          const path=u.pathname.slice(root.length);
          if(!allowed.has(path))return deny(method,u,"unapproved startup GET");
          if(path==="/llm-calls"?u.search!=="?limit=200":u.search!=="")return deny(method,u,"unexpected query");
          a.allowedPaths.add(path);
          if(path==="/settings/external-api"){
            const expected=scenario.second===null?1:2;
            if(a.pending||a.reads.length>=expected)return deny(method,u,"duplicate external setting read");
            const entry={number:a.reads.length+1,status:"hold",response:null};
            a.reads.push(entry);return new Promise(resolve=>{a.pending={entry,resolve}});
          }
          if(path==="/settings/app-api")return Response.json({enabled:false,auth_required:false,auth_method:"bearer",has_api_key:false});
          if(path==="/settings/commit")return Response.json({model_id:"",prompt:"Fictional fixed Commit prompt",
            default_prompt:"Fictional built-in prompt",prompt_locale:"en-US"});
        }
        return implementation.call(window,input,init);
      };
      let installed=wrap(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>installed,set:value=>{installed=wrap(value)}});
      const buttonFrom=e=>e.target instanceof Element?e.target.closest("button"):null;
      const allowedRetry=(target)=>{
        const arm=a.arm,last=a.reads.at(-1);
        return !!arm&&arm.node===target&&target===a.retryNode&&isRetry(target)&&available(target)&&
          !a.pending&&a.reads.length===1&&last?.status===503&&last.response?.bodyUsed===true&&a.activations.length===0;
      };
      const block=(e,reason)=>{
        a.blockedActivation.push({type:e.type,reason,trusted:e.isTrusted,tag:e.target?.tagName??null});
        e.preventDefault();e.stopImmediatePropagation();
      };
      // No pointer activation at all, including reveal, Copy, Save or any
      // Enable switch. Focus-only setup is permitted on public Port Edit.
      document.addEventListener("pointerdown",e=>block(e,"no pointer activation"),true);
      document.addEventListener("click",e=>{
        const b=buttonFrom(e);
        if(e.isTrusted&&e.detail===0&&allowedRetry(b))a.activations.push({retry:true,trusted:true,detail:0});
        else block(e,"only trusted native Retry Enter is permitted");
      },true);
      document.addEventListener("keydown",e=>{
        a.keys.push({key:e.key,trusted:e.isTrusted,shift:e.shiftKey,focus:a.focus().category});
        if(e.isTrusted&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&["Tab","Shift"].includes(e.key))return;
        if(e.isTrusted&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&e.key==="Enter"&&document.activeElement===e.target&&allowedRetry(buttonFrom(e)))return;
        block(e,"unapproved keyboard operation");
      },true);
      for(const type of ["beforeinput","input"])document.addEventListener(type,e=>{a.inputEvents++;block(e,"no input/edit")},true);
      document.addEventListener("submit",e=>{a.submissions++;block(e,"no form submit")},true);
      // Defend unrelated actual browser interactions even if a wrong control
      // somehow attempted them. Record only occurrence; no text or files.
      document.addEventListener("copy",e=>block(e,"no clipboard"),true);
      document.addEventListener("cut",e=>block(e,"no clipboard"),true);
      document.addEventListener("paste",e=>block(e,"no clipboard"),true);
    },{modes,statusError});
    cdp=await page.context().newCDPSession(page);
    await cdp.send("Accessibility.enable");
    async function retryAX(){
      const evaluated=await cdp.send("Runtime.evaluate",{expression:"window.externalRetryFocusAudit.retryNode",
        objectGroup:"external-retry-focus-fixture",returnByValue:false,silent:true});
      const id=evaluated.result.objectId;
      check(!!id,"Actual retry object for AX");
      try{
        const described=await cdp.send("DOM.describeNode",{objectId:id}),backendNodeId=described.node.backendNodeId;
        const tree=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId,fetchRelatives:false});
        const x=tree.nodes.find(n=>n.backendDOMNodeId===backendNodeId);
        check(!!x,"Actual retry AX node required");
        const prop=k=>x.properties?.find(p=>p.name===k)?.value?.value;
        return {role:x.role?.value??null,ignored:!!x.ignored,nameMatches:x.name?.value==="Refresh",
          disabled:prop("disabled")===true,focused:prop("focused")===true,focusable:prop("focusable")===true};
      }finally{await cdp.send("Runtime.releaseObject",{objectId:id})}
    }
    const focus=()=>page.evaluate(()=>window.externalRetryFocusAudit.focus());
    const audit=()=>page.evaluate(()=>{
      const a=window.externalRetryFocusAudit;
      return {reads:a.reads.map(r=>({number:r.number,status:r.status,consumed:r.response?.bodyUsed===true})),
        pending:a.pending?.entry.number??null,denied:a.denied.slice(),allowedPaths:[...a.allowedPaths].sort(),
        activations:a.activations.slice(),keys:a.keys.slice(),blocked:a.blockedActivation.slice(),
        inputEvents:a.inputEvents,submissions:a.submissions,privilegedAttempts:a.privilegedAttempts.slice()};
    });
    const appropriate=(s,status)=>status===503?s.appropriateRetry:s.appropriateReady;
    const stableUnowned=(a,b,status)=>!appropriate(a,status)&&!appropriate(b,status)&&a.node===b.node&&a.category===b.category;
    for(const c of modes){
      const fence=[network.length,pageErrors.length,consoleErrors.length,httpErrors.length,popups.length,downloads.length,pickers.length];
      const u=new URL("/__byok-api__/tests/browser/compaction.html",origin);
      u.searchParams.set("locale","en-US");u.searchParams.set("externalRetryFocus",c.id);u.hash="/settings";
      await page.goto(u.href,{waitUntil:"domcontentloaded"});
      await page.waitForFunction(()=>!!window.compactionFixture&&window.externalRetryFocusAudit?.pending?.entry.number===1,null,{timeout:60000});
      await page.waitForFunction(()=>document.documentElement.lang==="en-US");
      await page.evaluate(()=>document.fonts.ready);
      const scope=page.getByText("External API",{exact:true}).locator("xpath=ancestor::section[1]");
      const port=page.getByText("Port settings",{exact:true}).locator("xpath=ancestor::section[1]");
      const app=page.getByText("App API",{exact:true}).locator("xpath=ancestor::section[1]");
      const edit=port.getByRole("button",{name:"Edit",exact:true});
      const appSwitch=app.getByRole("switch",{name:"Enable App API",exact:true});
      const field=scope.locator('input[type="password"]');
      const reveal=scope.getByRole("button",{name:"Show sensitive content",exact:true});
      const enable=scope.getByRole("switch",{name:"Enable external API",exact:true});
      const save=scope.getByRole("button",{name:"Save",exact:true});
      const retry=scope.getByRole("button",{name:"Refresh",exact:true});
      const failedStatus=scope.getByRole("status").filter({hasText:"Source unavailable"});
      const loadingStatus=scope.getByRole("status").filter({hasText:"Loading…"});
      for(const loc of [scope,port,app,edit,appSwitch,field,reveal,enable,save]){
        await loc.waitFor({state:"visible",timeout:60000});check(await loc.count()===1,"Unique actual Settings control");
      }
      await page.waitForFunction(()=>[...document.querySelectorAll('button[role="switch"]')].some(b=>
        b.getAttribute("aria-label")==="Enable App API"&&!b.disabled),null,{timeout:30000});
      check(await edit.isEnabled()&&await appSwitch.isEnabled(),"Public neighboring controls ready");
      check(await field.isDisabled()&&await enable.isDisabled()&&await save.isDisabled()&&
        await enable.getAttribute("aria-checked")==="false"&&await field.getAttribute("type")==="password"&&
        await retry.count()===0,"Actual initial cold read pending and closed");
      await scope.evaluate(section=>{
        const a=window.externalRetryFocusAudit;
        a.cardNode=section;
        a.portEditNode=[...document.querySelectorAll("section > header")].find(h=>
          h.firstElementChild?.textContent?.trim()==="Port settings")?.querySelector("button");
        a.appSwitchNode=[...document.querySelectorAll('button[role="switch"]')].find(b=>b.getAttribute("aria-label")==="Enable App API");
        if(!a.portEditNode||!a.appSwitchNode)throw Error("Expected real preceding/following controls");
      });
      const release=async(number,status)=>{
        await page.evaluate(({number,status})=>window.externalRetryFocusAudit.release(number,status),{number,status});
        await page.waitForFunction(({number,status})=>{
          const a=window.externalRetryFocusAudit,r=a.reads[number-1];
          return r?.status===status&&r.response?.bodyUsed===true&&!a.pending;
        },{number,status},{timeout:30000});
        await frames();
      };
      const failed=async()=>{
        await retry.waitFor({state:"visible",timeout:30000});await failedStatus.waitFor({state:"visible",timeout:30000});
        check(await retry.count()===1&&await retry.isEnabled()&&await field.isDisabled()&&await enable.isDisabled()&&
          await save.isDisabled()&&await enable.getAttribute("aria-checked")==="false","Actual failed cold state retryable and concealed");
      };
      const ready=async()=>{
        await retry.waitFor({state:"hidden",timeout:30000});
        await page.waitForFunction(()=>{
          const s=window.externalRetryFocusAudit.cardNode;
          const b=[...s.querySelectorAll('button[role="switch"]')].find(x=>x.getAttribute("aria-label")==="Enable external API");
          const input=s.querySelector('input[type="password"]');
          return !!b&&!b.disabled&&!!input&&!input.disabled;
        },null,{timeout:30000});
        check(await field.isEnabled()&&await enable.isEnabled()&&await save.isDisabled()&&
          await enable.getAttribute("aria-checked")==="false"&&await field.getAttribute("type")==="password",
          "Confirmed disabled service, concealed input and unmodified Save state");
      };
      const moveAway=async()=>{
        // Deterministic public focus setup, then real native backwards Tab
        // to another actual enabled control outside External API. Do not
        // activate the Port Edit or whatever receives focus.
        await edit.focus();check((await focus()).category==="port-edit","Actual native preceding control focus");
        await page.keyboard.press("Shift+Tab");await frames();
        const s=await focus();
        check(s.node!==0&&!s.inside&&s.category!=="body"&&s.category!=="root"&&s.category!=="port-edit"&&
          s.connected&&s.visible&&s.native&&s.available,"Actual deliberate native move to separate enabled control");
        await page.evaluate(()=>{window.externalRetryFocusAudit.movedNode=document.activeElement});
        return await focus();
      };
      let beforeRetry=null,pendingFocus=null,axBefore=null,moved=null;
      if(c.second===null){
        moved=await moveAway();
        await release(1,200);await ready();
      }else{
        await release(1,503);await failed();
        await retry.evaluate(el=>{window.externalRetryFocusAudit.retryNode=el});
        // Real native Tab reaches retry from existing normal Port Edit.
        await edit.focus();check((await focus()).category==="port-edit","Keyboard starts at actual nonmutating preceding control");
        await page.keyboard.press("Tab");await frames();
        beforeRetry=await focus();check(beforeRetry.category==="retry"&&beforeRetry.appropriateRetry,"Native Tab must reach actual enabled Retry");
        axBefore=await retryAX();
        check(axBefore.role==="button"&&axBefore.nameMatches&&!axBefore.ignored&&axBefore.focused&&!axBefore.disabled,
          "Actual Chromium retry accessibility node focused before activation");
        await page.evaluate(()=>{
          const a=window.externalRetryFocusAudit;a.arm={node:a.retryNode};
        });
        await page.keyboard.press("Enter");
        await page.waitForFunction(()=>window.externalRetryFocusAudit.pending?.entry.number===2,null,{timeout:30000});
        await loadingStatus.waitFor({state:"visible",timeout:30000});await frames();
        const pending=await audit();
        check(pending.reads.length===2&&pending.reads[0].status===503&&pending.reads[0].consumed&&
          pending.reads[1].status==="hold"&&!pending.reads[1].consumed&&pending.activations.length===1&&
          pending.activations[0].trusted&&await retry.isDisabled(),
          "Real one native Retry action, held second synthetic GET and duplicate prevention state");
        pendingFocus=await focus(); // diagnostic, not alone a RED
        await page.evaluate(()=>{window.externalRetryFocusAudit.arm=null});
        if(c.move)moved=await moveAway();
        await release(2,c.second);
        if(c.second===503)await failed();else await ready();
      }
      const expectedStatus=c.second??c.initial;
      // A body focus during a pending request alone is not evidence. Wait
      // for consumed response plus real stable ready/retry UI, two separated
      // render samples, and if needed test genuine next keyboard continuation.
      await frames();const settledFirst=await focus();
      await page.waitForTimeout(350);await frames();const settledSecond=await focus();
      let nextTab=null,movedPreserved=true,continues=false,lossWitness=false;
      if(c.move){
        movedPreserved=!!moved&&settledFirst.movedSame&&settledSecond.movedSame&&settledSecond.node===moved.node;
        continues=movedPreserved;
      }else{
        continues=appropriate(settledSecond,expectedStatus);
        if(!continues){
          await page.keyboard.press("Tab");await frames();nextTab=await focus();
          continues=appropriate(nextTab,expectedStatus);
          lossWitness=stableUnowned(settledFirst,settledSecond,expectedStatus)&&!continues;
        }
      }
      // Reconfirm functional UI after measuring keyboard focus. No actual
      // input value, key/reveal activation, enabling or writing ever.
      if(expectedStatus===503)await failed();else await ready();
      const final=await audit(),after=[network.length,pageErrors.length,consoleErrors.length,httpErrors.length,popups.length,downloads.length,pickers.length];
      const expectedReads=c.second===null?1:2;
      const safe=after.every((v,i)=>v===fence[i])&&final.reads.length===expectedReads&&
        final.reads.every(r=>r.consumed)&&final.reads[0].status===c.initial&&
        (expectedReads===1||final.reads[1].status===c.second)&&final.pending===null&&
        final.activations.length===(expectedReads===1?0:1)&&final.activations.every(x=>x.trusted&&x.retry)&&
        final.keys.every(k=>k.trusted)&&final.keys.filter(k=>k.key==="Enter").length===(expectedReads===1?0:1)&&
        final.denied.length===0&&final.blocked.length===0&&final.inputEvents===0&&final.submissions===0&&final.privilegedAttempts.length===0;
      check(safe,"Any denied input/activation/network/error or wrong exact receipt invalidates the fixture");
      const row={mode:c.id,target:c.target,expectedStatus,passed:safe&&continues,safe,beforeRetry,pendingFocus,axBefore,moved,
        settledFirst,settledSecond,nextTab,movedPreserved,continues,lossWitness,
        reads:final.reads,activationCount:final.activations.length,keys:final.keys.map(x=>({key:x.key,shift:x.shift,focus:x.focus})),
        actualOperations:0};
      cases.push(row);console.log("SYNTHETIC EXTERNAL RETRY FOCUS",JSON.stringify(row));
    }
    check(cases.length===modes.length,"Every actual case required");
    const allControls=cases.filter(c=>!c.target).every(c=>c.passed&&c.safe);
    const boundarySafe=[network,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0)&&cases.every(c=>c.safe);
    const qualifiedLoss=allControls&&boundarySafe?cases.filter(c=>c.target&&c.lossWitness&&!c.continues).map(c=>c.mode):[];
    const summary={passed:boundarySafe&&allControls&&cases.every(c=>c.passed),cases:cases.length,
      passedCases:cases.filter(c=>c.passed).length,allControls,boundarySafe,qualifiedLoss,
      totalConsumedReads:cases.reduce((n,c)=>n+c.reads.length,0),totalNativeRetry:cases.reduce((n,c)=>n+c.activationCount,0),
      results:cases,network:network.length,pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors,
      popups:popups.length,downloads:downloads.length,pickers:pickers.length,realOperations:0,realKeys:0};
    console.log("EXTERNAL-RETRY-FOCUS-SUMMARY",JSON.stringify(summary));return summary;
  }finally{
    if(cdp)await cdp.detach().catch(()=>{});
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    page.off("pageerror",onPageError);page.off("console",onConsole);page.off("response",onResponse);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
  }
}
