(async function(page,options={}){
  const check=(ok,why)=>{if(!ok)throw Error("Fixture precondition: "+why)};
  const boot=new URL(page.url()),origin=boot.origin,marker="pricing-blank-field-feedback-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m,marker),"Exact neutral loopback bootstrap");
  const entry="/__byok-api__/tests/browser/pricing-atomic.html", rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
  const blocked=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const outer=async route=>{
    const req=route.request(),u=new URL(req.url());
    if(req.method()!=="GET"||req.postData()!==null||(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||rawApi.test(u.pathname)))){
      blocked.push({method:req.method(),kind:u.origin===origin?"API-or-write":"external"});return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const handlers={pageerror:()=>pageErrors.push("page error"),console:m=>{if(m.type()==="error")consoleErrors.push("console error")},
    response:r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})},
    requestfailed:r=>requestFailures.push({method:r.method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText??null}),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},filechooser:()=>pickers.push(true)};
  for(const [k,fn] of Object.entries(handlers))page.on(k,fn);
  await page.context().route("**/*",outer);await page.route("**/*",outer);
  const outerSafe=()=>[blocked,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(a=>a.length===0);
  await page.addInitScript(({origin,entry,marker})=>{
    const u=new URL(location.href);
    if(u.origin!==origin||u.pathname!==entry||u.hash!=="#/settings")return;
    if(!["global-blank","explicit-model-blank"].includes(u.searchParams.get("pricingBlankCase"))||
      [...u.searchParams].length!==1||"__TAURI_INTERNALS__" in window||"pricingBlankBoundary" in window)
      throw Error("Fresh exact inert pricing fixture required");
    const a=window.pricingBlankBoundary={marker,mode:u.searchParams.get("pricingBlankCase"),bootTime:performance.timeOrigin,
      fetchAssignments:0,reads:[],denied:[],blocked:[],clicks:[],keys:[],inputEvents:[],field:null,arm:null,privileged:0,submits:0};
    const prefix="/__byok-api__/api",raw=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
    const known=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
      "/settings/observability","/settings/ports","/settings/token-pricing","/settings/pricing","/settings/model-pricing",
      "/harness/cursor/status","/plugins","/plugins/runtime","/settings/theme","/settings/desktop","/settings/commit",
      "/settings/tab","/settings/proxy","/settings/external-api","/settings/app-api","/settings/cursor-prompts",
      "/settings/compaction","/settings/compaction/prompt-files","/settings/image-generation","/settings/storage/statistics",
      "/settings/cheaper-explore"]);
    const deny=(m,u,why)=>{a.denied.push({m,path:u.pathname,why});return Promise.resolve(Response.json({message:"Synthetic GET-only barrier"},{status:403}))};
    const guard=impl=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const m=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||m!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))return deny(m,u,"transport");
      if(raw.test(u.pathname)){
        if(!u.pathname.startsWith(prefix+"/"))return deny(m,u,"raw API");
        const path=u.pathname.slice(prefix.length);
        if(!known.has(path)||path==="/llm-calls"&&u.search!=="?limit=200"||
          path!=="/llm-calls"&&path!=="/overview"&&!!u.search)return deny(m,u,"unlisted read/query");
        a.reads.push(path);
        // Keep unrelated legacy Commit locale reconciliation from attempting a write.
        if(path==="/settings/commit")return Promise.resolve(Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:"zh-CN",default_prompt:"FIXTURE ONLY"}));
      }
      return impl.call(window,input,init);
    };
    let current=guard(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>current,set:impl=>{a.fetchAssignments++;current=guard(impl)}});
    const stop=(e,why)=>{a.blocked.push({kind:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    const exact=e=>{const n=e.target instanceof Element?e.target.closest("button,input"):null;
      return e.isTrusted&&!!a.arm&&n===a.arm.node&&n.isConnected&&!n.disabled};
    document.addEventListener("pointerdown",e=>{if(!exact(e)||e.pointerType!=="mouse"||e.button!==0||a.arm.down)return stop(e,"Unarmed pointerdown");a.arm.down=true},true);
    document.addEventListener("pointerup",e=>{if(!exact(e)||e.pointerType!=="mouse"||e.button!==0||!a.arm.down||a.arm.up)return stop(e,"Unarmed pointerup");a.arm.up=true},true);
    document.addEventListener("click",e=>{
      if(!exact(e)||e.detail<=0||!a.arm.down||!a.arm.up)return stop(e,"Only exact inert pricing controls");
      if(a.arm.kind==="invalid-save"&&(!a.field?.isConnected||a.field.value!==""))return stop(e,"Never save a valid or real value");
      a.clicks.push({kind:a.arm.kind,trusted:true});a.arm=null;
    },true);
    for(const k of ["keydown","keyup"])document.addEventListener(k,e=>{
      if(!e.isTrusted||e.altKey||e.metaKey||e.target!==a.field||
        !["Control","a","A","Backspace"].includes(e.key))return stop(e,"Unexpected keyboard action");
      a.keys.push({kind:k,key:e.key,trusted:true});
    },true);
    for(const k of ["beforeinput","input","change"])document.addEventListener(k,e=>{
      if(!e.isTrusted||e.target!==a.field)return stop(e,"Only the armed synthetic price field");
      a.inputEvents.push({kind:k,trusted:true});
    },true);
    document.addEventListener("submit",e=>{a.submits++;stop(e,"No form submit")},true);
    for(const k of ["copy","cut","paste"])document.addEventListener(k,e=>stop(e,"No clipboard"),true);
    const forbid=()=>{a.privileged++;throw Error("No real privileged operation")};
    window.open=forbid;Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:forbid,readText:forbid,write:forbid,writeText:forbid}});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])if(typeof window[k]==="function")window[k]=forbid;
    const click=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file")return forbid();return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file")return forbid();return picker.apply(this,args);
    };
  },{origin,entry,marker});
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");await cdp.send("Accessibility.enable");
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const armedClick=async(loc,kind)=>{
    check(await loc.count()===1&&await loc.isEnabled(),"Exactly one enabled pricing control: "+kind);
    await loc.scrollIntoViewIfNeeded();
    const xy=await loc.evaluate((el,kind)=>{
      const a=window.pricingBlankBoundary,r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      if(!el.isConnected||el.disabled||a.arm||!el.contains(document.elementFromPoint(x,y)))throw Error("Exact hit control not established");
      a.arm={node:el,kind,down:false,up:false};return{x,y};
    },kind);
    await page.mouse.click(xy.x,xy.y);await frames();
    check(await page.evaluate(k=>{const a=window.pricingBlankBoundary;return !a.arm&&a.clicks.at(-1)?.kind===k},kind),"Trusted click completed: "+kind);
  };
  const axSample=async()=>{
    let objectId;
    try{
      const r=await cdp.send("Runtime.evaluate",{expression:"window.pricingBlankBoundary.field",objectGroup:"pricing-blank-validation",returnByValue:false});
      objectId=r.result.objectId;check(!!objectId,"Exact live price input CDP handle");
      const node=await cdp.send("DOM.describeNode",{objectId});
      const backend=node.node.backendNodeId,tree=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:backend,fetchRelatives:false});
      const a=tree.nodes.find(n=>n.backendDOMNodeId===backend);
      check(!!a&&!a.ignored,"Actual nonignored AX field");
      const invalid=a.properties?.find(x=>x.name==="invalid")?.value?.value??null;
      return {backend,role:a.role?.value??null,name:a.name?.value??null,description:a.description?.value??null,invalid};
    }finally{await cdp.send("Runtime.releaseObjectGroup",{objectGroup:"pricing-blank-validation"}).catch(()=>{})}
  };
  const sample=async()=>{
    const dom=await page.evaluate(()=>{
      const a=window.pricingBlankBoundary,n=a.field,f=window.atomicPricingFixture;
      const visible=e=>!!e&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&
        !e.closest('[hidden],[inert],[aria-hidden="true"]');
      if(!n?.isConnected||!(n instanceof HTMLInputElement)||n.type!=="number")throw Error("Current exact numeric input lost");
      const ids=[...new Set([...(n.getAttribute("aria-describedby")??"").split(/\s+/),...(n.getAttribute("aria-errormessage")??"").split(/\s+/)].filter(Boolean))];
      const associated=ids.map(id=>document.getElementById(id)).filter(e=>visible(e)&&n.closest("section")?.contains(e))
        .map(e=>({text:e.textContent.trim(),alert:e.getAttribute("role")==="alert"}));
      const card=n.closest("section");
      return {empty:n.value==="",numeric:n.valueAsNumber,focused:n===document.activeElement,nativeValid:n.validity.valid,
        missing:n.validity.valueMissing,rangeUnderflow:n.validity.rangeUnderflow,badInput:n.validity.badInput,
        ariaInvalid:n.getAttribute("aria-invalid"),associated,
        visibleLocalError:associated.some(e=>e.text.includes("必须是非负数")),
        localAlerts:[...card.querySelectorAll('[role="alert"]')].filter(visible).map(e=>e.textContent.trim()),
        savedReads:f.reads.length,writeCount:f.writes.length,pending:f.pending.length};
    });
    return {...dom,ax:await axSample()};
  };
  const axInvalid=a=>a.ax.invalid===true||a.ax.invalid==="true";
  const precise=a=>a.empty&&axInvalid(a)&&a.visibleLocalError&&typeof a.ax.description==="string"&&a.ax.description.includes("必须是非负数");
  const healthy=a=>!a.empty&&a.nativeValid&&!axInvalid(a)&&!a.visibleLocalError;
  const inert=async()=>page.evaluate(()=>{
    const a=window.pricingBlankBoundary,f=window.atomicPricingFixture;
    return {mode:a.mode,fetchAssignments:a.fetchAssignments,clicks:a.clicks.slice(),keys:a.keys.slice(),inputEvents:a.inputEvents.slice(),
      pricingReads:f.reads.length,hasBundledRead:f.reads.includes("/settings/token-pricing"),
      savedGlobal:f.state.global.input_per_million,savedExplicit:f.state.models[0]?.input_per_million,
      writes:f.writes.length,pending:f.pending.length,denied:a.denied.slice(),blocked:a.blocked.slice(),privileged:a.privileged,submits:a.submits,armed:!!a.arm};
  });
  const safe=a=>a.fetchAssignments>=2&&a.hasBundledRead&&a.pricingReads>=1&&a.savedGlobal===5&&a.savedExplicit===1.5&&
    !a.writes&&!a.pending&&!a.denied.length&&!a.blocked.length&&!a.privileged&&!a.submits&&!a.armed&&
    a.clicks.every(x=>x.trusted)&&a.keys.every(x=>x.trusted)&&a.inputEvents.every(x=>x.trusted);
  const toastSelector='body > div[aria-live="polite"][aria-atomic="true"] [role="status"]';
  const results=[];
  for(const mode of ["global-blank","explicit-model-blank"]){
    await page.goto(origin+entry+"?pricingBlankCase="+mode+"#/settings",{waitUntil:"domcontentloaded"});
    const card=page.getByText("Token 定价",{exact:true}).locator("xpath=ancestor::section[1]");
    const edit=card.getByRole("button",{name:"编辑",exact:true}),save=card.getByRole("button",{name:"保存",exact:true}),cancel=card.getByRole("button",{name:"取消",exact:true});
    await edit.waitFor();await page.waitForFunction(()=>window.atomicPricingFixture?.reads.includes("/settings/token-pricing")&&
      window.pricingBlankBoundary?.fetchAssignments>=2);
    check(safe(await inert()),"Fresh accepted synthetic pricing snapshot");
    await armedClick(edit,"edit");
    const global=card.getByRole("spinbutton",{name:"输入价格（$/1M）",exact:true});
    // This known fixture marker is a fictional model reference, never user data.
    const explicit=card.getByText("mock-gpt",{exact:true}).locator("xpath=../..").getByRole("spinbutton",{name:"输入",exact:true});
    const field=mode==="global-blank"?global:explicit,other=mode==="global-blank"?explicit:global;
    await field.waitFor();
    check(await field.count()===1&&await other.count()===1,"Exact two distinct global/model fields");
    await field.evaluate(n=>{window.pricingBlankBoundary.field=n});
    const original=await sample();check(healthy(original)&&original.ax.role==="spinbutton"&&!!original.ax.name&&original.numeric===(mode==="global-blank"?5:1.5),"Initial real healthy price field");
    await armedClick(field,"invalid-field");
    await page.keyboard.press("Control+a");await page.keyboard.press("Backspace");await frames();
    check(await field.inputValue()==="","Actual trusted blank numeric edit");
    const blankBefore=await sample();
    check(blankBefore.empty&&blankBefore.ax.backend===original.ax.backend&&blankBefore.ax.name===original.ax.name,"Same field identity and draft");
    const saveWasEnabled=await save.isEnabled();
    let toastSeen=false;
    if(saveWasEnabled){
      await armedClick(save,"invalid-save");
      const toast=page.locator(toastSelector).filter({hasText:"输入价格必须是非负数"});
      await toast.waitFor({state:"visible",timeout:8000});toastSeen=true;
      await toast.waitFor({state:"hidden",timeout:12000});
      await frames();
    }else{
      await page.waitForTimeout(350);await frames();
    }
    const after=await sample();
    check(after.empty&&after.ax.backend===original.ax.backend&&after.ax.name===original.ax.name&&
      after.writeCount===0&&after.pending===0&&await other.inputValue()===(mode==="global-blank"?"1.5":"5"),
      "Retained exact blank draft; unrelated confirmed field unchanged; no write");
    const baselineGap=saveWasEnabled&&toastSeen&&after.nativeValid&&!axInvalid(after)&&!after.visibleLocalError&&
      after.associated.length===0&&after.localAlerts.length===0;
    const corrected=precise(after);
    check(await field.isEnabled(),"Invalid field remains editable");
    await armedClick(field,"repair-field");
    await page.keyboard.insertText("0");await frames();
    const zero=await sample();check(healthy(zero)&&zero.numeric===0&&await save.isEnabled(),"Zero is legal, local validation clears");
    await page.keyboard.press("Control+a");await page.keyboard.insertText("0.125");await frames();
    const decimal=await sample();check(healthy(decimal)&&decimal.numeric===0.125&&await save.isEnabled(),"Positive fraction legal, no stale error");
    // No valid Save is ever activated.
    await armedClick(cancel,"cancel");
    await edit.waitFor();
    await armedClick(edit,"reopen");
    await field.waitFor();await field.evaluate(n=>{window.pricingBlankBoundary.field=n});
    const reopened=await sample(),end=await inert();
    check(healthy(reopened)&&reopened.numeric===original.numeric&&safe(end)&&outerSafe(),"Cancel/reopen restores exact accepted value and no transport/write");
    const controlsHealthy=zero.numeric===0&&decimal.numeric===0.125&&reopened.numeric===original.numeric;
    results.push({mode,correct:corrected&&controlsHealthy,qualifiedBlankUnlocated:baselineGap&&controlsHealthy,
      inconclusive:!corrected&&!baselineGap,controlsHealthy,saveWasEnabled,toastSeen,original,blankBefore,after,zero,decimal,reopened,end});
  }
  await cdp.detach();
  const complete=results.length===2&&results.every(x=>x.controlsHealthy&&safe(x.end)),boundarySafe=outerSafe();
  return {passed:complete&&boundarySafe&&results.every(x=>x.correct),complete,boundarySafe,
    qualifiedBlankUnlocated:complete&&boundarySafe?results.filter(x=>x.qualifiedBlankUnlocated).map(x=>x.mode):[],
    results,outer:{blocked,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"Only existing local synthetic Pricing form, real empty global and explicit model price, native validity and actual AX/associated visible local error. Every non-GET denied; only invalid save if enabled, never valid Save, never actual configuration or provider operation."};
})
