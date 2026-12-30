// Required-gate error lifecycle across one real global Refresh; synthetic positive controls only.
async (page, options={}) => {
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,entry="/__byok-api__/__fixture_bootstrap__";
  const marker="cursor-gate-required-refresh-recovery-v1";
  check(typeof options.successWaitsCalls==="boolean","Explicit expected main/standalone or #495-integrated success contract");
  const successWaitsCalls=options.successWaitsCalls;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname===entry&&
    (!options.origin||options.origin===origin)&&await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m,marker),
    "Fresh exact neutral loopback bootstrap");
  const raw=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET"||req.postData()!==null||
      (u.protocol!=="data:"&&u.protocol!=="blob:"&&(u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      raw.push({m,path:u.pathname,external:u.origin!==origin});return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  page.on("pageerror",e=>pageErrors.push(String(e)));
  page.on("console",m=>{if(m.type()==="error")consoleErrors.push(m.text())});
  page.on("response",r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})});
  page.on("requestfailed",r=>requestFailures.push({method:r.request().method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText??null}));
  page.on("popup",p=>{popups.push(true);void p.close().catch(()=>{})});
  page.on("download",d=>{downloads.push(true);void d.cancel().catch(()=>{})});
  page.on("filechooser",()=>pickers.push(true));
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  const errors={first:"Fixture first required Cursor status unavailable",second:"Fixture second required Cursor status unavailable"};
  const harness={platform:"linux",ca:"ready",configured_models:0,enabled_models:0,integration:"disabled",
    settings_applied:false,proxy_url:null,ca_install_command:"[Fixture-only CA install marker; not executable]"};
  const requiredPaths=["/aliases/metrics","/aliases","/aliases/settings","/models","/overview","/settings/observability",
    "/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins/runtime","/channels","/llm-calls","/plugins"];
  const modes=[{id:"required-recover",secondFail:false},{id:"required-retry-fails",secondFail:true}];
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const clean=()=>[raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>x.length===0);
  const heading=page.getByRole("heading",{name:"Cursor",exact:true});
  const gate=page.locator('main section [class*="_gate_"]');
  const refresh=page.getByRole("button",{name:"刷新",exact:true});
  const audit=()=>page.evaluate(()=>{
    const f=window.cursorGateErrorFixture,s=f.store.getSnapshot();
    const visible=e=>!!e&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).display!=="none"&&
      getComputedStyle(e).visibility==="visible"&&!e.closest('[hidden],[inert],[aria-hidden="true"]');
    const hit=e=>{
      const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      return r.width>0&&r.height>0&&x>=0&&y>=0&&x<innerWidth&&y<innerHeight&&e.contains(document.elementFromPoint(x,y));
    };
    const gates=Array.from(document.querySelectorAll('main section [class*="_gate_"]')).filter(visible);
    const alertNodes=gates.flatMap(g=>Array.from(g.querySelectorAll('[role="alert"]')).filter(visible));
    const statusNodes=gates.flatMap(g=>Array.from(g.querySelectorAll('[role="status"]')).filter(visible));
    const modelNodes=gates.flatMap(g=>Array.from(g.querySelectorAll("strong")).filter(x=>visible(x)&&x.textContent.trim()==="还没有可供 Cursor 使用的模型"));
    const refreshes=Array.from(document.querySelectorAll('main button[aria-label="刷新"]')).filter(visible);
    const toast=Array.from(document.querySelectorAll('body > div[aria-live="polite"][aria-atomic="true"] [role="status"]')).filter(visible).map(x=>x.textContent.trim());
    return {mode:f.mode.id,round:f.round,route:location.hash,documentVisible:document.visibilityState,gateCount:gates.length,
      alerts:alertNodes.map(e=>e.textContent.trim()),alertHits:alertNodes.map(hit),
      statuses:statusNodes.map(e=>e.textContent.trim()),statusHits:statusNodes.map(hit),
      modelGate:modelNodes.length===1,modelGateHit:modelNodes.length===1&&hit(modelNodes[0]),toast,
      refreshCount:refreshes.length,refreshEnabled:refreshes.length===1&&!refreshes[0].disabled,
      harness:s.cursorHarness,callsRead:s.callsRead,callCount:s.calls.length,busy:s.busy,error:s.error,
      modelCount:s.models.length,channelCount:s.modelChannels.channels.length,pluginsCount:s.plugins.length,
      receipts:f.receipts.map(({round,path,query,number,response,released,hold})=>({round,path,query,number,status:response.status,released,hold,consumed:response.bodyUsed})),
      held:Array.from(f.held.keys()).sort(),denied:f.denied.slice(),blocked:f.blocked.slice(),
      openCalls:f.openCalls,clipboardCalls:f.clipboardCalls,fileCalls:f.fileCalls,submits:f.submits,
      fetchInstalled:window.fetch===f.fetch,fetchAssignments:f.fetchAssignments,initial:f.initial,armed:f.armed,
      refreshDowns:f.refreshDowns.slice(),refreshUps:f.refreshUps.slice(),refreshClicks:f.refreshClicks.slice()};
  });
  const safe=a=>a.route==="#/harness/cursor"&&a.documentVisible==="visible"&&a.gateCount===1&&a.refreshCount===1&&
    a.fetchInstalled&&a.fetchAssignments===1&&a.initial.mode===a.mode&&a.initial.beforeAssignment===0&&a.initial.beforeRead===0&&
    a.modelCount===0&&a.channelCount===0&&a.pluginsCount===0&&a.callCount===0&&!a.armed&&!a.denied.length&&!a.blocked.length&&
    !a.openCalls&&!a.clipboardCalls&&!a.fileCalls&&!a.submits&&[a.refreshDowns,a.refreshUps,a.refreshClicks].every(v=>
      v.length===a.round-1&&v.every(x=>x.trusted&&x.exactRefresh))&&a.refreshClicks.every(x=>x.detail>0);
  const expectedStatus=(mode,r,path)=>path==="/harness/cursor/status"&&(r===1||mode.secondFail)?503:200;
  const authority=(a,m,r,held)=>{
    const wanted=requiredPaths.slice().sort(),heldKeys=held.map(p=>r+":"+p).sort();
    return safe(a)&&a.round===r&&a.receipts.length===r*wanted.length&&eq(a.held,heldKeys)&&
      Array.from({length:r},(_,i)=>i+1).every(round=>{
        const receipts=a.receipts.filter(x=>x.round===round);
        return eq(receipts.map(x=>x.path).sort(),wanted)&&receipts.every(x=>
          x.query===(x.path==="/llm-calls"?"?limit=200":"")&&x.status===expectedStatus(m,round,x.path)&&
          (heldKeys.includes(round+":"+x.path)?x.hold&&!x.released&&!x.consumed:x.released&&x.consumed));
      });
  };
  const errorVisible=(a,e)=>eq(a.alerts,["错误："+e])&&eq(a.alertHits,[true])&&a.statuses.length===0&&!a.modelGate;
  const loading=a=>a.alerts.length===0&&eq(a.statuses,["加载中…"])&&eq(a.statusHits,[true])&&!a.modelGate;
  const healthy=a=>a.alerts.length===0&&a.statuses.length===0&&a.modelGate&&a.modelGateHit;
  const coldOrRetryPending=(a,m,r,held)=>authority(a,m,r,held)&&a.busy&&!a.refreshEnabled&&a.harness===null&&
    a.callsRead==="ready"&&a.error===null&&a.toast.length===0&&loading(a);
  const failed=(a,m,r,held,e)=>authority(a,m,r,held)&&!a.busy&&a.refreshEnabled&&a.harness===null&&
    a.callsRead==="ready"&&a.error===e&&errorVisible(a,e);
  const healthySettled=(a,m,held)=>authority(a,m,2,held)&&!a.busy&&a.refreshEnabled&&eq(a.harness,harness)&&
    a.callsRead==="ready"&&a.error===null&&healthy(a);
  const waitToastGone=()=>page.waitForFunction(()=>!Array.from(document.querySelectorAll('body > div[aria-live="polite"][aria-atomic="true"] [role="status"]'))
    .some(e=>e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"),null,{timeout:10000});
  const readBothStable=async()=>{await frames();const first=await audit();await page.waitForTimeout(350);await frames();return [first,await audit()]};
  // Use actual Vite-transformed demo HTML solely for first-party entry and
  // React preamble. Its demo API assignment is ignored before any app request;
  // none of its data, write endpoints or transport are allowed.
  await page.addInitScript(({origin,marker,modes,harness,errors})=>{
    const path=new URL(location.href),mode=modes.find(m=>m.id===path.searchParams.get("cursorGateErrorMode"));
    if(path.origin!==origin||path.pathname!=="/__byok-api__/demo/index.html"||!mode)return;
    if(path.hash!=="#/harness/cursor"||path.searchParams.get("locale")!=="zh-CN"||
      path.searchParams.get("theme")!=="default-dark"||[...path.searchParams].length!==3||
      window.cursorGateErrorFixture||"__TAURI_INTERNALS__" in window)throw Error("Not fresh exact neutral app boot");
    localStorage.setItem("cursor-byok.locale","zh-CN");
    const f=window.cursorGateErrorFixture={mode,receipts:[],held:new Map(),denied:[],blocked:[],round:1,
      refreshNode:null,armed:false,refreshDowns:[],refreshUps:[],refreshClicks:[],
      openCalls:0,clipboardCalls:0,fileCalls:0,submits:0,store:null,fetch:null,fetchAssignments:0,initial:null};
    f.initial={marker,mode:mode.id,timeOrigin:performance.timeOrigin,beforeAssignment:f.fetchAssignments,beforeRead:f.receipts.length};
      const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,
        cache_read_tokens:0,cache_write_tokens:0,output_tokens:0};
      // The server's unfiltered overview emits one zero-filled daily bucket
      // for every UTC date in its rolling 365-day series, including today.
      const dayMs=86400000,todayUtc=Math.floor(Date.now()/dayMs)*dayMs;
      const zeroDays=Array.from({length:365},(_,i)=>({bucket_start_ms:todayUtc-(364-i)*dayMs,
        input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}));
      const payloads={
        "/aliases/metrics":[],"/aliases":[],"/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,
          authorization_seconds:600,connect_timeout_seconds:30,first_token_timeout_seconds:60},
        "/models":[],"/overview":{metrics,model_usage:[],token_usage_series:zeroDays,token_usage_granularity:"day"},
        "/settings/observability":{detailed:false},"/settings/ports":{proxy_port:32000,service_port:32001},
        "/settings/token-pricing":{global:{input_per_million:5,output_per_million:25,
          cache_read_per_million:0.5,cache_write_per_million:6.25},models:[]},
        "/harness/cursor/status":harness,"/plugins/runtime":{state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,
          downloaded_bytes:0,total_bytes:null,error:null},"/channels":{channels:[],selection:{mode:"all"}},
        "/llm-calls":[],"/plugins":[],
      };
      const prefix="/__byok-api__/api",deny=(m,u,reason)=>{
        f.denied.push({m,path:u.pathname,reason});
        return Promise.resolve(Response.json({message:"No actual requests allowed in synthetic fixture"},{status:403}));
      };
      f.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
        const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(m!=="GET"||u.origin!==location.origin||init?.body!=null||(input instanceof Request&&input.body!==null)||
          !u.pathname.startsWith(prefix+"/"))return deny(m,u,"nonfixture transport");
        const p=u.pathname.slice(prefix.length);
        if(!Object.hasOwn(payloads,p)||u.search!==(p==="/llm-calls"?"?limit=200":""))
          return deny(m,u,"unknown path/query");
        if(f.fetchAssignments!==1)return deny(m,u,"actual demo bootstrap has not exactly once installed its ignored fake wrapper");
        const round=f.round;
        if(round!==1&&round!==2||round===2&&f.refreshClicks.length!==1)
          return deny(m,u,"second refresh must follow the trusted exact toolbar click");
        if(f.receipts.some(r=>r.round===round&&r.path===p))
          return deny(m,u,"unexpected duplicate read in one global refresh round");
        const failure=p==="/harness/cursor/status"?(round===1?errors.first:mode.secondFail?errors.second:null):null;
        const response=Response.json(failure?{message:failure}:payloads[p],{status:failure?503:200});
        const hold=p==="/harness/cursor/status"||round===2&&p==="/llm-calls";
        const key=round+":"+p;
        const record={round,path:p,query:u.search,number:f.receipts.length+1,response,hold,released:!hold};
        f.receipts.push(record);
        if(!hold)return Promise.resolve(response);
        return new Promise(resolve=>f.held.set(key,()=>{
          if(record.released||f.round!==round)throw Error("Receipt is no longer the exact current round");
          record.released=true;f.held.delete(key);resolve(response);
        }));
      };
      // Actual dev demo entry normally assigns its own in-memory demo fetch.
      // Ignore exactly that one assignment; our independent strict synthetic
      // map remains immutable and no implementation/fallback is called.
      Object.defineProperty(window,"fetch",{configurable:false,enumerable:true,get:()=>f.fetch,set:next=>{
        f.fetchAssignments++;
        if(typeof next!=="function"||f.fetchAssignments!==1||f.receipts.length)
          f.blocked.push({type:"fetch-assignment",why:"Unexpected replacement or non-cold app boot"});
      }});
      const stop=(e,why)=>{f.blocked.push({type:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
      const refreshAllowed=e=>{
        const b=e.target instanceof Element?e.target.closest("button"):null;
        return e.isTrusted&&f.round===1&&f.armed&&b===f.refreshNode&&b?.isConnected&&
          b.getAttribute("aria-label")==="刷新"&&!b.disabled&&f.receipts.length===13&&
          f.receipts.every(r=>r.round===1&&r.released&&r.response.bodyUsed)&&f.held.size===0;
      };
      // Only one actual trusted global Refresh is authorized, never a CA
      // setup/confirmation, switch, model or setting action.
      document.addEventListener("pointerdown",e=>{
        if(refreshAllowed(e)&&e.pointerType==="mouse"&&e.button===0&&f.refreshDowns.length===0)
          f.refreshDowns.push({trusted:true,exactRefresh:true});
        else stop(e,"Only exact current global GET Refresh");
      },true);
      document.addEventListener("pointerup",e=>{
        if(refreshAllowed(e)&&e.pointerType==="mouse"&&e.button===0&&f.refreshDowns.length===1&&f.refreshUps.length===0)
          f.refreshUps.push({trusted:true,exactRefresh:true});
        else stop(e,"Unexpected pointerup");
      },true);
      document.addEventListener("click",e=>{
        if(refreshAllowed(e)&&e.detail>0&&f.refreshDowns.length===1&&f.refreshUps.length===1&&f.refreshClicks.length===0){
          f.refreshClicks.push({trusted:true,exactRefresh:true,detail:e.detail});
          f.round=2;f.armed=false;return;
        }
        stop(e,"No action except the one trusted Refresh");
      },true);
      for(const type of ["keydown","wheel","beforeinput","input","change","copy","cut","paste"])
        document.addEventListener(type,e=>stop(e,"No other activation, edit or clipboard"),{capture:true,passive:false});
      document.addEventListener("submit",e=>{f.submits++;stop(e,"submit")},true);
      window.open=()=>{f.openCalls++;return null};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(
        ["readText","writeText","read","write"].map(k=>[k,async()=>{f.clipboardCalls++;throw Error("No clipboard")}]))});
      for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
        Object.defineProperty(window,k,{configurable:true,value:async()=>{f.fileCalls++;throw Error("No file picker")}});
      const click=HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){f.fileCalls++;return}return click.apply(this,args)};
      const picker=HTMLInputElement.prototype.showPicker;
      if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
        if(this.type==="file"){f.fileCalls++;return}return picker.apply(this,args);
      };
  },{origin,marker,modes,harness,errors});
  const results=[];
  for(const mode of modes){
    await page.goto(origin+entry+"?mode="+mode.id,{waitUntil:"domcontentloaded"});
    check(await page.evaluate(({marker,id})=>document.documentElement.dataset.fixtureBootstrap===marker&&
      new URL(location.href).searchParams.get("mode")===id&&!document.getElementById("root")&&
      !window.cursorGateErrorFixture&&!("__TAURI_INTERNALS__" in window),{marker,id:mode.id}),
      "Each case starts at fresh neutral marker, before actual app entry");
    await page.goto(origin+"/__byok-api__/demo/index.html?locale=zh-CN&theme=default-dark&cursorGateErrorMode="+mode.id+"#/harness/cursor",
      {waitUntil:"domcontentloaded",timeout:90000});
    await heading.waitFor({state:"visible"});
    await page.evaluate(async({marker,id})=>{
      const f=window.cursorGateErrorFixture;
      if(!f||f.initial.marker!==marker||f.initial.mode!==id||f.initial.timeOrigin!==performance.timeOrigin||
        f.fetchAssignments!==1||window.fetch!==f.fetch||f.denied.length||f.blocked.length)
        throw Error("Fresh actual guarded app boot not established");
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");f.store=appStore;
    },{marker,id:mode.id});
    await page.waitForFunction(()=>{
      const f=window.cursorGateErrorFixture,s=f.store.getSnapshot();
      return f.round===1&&s.busy&&s.callsRead==="ready"&&f.receipts.length===13&&f.held.size===1&&
        f.held.has("1:/harness/cursor/status")&&f.receipts.every(r=>r.hold?!r.released&&!r.response.bodyUsed:r.response.bodyUsed);
    },null,{timeout:20000});
    await gate.getByRole("status").filter({hasText:"加载中…"}).waitFor({state:"visible"});
    await frames();const cold=await audit();
    check(coldOrRetryPending(cold,mode,1,["/harness/cursor/status"]),"Initial genuine cold gate with one held required read and Calls already accepted");
    await page.evaluate(()=>window.cursorGateErrorFixture.held.get("1:/harness/cursor/status")());
    await gate.getByRole("alert").filter({hasText:errors.first}).waitFor({state:"visible"});
    await page.waitForFunction(()=>{const f=window.cursorGateErrorFixture,s=f.store.getSnapshot();
      return !s.busy&&f.held.size===0&&f.receipts.every(r=>r.response.bodyUsed)},null,{timeout:20000});
    await waitToastGone();const firstFailure=await readBothStable();
    check(firstFailure.every(a=>failed(a,mode,1,[],errors.first)&&a.toast.length===0),"First required failure remains visible after independent toast exits");
    check(await refresh.count()===1,"Exact single real global Refresh");
    const point=await refresh.evaluate(b=>{
      const f=window.cursorGateErrorFixture,r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      if(f.round!==1||f.armed||f.refreshNode||b.disabled||!b.isConnected||!b.contains(document.elementFromPoint(x,y))||
        f.held.size!==0||f.receipts.length!==13||!f.receipts.every(v=>v.released&&v.response.bodyUsed))
        throw Error("Cannot arm exactly one trusted global Refresh after confirmed first failure");
      f.refreshNode=b;f.armed=true;return {x,y};
    });
    await page.mouse.click(point.x,point.y);
    await page.waitForFunction(()=>{
      const f=window.cursorGateErrorFixture,s=f.store.getSnapshot(),r=f.receipts.filter(x=>x.round===2);
      return f.round===2&&f.refreshClicks.length===1&&s.busy&&s.error===null&&s.callsRead==="ready"&&r.length===13&&
        f.held.size===2&&f.held.has("2:/harness/cursor/status")&&f.held.has("2:/llm-calls")&&
        r.every(x=>x.hold?!x.released&&!x.response.bodyUsed:x.response.bodyUsed);
    },null,{timeout:20000});
    await gate.getByRole("status").filter({hasText:"加载中…"}).waitFor({state:"visible"});
    const retryLoading=await readBothStable();
    check(retryLoading.every(a=>coldOrRetryPending(a,mode,2,["/harness/cursor/status","/llm-calls"])),
      "New trusted refresh reset the old required cause; two actual loading samples while both new reads remain held");
    await page.evaluate(()=>window.cursorGateErrorFixture.held.get("2:/harness/cursor/status")());
    const legacyHealthyWait=successWaitsCalls&&!mode.secondFail;
    await page.waitForFunction(({mode,legacyHealthyWait})=>{
      const f=window.cursorGateErrorFixture,s=f.store.getSnapshot();
      const r=f.receipts.find(x=>x.round===2&&x.path==="/harness/cursor/status");
      return r?.response.bodyUsed&&f.held.size===1&&f.held.has("2:/llm-calls")&&s.callsRead==="ready"&&
        (legacyHealthyWait?s.busy&&s.cursorHarness===null:
          !s.busy&&(mode.secondFail?s.cursorHarness===null:s.cursorHarness?.ca==="ready"));
    },{mode,legacyHealthyWait},{timeout:20000});
    if(mode.secondFail)await gate.getByRole("alert").filter({hasText:errors.second}).waitFor({state:"visible"});
    else if(legacyHealthyWait)await gate.getByRole("status").filter({hasText:"加载中…"}).waitFor({state:"visible"});
    else await gate.getByText("还没有可供 Cursor 使用的模型",{exact:true}).waitFor({state:"visible"});
    const requiredSettled=await readBothStable();
    const correctRequired=requiredSettled.every(a=>mode.secondFail?failed(a,mode,2,["/llm-calls"],errors.second):
      legacyHealthyWait?coldOrRetryPending(a,mode,2,["/llm-calls"]):healthySettled(a,mode,["/llm-calls"]));
    check(correctRequired,"Exact second required outcome, explicit legacy or #495 success contract and Calls still held");
    await page.evaluate(()=>window.cursorGateErrorFixture.held.get("2:/llm-calls")());
    await page.waitForFunction(m=>{
      const f=window.cursorGateErrorFixture,s=f.store.getSnapshot();
      return f.held.size===0&&!s.busy&&s.callsRead==="ready"&&f.receipts.length===26&&f.receipts.every(r=>r.response.bodyUsed)&&
        (m.secondFail?s.cursorHarness===null:s.cursorHarness?.ca==="ready");
    },mode,{timeout:20000});
    await waitToastGone();const terminal=await readBothStable();
    const correct=terminal.every(a=>(mode.secondFail?failed(a,mode,2,[],errors.second):healthySettled(a,mode,[]))&&
      a.toast.length===0&&a.alerts.every(t=>!t.includes(errors.first)))&&clean();
    check(correct,"Terminal new required cause or healthy gate, 26 exact consumed receipts, old cause retired and no side effect");
    results.push({mode:mode.id,correct,cold,firstFailure,retryLoading,requiredSettled,terminal,
      secondRequiredContract:mode.secondFail?"required-failure-returned":legacyHealthyWait?
        "required-success-waiting-for-calls":"required-success-published-before-calls"});
  }
  return {passed:results.length===2&&results.every(x=>x.correct)&&clean(),lifecyclePositiveOnly:true,successWaitsCalls,results,
    outer:{raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    boundary:"Two independently fresh synthetic required-refresh lifecycle controls. Actual one trusted global Refresh per scene, all 26 fake GET receipts exact, no switch/CA/setup activation, real account/provider/service, settings or business write. Compatibility-only, not an independent RED."};
}