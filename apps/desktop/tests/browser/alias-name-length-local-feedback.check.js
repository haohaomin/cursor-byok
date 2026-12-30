async function(page){
  const check=(ok,why,data)=>{if(!ok)throw Error("Fixture precondition: "+why+(data===undefined?"":": "+JSON.stringify(data)))};
  const boot=new URL(page.url()),origin=boot.origin,marker="alias-name-length-local-feedback-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral synthetic bootstrap");
  const entry="/__byok-api__/tests/browser/aliases.html",rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
  const modes=[
    {id:"zh",locale:"zh-CN",create:"新建模型组",title:"编辑模型组",name:"模型组名称",description:"说明",save:"保存",cancel:"取消"},
    {id:"en",locale:"en-US",create:"New model group",title:"Edit model group",name:"Model group name",description:"Description",save:"Save",cancel:"Cancel"}
  ];
  const values=[
    {id:"one",value:"A",legal:true},
    {id:"ascii-128",value:"A".repeat(128),legal:true},
    {id:"ascii-129",value:"A".repeat(129),legal:false,target:true},
    {id:"padded-ascii-128",value:"  "+"A".repeat(128)+"  ",legal:true},
    {id:"astral-128",value:"🙂".repeat(128),legal:true},
    {id:"astral-129",value:"🙂".repeat(129),legal:false,target:true},
    {id:"empty-trimmed",value:"   ",legal:false},
    {id:"repaired",value:"Fixture name",legal:true}
  ];
  check(values.every(v=>(Array.from(v.value.trim()).length>=1&&Array.from(v.value.trim()).length<=128)===v.legal),"Actual server contract: Unicode scalar count after ordinary-space trim");
  const blocked=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const outer=route=>{
    const r=route.request(),u=new URL(r.url());
    if(r.method()!=="GET"||r.postData()!==null||(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||rawApi.test(u.pathname)))){
      blocked.push({method:r.method(),kind:u.origin===origin?"api-or-write":"external"});return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const handlers={pageerror:()=>pageErrors.push("page error"),console:m=>{if(m.type()==="error")consoleErrors.push("console error")},
    response:r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})},
    requestfailed:r=>requestFailures.push({method:r.method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText??null}),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",outer);await page.route("**/*",outer);
  const outerSafe=()=>[blocked,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(a=>!a.length);
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
  const safe=a=>outerSafe()&&a.assignments>=2&&a.aliasesGet&&a.savedAliases===0&&a.fixtureEvents.every(e=>/^GET \/aliases(?:[/?]|$)/.test(e))&&
    !a.denied.length&&!a.blocked.length&&!a.privileged&&!a.submits&&!a.armed&&a.keys.every(k=>k.trusted)&&
    a.activations.every(k=>k.trusted&&k.detail===0)&&a.inputEvents.every(k=>k.trusted);
  const results=[];let cdp;
  try{
    await page.addInitScript(({origin,entry,marker,modes})=>{
      if(window!==window.top)return;
      const u=new URL(location.href),mode=modes.find(m=>m.id===u.searchParams.get("aliasNameCase"));
      if(u.origin!==origin||u.pathname!==entry||u.hash!=="#/model-groups"||!mode||u.searchParams.get("locale")!==mode.locale||
        [...u.searchParams].length!==2||"__TAURI_INTERNALS__" in window||"aliasNameAudit" in window)throw Error("Fresh exact inert alias editor fixture required");
      const a=window.aliasNameAudit={marker,mode,boot:performance.timeOrigin,assignments:0,reads:[],denied:[],blocked:[],keys:[],
        activations:[],inputEvents:[],privileged:0,submits:0,arm:null,dialog:null,field:null};
      const prefix="/__byok-api__/api",raw=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const known=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
        "/settings/observability","/settings/ports","/settings/token-pricing","/settings/pricing","/settings/model-pricing",
        "/harness/cursor/status","/plugins","/plugins/runtime","/settings/theme","/settings/desktop","/settings/commit","/settings/tab",
        "/settings/proxy","/settings/external-api","/settings/app-api","/settings/cursor-prompts","/settings/compaction",
        "/settings/compaction/prompt-files","/settings/image-generation","/settings/storage/statistics","/settings/cheaper-explore"]);
      const deny=(m,u,why)=>{a.denied.push({method:m,path:u.pathname,why});return Promise.resolve(Response.json({message:"Synthetic GET-only barrier"},{status:403}))};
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
          if(path==="/settings/commit")return Promise.resolve(Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:mode.locale,default_prompt:"FIXTURE ONLY"}));
        }
        return impl.call(window,input,init);
      };
      let wrapped=guard(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:f=>{a.assignments++;wrapped=guard(f)}});
      const stop=(e,why)=>{a.blocked.push({kind:e.type,why,trusted:e.isTrusted});e.preventDefault();e.stopImmediatePropagation()};
      const forbid=()=>{a.privileged++;throw Error("No privileged operation")};
      window.open=forbid;Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:forbid,readText:forbid,write:forbid,writeText:forbid}});
      for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])if(typeof window[k]==="function")window[k]=forbid;
      const ic=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file")return forbid();return ic.apply(this,args)};
      const sp=HTMLInputElement.prototype.showPicker;if(typeof sp==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file")return forbid();return sp.apply(this,args)};
      const visible=e=>e instanceof HTMLElement&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&
        !e.closest('[hidden],[inert],[aria-hidden="true"]');
      const hit=e=>{if(!visible(e))return false;const r=e.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        return x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&e.contains(document.elementFromPoint(x,y))};
      a.armControl=(kind,node)=>{
        if(a.arm||!["create","cancel"].includes(kind)||!(node instanceof HTMLButtonElement)||node.disabled||document.activeElement!==node||
          !hit(node)||node.textContent.trim()!==mode[kind]||kind==="cancel"&&!a.dialog?.contains(node)||
          kind==="create"&&node.closest('[role="dialog"]'))throw Error("Exact safe local open/cancel only");
        a.arm={kind,node};
      };
      for(const k of ["pointerdown","pointerup","dblclick","auxclick","contextmenu","copy","cut","paste"])
        document.addEventListener(k,e=>stop(e,"No pointer or clipboard action"),true);
      document.addEventListener("keydown",e=>{
        a.keys.push({key:e.key,trusted:e.isTrusted,field:e.target===a.field,focused:e.target===document.activeElement});
        if(!e.isTrusted||e.altKey||e.metaKey||e.shiftKey)return stop(e,"No unrelated modifier");
        if(e.target===a.field&&["Control","a","A","Backspace"].includes(e.key))return;
        if(e.key==="Enter"&&!e.ctrlKey&&a.arm?.node===e.target&&document.activeElement===e.target)return;
        stop(e,"Only local name input/open/cancel; never Save or select a target");
      },true);
      document.addEventListener("click",e=>{
        const b=e.target instanceof Element?e.target.closest("button"):null;
        if(e.isTrusted&&e.detail===0&&a.arm?.node===b){a.activations.push({kind:a.arm.kind,trusted:true,detail:0});return}
        stop(e,"No mutation or activation outside inert create/cancel");
      },true);
      for(const k of ["beforeinput","input","change"])document.addEventListener(k,e=>{
        if(!e.isTrusted||e.target!==a.field)return stop(e,"Only local invented name input");
        a.inputEvents.push({kind:k,trusted:true});
      },true);
      document.addEventListener("submit",e=>{a.submits++;stop(e,"No submit")},true);
      a.sample=()=>{
        const n=a.field,d=a.dialog;if(!(n instanceof HTMLInputElement)||!n.isConnected||!d?.contains(n))throw Error("Exact current local name input lost");
        const ids=[...new Set([...(n.getAttribute("aria-describedby")??"").split(/\s+/),...(n.getAttribute("aria-errormessage")??"").split(/\s+/)].filter(Boolean))];
        const refs=ids.map(id=>document.getElementById(id)).filter(e=>visible(e)&&d.contains(e)).map(e=>({text:e.textContent.trim(),alert:e.getAttribute("role")==="alert"}));
        const alertText=[...d.querySelectorAll('[role="alert"]')].filter(visible).map(e=>e.textContent.trim());
        const help=[n.closest("label")?.textContent?.trim()??"",...refs.map(r=>r.text),...alertText].filter(Boolean);
        return {trimmedUnicodeScalars:Array.from(n.value.trim()).length,rawUtf16:n.value.length,rawUnicodeScalars:Array.from(n.value).length,
          focused:n===document.activeElement,doc:document.hasFocus(),nativeValid:n.validity.valid,nativeTooLong:n.validity.tooLong,
          maxLength:n.maxLength,ariaInvalid:n.getAttribute("aria-invalid"),refs,alertText,visibleBoundHint:help.some(s=>s.includes("128"))};
      };
    },{origin,entry,marker,modes});
    cdp=await page.context().newCDPSession(page);await cdp.send("DOM.enable");await cdp.send("Accessibility.enable");
    const ax=async()=>{
      try{
        const r=await cdp.send("Runtime.evaluate",{expression:"window.aliasNameAudit.field",objectGroup:"alias-local-name",returnByValue:false});
        check(!!r.result.objectId,"Actual live name field");
        const d=await cdp.send("DOM.describeNode",{objectId:r.result.objectId}),backend=d.node.backendNodeId;
        const tree=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:backend,fetchRelatives:false});
        const n=tree.nodes.find(x=>x.backendDOMNodeId===backend);check(!!n&&!n.ignored,"Actual nonignored name AX");
        return {backend,role:n.role?.value??null,name:n.name?.value??null,description:n.description?.value??null,
          invalid:n.properties?.find(x=>x.name==="invalid")?.value?.value??null,required:n.properties?.find(x=>x.name==="required")?.value?.value??null};
      }finally{await cdp.send("Runtime.releaseObjectGroup",{objectGroup:"alias-local-name"}).catch(()=>{})}
    };
    const audit=()=>page.evaluate(()=>{
      const a=window.aliasNameAudit,f=window.aliasFixture;return {mode:a.mode.id,assignments:a.assignments,aliasesGet:a.reads.includes("/aliases"),
        savedAliases:f.aliases.length,fixtureEvents:f.events.slice(),denied:a.denied,blocked:a.blocked,keys:a.keys,activations:a.activations,
        inputEvents:a.inputEvents,privileged:a.privileged,submits:a.submits,armed:!!a.arm};
    });
    const invalid=a=>a.ax.invalid===true||a.ax.invalid==="true";
    for(const mode of modes){
      await page.setViewportSize({width:1100,height:820});
      await page.goto(origin+entry+"?locale="+mode.locale+"&aliasNameCase="+mode.id+"#/model-groups",{waitUntil:"domcontentloaded"});
      const create=page.getByRole("button",{name:mode.create,exact:true}),dialog=page.getByRole("dialog",{name:mode.title,exact:true}),
        field=dialog.getByRole("textbox",{name:mode.name,exact:true}),description=dialog.getByRole("textbox",{name:mode.description,exact:true}),
        save=dialog.getByRole("button",{name:mode.save,exact:true}),cancel=dialog.getByRole("button",{name:mode.cancel,exact:true});
      await create.waitFor();await page.waitForFunction(()=>window.aliasNameAudit?.assignments>=2&&window.aliasNameAudit.reads.includes("/aliases"));
      await page.waitForFunction(locale=>document.documentElement.lang===locale,mode.locale);await page.evaluate(()=>document.fonts.ready);
      check(await create.isEnabled()&&safe(await audit()),"Exact accepted empty synthetic alias snapshot");
      const activate=async(loc,kind)=>{
        check(await loc.count()===1&&await loc.isEnabled(),"Exact enabled local "+kind);
        await loc.focus();await frames();await loc.evaluate((el,k)=>window.aliasNameAudit.armControl(k,el),kind);
        await page.keyboard.press("Enter");await frames();await page.evaluate(()=>{window.aliasNameAudit.arm=null});
        check((await audit()).activations.at(-1)?.kind===kind,"Trusted native "+kind);
      };
      const bind=async()=>{
        await dialog.waitFor({state:"visible"});await field.waitFor({state:"visible"});
        check(await dialog.count()===1&&await field.count()===1&&await description.count()===1,"Unique local editor / fields");
        await dialog.evaluate(el=>{window.aliasNameAudit.dialog=el});
        await field.evaluate(el=>{window.aliasNameAudit.field=el});await field.focus();await frames();
      };
      const sample=async()=>{
        const d=await page.evaluate(()=>window.aliasNameAudit.sample());return {...d,saveEnabled:await save.isEnabled(),ax:await ax()};
      };
      await activate(create,"create");await bind();
      const initial=await sample();check(initial.trimmedUnicodeScalars===0&&!initial.saveEnabled&&initial.ax.role==="textbox"&&
        initial.ax.name===mode.name&&await description.inputValue()==="","Existing required blank new-name guard, optional description unchanged");
      const cases=[];
      for(const v of values){
        await page.keyboard.press("Control+a");await page.keyboard.insertText(v.value);await frames();
        const s=await sample();
        check(await field.inputValue()===v.value&&s.trimmedUnicodeScalars===Array.from(v.value.trim()).length&&
          s.rawUnicodeScalars===Array.from(v.value).length&&s.rawUtf16===v.value.length&&s.ax.backend===initial.ax.backend&&
          s.ax.name===initial.ax.name&&s.focused&&s.doc&&await description.inputValue()==="","Unmodified exact invented draft, stable field, no input outside name",v.id);
        const qualified=v.target&&s.saveEnabled&&s.nativeValid&&!invalid(s)&&!s.visibleBoundHint&&!(s.ax.description??"").includes("128");
        const correct=v.target?!s.saveEnabled&&invalid(s)&&s.visibleBoundHint&&s.refs.some(r=>r.text.includes("128"))&&(s.ax.description??"").includes("128")
          :v.legal?s.saveEnabled&&!invalid(s)&&s.nativeValid:!s.saveEnabled;
        cases.push({id:v.id,target:!!v.target,legal:v.legal,qualified:!!qualified,correct:!!correct,snapshot:s});
      }
      const controlsHealthy=cases.filter(c=>!c.target).every(c=>c.correct);
      check(controlsHealthy&&safe(await audit()),"Legal 1/128/padded/astral scalar boundaries, trimmed blank, repair and strict no-write controls",cases.filter(c=>!c.target));
      // No Save is ever activated, even if overlong incorrectly enables it.
      await activate(cancel,"cancel");await dialog.waitFor({state:"hidden"});
      await activate(create,"create");await bind();
      const reopened=await sample();
      check(reopened.trimmedUnicodeScalars===0&&!reopened.saveEnabled&&reopened.ax.name===mode.name&&await description.inputValue()==="",
        "Fresh new editor does not retain local invented name");
      await activate(cancel,"cancel");await dialog.waitFor({state:"hidden"});
      const end=await audit();check(safe(end)&&JSON.stringify(end.activations.map(k=>k.kind))==='["create","cancel","create","cancel"]',"No process/system/provider/config write; exact local cancel controls");
      results.push({mode:mode.id,locale:mode.locale,controlsHealthy,initial,cases,reopened,end});
    }
  }finally{
    if(cdp)await cdp.detach();await page.unroute("**/*",outer);await page.context().unroute("**/*",outer);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const complete=results.length===2&&results.every(x=>x.controlsHealthy&&safe(x.end)),boundarySafe=complete&&outerSafe(),targets=results.flatMap(x=>x.cases.filter(c=>c.target));
  return {passed:complete&&boundarySafe&&targets.length===4&&targets.every(c=>c.correct),complete,boundarySafe,
    qualified:complete&&boundarySafe&&targets.length===4&&targets.every(c=>c.qualified),
    qualifiedCount:complete&&boundarySafe?targets.filter(c=>c.qualified).length:0,
    results,outer:{blocked,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"Local invented new model group name only. Validate source-backed 1–128 Unicode scalar bound after ordinary-space trim at actual form eligibility and associated visible feedback. No Save, target selection, account/model/connection/provider activity, real or synthetic writes."};
}
