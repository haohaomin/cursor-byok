// Real Cursor publication scope. Only in-memory GETs, no selection/write.
// Read-only computed AX, no keyboard, pointer, refresh, selection or operation.
async page => {
  const boot=new URL(page.url()),origin=boot.origin;
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg);};
  check(/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin),"isolated loopback Vite DEV only");
  check(boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="publication-cold-authority-ax-v1"),
    "neutral memory bootstrap required before actual demo startup");
  const locales={
    "zh-CN":{name:"发布到 Cursor 的 API 模型",all:"全部 API 模型",none:"不发布 API 模型",loading:"加载中…",unavailable:"来源不可用"},
    "en-US":{name:"API models published to Cursor",all:"All API models",none:"Publish no API models",loading:"Loading…",unavailable:"Source unavailable"}
  };
  const casesPlan=Object.fromEntries(Object.keys(locales).flatMap(locale=>[
    [locale+"-cold",{locale,channels:[{hold:true,status:503}],ports:[{hold:false,status:200}]}],
    [locale+"-accepted",{locale,channels:[{hold:false,status:200}],ports:[{hold:false,status:200}]}],
  ]));
  const modelLabel="Synthetic publication model",label="";
  const network=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[];
  const redact=s=>String(s).replaceAll("public-fixture-not-a-credential","[fictional marker redacted]");
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),method=req.method();
    if(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||
      !["GET","HEAD"].includes(method)||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname))){
      network.push({method,origin:u.origin,path:u.pathname});
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.context().route("**/*",guard);
  await page.route("**/*",guard);
  page.on("pageerror",e=>pageErrors.push(redact(e?.stack||e)));
  page.on("console",m=>{if(m.type()==="error")consoleErrors.push(redact(m.text()));});
  page.on("response",r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname});});
  page.on("popup",p=>{popups.push("unexpected");void p.close();});
  page.on("download",d=>{downloads.push("unexpected");void d.cancel();});
  page.on("filechooser",()=>pickers.push(true));
  await page.setViewportSize({width:1100,height:760});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const settle=async()=>{await frames();await page.waitForTimeout(140);await frames();};
  await page.addInitScript(({casesPlan,label,modelLabel})=>{
    if(window!==window.top)return;
    const u0=new URL(location.href),mode=u0.searchParams.get("publicationAuthority");
    if(u0.pathname!=="/__byok-api__/demo/index.html"||u0.hash!=="#/harness/cursor"||
      !Object.hasOwn(casesPlan,mode)||u0.searchParams.get("locale")!==casesPlan[mode].locale||
      "__TAURI_INTERNALS__" in window||
      !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(u0.origin))
      throw Error("Unexpected non-synthetic Cursor route");
    const root="/__byok-api__/api",rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
    const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings",
      "/overview","/llm-calls","/settings/observability","/settings/ports","/settings/token-pricing",
      "/harness/cursor/status","/plugins","/plugins/runtime","/settings/theme","/settings/desktop"]);
    const a=window.publicationAuthorityAudit={mode,denied:[],allowedPaths:new Set(),dispatchLayers:0,
      reads:{channels:[],ports:[]},pending:{channels:null,ports:null},modelReceipts:[],arm:null,
      pointerDowns:[],activations:[],keys:[],blockedActivations:[],inputEvents:[],
      submissions:0,publicationNode:null,guideNode:null,refreshNode:null,moreNode:null};
    // Backend-valid model shape and SHA-256 first-eight-byte identity,
    // 100% fictional .invalid address and inert marker; no provider contacted.
    // Never log field content/hash/credential; only public label/booleans.
    const modelPromise=(async()=>{
      const base_url="https://publication-fixture.invalid/v1";
      const requestUrl="https://publication-fixture.invalid/v1/responses";
      const openai_endpoint="/v1/responses",model_id="synthetic-publication-model";
      const api_key="public-fixture-not-a-credential";
      const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(
        [requestUrl,model_id,api_key,modelLabel,openai_endpoint].join("\n")));
      const model_hash=[...new Uint8Array(digest).slice(0,8)].map(x=>x.toString(16).padStart(2,"0")).join("");
      return {model_hash,sort_order:0,display_name:modelLabel,group_name:null,type:"openai",base_url,
        use_full_url:false,api_key,tooltip_data:"Synthetic publication fixture",model_id,reasoning_effort:null,
        openai_endpoint,openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,
        custom_headers:{},strip_images:false,anthropic_extra_params_enabled:false,anthropic_extra_params:{},
        context_window_tokens:null,max_completion_tokens:null,anthropic_max_tokens:null,anthropic_thinking_effort:null,
        thinking_budget_tokens:null,system_prompt_enabled:false,system_prompt:"",
        system_prompt_position:"after",created_at_ms:1,updated_at_ms:1};
    })();
    a.modelPromise=modelPromise;
    const plans=casesPlan[mode];
    const deny=(method,u,reason)=>{
      a.denied.push({method,origin:u.origin,path:u.pathname,reason});
      return Promise.resolve(Response.json({message:"Strict synthetic publication read guard"},{status:403}));
    };
    const reply=(kind,entry)=>{
      const payload=kind==="channels"?{channels:[],selection:{mode:"none"}}:{proxy_port:0,service_port:0};
      const response=entry.finalStatus===200?Response.json(payload):
        Response.json({message:kind==="channels"?"Synthetic catalog read unavailable":"Synthetic sibling port read unavailable"},{status:503});
      entry.status=entry.finalStatus;entry.response=response;
      return response;
    };
    a.release=(kind,number)=>{
      const p=a.pending[kind];
      if(!p||p.entry.number!==number)throw Error("Noncurrent synthetic held receipt");
      a.pending[kind]=null;p.resolve(reply(kind,p.entry));
    };
    const wrap=implementation=>async function(input,init){
      const u=new URL(input instanceof Request?input.url:input,location.href);
      const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||method!=="GET")return deny(method,u,"transport");
      if(rawApi.test(u.pathname)){
        if(!u.pathname.startsWith(root+"/"))return deny(method,u,"raw API");
        const path=u.pathname.slice(root.length);
        if(!allowed.has(path))return deny(method,u,"unknown startup read (no selection/action)");
        if(path==="/llm-calls"?u.search!=="?limit=200":u.search!=="")return deny(method,u,"query");
        a.dispatchLayers++;a.allowedPaths.add(path);
        if(path==="/models"){
          const response=Response.json([await modelPromise]);
          a.modelReceipts.push(response);return response;
        }
        if(path==="/harness/cursor/status")return Response.json({
          platform:"macos",ca:"ready",configured_models:1,enabled_models:1,
          integration:"disabled",settings_applied:false,proxy_url:null,ca_install_command:null
        });
        if(path==="/aliases"||path==="/aliases/metrics")return Response.json([]);
        if(path==="/channels"||path==="/settings/ports"){
          const kind=path==="/channels"?"channels":"ports";
          const next=plans[kind][a.reads[kind].length];
          if(!next||a.pending[kind])return deny(method,u,"unexpected duplicate/read sequence");
          const entry={number:a.reads[kind].length+1,held:next.hold,status:"hold",finalStatus:next.status,response:null};
          a.reads[kind].push(entry);
          if(!entry.held)return reply(kind,entry);
          return new Promise(resolve=>{a.pending[kind]={entry,resolve};});
        }
      }
      return implementation.call(window,input,init);
    };
    let installed=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{
      configurable:true,enumerable:true,get:()=>installed,set:v=>{installed=wrap(v);}
    });
    const denyAction=e=>{a.blockedActivations.push({kind:e.type});e.preventDefault();e.stopImmediatePropagation()};
    for(const name of ["pointerdown","click","keydown","input","submit"])document.addEventListener(name,denyAction,true);
    window.open=()=>{a.blockedActivations.push({kind:"open"});return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{a.blockedActivations.push({kind:"clipboard"});throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])Object.defineProperty(window,k,{configurable:true,value:async()=>{a.blockedActivations.push({kind:"picker"});throw Error("No picker")}});
  },{casesPlan,label,modelLabel});
  const cdp=await page.context().newCDPSession(page);await cdp.send("Accessibility.enable");
  const rows=[],audits=[];
  async function axRead(expected){
    const x=await cdp.send("Runtime.evaluate",{expression:"window.publicationAuthorityAudit.publicationNode",returnByValue:false,silent:true});
    const id=x.result.objectId;check(!!id,"actual publication DOM object");
    try{
      const {node}=await cdp.send("DOM.describeNode",{objectId:id});
      const {nodes}=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:node.backendNodeId,fetchRelatives:false});
      const a=nodes.find(n=>n.backendDOMNodeId===node.backendNodeId);check(!!a,"exact AX node");
      const property=k=>a.properties?.find(p=>p.name===k)?.value?.value;
      const description=a.description?.value??"";
      return {ignored:!!a.ignored,role:a.role?.value??null,nameMatches:a.name?.value===expected.name,
        disabled:property("disabled")===true,focusable:property("focusable")===true,
        descriptionMatches:description===expected.reason,descriptionAbsent:description==="",
        sourceDescribedBy:a.description?.sources?.some(x=>x.attribute==="aria-describedby")??false};
    }finally{await cdp.send("Runtime.releaseObject",{objectId:id})}
  }
  try{
    for(const [mode,plan] of Object.entries(casesPlan)){
      const labels=locales[plan.locale],url=new URL("/__byok-api__/demo/index.html",origin);
      url.searchParams.set("locale",plan.locale);url.searchParams.set("publicationAuthority",mode);url.hash="/harness/cursor";
      await page.goto(url.href,{waitUntil:"domcontentloaded"});
      await page.waitForFunction(()=>Boolean(window.publicationAuthorityAudit?.reads.channels.length),null,{timeout:60000});
      await page.waitForFunction(locale=>document.documentElement.lang===locale,plan.locale);
      const control=page.getByRole("button",{name:labels.name,exact:true});
      await control.waitFor({state:"visible",timeout:60000});check(await control.count()===1,"unique real localized publication");
      await control.evaluate(async(b,{modelLabel})=>{
        const a=window.publicationAuthorityAudit,synth=await a.modelPromise;
        if(!b.isConnected||b.tagName!=="BUTTON"||!b.closest("main")||"__TAURI_INTERNALS__" in window)throw Error("Wrong real toolbar");
        a.publicationNode=b;
        const {appStore,UNCONFIRMED_PORT_SETTINGS}=await import("/__byok-api__/src/shared/store/appStore.ts");
        a.storeRead=()=>{
          const s=appStore.getSnapshot();
          return {busy:s.busy,cursorBusy:s.cursorBusy,selection:s.modelChannels.selection.mode,channels:s.modelChannels.channels.length,
            models:s.models.length,modelMatches:s.models.length===1&&s.models[0].model_hash===synth.model_hash&&s.models[0].display_name===modelLabel,
            caUnknown:s.cursorHarness===null,caReady:s.cursorHarness?.ca==="ready",
            portsUnknown:s.ports===UNCONFIRMED_PORT_SETTINGS,
            portsReady:s.ports!==UNCONFIRMED_PORT_SETTINGS&&s.ports.proxy_port===0&&s.ports.service_port===0,
            error503:s.error==="Synthetic catalog read unavailable",errorFree:s.error===null};
        };
      },{modelLabel});
      const audit=()=>page.evaluate(()=>{
        const a=window.publicationAuthorityAudit,receipt=x=>({status:x.status,held:x.held,consumed:x.response?.bodyUsed??false});
        return {store:a.storeRead(),channels:a.reads.channels.map(receipt),ports:a.reads.ports.map(receipt),
          models:a.modelReceipts.map(x=>x.bodyUsed),pending:!!a.pending.channels||!!a.pending.ports,blocked:a.blockedActivations.slice(),denied:a.denied.slice(),route:location.hash};
      });
      async function sample(phase,reason,unknown){
        await settle();
        const expected={name:labels.name,reason};
        const before=await audit();
        const dom=await control.evaluate((b,{reason,all,none})=>{
          const a=window.publicationAuthorityAudit,text=b.innerText.trim(),r=b.getBoundingClientRect();
          const tokens=(b.getAttribute("aria-describedby")??"").split(/\s+/).filter(Boolean);
          const targets=tokens.map(id=>[...document.querySelectorAll("[id]")].filter(x=>x.id===id));
          const linksReason=tokens.length===1&&targets[0].length===1&&b.contains(targets[0][0])&&
            targets[0][0].innerText.trim()===reason&&targets[0][0].getClientRects().length>0;
          return {same:b===a.publicationNode,disabled:b.disabled,expanded:b.getAttribute("aria-expanded")==="true",
            visible:r.width>0&&r.height>0,labelMatches:text===reason,defaultAll:text===all,knownNone:text===none,
            descriptionLink:linksReason,descriptionTokens:tokens.length,noListbox:!document.querySelector('[role="listbox"]')};
        },{reason,all:labels.all,none:labels.none});
        const ax=await axRead(expected),after=await audit();
        const stable=JSON.stringify(before)===JSON.stringify(after);
        const common=stable&&dom.same&&dom.visible&&!dom.expanded&&dom.noListbox&&!ax.ignored&&ax.role==="button"&&ax.nameMatches&&dom.disabled===ax.disabled;
        rows.push({locale:plan.locale,phase,before,dom,ax,stable,
          guarded:unknown&&common&&dom.disabled&&dom.labelMatches&&!dom.defaultAll&&dom.descriptionLink&&ax.descriptionMatches,
          baselineUnknown:unknown&&common&&!dom.disabled&&dom.defaultAll,
          known:!unknown&&common&&!dom.disabled&&dom.knownNone&&ax.descriptionAbsent});
      }
      await page.waitForFunction(()=>{
        const a=window.publicationAuthorityAudit;
        return a.modelReceipts.length===1&&a.modelReceipts[0].bodyUsed&&a.reads.ports.length===1&&a.reads.ports[0].response?.bodyUsed;
      });
      const cold=mode.endsWith("-cold");
      if(cold){
        await page.waitForFunction(()=>{const a=window.publicationAuthorityAudit,s=a.storeRead();return !!a.pending.channels&&s.busy&&!s.cursorBusy&&s.selection==="all"&&s.channels===0&&s.models===0&&s.caUnknown&&s.portsUnknown;});
        await sample("held",labels.loading,true);
        await page.evaluate(()=>window.publicationAuthorityAudit.release("channels",1));
        await page.waitForFunction(()=>{const a=window.publicationAuthorityAudit,s=a.storeRead();return a.reads.channels[0].status===503&&a.reads.channels[0].response?.bodyUsed&&!s.busy&&!s.cursorBusy&&s.error503&&s.selection==="all"&&s.channels===0&&s.models===0&&s.caUnknown&&s.portsUnknown;});
        await sample("503",labels.unavailable,true);
      }else{
        await page.waitForFunction(()=>{const a=window.publicationAuthorityAudit,s=a.storeRead();return a.reads.channels[0].status===200&&a.reads.channels[0].response?.bodyUsed&&!s.busy&&!s.cursorBusy&&s.errorFree&&s.selection==="none"&&s.channels===0&&s.modelMatches&&s.caReady&&s.portsReady;});
        await sample("accepted",labels.none,false);
      }
      await frames();const last=await audit();
      check(!last.blocked.length&&!last.denied.length&&!last.pending&&last.channels.length===1&&last.ports.length===1&&
        last.channels[0].consumed&&last.channels[0].status===(cold?503:200)&&last.ports[0].consumed&&last.models.length===1&&last.models[0]&&last.route==="#/harness/cursor",
        "Strict receipt/operation budget");
      audits.push({mode,...last});
    }
  }finally{await cdp.detach().catch(()=>{});}
  const safe=rows.length===6&&audits.length===4&&[network,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>!x.length);
  const known=rows.filter(x=>x.phase==="accepted").length===2&&rows.filter(x=>x.phase==="accepted").every(x=>x.known);
  return {passed:safe&&known&&rows.filter(x=>x.phase!=="accepted").every(x=>x.guarded),safe,known,
    observedBaseline:safe&&known&&rows.filter(x=>x.phase!=="accepted").every(x=>x.baselineUnknown),
    rows,audits,network,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,
    boundary:"Only computed AX and actual accepted fictional GET receipt; zero input/refresh/selection; no real service or write."};
}
