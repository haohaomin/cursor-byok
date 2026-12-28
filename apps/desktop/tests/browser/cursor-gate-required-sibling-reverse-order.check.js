// Cursor gate supplemental required-sibling and reversed receipt-order controls, pure synthetic GET only.
async (page, options={}) => {
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,entry="/__byok-api__/__fixture_bootstrap__";
  const marker="cursor-gate-required-sibling-reverse-order-v1";
  check(typeof options.successWaitsCalls==="boolean","Explicit expected main/standalone or #495-integrated success contract");
  const successWaitsCalls=options.successWaitsCalls;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname===entry&&
    (!options.origin||options.origin===origin)&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m,marker),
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
  const errors={harness:"Fixture required Cursor status unavailable",models:"Fixture required model catalogue unavailable",calls:"Fixture independent Calls list unavailable"};
  const harness={platform:"linux",ca:"ready",configured_models:0,enabled_models:0,integration:"disabled",
    settings_applied:false,proxy_url:null,ca_install_command:"[Fixture-only CA install marker; not executable]"};
  const requiredPaths=["/aliases/metrics","/aliases","/aliases/settings","/models","/overview",
    "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status",
    "/plugins/runtime","/channels","/llm-calls","/plugins"];
  // All four modes intentionally share their settlement contract across
  // old main and #495 joint: required errors settle early on both, and in
  // reverse success the optional Calls receipt has already settled first.
  // V3 independently exercises their DIFFERENT healthy-required-first contract.
  const modes=[
    {id:"sibling-both-fail",order:"required-first",requiredPath:"/models",requiredFail:true,callsFail:true,target:true},
    {id:"sibling-required-only",order:"required-first",requiredPath:"/models",requiredFail:true,callsFail:false,target:false},
    {id:"reverse-required-fail",order:"calls-first",requiredPath:"/harness/cursor/status",requiredFail:true,callsFail:true,target:true},
    {id:"reverse-required-success",order:"calls-first",requiredPath:"/harness/cursor/status",requiredFail:false,callsFail:true,target:true},
  ];
  const requiredError=m=>m.requiredPath==="/models"?errors.models:errors.harness;
  const expectedStatus=(m,path)=>(path===m.requiredPath&&m.requiredFail||path==="/llm-calls"&&m.callsFail)?503:200;
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const clean=()=>[raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>x.length===0);
  const heading=page.getByRole("heading",{name:"Cursor",exact:true});
  const gate=page.locator('main section [class*="_gate_"]');
  const refresh=page.getByRole("button",{name:"刷新",exact:true});
  const audit=()=>page.evaluate(()=>{
    const f=window.cursorGateErrorFixture,s=f.store.getSnapshot();
    const visible=e=>!!e&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).display!=="none"&&
      getComputedStyle(e).visibility==="visible"&&!e.closest('[hidden],[inert],[aria-hidden="true"]');
    const gates=Array.from(document.querySelectorAll('main section [class*="_gate_"]')).filter(visible);
    const centerHit=el=>{
      const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      return r.width>0&&r.height>0&&x>=0&&y>=0&&x<innerWidth&&y<innerHeight&&el.contains(document.elementFromPoint(x,y));
    };
    const alertNodes=gates.flatMap(el=>Array.from(el.querySelectorAll('[role="alert"]')).filter(visible));
    const alerts=alertNodes.map(x=>x.textContent.trim()),alertCenterHits=alertNodes.map(centerHit);
    const statusNodes=gates.flatMap(el=>Array.from(el.querySelectorAll('[role="status"]')).filter(visible));
    const status=statusNodes.map(x=>x.textContent.trim()),statusCenterHits=statusNodes.map(centerHit);
    const modelNodes=gates.flatMap(el=>Array.from(el.querySelectorAll("strong")).filter(x=>visible(x)&&x.textContent.trim()==="还没有可供 Cursor 使用的模型"));
    const modelGate=modelNodes.length===1,modelGateCenterHit=modelGate&&centerHit(modelNodes[0]);
    const toast=Array.from(document.querySelectorAll('body > div[aria-live="polite"][aria-atomic="true"] [role="status"]')).filter(visible).map(x=>x.textContent.trim());
    const refreshes=Array.from(document.querySelectorAll('main button[aria-label="刷新"]')).filter(visible);
    return {mode:f.mode.id,route:location.hash,documentVisible:document.visibilityState,gateCount:gates.length,alerts,alertCenterHits,status,statusCenterHits,modelGate,modelGateCenterHit,toast,
      refreshCount:refreshes.length,refreshEnabled:refreshes.length===1&&!refreshes[0].disabled,
      harness:s.cursorHarness,callsRead:s.callsRead,callCount:s.calls.length,busy:s.busy,error:s.error,
      modelCount:s.models.length,channelCount:s.modelChannels.channels.length,pluginsCount:s.plugins.length,
      receipts:f.receipts.map(({path,query,number,response,released,hold})=>({path,query,number,status:response.status,
        released,hold,consumed:response.bodyUsed})),held:Array.from(f.held.keys()).sort(),
      consumedAtApiBoundary:f.receipts.filter(r=>r.response.bodyUsed).map(r=>r.path),denied:f.denied.slice(),
      blocked:f.blocked.slice(),openCalls:f.openCalls,clipboardCalls:f.clipboardCalls,fileCalls:f.fileCalls,submits:f.submits,
      fetchInstalled:window.fetch===f.fetch,fetchAssignments:f.fetchAssignments,initial:f.initial};
  });
  const completeRequests=(a,held)=>{
    const wanted=requiredPaths.slice().sort(),got=a.receipts.map(x=>x.path).sort();
    return eq(got,wanted)&&a.receipts.every(r=>r.query===(r.path==="/llm-calls"?"?limit=200":"")&&
      (held.includes(r.path)?r.hold&&!r.released&&!r.consumed:r.released&&r.consumed))&&eq(a.held,held.slice().sort());
  };
  const safe=a=>a.route==="#/harness/cursor"&&a.documentVisible==="visible"&&a.gateCount===1&&
    a.refreshCount===1&&a.fetchInstalled&&a.fetchAssignments===1&&a.initial.mode===a.mode&&
    a.initial.beforeAssignment===0&&a.initial.beforeRead===0&&a.modelCount===0&&a.channelCount===0&&a.pluginsCount===0&&a.callCount===0&&
    !a.denied.length&&!a.blocked.length&&!a.openCalls&&!a.clipboardCalls&&!a.fileCalls&&!a.submits;
  const errorVisible=(a,message)=>eq(a.alerts,["错误："+message])&&eq(a.alertCenterHits,[true])&&a.status.length===0&&!a.modelGate;
  const loadingVisible=a=>a.alerts.length===0&&eq(a.status,["加载中…"])&&eq(a.statusCenterHits,[true])&&!a.modelGate;
  const healthyVisible=a=>a.alerts.length===0&&a.status.length===0&&a.modelGate&&a.modelGateCenterHit;
  const exactReceipts=(a,m,held)=>completeRequests(a,held)&&a.receipts.every(r=>r.status===expectedStatus(m,r.path));
  const coldState=(a,m)=>safe(a)&&a.harness===null&&a.error===null&&a.busy&&!a.refreshEnabled&&
    a.callsRead==="pending"&&loadingVisible(a)&&a.toast.length===0&&exactReceipts(a,m,[m.requiredPath,"/llm-calls"]);
  // A successful harness body is actually consumed in the sibling path,
  // but the required aggregate cannot publish it when models fails.
  const siblingFirst=(a,m)=>safe(a)&&a.harness===null&&a.error===requiredError(m)&&!a.busy&&
    a.refreshEnabled&&a.callsRead==="pending"&&errorVisible(a,requiredError(m))&&exactReceipts(a,m,["/llm-calls"]);
  const callsFirst=(a,m)=>safe(a)&&a.harness===null&&a.error===errors.calls&&a.busy&&
    !a.refreshEnabled&&a.callsRead==="unavailable"&&exactReceipts(a,m,[m.requiredPath]);
  const terminal=(a,m)=>{
    // Preserve the original global toast/error contract independently of the
    // persistent gate cause: the last accepted error still occupies error.
    const expectedError=m.order==="required-first"?(m.callsFail?errors.calls:requiredError(m)):
      (m.requiredFail?requiredError(m):errors.calls);
    return safe(a)&&a.error===expectedError&&!a.busy&&a.refreshEnabled&&
      eq(a.harness,m.requiredFail?null:harness)&&a.callsRead===(m.callsFail?"unavailable":"ready")&&exactReceipts(a,m,[]);
  };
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
    const f=window.cursorGateErrorFixture={mode,receipts:[],held:new Map(),denied:[],blocked:[],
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
        if(f.receipts.some(r=>r.path===p))return deny(m,u,"unexpected duplicate read in one cold global refresh");
        const failure=p===mode.requiredPath&&mode.requiredFail?(mode.requiredPath==="/models"?errors.models:errors.harness):
          p==="/llm-calls"&&mode.callsFail?errors.calls:null;
        const response=Response.json(failure?{message:failure}:payloads[p],{status:failure?503:200});
        const hold=p===mode.requiredPath||p==="/llm-calls";
        const record={path:p,query:u.search,number:f.receipts.length+1,response,hold,released:!hold};
        f.receipts.push(record);
        if(!hold)return Promise.resolve(response);
        return new Promise(resolve=>f.held.set(p,()=>{
          if(record.released)throw Error("Receipt already released");
          record.released=true;f.held.delete(p);resolve(response);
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
      for(const type of ["click","keydown","wheel"])document.addEventListener(type,e=>stop(e,"No UI activation authorized"),{capture:true,passive:false});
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
        throw Error("Fresh actual startup in independently guarded demo shell not established");
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      f.store=appStore;
    },{marker,id:mode.id});
    await gate.getByRole("status").filter({hasText:"加载中…"}).waitFor({state:"visible"});
    await page.waitForFunction(paths=>{
      const f=window.cursorGateErrorFixture,s=f.store.getSnapshot();
      return s.busy&&f.receipts.length===paths.length&&f.held.size===2&&
        f.receipts.every(r=>r.hold?!r.released&&!r.response.bodyUsed:r.response.bodyUsed);
    },requiredPaths,{timeout:20000});
    await frames();
    const before=await audit();
    check(coldState(before,mode),"Exact cold gate loading and both prescribed receipts held");
    const firstPath=mode.order==="required-first"?mode.requiredPath:"/llm-calls";
    const secondPath=mode.order==="required-first"?"/llm-calls":mode.requiredPath;
    await page.evaluate(path=>window.cursorGateErrorFixture.held.get(path)(),firstPath);
    await page.waitForFunction(({m,firstPath,secondPath})=>{
      const f=window.cursorGateErrorFixture,s=f.store.getSnapshot();
      const exact=f.held.size===1&&f.held.has(secondPath)&&
        f.receipts.find(r=>r.path===firstPath)?.response.bodyUsed;
      return exact&&(m.order==="required-first"?
        !s.busy&&s.cursorHarness===null&&s.callsRead==="pending":
        s.busy&&s.cursorHarness===null&&s.callsRead==="unavailable");
    },{m:mode,firstPath,secondPath},{timeout:20000});
    if(mode.order==="required-first")await gate.getByRole("alert").filter({hasText:errors.models}).waitFor({state:"visible"});
    await frames();const first=await audit();
    await page.waitForTimeout(350);await frames();const firstStable=await audit();
    const firstAuthority=[first,firstStable].every(a=>mode.order==="required-first"?siblingFirst(a,mode):callsFirst(a,mode));
    check(firstAuthority,"Exact first consumed receipt and stable separate required/optional state; second remains held");
    const firstLoading=[first,firstStable].every(loadingVisible);
    const firstWrongCalls=[first,firstStable].every(a=>errorVisible(a,errors.calls));
    // Never infer a reverse-order defect from no element, a partial frame,
    // body focus, or inability to reach the real gate.
    const firstDecisive=mode.order==="required-first"||firstLoading||firstWrongCalls;
    await page.evaluate(path=>window.cursorGateErrorFixture.held.get(path)(),secondPath);
    await page.waitForFunction(m=>{
      const f=window.cursorGateErrorFixture,s=f.store.getSnapshot();
      return f.held.size===0&&!s.busy&&f.receipts.every(r=>r.response.bodyUsed)&&
        s.callsRead===(m.callsFail?"unavailable":"ready")&&
        (m.requiredFail?s.cursorHarness===null:s.cursorHarness?.ca==="ready");
    },mode,{timeout:20000});
    await frames();await page.waitForTimeout(350);await frames();const after=await audit();
    await page.waitForFunction(()=>!Array.from(document.querySelectorAll('body > div[aria-live="polite"][aria-atomic="true"] [role="status"]'))
      .some(el=>el.getClientRects().length>0&&getComputedStyle(el).visibility==="visible"),null,{timeout:10000});
    await frames();const afterToast=await audit();
    const terminalAuthority=terminal(after,mode)&&terminal(afterToast,mode)&&afterToast.toast.length===0&&clean();
    check(terminalAuthority,"Exact terminal consumed receipts and original global error domain; no actual actions/I/O");
    const terminalCorrect=[after,afterToast].every(a=>mode.requiredFail?errorVisible(a,requiredError(mode)):healthyVisible(a));
    const terminalWrongCalls=[after,afterToast].every(a=>errorVisible(a,errors.calls));
    const reverse=mode.order==="calls-first";
    const qualifiedSiblingReplacement=mode.id==="sibling-both-fail"&&firstAuthority&&terminalAuthority&&terminalWrongCalls;
    const qualifiedReversePremature=reverse&&firstAuthority&&terminalAuthority&&firstWrongCalls&&terminalCorrect;
    const correct=firstAuthority&&terminalAuthority&&terminalCorrect&&(!reverse||firstLoading);
    const decisive=firstDecisive&&(correct||qualifiedSiblingReplacement||qualifiedReversePremature);
    const receiptStatuses=afterToast.receipts.map(r=>({path:r.path,status:r.status}));
    results.push({mode:mode.id,target:mode.target,order:mode.order,requiredPath:mode.requiredPath,
      firstPath,secondPath,firstAuthority,firstDecisive,firstLoading,firstWrongCalls,
      terminalAuthority,terminalCorrect,terminalWrongCalls,decisive,correct,
      qualifiedSiblingReplacement,qualifiedReversePremature,before,first,firstStable,after,afterToast,receiptStatuses,
      successfulRefreshContract:successWaitsCalls?"legacy-awaits-calls":"required-publishes-before-calls",
      globalToastPermitted:true});
  }
  const controls=results.filter(x=>!x.target),targets=results.filter(x=>x.target);
  const complete=results.length===4&&controls.length===1&&targets.length===3&&
    results.every(x=>x.firstAuthority&&x.terminalAuthority);
  const boundarySafe=clean();
  const positiveControls=complete&&controls.every(x=>x.correct);
  const allSafe=complete&&positiveControls&&boundarySafe;
  const qualifiedSiblingReplacement=allSafe?targets.filter(x=>x.qualifiedSiblingReplacement).map(x=>x.mode):[];
  const qualifiedReversePremature=allSafe?targets.filter(x=>x.qualifiedReversePremature).map(x=>x.mode):[];
  const excludedModes=allSafe?targets.filter(x=>!x.decisive).map(x=>x.mode):targets.map(x=>x.mode);
  const outer={raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers};
  return {passed:allSafe&&targets.every(x=>x.correct),complete,positiveControls,boundarySafe,successWaitsCalls,
    qualifiedSiblingReplacement,qualifiedReversePremature,excludedModes,results,outer,
    boundary:"Separate synthetic required-sibling and reversed receipt-order controls for unresolved Cursor gate. Both old and modern successful-refresh contracts explicitly selected; these receipt orders share the same expected state. Objectively measured persistent main alert/loading, exact GET receipts/authority, no real action, CA, provider, settings, account or service operation."};
}