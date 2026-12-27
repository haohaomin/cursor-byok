// Real Compaction form, narrowly scoped trusted Enter/keyCode229 witness.
// Strict loopback + synthetic accepted GET/one-field fake PATCH only.
async page => {
  const check = (condition, why) => { if (!condition) throw Error("Fixture precondition: " + why); };
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const boot = new URL(page.url()), origin = boot.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Isolated loopback only");
  check(boot.pathname === "/__byok-api__/__fixture_bootstrap__" &&
    await page.evaluate(() => document.documentElement.dataset.fixtureBootstrap === "compaction-legacy-ime-enter-v1" &&
      !("compactionFixture" in window) && !("__TAURI_INTERNALS__" in window)),
    "Actual neutral marker, no preloaded fixture or native bridge");

  const fields = [
    {id:"timeout", key:"auto_compaction_timeout_secs", label:"自动压缩超时（秒）", initial:"180", summary:"180", value:240},
    {id:"output", key:"auto_compaction_output_tokens", label:"自动压缩摘要输出上限（token）", initial:"16384", summary:"16384", value:32768},
    {id:"reserve", key:"auto_compaction_reserve_tokens", label:"自动压缩预留空间（token）", initial:"", summary:"自动（上下文的 10%）", value:1000}
  ];
  const modes = fields.flatMap(field => ["legacy","ordinary"].map(kind => ({
    ...field, kind, tag:kind+"-"+field.id
  })));
  const initial = {auto_compaction_prompt_file:"",auto_compaction_timeout_secs:180,
    auto_compaction_output_tokens:16384,auto_compaction_reserve_tokens:null};
  const endpoint="/__byok-api__/api/settings/compaction";
  const raw=[], pageErrors=[], consoleErrors=[], httpErrors=[], requestFailures=[], popups=[], downloads=[], pickers=[], results=[];
  const onError = () => pageErrors.push(true);
  const onConsole = m => { if(m.type()==="error") consoleErrors.push(true); };
  const onResponse = r => { if(r.status()>=400) httpErrors.push({status:r.status(),path:new URL(r.url()).pathname}); };
  const onFail = r => requestFailures.push({method:r.method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText??null});
  const onPopup = p => {popups.push(true);void p.close().catch(()=>{});};
  const onDownload = d => {downloads.push(true);void d.cancel().catch(()=>{});};
  const onPicker = () => pickers.push(true);
  page.on("pageerror",onError);page.on("console",onConsole);page.on("response",onResponse);
  page.on("requestfailed",onFail);page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  const safe=()=>[raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(a=>a.length===0);
  const guard = route => {
    const r=route.request(), u=new URL(r.url()), method=r.method().toUpperCase();
    if(method!=="GET" || (!["data:","blob:"].includes(u.protocol) &&
      (u.origin!==origin || /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))) {
      raw.push({method,path:u.pathname,external:u.origin!==origin}); return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.context().route("**/*",guard); await page.route("**/*",guard);
  await page.addInitScript(({modes,initial,endpoint})=>{
    if(window!==window.top)return;
    const u0=new URL(location.href), mode=modes.find(m=>m.tag===u0.searchParams.get("legacyCompaction"));
    if(u0.pathname!=="/__byok-api__/tests/browser/compaction.html" || u0.hash!=="#/harness/cursor" ||
      u0.searchParams.get("locale")!=="zh-CN" || !mode || "__TAURI_INTERNALS__" in window)
      throw Error("Unexpected non-synthetic compaction route");
    const b=window.compactionLegacyIME={
      tag:mode.tag, mode, boot:performance.timeOrigin, ready:false, arm:false,
      input:null, expectedClick:null, clicks:[], keyEvents:[], attempts:[], reads:[], commitReads:[],
      denied:[], blocked:[], clipboardCalls:0, fileCalls:0, openCalls:0, fetchAssignments:0,
      confirmed:{...initial}
    };
    const prefix="/__byok-api__/api", rawAPI=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
    const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings",
      "/overview","/llm-calls","/harness/cursor/status","/settings/theme","/settings/desktop","/plugins","/plugins/runtime",
      "/settings/observability","/settings/ports","/settings/token-pricing","/settings/pricing","/settings/model-pricing",
      "/settings/commit","/settings/tab","/settings/proxy","/settings/external-api","/settings/app-api",
      "/settings/cursor-prompts","/settings/compaction","/settings/compaction/prompt-files",
      "/settings/image-generation","/settings/storage/statistics","/settings/cheaper-explore"]);
    const deny=(method,u,why)=>{
      b.denied.push({method,path:u.pathname,why});
      return Promise.resolve(Response.json({error:"Blocked by inert compaction fixture"},{status:403}));
    };
    const mark=(response,receipt)=>{
      for(const kind of ["json","text"]){
        const parse=response[kind].bind(response);
        response[kind]=async(...args)=>{
          receipt.parseCount++;const data=await parse(...args);
          receipt.parsed=kind;receipt.consumed=response.bodyUsed;return data;
        };
      }
      return response;
    };
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin) return deny(method,u,"outside");
      if(method==="PATCH"){
        const w=b.keyEvents.find(x=>x.phase==="down");
        const expectedCode=mode.kind==="legacy"?229:13;
        let body;
        try {body=JSON.parse(String(init?.body));} catch {return deny(method,u,"non-JSON PATCH");}
        if(u.pathname!==endpoint||u.search||!b.ready||!b.arm||b.attempts.length!==0||
          !w||w.key!=="Enter"||w.keyCode!==expectedCode||!w.trusted||w.composing||!w.targetMatches||w.repeat||w.modifiers||
          !body||Object.keys(body).length!==1||body[mode.key]!==mode.value)
          return deny(method,u,"not exact armed one-field fixture PATCH");
        const status=mode.kind==="legacy"?503:200;
        const receipt={key:mode.key,value:mode.value,status,parseCount:0,parsed:null,consumed:false};
        b.attempts.push(receipt);
        if(status===200)b.confirmed={...b.confirmed,[mode.key]:mode.value};
        const response=status===503
          ? Response.json({message:"Synthetic compaction legacy save refused"},{status})
          : Response.json({...b.confirmed},{status});
        return Promise.resolve(mark(response,receipt));
      }
      if(method!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))
        return deny(method,u,"not GET");
      if(rawAPI.test(u.pathname)){
        if(!u.pathname.startsWith(prefix+"/"))return deny(method,u,"raw API");
        const path=u.pathname.slice(prefix.length);
        if(!allowed.has(path))return deny(method,u,"unexpected operation");
        if(path==="/llm-calls"?u.search!=="?limit=200":path!=="/overview"&&!!u.search)
          return deny(method,u,"unexpected read query");
        if(path==="/settings/commit"){
          const receipt={status:200,parseCount:0,parsed:null,consumed:false};b.commitReads.push(receipt);
          return Promise.resolve(mark(Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:"zh-CN",default_prompt:"FIXTURE ONLY"}),receipt));
        }
        if(path==="/settings/compaction"){
          const fixture=window.compactionFixture;
          if(!fixture||JSON.stringify(fixture.settings)!==JSON.stringify(initial)||fixture.patches.length||
            fixture.openRequests.length)return deny(method,u,"expected original untouched synthetic fixture");
          const receipt={status:200,parseCount:0,parsed:null,consumed:false,initialMatch:JSON.stringify(b.confirmed)===JSON.stringify(initial)};
          b.reads.push(receipt);
          return Promise.resolve(mark(Response.json({...b.confirmed}),receipt));
        }
      }
      return fn.call(window,input,init);
    };
    let current=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>current,set:fn=>{
      b.fetchAssignments++;current=wrap(fn);
    }});
    const stop=(event,why)=>{b.blocked.push({kind:event.type,why});event.preventDefault();event.stopImmediatePropagation();};
    document.addEventListener("click",event=>{
      const control=event.target instanceof Element?event.target.closest("button,a,[role=button],[role=switch],[role=menuitem]"):null;
      if(!control)return;
      const armed=b.expectedClick;
      if(!b.ready||!armed||control!==armed.node||!event.isTrusted) return stop(event,"Unexpected actionable click");
      b.clicks.push({name:armed.name,trusted:true});b.expectedClick=null;
    },true);
    document.addEventListener("keydown",event=>{
      if(event.key!=="Enter" && event.keyCode!==229)return;
      const targetMatches=event.target===b.input&&document.activeElement===b.input;
      b.keyEvents.push({phase:"down",key:event.key,keyCode:event.keyCode,trusted:event.isTrusted,
        composing:event.isComposing,targetMatches,repeat:event.repeat,modifiers:event.altKey||event.ctrlKey||event.metaKey||event.shiftKey});
      // Do not suppress the actual targeted processing event: it is the thing under test.
      if(!b.ready||!b.arm||!targetMatches||!event.isTrusted)return stop(event,"Unexpected Enter/processing event");
    },true);
    document.addEventListener("keyup",event=>{
      if(!b.arm||(event.key!=="Enter"&&event.keyCode!==229))return;
      b.keyEvents.push({phase:"up",key:event.key,keyCode:event.keyCode,trusted:event.isTrusted,
        composing:event.isComposing,targetMatches:event.target===b.input});
    },true);
    window.open=()=>{b.openCalls++;return null;};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{
      b.clipboardCalls++;throw Error("No clipboard");
    }]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,k,{configurable:true,value:async()=>{b.fileCalls++;throw Error("No picker");}});
    const inputClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...a){if(this.type==="file"){b.fileCalls++;return;}return inputClick.apply(this,a);};
  },{modes,initial,endpoint});

  const card=page.getByText("自动压缩设置",{exact:true}).locator("xpath=ancestor::section[1]");
  const button=name=>card.getByRole("button",{name,exact:true});
  const field=name=>card.getByRole("textbox",{name,exact:true});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const inspect=()=>page.evaluate(()=>{
    const b=window.compactionLegacyIME,f=window.compactionFixture;
    return {tag:b.tag,boot:b.boot,ready:b.ready,armed:b.arm,clickArmed:b.expectedClick!==null,
      reads:b.reads.map(x=>({...x})),commitReads:b.commitReads.map(x=>({...x})),
      attempts:b.attempts.map(x=>({...x})),events:b.keyEvents.map(x=>({...x})),clicks:b.clicks.slice(),
      denied:b.denied.slice(),blocked:b.blocked.slice(),confirmed:{...b.confirmed},
      original:{...f.settings},originalPatches:f.patches.length,originalOpenRequests:f.openRequests.length,
      clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls,openCalls:b.openCalls,fetchAssignments:b.fetchAssignments,
      route:location.hash};
  });
  const inert=a=>!a.denied.length&&!a.blocked.length&&!a.clipboardCalls&&!a.fileCalls&&!a.openCalls&&
    a.originalPatches===0&&a.originalOpenRequests===0&&equal(a.original,initial);
  const accepted=a=>a.reads.some(x=>x.initialMatch&&x.status===200&&x.parseCount===1&&x.parsed==="json"&&x.consumed);
  const click=async(locator,name)=>{
    await locator.waitFor({state:"visible"});
    check(await locator.count()===1&&await locator.isEnabled(),"One available actual "+name);
    await locator.evaluate((node,name)=>{window.compactionLegacyIME.expectedClick={node,name};},name);
    await locator.click();
  };
  const values=async()=>Object.fromEntries(await Promise.all(fields.map(async f=>[f.key,await field(f.label).inputValue()])));
  const exactWitness=(a,code)=>{
    const down=a.events.filter(x=>x.phase==="down");
    return down.length===1&&down[0].key==="Enter"&&down[0].keyCode===code&&down[0].trusted===true&&
      down[0].composing===false&&down[0].targetMatches===true&&!down[0].repeat&&!down[0].modifiers;
  };
  const exactAttempt=(a,mode,status,kind)=>a.attempts.length===1&&a.attempts[0].key===mode.key&&a.attempts[0].value===mode.value&&
    a.attempts[0].status===status&&a.attempts[0].parseCount===1&&a.attempts[0].parsed===kind&&a.attempts[0].consumed;
  try{
    for(const mode of modes){
      const entry=new URL("/__byok-api__/tests/browser/compaction.html",origin);
      entry.searchParams.set("locale","zh-CN");entry.searchParams.set("legacyCompaction",mode.tag);entry.hash="/harness/cursor";
      await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(()=>!!window.compactionFixture&&!!window.compactionLegacyIME);
      await page.getByRole("link",{name:"系统设置",exact:true}).waitFor();
      await page.evaluate(()=>{window.compactionLegacyIME.ready=true;});
      let a=await inspect();
      check(a.tag===mode.tag&&a.fetchAssignments>=2&&a.attempts.length===0&&inert(a)&&safe(),"Pristine real fixture");
      await click(page.getByRole("link",{name:"系统设置",exact:true}),"settings");
      await page.waitForURL(u=>u.hash==="#/settings");
      await button("编辑").locator("xpath=self::button[not(@disabled)]").waitFor();
      await page.waitForFunction(()=>window.compactionLegacyIME.reads.some(x=>x.consumed&&x.initialMatch));
      a=await inspect();
      check(accepted(a)&&inert(a)&&a.attempts.length===0&&equal(a.confirmed,initial),"Accepted old synthetic GET before edit");
      await click(button("编辑"),"edit");
      const input=field(mode.label);await input.waitFor({state:"visible"});
      const beforeValues=Object.fromEntries(fields.map(f=>[f.key,f.initial]));
      check(equal(await values(),beforeValues),"Exact three actual confirmed starting fields");
      await input.fill(String(mode.value));await input.focus();await frames();
      const expectedDraft={...beforeValues,[mode.key]:String(mode.value)};
      check(equal(await values(),expectedDraft)&&await input.isEnabled()&&await button("保存").isEnabled(),
        "Only one changed valid numeric draft; actual editor available");
      a=await inspect();check(inert(a)&&a.attempts.length===0,"Filling never submits");
      await input.evaluate(node=>{const b=window.compactionLegacyIME;b.input=node;b.arm=true;});
      let deliveryFailed=false;
      if(mode.kind==="legacy"){
        let cdp;
        try{
          cdp=await page.context().newCDPSession(page);
          const details={key:"Enter",code:"Enter",windowsVirtualKeyCode:229,nativeVirtualKeyCode:229};
          await cdp.send("Input.dispatchKeyEvent",{type:"rawKeyDown",...details});
          await cdp.send("Input.dispatchKeyEvent",{type:"keyUp",...details});
        }catch{deliveryFailed=true;}finally{if(cdp)await cdp.detach().catch(()=>{});}
      }else await input.press("Enter");
      // The direct onKeyDown invokes the async save synchronously, before its
      // first await. Frame settlement only allows the mocked receipt/UI to finish.
      await frames();await page.waitForTimeout(120);
      a=await inspect();
      const exact=!deliveryFailed&&exactWitness(a,mode.kind==="legacy"?229:13);
      if(a.attempts.length){
        await page.waitForFunction(()=>window.compactionLegacyIME.attempts.every(x=>x.consumed),undefined,{timeout:5000});
      }
      await page.evaluate(()=>{window.compactionLegacyIME.arm=false;});
      a=await inspect();
      if(mode.kind==="legacy"&&!exact){
        // Capability failure is not proof of an application defect. No fake
        // acceptance is permitted for a non-matching witness; never substitute JS events.
        results.push({tag:mode.tag,target:true,passed:false,exact:false,inconclusive:true,qualifiedPremature:false,deliveryFailed,events:a.events,
          attempts:a.attempts,denied:a.denied,inertBoundary:inert(a)&&safe()});
        continue;
      }
      if(mode.kind==="legacy"){
        await input.locator("xpath=self::input[not(@disabled)]").waitFor();
        const retained=equal(await values(),expectedDraft)&&await button("保存").isEnabled()&&
          await button("取消").isEnabled()&&equal(a.confirmed,initial);
        const refused=exactAttempt(a,mode,503,"text");
        const bad=exact&&refused&&retained&&inert(a)&&safe();
        const noAttempt=a.attempts.length===0;
        check(retained&&(noAttempt||refused)&&inert(a)&&safe(),"Exact no-write retained or refused legacy attempt only");
        const entered=await inspect();
        await click(button("取消"),"cancel");await button("编辑").waitFor({state:"visible"});await frames();
        const after=await inspect();
        const cancelClean=equal(entered.attempts,after.attempts)&&equal(after.confirmed,initial)&&
          await card.getByText(mode.summary,{exact:true}).isVisible()&&
          equal(after.clicks.map(x=>x.name),["settings","edit","cancel"]);
        check(cancelClean&&inert(after)&&safe()&&!after.armed&&!after.clickArmed&&after.clicks.every(x=>x.trusted),
          "Actual Cancel restores old value, no extra fake write");
        results.push({tag:mode.tag,target:true,passed:exact&&noAttempt&&cancelClean&&retained,
          exact,inconclusive:false,qualifiedPremature:bad,retained,cancelClean,readCount:after.reads.length,
          events:after.events,attempts:after.attempts});
      }else{
        check(exact,"Trusted ordinary Enter keyCode13 on same actual input");
        await button("编辑").waitFor({state:"visible"});await frames();
        a=await inspect();
        const expectedConfirmed={...initial,[mode.key]:mode.value};
        const confirmed=exactAttempt(a,mode,200,"json")&&equal(a.confirmed,expectedConfirmed)&&
          await card.getByText(String(mode.value),{exact:true}).isVisible();
        check(confirmed&&inert(a)&&safe()&&!a.armed&&!a.clickArmed&&
          equal(a.clicks.map(x=>x.name),["settings","edit"])&&a.clicks.every(x=>x.trusted),
          "Only one explicit ordinary one-field synthetic receipt");
        results.push({tag:mode.tag,target:false,passed:true,exact,confirmed,readCount:a.reads.length,
          events:a.events,attempts:a.attempts});
      }
    }
  }finally{
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    page.off("pageerror",onError);page.off("console",onConsole);page.off("response",onResponse);
    page.off("requestfailed",onFail);page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
  }
  const complete=results.length===6&&results.filter(x=>x.target).length===3;
  const controlsHealthy=results.filter(x=>!x.target).length===3&&results.filter(x=>!x.target).every(x=>x.passed);
  const qualifiedPremature=results.filter(x=>x.target&&x.qualifiedPremature).map(x=>x.tag);
  const inconclusive=results.filter(x=>x.inconclusive).map(x=>x.tag);
  const boundarySafe=safe()&&results.every(x=>!x.denied?.length&&x.inertBoundary!==false);
  return {passed:complete&&controlsHealthy&&boundarySafe&&results.every(x=>x.passed),complete,controlsHealthy,boundarySafe,
    qualifiedPremature,inconclusive,results,raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,
    realSettingsWrites:0,realProviderCalls:0,boundary:"Actual Compaction numerical fields, trusted CDP Enter229 vs Enter13, closed synthetic receipts only. No actual settings, provider, prompt file or native operation."};
}