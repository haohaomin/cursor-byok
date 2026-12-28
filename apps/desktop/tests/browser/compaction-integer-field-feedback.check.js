(async function(page,options={}){
  const check=(ok,why)=>{if(!ok)throw Error("Fixture precondition: "+why)};
  const boot=new URL(page.url()),origin=boot.origin,marker="compaction-integer-field-feedback-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral loopback bootstrap");
  const entry="/__byok-api__/tests/browser/compaction.html",rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
  const locales={
    "zh-CN":{card:"自动压缩设置",edit:"编辑",save:"保存",cancel:"取消",
      fields:{reserve:"自动压缩预留空间（token）",timeout:"自动压缩超时（秒）",output:"自动压缩摘要输出上限（token）"},
      errors:{reserve:"自动压缩预留空间须留空或填写 1 到 1000000 之间的整数",timeout:"自动压缩超时必须是 30 到 3600 之间的整数",output:"自动压缩摘要输出上限必须是 1024 到 65536 之间的整数"}},
    "en-US":{card:"Automatic compaction",edit:"Edit",save:"Save",cancel:"Cancel",
      fields:{reserve:"Automatic compaction reserve (tokens)",timeout:"Automatic compaction timeout (seconds)",output:"Automatic compaction summary output cap (tokens)"},
      errors:{reserve:"Leave the compaction reserve blank or enter an integer from 1 to 1000000",timeout:"Automatic compaction timeout must be an integer between 30 and 3600",output:"Automatic compaction summary output cap must be an integer between 1024 and 65536"}}
  };
  const modes={
    reserve:{initial:"",invalid:"0",repairs:["1","1000000","1e3","0x10",""]},
    timeout:{initial:"180",invalid:"29",repairs:["30","3600"]},
    output:{initial:"16384",invalid:"1023",repairs:["1024","65536"]}
  };
  const initial={reserve:"",timeout:"180",output:"16384"};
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
  await page.addInitScript(({origin,entry,marker,locales,modes,initial})=>{
    const u=new URL(location.href);
    if(window!==window.top)return;
    if(u.origin!==origin||u.pathname!==entry)return;
    const locale=u.searchParams.get("locale"),mode=u.searchParams.get("compactionIntegerCase");
    if(u.hash!=="#/settings"||[...u.searchParams].length!==2||!Object.hasOwn(locales,locale)||!Object.hasOwn(modes,mode)||
      "__TAURI_INTERNALS__" in window||"compactionIntegerAudit" in window)throw Error("Fresh exact inert fixture required");
    const a=window.compactionIntegerAudit={marker,locale,mode,bootTime:performance.timeOrigin,
      assignments:0,reads:[],settingsReads:[],catalogReads:[],denied:[],blocked:[],clicks:[],keys:[],inputEvents:[],
      card:null,fields:{},field:null,arm:null,privileged:0,submits:0};
    const l=locales[locale],prefix="/__byok-api__/api",raw=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
    const known=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
      "/settings/observability","/settings/ports","/settings/token-pricing","/settings/pricing","/settings/model-pricing",
      "/harness/cursor/status","/plugins","/plugins/runtime","/settings/theme","/settings/desktop","/settings/commit",
      "/settings/tab","/settings/proxy","/settings/external-api","/settings/app-api","/settings/cursor-prompts",
      "/settings/compaction","/settings/compaction/prompt-files","/settings/image-generation","/settings/storage/statistics",
      "/settings/cheaper-explore"]);
    const deny=(m,u,why)=>{a.denied.push({m,path:u.pathname,why});return Promise.resolve(Response.json({message:"Synthetic GET-only barrier"},{status:403}))};
    const tracked=(kind,body)=>{
      const rec={status:200,parsed:0,consumed:false};a[kind].push(rec);
      const response=Response.json(body),orig=response.json.bind(response);
      response.json=async(...args)=>{rec.parsed++;const value=await orig(...args);rec.consumed=response.bodyUsed;return value};
      return Promise.resolve(response);
    };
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
        if(path==="/settings/commit")return Promise.resolve(Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:locale,default_prompt:"FIXTURE ONLY"}));
        // Exact existing compaction fixture values, entirely in memory. Never
        // call the old fixture's PATCH/open/picker implementation.
        if(path==="/settings/compaction")return tracked("settingsReads",{auto_compaction_prompt_file:"",auto_compaction_timeout_secs:180,auto_compaction_output_tokens:16384,auto_compaction_reserve_tokens:null});
        if(path==="/settings/compaction/prompt-files")return tracked("catalogReads",{directory:"fixture-only",files:["brief.md","tasks.md"]});
      }
      return impl.call(window,input,init);
    };
    let wrapped=guard(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:f=>{a.assignments++;wrapped=guard(f)}});
    const stop=(e,why)=>{a.blocked.push({kind:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    a.exactInvalid=()=>Object.keys(initial).every(k=>{
      const n=a.fields[k];
      return n instanceof HTMLInputElement&&n.isConnected&&a.card?.contains(n)&&!n.disabled&&
        n.getAttribute("aria-label")===l.fields[k]&&n.value===(k===mode?modes[mode].invalid:initial[k]);
    });
    a.armControl=(node,kind)=>{
      if(a.arm||!a.card?.contains(node)||!node.isConnected||node.disabled)throw Error("Exact current enabled card control required");
      if(kind==="invalid-save"){
        if(!(node instanceof HTMLButtonElement)||node.textContent.trim()!==l.save||!a.exactInvalid())throw Error("Never save a valid draft");
      }else if(["edit","reopen","cancel"].includes(kind)){
        if(!(node instanceof HTMLButtonElement)||node.textContent.trim()!==(kind==="cancel"?l.cancel:l.edit))throw Error("Unexpected inert button");
      }else if(!["invalid-field","post-toast-field","repair-field"].includes(kind)||node!==a.field||
        !(node instanceof HTMLInputElement)||node.getAttribute("aria-label")!==l.fields[mode])throw Error("Only armed numeric text field");
      a.arm={node,kind,down:false,up:false};
    };
    const exact=e=>{const n=e.target instanceof Element?e.target.closest("button,input"):null;
      return e.isTrusted&&!!a.arm&&n===a.arm.node&&n.isConnected&&!n.disabled};
    document.addEventListener("pointerdown",e=>{if(!exact(e)||e.pointerType!=="mouse"||e.button!==0||a.arm.down)return stop(e,"Unarmed pointerdown");a.arm.down=true},true);
    document.addEventListener("pointerup",e=>{if(!exact(e)||e.pointerType!=="mouse"||e.button!==0||!a.arm.down||a.arm.up)return stop(e,"Unarmed pointerup");a.arm.up=true},true);
    document.addEventListener("click",e=>{
      if(!exact(e)||e.detail<=0||!a.arm.down||!a.arm.up)return stop(e,"Only exact inert editor controls");
      if(a.arm.kind==="invalid-save"&&!a.exactInvalid())return stop(e,"Never save a valid or different field value");
      a.clicks.push({kind:a.arm.kind,trusted:true});a.arm=null;
    },true);
    for(const k of ["keydown","keyup"])document.addEventListener(k,e=>{
      if(!e.isTrusted||e.altKey||e.metaKey||e.target!==a.field||
        !["Control","a","A","Backspace"].includes(e.key))return stop(e,"Unexpected keyboard action");
      a.keys.push({kind:k,key:e.key,trusted:true});
    },true);
    for(const k of ["beforeinput","input","change"])document.addEventListener(k,e=>{
      if(!e.isTrusted||e.target!==a.field)return stop(e,"Only armed numeric input");
      a.inputEvents.push({kind:k,trusted:true});
    },true);
    document.addEventListener("submit",e=>{a.submits++;stop(e,"No form submit")},true);
    for(const k of ["copy","cut","paste","contextmenu","dblclick","auxclick"])document.addEventListener(k,e=>stop(e,"No clipboard or alternate action"),true);
    const forbid=()=>{a.privileged++;throw Error("No real privileged operation")};
    window.open=forbid;Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:forbid,readText:forbid,write:forbid,writeText:forbid}});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])if(typeof window[k]==="function")window[k]=forbid;
    const click=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file")return forbid();return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file")return forbid();return picker.apply(this,args);
    };
  },{origin,entry,marker,locales,modes,initial});
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");await cdp.send("Accessibility.enable");
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const armedClick=async(loc,kind)=>{
    check(await loc.count()===1&&await loc.isEnabled(),"Exactly one enabled control: "+kind);
    await loc.scrollIntoViewIfNeeded();
    const xy=await loc.evaluate((el,kind)=>{
      const a=window.compactionIntegerAudit,r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      if(x<0||x>=innerWidth||y<0||y>=innerHeight||!el.contains(document.elementFromPoint(x,y)))throw Error("Exact hit control not established");
      a.armControl(el,kind);return{x,y};
    },kind);
    await page.mouse.click(xy.x,xy.y);await frames();
    check(await page.evaluate(k=>{const a=window.compactionIntegerAudit;return !a.arm&&a.clicks.at(-1)?.kind===k},kind),"Trusted click completed: "+kind);
  };
  const axSample=async()=>{
    let objectId;
    try{
      const r=await cdp.send("Runtime.evaluate",{expression:"window.compactionIntegerAudit.field",objectGroup:"compaction-integer-validation",returnByValue:false});
      objectId=r.result.objectId;check(!!objectId,"Exact live current input CDP handle");
      const node=await cdp.send("DOM.describeNode",{objectId});
      const backend=node.node.backendNodeId,tree=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:backend,fetchRelatives:false});
      const a=tree.nodes.find(n=>n.backendDOMNodeId===backend);
      check(!!a&&!a.ignored,"Actual nonignored AX field");
      return {backend,role:a.role?.value??null,name:a.name?.value??null,description:a.description?.value??null,
        invalid:a.properties?.find(x=>x.name==="invalid")?.value?.value??null};
    }finally{await cdp.send("Runtime.releaseObjectGroup",{objectGroup:"compaction-integer-validation"}).catch(()=>{})}
  };
  const sample=async error=>{
    const dom=await page.evaluate(error=>{
      const a=window.compactionIntegerAudit,n=a.field,card=a.card;
      const visible=e=>!!e&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&
        !e.closest('[hidden],[inert],[aria-hidden="true"]');
      if(!n?.isConnected||!(n instanceof HTMLInputElement)||n.type!=="text"||!card?.contains(n))throw Error("Current exact numeric text input lost");
      const ids=[...new Set([...(n.getAttribute("aria-describedby")??"").split(/\s+/),...(n.getAttribute("aria-errormessage")??"").split(/\s+/)].filter(Boolean))];
      const associated=ids.map(id=>document.getElementById(id)).filter(e=>visible(e)&&card.contains(e))
        .map(e=>({text:e.textContent.trim(),alert:e.getAttribute("role")==="alert"}));
      const leafText=[...new Set([...card.querySelectorAll("*")].filter(e=>visible(e)&&e.childElementCount===0&&e.textContent.trim())
        .map(e=>e.textContent.trim()))].sort();
      return {raw:n.value,focused:n===document.activeElement,documentFocused:document.hasFocus(),nativeValid:n.validity.valid,
        ariaInvalid:n.getAttribute("aria-invalid"),associated,visibleLocalError:leafText.includes(error)||associated.some(e=>e.text===error),
        associatedError:associated.some(e=>e.text===error),leafText,
        localAlerts:[...card.querySelectorAll('[role="alert"]')].filter(visible).map(e=>e.textContent.trim()),
        values:Object.fromEntries(Object.entries(a.fields).map(([k,f])=>[k,f.value]))};
    },error);
    return {...dom,ax:await axSample()};
  };
  const axInvalid=a=>a.ax.invalid===true||a.ax.invalid==="true";
  const hasDescription=(a,error)=>typeof a.ax.description==="string"&&a.ax.description.includes(error);
  const exactError=(a,error)=>axInvalid(a)&&a.visibleLocalError&&a.associatedError&&hasDescription(a,error);
  const healthy=a=>a.nativeValid&&!axInvalid(a)&&!a.visibleLocalError&&!a.associatedError;
  const inert=async()=>page.evaluate(()=>{
    const a=window.compactionIntegerAudit,f=window.compactionFixture;
    return {mode:a.mode,locale:a.locale,assignments:a.assignments,reads:a.reads.slice(),settingsReads:a.settingsReads.slice(),catalogReads:a.catalogReads.slice(),
      clicks:a.clicks.slice(),keys:a.keys.slice(),inputEvents:a.inputEvents.slice(),
      savedDefault:f.settings.auto_compaction_prompt_file==="",savedAutoReserve:f.settings.auto_compaction_reserve_tokens===null,
      savedTimeout:f.settings.auto_compaction_timeout_secs,savedOutput:f.settings.auto_compaction_output_tokens,
      patches:f.patches.length,openRequests:f.openRequests.length,denied:a.denied.slice(),blocked:a.blocked.slice(),
      privileged:a.privileged,submits:a.submits,armed:!!a.arm};
  });
  const consumed=x=>x.status===200&&x.parsed===1&&x.consumed===true;
  const safe=a=>a.assignments>=2&&a.reads.includes("/settings/compaction")&&a.settingsReads.length>=1&&a.settingsReads.every(consumed)&&
    a.catalogReads.every(consumed)&&a.savedDefault&&a.savedAutoReserve&&a.savedTimeout===180&&a.savedOutput===16384&&
    !a.patches&&!a.openRequests&&!a.denied.length&&!a.blocked.length&&!a.privileged&&!a.submits&&!a.armed&&
    a.clicks.every(x=>x.trusted)&&a.keys.every(x=>x.trusted)&&a.inputEvents.every(x=>x.trusted);
  const toastSelector='body > div[aria-live="polite"][aria-atomic="true"] [role="status"]';
  const setText=async text=>{
    await page.keyboard.press("Control+a");await page.keyboard.press("Backspace");
    if(text!=="")await page.keyboard.insertText(text);
    await frames();
  };
  const results=[];
  for(const locale of Object.keys(locales))for(const mode of Object.keys(modes)){
    const l=locales[locale],m=modes[mode],error=l.errors[mode];
    await page.goto(origin+entry+"?locale="+locale+"&compactionIntegerCase="+mode+"#/settings",{waitUntil:"domcontentloaded"});
    const card=page.getByText(l.card,{exact:true}).locator("xpath=ancestor::section[1]");
    const edit=card.getByRole("button",{name:l.edit,exact:true}),save=card.getByRole("button",{name:l.save,exact:true}),cancel=card.getByRole("button",{name:l.cancel,exact:true});
    await edit.waitFor();await page.waitForFunction(()=>window.compactionFixture&&window.compactionIntegerAudit?.settingsReads.some(x=>x.consumed)&&
      window.compactionIntegerAudit.assignments>=2);
    check(await edit.isEnabled()&&safe(await inert()),"Fresh accepted synthetic compaction snapshot");
    await card.evaluate(n=>{window.compactionIntegerAudit.card=n});
    await armedClick(edit,"edit");
    const fields=Object.fromEntries(Object.keys(initial).map(k=>[k,card.getByRole("textbox",{name:l.fields[k],exact:true})]));
    const field=fields[mode];
    const bindFields=async()=>{
      for(const k of Object.keys(fields)){
        await fields[k].waitFor();
        check(await fields[k].count()===1,"Unique live "+k);
        await fields[k].evaluate((n,k)=>{
          const a=window.compactionIntegerAudit;a.fields[k]=n;if(k===a.mode)a.field=n;
        },k);
      }
    };
    await bindFields();
    // Opening the editor reads the synthetic prompt catalog; no chooser actions.
    await page.waitForFunction(()=>window.compactionIntegerAudit.catalogReads.some(x=>x.consumed));
    await card.getByText("fixture-only",{exact:true}).waitFor({state:"visible"});
    const original=await sample(error);
    check(healthy(original)&&original.ax.role==="textbox"&&original.ax.name===l.fields[mode]&&
      Object.keys(initial).every(k=>original.values[k]===initial[k]),"Initial exact healthy numeric drafts and AX name");
    await armedClick(field,"invalid-field");await setText(m.invalid);
    check(await field.inputValue()===m.invalid&&await page.evaluate(()=>window.compactionIntegerAudit.exactInvalid()),"Trusted invalid field; other two confirmed drafts unchanged");
    const invalidBefore=await sample(error);
    check(invalidBefore.raw===m.invalid&&invalidBefore.ax.backend===original.ax.backend&&invalidBefore.ax.name===original.ax.name&&
      invalidBefore.focused&&invalidBefore.documentFocused,"Same live input trusted focus, invalid raw preserved");
    // This candidate intentionally keeps existing Save/Enter eligibility; prove
    // original invalid-save dispatch never reaches even the fake PATCH.
    check(await save.isEnabled(),"Existing invalid Save action still available for validation; changed policy is inconclusive");
    await armedClick(save,"invalid-save");
    const toast=page.locator(toastSelector).filter({hasText:error});
    await toast.waitFor({state:"visible",timeout:8000});
    await toast.waitFor({state:"hidden",timeout:12000});
    await frames();
    const retained=await sample(error);
    check(retained.raw===m.invalid&&retained.ax.backend===original.ax.backend&&retained.ax.name===original.ax.name&&
      Object.keys(initial).every(k=>retained.values[k]===(k===mode?m.invalid:initial[k]))&&safe(await inert())&&outerSafe(),"Toast naturally expired; same invalid draft, zero attempted PATCH or other operation");
    await armedClick(field,"post-toast-field");
    const after=await sample(error);
    check(after.focused&&after.documentFocused&&after.raw===m.invalid&&after.ax.backend===original.ax.backend&&after.ax.name===original.ax.name,
      "Real return focus/AX on exact invalid text after toast");
    const newText=after.leafText.filter(x=>!original.leafText.includes(x));
    const baselineGap=after.nativeValid&&!axInvalid(after)&&!hasDescription(after,error)&&!after.visibleLocalError&&!after.associatedError&&
      !newText.length&&after.associated.every(x=>original.associated.some(y=>x.text===y.text&&x.alert===y.alert))&&
      after.localAlerts.every(x=>original.localAlerts.includes(x))&&after.ax.description===original.ax.description;
    const corrected=exactError(after,error)&&exactError(retained,error);
    const repairs=[];
    for(const raw of m.repairs){
      await setText(raw);const result=await sample(error);
      check(healthy(result)&&!hasDescription(result,error)&&result.raw===raw&&result.focused&&result.ax.name===original.ax.name&&
        Object.keys(initial).every(k=>result.values[k]===(k===mode?raw:initial[k]))&&await save.isEnabled(),
        "Legal parser boundary or automatic reserve clears exact field error without Save");
      repairs.push(result);
    }
    // No valid Save is ever allowed or activated.
    const priorCatalogCount=(await inert()).catalogReads.length;
    await armedClick(cancel,"cancel");await edit.waitFor();
    await armedClick(edit,"reopen");await bindFields();
    await page.waitForFunction(n=>window.compactionIntegerAudit.catalogReads.length>n&&window.compactionIntegerAudit.catalogReads.every(x=>x.consumed),priorCatalogCount);
    await card.getByText("fixture-only",{exact:true}).waitFor({state:"visible"});
    const reopened=await sample(error),end=await inert();
    const controlsHealthy=healthy(reopened)&&!hasDescription(reopened,error)&&reopened.ax.name===original.ax.name&&
      Object.keys(initial).every(k=>reopened.values[k]===initial[k])&&repairs.length===m.repairs.length&&
      end.clicks.filter(x=>x.kind==="invalid-save").length===1;
    check(controlsHealthy&&safe(end)&&outerSafe(),"Cancel/reopen exact accepted values and no attempted operation");
    results.push({locale,mode,correct:corrected&&controlsHealthy,qualifiedGap:baselineGap&&controlsHealthy,
      inconclusive:!corrected&&!baselineGap,controlsHealthy,toastSeen:true,original,invalidBefore,retained,after,newText,repairs,reopened,end});
  }
  await cdp.detach();
  const complete=results.length===6&&results.every(x=>x.controlsHealthy&&safe(x.end)),boundarySafe=outerSafe();
  return {passed:complete&&boundarySafe&&results.every(x=>x.correct),complete,boundarySafe,
    qualified:complete&&boundarySafe&&results.every(x=>x.qualifiedGap),
    qualifiedGaps:complete&&boundarySafe?results.filter(x=>x.qualifiedGap).map(x=>[x.locale,x.mode]):[],
    results,outer:{blocked,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"Only existing local synthetic Compaction form, real numeric text invalid edit, old validation toast+natural exit, exact AX/visible associated feedback and legal local repair/cancel. Zero even fake PATCH, no valid Save/picker/configuration/provider/real operation."};
})
