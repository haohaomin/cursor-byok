// Real Cursor publication scope. Only in-memory GETs, no selection/write.
// Native focus, ArrowDown opens real options, Escape closes; safe GET toolbar Refresh only.
async page => {
  const boot=new URL(page.url()),origin=boot.origin;
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg);};
  check(/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin),"isolated loopback Vite DEV only");
  check(boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="publication-cold-authority-v1"),
    "neutral memory bootstrap required before actual demo startup");
  const casesPlan={
    "held-success":{channels:[{hold:true,status:200}],ports:[{hold:false,status:200}]},
    "initial-failure":{channels:[{hold:true,status:503},{hold:true,status:200}],ports:[{hold:false,status:200},{hold:false,status:200}]},
    "sibling-failure":{channels:[{hold:false,status:200},{hold:true,status:200}],ports:[{hold:true,status:503},{hold:false,status:200}]},
    "warm-failure":{channels:[{hold:false,status:200},{hold:true,status:503}],ports:[{hold:false,status:200},{hold:false,status:200}]}
  };
  const label="API models published to Cursor",allLabel="All API models",noneLabel="Publish no API models";
  const loadingLabel="Loading…",unavailableLabel="Source unavailable",modelLabel="Synthetic publication model";
  const network=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[];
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
  await page.setViewportSize({width:1100,height:760});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const settle=async()=>{await frames();await page.waitForTimeout(140);await frames();};
  await page.addInitScript(({casesPlan,label,modelLabel})=>{
    if(window!==window.top)return;
    const u0=new URL(location.href),mode=u0.searchParams.get("publicationAuthority");
    if(u0.pathname!=="/__byok-api__/demo/index.html"||u0.hash!=="#/harness/cursor"||
      u0.searchParams.get("locale")!=="en-US"||!Object.hasOwn(casesPlan,mode)||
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
    // Only actual native toolbar Refresh has a click authorization; all
    // publication selections, options, other toolbar actions, model/CA
    // controls, inputs, submit and provider actions remain forbidden.
    const buttonFrom=e=>e.target instanceof Element?e.target.closest("button"):null;
    const refreshAllowed=e=>{
      const target=buttonFrom(e),arm=a.arm;
      return !!target&&!!arm&&arm.node===target&&target===a.refreshNode&&
        target.getAttribute("aria-label")==="Refresh"&&!target.disabled&&e.isTrusted;
    };
    const block=(e,reason)=>{
      a.blockedActivations.push({kind:e.type,reason,tag:e.target?.tagName??null,trusted:e.isTrusted});
      e.preventDefault();e.stopImmediatePropagation();
    };
    document.addEventListener("pointerdown",e=>{
      if(refreshAllowed(e)&&e.pointerType==="mouse"&&e.button===0)
        a.pointerDowns.push({kind:"global-get-refresh",trusted:true});
      else block(e,"unexpected pointer activation");
    },true);
    document.addEventListener("click",e=>{
      if(refreshAllowed(e)&&e.detail>0)a.activations.push({kind:"global-get-refresh",trusted:true,detail:e.detail});
      else block(e,"unexpected click (no publication selection)");
    },true);
    document.addEventListener("keydown",e=>{
      const atPublication=e.target===a.publicationNode&&document.activeElement===a.publicationNode;
      a.keys.push({key:e.key,shift:e.shiftKey,trusted:e.isTrusted,atPublication});
      if(e.isTrusted&&!e.ctrlKey&&!e.metaKey&&!e.altKey){
        if(["Tab","Shift"].includes(e.key))return;
        if(atPublication&&["ArrowDown","Escape"].includes(e.key))return;
      }
      block(e,"unexpected key (no option commit)");
    },true);
    for(const kind of ["beforeinput","input"])document.addEventListener(kind,e=>{
      a.inputEvents.push(kind);block(e,"no input edit");
    },true);
    document.addEventListener("submit",e=>{a.submissions++;block(e,"no submit/write");},true);
  },{casesPlan,label,modelLabel});

  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Accessibility.enable");
  async function triggerAX(){
    const evaluated=await cdp.send("Runtime.evaluate",{
      expression:"window.publicationAuthorityAudit.publicationNode",returnByValue:false,
      objectGroup:"publication-authority-fixture",silent:true
    });
    const id=evaluated.result.objectId;
    check(!!id,"actual publication DOM object for AX");
    try{
      const {node}=await cdp.send("DOM.describeNode",{objectId:id});
      const {nodes}=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:node.backendNodeId,fetchRelatives:false});
      const x=nodes.find(n=>n.backendDOMNodeId===node.backendNodeId);
      check(!!x,"actual publication AX node");
      const prop=k=>x.properties?.find(p=>p.name===k)?.value?.value;
      return {ignored:!!x.ignored,role:x.role?.value??null,nameMatches:x.name?.value===label,
        disabled:prop("disabled")===true,focused:prop("focused")===true,focusable:prop("focusable")===true};
    }finally{await cdp.send("Runtime.releaseObject",{objectId:id});}
  }

  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const cases=[];
  for(const mode of Object.keys(casesPlan)){
    const url=new URL("/__byok-api__/demo/index.html",origin);
    url.searchParams.set("locale","en-US");url.searchParams.set("publicationAuthority",mode);
    url.hash="/harness/cursor";
    await page.goto(url.href,{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.publicationAuthorityAudit?.reads.channels.length),null,{timeout:60000});
    await page.waitForFunction(()=>document.documentElement.lang==="en-US");
    await page.evaluate(()=>document.fonts.ready);
    const mainMenu=page.getByRole("navigation",{name:"Main menu",exact:true});
    const guide=mainMenu.getByRole("button",{name:/^User guide(?:[，,]Unread)?$/});
    const publication=page.getByRole("button",{name:label,exact:true});
    const more=page.getByRole("button",{name:"More",exact:true});
    const refresh=page.locator('main > div:first-child button[aria-label="Refresh"]');
    // The first store GET can start before React has rendered the shell.
    // Wait for the real controls before testing uniqueness; count() itself
    // is instantaneous. This is only a setup wait, not a weaker assertion.
    const actualStartupControls=[mainMenu,guide,publication,more,refresh];
    for(const loc of actualStartupControls)await loc.waitFor({state:"visible",timeout:60000});
    for(const loc of actualStartupControls)check(await loc.count()===1,
      "unique actual real control");
    await page.evaluate(async({label,modelLabel})=>{
      const a=window.publicationAuthorityAudit;
      const {appStore,UNCONFIRMED_PORT_SETTINGS}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const syntheticModel=await a.modelPromise;
      a.guideNode=[...document.querySelectorAll("nav button")].find(b=>
        /^User guide(?:[，,]Unread)?$/.test(b.getAttribute("aria-label")??""));
      a.publicationNode=[...document.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")===label);
      a.moreNode=[...document.querySelectorAll('main button[aria-haspopup="menu"]')].find(b=>
        b.textContent?.trim()==="More");
      a.refreshNode=document.querySelector('main > div:first-child button[aria-label="Refresh"]');
      if(!a.guideNode||!a.publicationNode||!a.moreNode||!a.refreshNode)
        throw Error("Actual toolbar/nav controls missing");
      a.storeRead=()=>{
        const s=appStore.getSnapshot(),catalog=s.modelChannels;
        const sameModel=s.models.length===1&&s.models[0]?.model_hash===syntheticModel.model_hash&&
          s.models[0]?.display_name===modelLabel;
        return {busy:s.busy,cursorBusy:s.cursorBusy,
          // No freeform configuration or credential logging.
          channelError:s.error==="Synthetic catalog read unavailable",
          siblingError:s.error==="Synthetic sibling port read unavailable",errorFree:s.error===null,
          selection:catalog.selection.mode,channels:catalog.channels.length,models:s.models.length,
          sameSyntheticModel:sameModel,caReady:s.cursorHarness?.ca==="ready",caUnknown:s.cursorHarness===null,
          portsReady:s.ports!==UNCONFIRMED_PORT_SETTINGS&&s.ports.proxy_port===0&&s.ports.service_port===0,
          portsUnknown:s.ports===UNCONFIRMED_PORT_SETTINGS,
          // Actual previously accepted full catalog/model identities retained
          // on a warm failure, not inference from a consumed response.
          sameAcceptedCatalog:!!a.acceptedCatalog&&catalog===a.acceptedCatalog,
          sameAcceptedModels:!!a.acceptedModels&&s.models===a.acceptedModels};
      };
      a.rememberAccepted=()=>{
        const s=appStore.getSnapshot(),r=a.storeRead();
        if(r.busy||!r.errorFree||r.selection!=="none"||r.channels!==0||
          !r.sameSyntheticModel||!r.caReady||!r.portsReady)throw Error("Attempted to remember an unaccepted aggregate");
        a.acceptedCatalog=s.modelChannels;a.acceptedModels=s.models;
      };
    },{label,modelLabel});
    const storeState=()=>page.evaluate(()=>window.publicationAuthorityAudit.storeRead());
    const readReceipts=()=>page.evaluate(()=>{
      const a=window.publicationAuthorityAudit;
      const map=entries=>entries.map(e=>({number:e.number,status:e.status,held:e.held,consumed:e.response?.bodyUsed??false}));
      return {channels:map(a.reads.channels),ports:map(a.reads.ports),
        modelReceipts:a.modelReceipts.map(r=>r.bodyUsed),
        heldChannels:a.pending.channels?.entry.number??null,heldPorts:a.pending.ports?.entry.number??null};
    });
    const waitHeld=(kind,n)=>page.waitForFunction(({kind,n})=>window.publicationAuthorityAudit.pending[kind]?.entry.number===n,{kind,n});
    const consumed=(kind,n,status)=>page.waitForFunction(({kind,n,status})=>{
      const r=window.publicationAuthorityAudit.reads[kind].find(x=>x.number===n);
      return r?.status===status&&r.response?.bodyUsed;
    },{kind,n,status});
    const release=async(kind,n,status)=>{
      await page.evaluate(({kind,n})=>window.publicationAuthorityAudit.release(kind,n),{kind,n});
      await consumed(kind,n,status);
      await settle();
    };
    const awaitDefaultPending=()=>page.waitForFunction(()=>{
      const s=window.publicationAuthorityAudit.storeRead();
      return s.busy&&!s.cursorBusy&&s.selection==="all"&&s.channels===0&&s.models===0&&s.caUnknown&&s.portsUnknown;
    });
    const awaitDefaultFailed=error=>page.waitForFunction(kind=>{
      const s=window.publicationAuthorityAudit.storeRead();
      return !s.busy&&!s.cursorBusy&&s.selection==="all"&&s.channels===0&&s.models===0&&s.caUnknown&&s.portsUnknown&&
        (kind==="channels"?s.channelError:s.siblingError);
    },error);
    async function awaitAccepted(n){
      // True completion requires actual full appStore aggregate RENDERED
      // authority. A consumed channel response alone is NOT confirmation.
      await consumed("channels",n,200);await consumed("ports",n,200);
      await page.waitForFunction(()=>{
        const s=window.publicationAuthorityAudit.storeRead();
        return !s.busy&&!s.cursorBusy&&s.errorFree&&s.selection==="none"&&s.channels===0&&
          s.sameSyntheticModel&&s.caReady&&s.portsReady;
      });
      await settle();
      await page.evaluate(()=>window.publicationAuthorityAudit.rememberAccepted());
    }

    const activeKind=()=>page.evaluate(()=>{
      const a=window.publicationAuthorityAudit,x=document.activeElement;
      if(x===a.publicationNode)return "publication";
      if(x===a.guideNode)return "guide";
      if(x===a.refreshNode)return "refresh";
      if(x===a.moreNode)return "more";
      if(x instanceof HTMLElement&&x.getAttribute("role")==="switch"&&
        x.closest("main"))return "toolbar-switch";
      if(x instanceof HTMLElement&&x.tagName==="BUTTON"&&x.textContent?.trim()==="New channel")return "new-channel";
      return x===document.body?"body":"other";
    });
    async function control(){
      const dom=await publication.evaluate(b=>{
        const a=window.publicationAuthorityAudit,r=b.getBoundingClientRect();
        const hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
        return {sameNode:b===a.publicationNode,disabled:b.disabled,visibleLabel:b.innerText.trim(),
          expanded:b.getAttribute("aria-expanded")==="true",active:b===document.activeElement,
          centerHit:!!hit&&b.contains(hit),width:r.width,height:r.height,
          actualRoute:location.hash};
      });
      return {...dom,ax:await triggerAX()};
    }
    async function probe(phase,kind){
      // Settle unrelated members already returned in this attempt, but do
      // not release the intentionally held channel/ports member. No query
      // is injected here; response-consumption only stabilizes observation.
      await page.waitForFunction(()=>{
        const a=window.publicationAuthorityAudit,n=a.reads.channels.length;
        return n>0&&a.modelReceipts.length===n&&a.modelReceipts.every(r=>r.bodyUsed)&&
          a.reads.ports.length===n&&a.reads.ports.every(r=>r.status==="hold"||r.response?.bodyUsed);
      });
      await settle();
      const s=await storeState(),receipts=await readReceipts();
      // Ordinary native Tab from last real sidebar control, not a manual
      // focus on an allegedly disabled publication target.
      await guide.focus();await settle();
      check(await guide.evaluate(b=>document.activeElement===b),"safe actual guide focus only");
      const tabTrace=[];
      for(let i=0;i<8;i++){
        await page.keyboard.press("Tab");await settle();
        const where=await activeKind();tabTrace.push(where);
        if(["publication","more","new-channel"].includes(where))break;
      }
      const nativeReached=tabTrace.at(-1)==="publication";
      const nativeSkipped=tabTrace.at(-1)==="more"&&!tabTrace.includes("publication");
      const atTab=await control();
      let opened=false,closed=false,options=[],alternatePending=false;
      if(nativeReached&&atTab.active&&!atTab.disabled&&atTab.centerHit){
        // Native ArrowDown changes pending highlight only, not committed
        // selection. NEVER send Enter/Space or click a listbox option.
        await page.keyboard.press("ArrowDown");await settle();
        const listbox=page.getByRole("listbox");
        const visible=await listbox.count()===1&&await listbox.isVisible();
        if(visible){
          const expanded=await control();
          options=await listbox.getByRole("option").evaluateAll(rs=>rs.map(b=>{
            const r=b.getBoundingClientRect(),hit=document.elementFromPoint(
              (r.left+r.right)/2,(r.top+r.bottom)/2);
            return {label:b.textContent.trim(),selected:b.getAttribute("aria-selected")==="true",
              active:b.hasAttribute("data-active"),disabled:b.disabled,
              hit:!!hit&&b.contains(hit),width:r.width,height:r.height};
          }));
          opened=expanded.expanded&&expanded.active&&same(options.map(x=>x.label),[allLabel,noneLabel]);
          const wanted=kind==="unknown"?noneLabel:allLabel;
          const other=options.find(x=>x.label===wanted);
          const current=options.find(x=>x.label===(kind==="unknown"?allLabel:noneLabel));
          alternatePending=opened&&!!current&&current.selected&&!current.active&&!!other&&!other.selected&&other.active&&!other.disabled&&other.hit&&
            other.width>0&&other.height>0;
        }
        // Close even if the portal was incomplete; if it never opened,
        // retain inconclusive evidence rather than pretending actionable.
        if((await control()).expanded){
          await page.keyboard.press("Escape");await settle();
          closed=!(await control()).expanded&&await page.getByRole("listbox").count()===0&&
            (await activeKind())==="publication";
        }
      }
      const after=await control(),storeAfter=await storeState(),receiptsAfter=await readReceipts();
      const noDataAction=same(s,storeAfter)&&same(receipts,receiptsAfter);
      const goodControl=atTab.sameNode&&after.sameNode&&atTab.actualRoute==="#/harness/cursor"&&
        after.actualRoute==="#/harness/cursor"&&!atTab.ax.ignored&&atTab.ax.role==="button"&&atTab.ax.nameMatches&&
        noDataAction&&atTab.disabled===atTab.ax.disabled;
      const qualifiedUnknown=kind==="unknown"&&goodControl&&!atTab.disabled&&!atTab.ax.disabled&&
        atTab.visibleLabel===allLabel&&nativeReached&&atTab.centerHit&&opened&&alternatePending&&closed;
      const expectedUnknown=s.busy?loadingLabel:unavailableLabel;
      const guardedUnknown=kind==="unknown"&&goodControl&&atTab.disabled&&atTab.ax.disabled&&
        nativeSkipped&&!opened&&!after.expanded&&atTab.visibleLabel===expectedUnknown;
      const knownControl=kind==="known"&&goodControl&&!atTab.disabled&&!atTab.ax.disabled&&
        atTab.visibleLabel===noneLabel&&nativeReached&&atTab.centerHit&&opened&&alternatePending&&closed;
      return {phase,kind,store:s,receipts,tabTrace,nativeReached,nativeSkipped,atTab,
        opened,options,alternatePending,closed,after,storeAfter,receiptsAfter,noDataAction,
        goodControl,qualifiedUnknown,guardedUnknown,knownControl};
    }
    const refreshDiagnostics=[];
    async function inspectRefresh(){
      return refresh.evaluate(b=>{
        const a=window.publicationAuthorityAudit;
        const box=el=>{const r=el.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
        const identify=el=>el?{tag:el.tagName,role:el.getAttribute("role"),className:el.getAttribute("class"),
          exactRefreshLabel:el.getAttribute("aria-label")==="Refresh",
          inTooltip:!!el.closest('[role="tooltip"]'),
          inListbox:!!el.closest('[role="listbox"]')}:null;
        const r=box(b),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        const hit=document.elementFromPoint(x,y);
        const ancestors=[];
        for(let el=b.parentElement;el&&ancestors.length<8;el=el.parentElement){
          const css=getComputedStyle(el);
          ancestors.push({node:identify(el),rect:box(el),overflowX:css.overflowX,overflowY:css.overflowY,
            scrollLeft:el.scrollLeft,scrollTop:el.scrollTop,clientWidth:el.clientWidth,scrollWidth:el.scrollWidth});
        }
        const tooltip=[...document.querySelectorAll('[role="tooltip"]')].map(el=>({
          rect:box(el),visibility:getComputedStyle(el).visibility,hit:!!hit&&el.contains(hit)
        }));
        const state=a.storeRead();
        // AppMessages publishes the actual fixture aggregate error to the
        // MessageProvider body portal. Its role=status child is deliberately
        // pointer-interactive above the action strip until natural exit.
        // Compare only the public expected fictional text; never log toast contents.
        const hitStatus=hit?.closest('[role="status"]');
        const region=hitStatus?.parentElement;
        const expectedStatus=state.channelError?"Synthetic catalog read unavailable":
          state.siblingError?"Synthetic sibling port read unavailable":null;
        const statusKind=state.channelError?"catalog":state.siblingError?"sibling":null;
        const regionStyles=region?getComputedStyle(region):null;
        const exactMessageRegion=!!region&&region.parentElement===document.body&&
          region.getAttribute("aria-live")==="polite"&&region.getAttribute("aria-atomic")==="true"&&
          regionStyles?.position==="fixed"&&regionStyles?.zIndex==="16000";
        const exactFixtureStatus=!!hitStatus&&!!expectedStatus&&hitStatus.textContent?.trim()===expectedStatus;
        const blockingStatus=hitStatus?{kind:statusKind,exactMessageRegion,exactFixtureStatus,
          rect:box(hitStatus),opacity:getComputedStyle(hitStatus).opacity,
          pointerEvents:getComputedStyle(hitStatus).pointerEvents,
          regionRect:region?box(region):null}:null;
        return {armed:a.arm!==null,sameNode:b===a.refreshNode,priorConnected:!!a.refreshNode?.isConnected,
          disabled:b.disabled,busy:state.busy,cursorBusy:state.cursorBusy,
          currentConnected:b.isConnected,exactLabel:b.getAttribute("aria-label")==="Refresh",
          rect:r,center:{x,y},insideViewport:x>=0&&x<innerWidth&&y>=0&&y<innerHeight,
          hit:identify(hit),hitOwn:!!hit&&b.contains(hit),hitClosestButton:identify(hit?.closest("button")),
          active:identify(document.activeElement),ancestors,tooltip,blockingStatus,route:location.hash};
      });
    }
    async function refreshGET(){
      const enabled=await refresh.isEnabled();
      check(enabled,"ordinary real refresh enabled after prior accepted/failed read: "+JSON.stringify(await inspectRefresh()));
      await refresh.scrollIntoViewIfNeeded();await settle();
      const before=await inspectRefresh();
      let guideRecovery=false;
      // Only settle a possible temporary focus/tooltip/scroll obstruction.
      // Never recover identity/disabled/armed anomalies by rebinding or clicking
      // another point. This safe guide focus is AFTER the completed probe,
      // so none of its original keyboard observations are modified.
      if(before.sameNode&&before.priorConnected&&!before.disabled&&!before.armed&&!before.hitOwn){
        await guide.focus();await settle();
        check(await guide.evaluate(b=>document.activeElement===b),"safe actual guide focus before retry geometry");
        await refresh.scrollIntoViewIfNeeded();await settle();
        guideRecovery=true;
      }
      const afterGuide=await inspectRefresh();
      let statusWait=null;
      const obstruction=afterGuide.blockingStatus;
      if(afterGuide.sameNode&&afterGuide.priorConnected&&!afterGuide.disabled&&!afterGuide.armed&&!afterGuide.hitOwn&&
          obstruction?.exactMessageRegion&&obstruction.exactFixtureStatus&&obstruction.kind){
        // Legitimate expected synthetic app error toast. Do not clear it,
        // hide it, change CSS, move the pointer through it, or click away.
        // Wait for its natural removal and real same-node hit only.
        const frozenStore=await storeState(),frozenReceipts=await readReceipts();
        const expected=obstruction.kind==="catalog"?"Synthetic catalog read unavailable":"Synthetic sibling port read unavailable";
        const since=Date.now();
        let reached=false;
        try{
          await page.waitForFunction(expected=>{
            const a=window.publicationAuthorityAudit,b=a.refreshNode;
            if(a.arm!==null||!b?.isConnected||b.disabled||b.getAttribute("aria-label")!=="Refresh")return false;
            const toastPresent=[...document.querySelectorAll('body > [aria-live="polite"][aria-atomic="true"] > [role="status"]')]
              .some(n=>n.textContent?.trim()===expected);
            const r=b.getBoundingClientRect(),hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
            return !toastPresent&&!!hit&&b.contains(hit);
          },expected,{timeout:6000});
          reached=true;
        }catch{
          // A persistent or replaced obstruction is a setup blocker, not RED.
        }
        await frames();const first=await inspectRefresh();
        await frames();const second=await inspectRefresh();
        const storeStable=same(frozenStore,await storeState()),receiptsStable=same(frozenReceipts,await readReceipts());
        const stableCenter=s=>s.sameNode&&s.priorConnected&&s.currentConnected&&s.exactLabel&&
          !s.disabled&&!s.armed&&s.insideViewport&&s.hitOwn;
        statusWait={kind:obstruction.kind,elapsedMs:Date.now()-since,reached,first,second,storeStable,receiptsStable,
          stableHit:stableCenter(first)&&stableCenter(second)};
        check(reached&&statusWait.stableHit&&storeStable&&receiptsStable,
          "Natural expected app status dismissal did not yield a safe stable refresh hit: "+JSON.stringify({before,afterGuide,statusWait}));
      }
      const after=await inspectRefresh();
      const diagnostic={before,afterGuide,after,guideRecovery,statusWait};
      refreshDiagnostics.push(diagnostic);
      const p=await refresh.evaluate((b,d)=>{
        const a=window.publicationAuthorityAudit,r=b.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        const hit=document.elementFromPoint(x,y);
        // Keep original strict pre-arm guard byte-for-byte. Even after a
        // diagnostic pass, only exact original node and true center hit arm.
        if(a.arm!==null||b!==a.refreshNode||b.disabled||!hit||!b.contains(hit))
          throw Error("Cannot activate exact actual global GET Refresh "+JSON.stringify({
            ...d,final:{armed:a.arm!==null,sameNode:b===a.refreshNode,priorConnected:!!a.refreshNode?.isConnected,
              disabled:b.disabled,center:{x,y},hitOwn:!!hit&&b.contains(hit),hitTag:hit?.tagName??null,
              hitRole:hit?.getAttribute("role")??null,inTooltip:!!hit?.closest('[role="tooltip"]')}
          }));
        a.arm={node:b};return {x,y};
      },diagnostic);
      try{await page.mouse.click(p.x,p.y);}
      finally{await page.evaluate(()=>{window.publicationAuthorityAudit.arm=null;});}
      await settle();
    }
    const probes=[];
    if(mode==="held-success"){
      await waitHeld("channels",1);await awaitDefaultPending();
      probes.push(await probe("first-held","unknown"));
      await release("channels",1,200);await awaitAccepted(1);
      probes.push(await probe("accepted-after-held","known"));
    }else if(mode==="initial-failure"){
      await waitHeld("channels",1);await awaitDefaultPending();
      probes.push(await probe("first-held","unknown"));
      await release("channels",1,503);await awaitDefaultFailed("channels");await settle();
      probes.push(await probe("first-503-settled","unknown"));
      await refreshGET();await waitHeld("channels",2);await awaitDefaultPending();
      probes.push(await probe("retry-held","unknown"));
      await release("channels",2,200);await awaitAccepted(2);
      probes.push(await probe("accepted-after-retry","known"));
    }else if(mode==="sibling-failure"){
      await consumed("channels",1,200);await waitHeld("ports",1);await awaitDefaultPending();
      const pending=await readReceipts();
      check(pending.channels[0].consumed&&pending.heldPorts===1,"channel consumed but aggregate unresolved");
      probes.push(await probe("channel-consumed-sibling-held","unknown"));
      await release("ports",1,503);await awaitDefaultFailed("ports");await settle();
      probes.push(await probe("channel-consumed-sibling-failed","unknown"));
      await refreshGET();await waitHeld("channels",2);await awaitDefaultPending();
      probes.push(await probe("retry-held","unknown"));
      await release("channels",2,200);await awaitAccepted(2);
      probes.push(await probe("accepted-after-aggregate-retry","known"));
    }else{
      await awaitAccepted(1);
      probes.push(await probe("first-accepted","known"));
      await refreshGET();await waitHeld("channels",2);
      await page.waitForFunction(()=>{
        const s=window.publicationAuthorityAudit.storeRead();
        return s.busy&&!s.cursorBusy&&s.selection==="none"&&s.sameAcceptedCatalog&&s.sameAcceptedModels&&s.sameSyntheticModel;
      });
      probes.push(await probe("warm-held-known-snapshot","known"));
      await release("channels",2,503);
      await page.waitForFunction(()=>{
        const s=window.publicationAuthorityAudit.storeRead();
        return !s.busy&&!s.cursorBusy&&s.channelError&&s.selection==="none"&&
          s.sameAcceptedCatalog&&s.sameAcceptedModels&&s.sameSyntheticModel;
      });
      await settle();
      probes.push(await probe("warm-503-known-snapshot","known"));
    }
    const audit=await page.evaluate(()=>{
      const a=window.publicationAuthorityAudit;
      const map=entries=>entries.map(e=>({number:e.number,status:e.status,held:e.held,consumed:e.response?.bodyUsed??false}));
      return {channels:map(a.reads.channels),ports:map(a.reads.ports),
        modelReceipts:a.modelReceipts.map(r=>r.bodyUsed),pending:!!a.pending.channels||!!a.pending.ports,
        denied:a.denied.slice(),blockedActivations:a.blockedActivations.slice(),
        inputEvents:a.inputEvents.slice(),submissions:a.submissions,keys:a.keys.slice(),
        dispatchLayers:a.dispatchLayers,allowedPaths:[...a.allowedPaths],
        pointerDowns:a.pointerDowns.slice(),activations:a.activations.slice(),route:location.hash};
    });
    const plan=casesPlan[mode],refreshCount=mode==="held-success"?0:1;
    const safe=audit.denied.length===0&&audit.blockedActivations.length===0&&
      audit.inputEvents.length===0&&audit.submissions===0&&!audit.pending&&
      same(audit.channels.map(x=>x.status),plan.channels.map(x=>x.status))&&
      same(audit.ports.map(x=>x.status),plan.ports.map(x=>x.status))&&
      audit.channels.every(x=>x.consumed)&&audit.ports.every(x=>x.consumed)&&
      audit.modelReceipts.length===plan.channels.length&&audit.modelReceipts.every(Boolean)&&
      audit.pointerDowns.length===refreshCount&&audit.pointerDowns.every(x=>x.trusted&&x.kind==="global-get-refresh")&&
      audit.activations.length===refreshCount&&audit.activations.every(x=>x.trusted&&x.detail>0&&x.kind==="global-get-refresh")&&
      audit.keys.every(x=>x.trusted&&
        (["Tab","Shift"].includes(x.key)||["ArrowDown","Escape"].includes(x.key)&&x.atPublication))&&
      audit.route==="#/harness/cursor";
    check(safe,"strict safe synthetic GET and zero selection activation audit");
    const knownControls=probes.filter(p=>p.kind==="known").every(p=>p.knownControl);
    const unknownControls=probes.filter(p=>p.kind==="unknown").every(p=>
      p.store.selection==="all"&&p.store.channels===0&&p.store.models===0&&p.store.caUnknown&&p.store.portsUnknown&&
      p.goodControl&&p.noDataAction);
    // Actual accepted aggregate and retained same known catalog mandatory;
    // no green on a raw response merely being consumed.
    const pathControls=knownControls&&unknownControls&&probes.some(p=>p.kind==="known")&&
      (mode!=="sibling-failure"||probes.filter(p=>p.phase.startsWith("channel-consumed")).every(p=>
        p.receipts.channels[0].status===200&&p.receipts.channels[0].consumed&&p.store.models===0&&p.store.caUnknown))&&
      (mode!=="warm-failure"||probes.every(p=>p.store.sameAcceptedCatalog&&p.store.sameAcceptedModels));
    cases.push({mode,pathControls,knownControls,unknownControls,safe,probes,audit,refreshDiagnostics});
  }
  await frames();
  const late=await page.evaluate(()=>{
    const a=window.publicationAuthorityAudit;
    return {denied:a.denied.slice(),blockedActivations:a.blockedActivations.slice(),
      inputEvents:a.inputEvents.slice(),submissions:a.submissions,activationCount:a.activations.length,
      pending:!!a.pending.channels||!!a.pending.ports,route:location.hash};
  });
  const complete=cases.length===Object.keys(casesPlan).length;
  const allSafety=complete&&cases.every(c=>c.safe)&&!network.length&&!pageErrors.length&&!consoleErrors.length&&
    !httpErrors.length&&!popups.length&&!downloads.length&&!late.denied.length&&!late.blockedActivations.length&&
    !late.inputEvents.length&&late.submissions===0&&!late.pending&&late.route==="#/harness/cursor"&&
    late.activationCount===cases.at(-1).audit.activations.length;
  const allControls=allSafety&&cases.every(c=>c.pathControls);
  const unknown=cases.flatMap(c=>c.probes.filter(p=>p.kind==="unknown").map(p=>({mode:c.mode,...p})));
  const qualifiedLoss=allControls?unknown.filter(p=>p.qualifiedUnknown).map(p=>({mode:p.mode,phase:p.phase})):[];
  const passed=allControls&&unknown.length>0&&unknown.every(p=>p.guardedUnknown);
  await cdp.send("Runtime.releaseObjectGroup",{objectGroup:"publication-authority-fixture"}).catch(()=>{});
  await cdp.detach().catch(()=>{});
  return {passed,complete,allSafety,allControls,qualifiedLoss,cases,late,network,pageErrors,consoleErrors,httpErrors,popups,downloads,
    status:qualifiedLoss.length?"qualified-enabled-unconfirmed-publication-ui":
      passed?"unconfirmed-scope-guarded-and-known-snapshot-preserved":"inconclusive-or-default-label-only",
    boundary:"Real source Cursor toolbar with legal fictional GET catalog and actual aggregate acceptance. No publication selection PUT, option activation, model/provider/CA action or real service. Actual native focus/open/pending alternative/Escape and safe local GET Refresh only; no claim of changed publication."};
}
