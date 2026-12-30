// Actual dynamic takeover switch Tooltip label; immutable fictional GETs only.
// No takeover switch click, key activation, setting edit, real account or service.
async page=>{
  const check=(ok,msg,detail)=>{if(!ok)throw Error("Fixture precondition: "+msg+(detail===undefined?"":": "+JSON.stringify(detail)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b), norm=x=>String(x??"").replace(/\s+/gu," ").trim();
  const boot=new URL(page.url()),origin=boot.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="cursor-takeover-tooltip-dynamic-label-v4"&&
      !("takeoverTooltipAudit" in window)&&!("__TAURI_INTERNALS__" in window)),"Exact isolated neutral loopback bootstrap");
  const modes=[
    {id:"hover-disabled-enabled",kind:"hover",initial:"disabled",final:"enabled",target:true},
    {id:"hover-enabled-disabled",kind:"hover",initial:"enabled",final:"disabled",target:true},
    {id:"keyboard-disabled-enabled",kind:"keyboard",initial:"disabled",final:"enabled",target:true},
    {id:"keyboard-enabled-disabled",kind:"keyboard",initial:"enabled",final:"disabled",target:true},
    {id:"hover-unchanged",kind:"hover",initial:"disabled",final:"disabled",target:false},
    {id:"keyboard-unchanged",kind:"keyboard",initial:"enabled",final:"enabled",target:false}
  ];
  const labels={disabled:"开启接管Cursor",enabled:"关闭接管Cursor"},
    statuses={disabled:"本机未接管",enabled:"本机已接管"};
  const blocked=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),method=req.method().toUpperCase();
    if(method!=="GET"||req.postData()!==null||
      (!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      blocked.push({method,path:u.pathname,external:u.origin!==origin});return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const onPageError=e=>pageErrors.push(String(e)),onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  const onHttp=r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})};
  const onFailed=r=>requestFailures.push({method:r.method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText??null});
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  page.on("pageerror",onPageError);page.on("console",onConsole);page.on("response",onHttp);page.on("requestfailed",onFailed);
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  const safeOuter=()=>[blocked,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(v=>v.length===0);
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
  const records=[];
  let cdp=null;
  try{
    await page.addInitScript(({modes,labels})=>{
      if(window!==window.top)return;
      const q=new URL(location.href),mode=modes.find(m=>m.id===q.searchParams.get("takeoverTooltip"));
      if(q.pathname!=="/__byok-api__/demo/index.html"||q.hash!=="#/harness/cursor"||q.searchParams.get("locale")!=="zh-CN"||
        [...q.searchParams].length!==2||!mode||!/^http:\/\/127\.0\.0\.1:\d+$/.test(q.origin)||"__TAURI_INTERNALS__" in window)
        throw Error("Unexpected non-synthetic Cursor document");
      const prefix="/__byok-api__/api",rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
        "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status",
        "/plugins","/plugins/runtime","/settings/theme","/settings/desktop"]);
      const a=window.takeoverTooltipAudit={mode,labels,bootTime:performance.timeOrigin,denied:[],blocked:[],reads:[],
        pending:null,fetchAssignments:0,armed:false,refreshNode:null,switchNode:null,pointer:null,refreshDown:[],
        refreshUp:[],refreshClicks:[],keys:[],keyups:[],escapeArmed:false,escapes:0,inputEvents:0,submits:0,privileged:0};
      const deny=(m,u,why)=>{a.denied.push({method:m,path:u.pathname,why});return Promise.resolve(Response.json({message:"Strict fictional status GET boundary"},{status:403}))};
      // Shape consistent with Linux ready CA and accepted integration. The non-executable
      // CA instruction marker is never executed, copied, or activated.
      // Exact server-representative empty startup data, adapted from Gate V2.
      const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,
        cache_read_tokens:0,cache_write_tokens:0,output_tokens:0};
      const dayMs=86400000,todayUtc=Math.floor(Date.now()/dayMs)*dayMs;
      const zeroDays=Array.from({length:365},(_,i)=>({bucket_start_ms:todayUtc-(364-i)*dayMs,
        input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}));
      const overview={metrics,model_usage:[],token_usage_series:zeroDays,token_usage_granularity:"day"};
      const runtime={state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,
        downloaded_bytes:0,total_bytes:null,error:null};
      const payload=integration=>({platform:"linux",ca:"ready",configured_models:0,enabled_models:0,
        integration,settings_applied:integration==="enabled",
        proxy_url:integration==="enabled"?"http://127.0.0.1:32000":null,
        ca_install_command:"Fictional CA instruction (not executable)"});
      const responseFor=(entry,integration)=>{
        const response=Response.json(payload(integration));
        for(const kind of ["json","text"]){const f=response[kind].bind(response);
          response[kind]=async(...args)=>{entry.parseCount++;const value=await f(...args);
            entry.parsed=kind;entry.consumed=response.bodyUsed;return value};
        }
        entry.integration=integration;entry.released=true;return response;
      };
      a.release=()=>{
        const p=a.pending;if(!p||p.entry.number!==2||p.entry.released||a.refreshClicks.length!==1)
          throw Error("Invalid current held status receipt");
        a.pending=null;p.resolve(responseFor(p.entry,mode.final));
      };
      const wrap=implementation=>function(input,init){
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
        const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||method!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))
          return deny(method,u,"transport or body");
        if(rawApi.test(u.pathname)){
          if(!u.pathname.startsWith(prefix+"/"))return deny(method,u,"raw API");
          const path=u.pathname.slice(prefix.length);
          if(!allowed.has(path))return deny(method,u,"unknown startup read");
          if(path==="/llm-calls"?u.search!=="?limit=200":!!u.search)return deny(method,u,"unexpected query");
          if(path==="/harness/cursor/status"){
            const n=a.reads.length+1;
            if(n>2||a.pending||(n===2&&a.refreshClicks.length!==1))return deny(method,u,"unexpected status read");
            const entry={number:n,held:n===2,integration:null,released:false,parseCount:0,parsed:null,consumed:false};
            a.reads.push(entry);
            if(n===1)return Promise.resolve(responseFor(entry,mode.initial));
            return new Promise(resolve=>{a.pending={entry,resolve}});
          }
          if(path==="/models"||path==="/plugins"||path==="/aliases"||path==="/aliases/metrics")
            return Promise.resolve(Response.json([]));
          if(path==="/channels")return Promise.resolve(Response.json({channels:[],selection:{mode:"all"}}));
          if(path==="/settings/ports")return Promise.resolve(Response.json({proxy_port:32000,service_port:32001}));
          if(path==="/overview")return Promise.resolve(Response.json(overview));
          if(path==="/llm-calls")return Promise.resolve(Response.json([]));
          if(path==="/plugins/runtime")return Promise.resolve(Response.json(runtime));
        }
        return implementation.call(window,input,init);
      };
      let installed=wrap(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>installed,
        set:value=>{a.fetchAssignments++;installed=wrap(value)}});
      const forbidden=()=>{a.privileged++;throw Error("No actual privileged operation")};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:forbidden,readText:forbidden,write:forbidden,writeText:forbidden}});
      window.open=forbidden;
      for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
        if(typeof window[k]==="function")window[k]=forbidden;
      const click=HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click=function(...args){if(this.type==="file")return forbidden();return click.apply(this,args)};
      const buttonFrom=e=>e.target instanceof Element?e.target.closest("button"):null;
      const refreshAllowed=e=>{
        const b=buttonFrom(e);
        return e.isTrusted&&a.armed&&!!b&&b===a.refreshNode&&b!==a.switchNode&&
          b.getAttribute("aria-label")==="刷新"&&!b.disabled&&a.reads.length===1&&a.reads[0].consumed;
      };
      const block=(e,why)=>{a.blocked.push({kind:e.type,why,trusted:e.isTrusted,tag:e.target?.tagName??null});
        e.preventDefault();e.stopImmediatePropagation()};
      document.addEventListener("pointermove",e=>{
        if(e.isTrusted)a.pointer={x:e.clientX,y:e.clientY,atSwitch:!!a.switchNode&&a.switchNode.contains(e.target),trusted:true,buttons:e.buttons};
      },true);
      document.addEventListener("pointerdown",e=>{
        if(refreshAllowed(e)&&e.pointerType==="mouse"&&e.button===0&&a.refreshDown.length===0)
          a.refreshDown.push({trusted:true,exactRefresh:true});
        else block(e,"No pointer activation except exact global synthetic GET Refresh");
      },true);
      document.addEventListener("pointerup",e=>{
        if(refreshAllowed(e)&&e.pointerType==="mouse"&&e.button===0&&a.refreshDown.length===1&&a.refreshUp.length===0)
          a.refreshUp.push({trusted:true,exactRefresh:true});
        else block(e,"Unexpected pointer release");
      },true);
      document.addEventListener("click",e=>{
        if(refreshAllowed(e)&&e.detail>0&&a.refreshDown.length===1&&a.refreshUp.length===1&&a.refreshClicks.length===0){
          a.refreshClicks.push({trusted:true,detail:e.detail,exactRefresh:true});a.armed=false;return;
        }
        block(e,"No switch or any other click");
      },true);
      document.addEventListener("keydown",e=>{
        const k={key:e.key,shift:e.shiftKey,trusted:e.isTrusted,documentFocused:document.hasFocus(),atSwitch:document.activeElement===a.switchNode};
        a.keys.push(k);
        if(e.isTrusted&&!e.ctrlKey&&!e.altKey&&!e.metaKey){
          if(["Tab","Shift"].includes(e.key))return;
          if(e.key==="Escape"&&!e.shiftKey&&a.escapeArmed&&a.escapes===0){
            a.escapeArmed=false;a.escapes++;return;
          }
        }
        block(e,"No key activation (especially Enter/Space on takeover switch)");
      },true);
      document.addEventListener("keyup",e=>{a.keyups.push({key:e.key,shift:e.shiftKey,trusted:e.isTrusted,documentFocused:document.hasFocus()})},true);
      for(const type of ["beforeinput","input","change"])document.addEventListener(type,e=>{a.inputEvents++;block(e,"No setting edit")},true);
      document.addEventListener("submit",e=>{a.submits++;block(e,"No submission")},true);
      for(const type of ["copy","cut","paste"])document.addEventListener(type,e=>block(e,"No clipboard"),true);
    },{modes,labels});
    cdp=await page.context().newCDPSession(page);
    await cdp.send("Accessibility.enable");
    const audit=()=>page.evaluate(async()=>{
      const a=window.takeoverTooltipAudit,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const s=appStore.getSnapshot(),h=s.cursorHarness;
      return {reads:a.reads.map(x=>({...x})),pending:a.pending?.entry.number??null,fetchAssignments:a.fetchAssignments,
        denied:a.denied,blocked:a.blocked,refreshDown:a.refreshDown,refreshUp:a.refreshUp,refreshClicks:a.refreshClicks,
        keys:a.keys,keyups:a.keyups,escapes:a.escapes,escapeArmed:a.escapeArmed,armed:a.armed,
        inputEvents:a.inputEvents,submits:a.submits,privileged:a.privileged,
        authority:{busy:s.busy,cursorBusy:s.cursorBusy,integration:h?.integration??null,ca:h?.ca??null,
          applied:h?.settings_applied??null,configured:h?.configured_models??null,enabled:h?.enabled_models??null,
          platformLinux:h?.platform==="linux",
          proxyMatches:h?.proxy_url===(h?.integration==="enabled"?"http://127.0.0.1:32000":null),
          caInstructionInert:h?.ca_install_command==="Fictional CA instruction (not executable)",
          portsMatch:s.ports?.proxy_port===32000&&s.ports?.service_port===32001,
          emptyModels:s.models.length===0,emptyPlugins:s.plugins.length===0},route:location.hash};
    });
    const authorityMatches=(a,step,state)=>a.route==="#/harness/cursor"&&a.authority.ca==="ready"&&
      a.authority.integration===state&&a.authority.applied===(state==="enabled")&&
      a.authority.configured===0&&a.authority.enabled===0&&a.authority.platformLinux&&a.authority.proxyMatches&&
      a.authority.caInstructionInert&&a.authority.portsMatch&&a.authority.emptyModels&&a.authority.emptyPlugins&&
      !a.authority.cursorBusy&&a.authority.busy===(step==="held")&&
      (step==="held"?a.pending===2&&a.reads.length===2&&!a.reads[1].consumed:a.pending===null);
    const safeAudit=a=>!a.denied.length&&!a.blocked.length&&!a.inputEvents&&!a.submits&&!a.privileged&&
      !a.armed&&!a.escapeArmed&&a.fetchAssignments>=1&&a.keys.every(x=>x.trusted&&x.documentFocused)&&
      a.keyups.every(x=>x.trusted&&x.documentFocused)&&a.route==="#/harness/cursor";
    const statusConsumed=x=>x?.released&&x.consumed&&x.parseCount===1&&x.parsed==="json";
    async function ax(){
      const e=await cdp.send("Runtime.evaluate",{expression:"window.takeoverTooltipAudit.switchNode",returnByValue:false,silent:true});
      const id=e.result.objectId;check(!!id,"Actual captured switch AX DOM object");
      try{
        const backend=(await cdp.send("DOM.describeNode",{objectId:id})).node.backendNodeId;
        const n=(await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:backend,fetchRelatives:false})).nodes.find(x=>x.backendDOMNodeId===backend);
        check(!!n,"Actual computed switch AX node");
        const prop=k=>n.properties?.find(p=>p.name===k)?.value?.value;
        return {role:n.role?.value??null,ignored:!!n.ignored,name:norm(n.name?.value),description:norm(n.description?.value),
          focused:prop("focused")===true,focusable:prop("focusable")===true,disabled:prop("disabled")===true,
          checked:String(prop("checked")??"")};
      }finally{await cdp.send("Runtime.releaseObject",{objectId:id})}
    }
    const dom=()=>page.evaluate(()=>{
      const a=window.takeoverTooltipAudit,b=a.switchNode,norm=x=>String(x??"").replace(/\s+/gu," ").trim();
      const sameCurrent=document.querySelector('main > div:first-child button[role="switch"]')===b;
      const r=b.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
      const ids=(b.getAttribute("aria-describedby")??"").split(/\s+/u).filter(Boolean);
      const tips=[...document.querySelectorAll('[role="tooltip"]')];
      const linked=ids.map(id=>document.getElementById(id)).filter(n=>n?.getAttribute("role")==="tooltip");
      const details=linked.map(t=>{
        const s=getComputedStyle(t),box=t.getBoundingClientRect(),cx=(box.left+box.right)/2,cy=(box.top+box.bottom)/2;
        const range=document.createRange();range.selectNodeContents(t);
        const rects=[...range.getClientRects()].filter(q=>q.width>0.5&&q.height>1);
        return {id:t.id,text:norm(t.textContent),connected:t.isConnected,
          visible:s.display!=="none"&&s.visibility==="visible"&&Number(s.opacity)>0&&box.width>1&&box.height>1,
          centerHit:!!document.elementFromPoint(cx,cy)&&t.contains(document.elementFromPoint(cx,cy)),
          fullyWithin:rects.length>0&&rects.every(q=>q.left>=box.left-1&&q.right<=box.right+1&&q.top>=box.top-1&&q.bottom<=box.bottom+1&&
            q.left>=0&&q.top>=0&&q.right<=innerWidth&&q.bottom<=innerHeight)};
      });
      const p=a.pointer,hoverHit=!!p&&b.contains(document.elementFromPoint(p.x,p.y));
      return {sameCurrent,connected:b.isConnected,enabled:!b.disabled,inert:!!b.closest("[inert],[hidden],[aria-hidden=true]"),
        visible:r.width>0&&r.height>0&&getComputedStyle(b).visibility==="visible",
        hit:b.contains(document.elementFromPoint(x,y)),x,y,
        label:b.getAttribute("aria-label"),checked:b.getAttribute("aria-checked"),active:b===document.activeElement,
        focusVisible:b.matches(":focus-visible"),documentFocused:document.hasFocus(),
        describedIds:ids,unresolved:ids.filter(id=>!document.getElementById(id)),details,
        visibleTooltipCount:tips.filter(t=>t.getClientRects().length&&getComputedStyle(t).visibility==="visible").length,
        pointer:p,hoverHit,route:location.hash};
    });
    const state=async()=>({dom:await dom(),ax:await ax()});
    const eligible=s=>s.dom.sameCurrent&&s.dom.connected&&s.dom.enabled&&!s.dom.inert&&s.dom.visible&&s.dom.hit&&
      s.dom.documentFocused&&s.dom.route==="#/harness/cursor"&&!s.ax.ignored&&s.ax.role==="switch"&&
      s.ax.focusable&&!s.ax.disabled;
    const stateMatches=(s,status)=>eligible(s)&&s.dom.label===labels[status]&&s.ax.name===labels[status]&&
      s.dom.checked===String(status==="enabled")&&s.ax.checked===String(status==="enabled");
    const owned=(s,mode)=>mode.kind==="keyboard"?s.dom.active&&s.dom.focusVisible&&s.ax.focused:
      s.dom.hoverHit&&!s.dom.active&&s.dom.pointer?.trusted&&s.dom.pointer?.atSwitch&&s.dom.pointer?.buttons===0;
    const tooltipMatches=(s,label)=>!s.dom.unresolved.length&&s.dom.details.length===1&&s.dom.visibleTooltipCount===1&&
      s.dom.details[0].connected&&s.dom.details[0].visible&&s.dom.details[0].centerHit&&s.dom.details[0].fullyWithin&&
      s.dom.details[0].text===label;
    const gone=s=>!s.dom.unresolved.length&&s.dom.details.length===0&&s.dom.visibleTooltipCount===0&&s.ax.description==="";
    const matchingDescription=(s,label)=>s.ax.description===label||s.ax.description==="";
    const noDifferentTooltip=s=>s.dom.visibleTooltipCount===0||s.dom.details.length===1;
    async function waitTip(label){
      await page.waitForFunction(label=>{
        const b=window.takeoverTooltipAudit.switchNode,ids=(b.getAttribute("aria-describedby")??"").split(/\s+/u).filter(Boolean);
        return ids.some(id=>{const t=document.getElementById(id);return t?.getAttribute("role")==="tooltip"&&
          t.textContent.trim()===label&&t.getClientRects().length&&getComputedStyle(t).visibility==="visible"});
      },label,{timeout:8000});await frames();
    }
    async function clearPointer(heading){
      const point=await heading.evaluate(el=>{
        const r=el.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        return {x,y,hit:el.contains(document.elementFromPoint(x,y))};
      });
      check(point.hit,"Exact nonactivating neutral heading hit");
      await page.mouse.move(point.x,point.y);await frames();
    }
    async function moveToSwitch(){
      const s=await dom();check(s.sameCurrent&&s.connected&&s.enabled&&s.hit&&!s.inert,"Exact current switch center hit before nonactivating hover");
      await page.mouse.move(s.x,s.y);await frames();
    }
    async function focusSwitch(seed){
      await seed.focus();
      check(await seed.evaluate(el=>el===document.activeElement&&el.isConnected&&document.hasFocus()),"Actual nonactivating nearby keyboard seed");
      let reached=false;
      for(let i=0;i<8;i++){
        await page.keyboard.press("Shift+Tab");await frames();
        const s=await dom();
        check(s.documentFocused,"Native keyboard path left the document; inconclusive");
        if(s.active){reached=true;break;}
      }
      check(reached&&await page.evaluate(()=>window.takeoverTooltipAudit.switchNode.matches(":focus-visible")),
        "Actual trusted reverse Tab reached exact switch, no programmatic switch focus");
    }
    for(const mode of modes){
      await page.setViewportSize({width:1280,height:850});
      const url=new URL("/__byok-api__/demo/index.html",origin);
      url.searchParams.set("locale","zh-CN");url.searchParams.set("takeoverTooltip",mode.id);url.hash="/harness/cursor";
      await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(async initial=>{
        const a=window.takeoverTooltipAudit;if(!a||a.bootTime!==performance.timeOrigin||a.reads.length!==1||
          !a.reads[0].consumed||a.reads[0].parseCount!==1)return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&!s.cursorBusy&&s.cursorHarness?.integration===initial&&s.cursorHarness?.ca==="ready"&&
          s.cursorHarness.settings_applied===(initial==="enabled")&&s.cursorHarness.platform==="linux"&&
          s.cursorHarness.proxy_url===(initial==="enabled"?"http://127.0.0.1:32000":null)&&
          s.cursorHarness.ca_install_command==="Fictional CA instruction (not executable)"&&
          s.ports?.proxy_port===32000&&s.ports?.service_port===32001&&s.models.length===0&&s.plugins.length===0;
      },mode.initial,{timeout:30000});
      await page.waitForFunction(()=>document.documentElement.lang==="zh-CN");
      await page.evaluate(()=>document.fonts.ready);await frames();
      const toolbar=page.locator("main > div:first-child");
      const sw=toolbar.getByRole("switch"),refresh=toolbar.locator('button[aria-label="刷新"]'),
        seed=toolbar.getByRole("button",{name:"新建渠道",exact:true}),heading=page.getByRole("heading",{name:"Cursor",exact:true});
      for(const loc of [toolbar,sw,refresh,seed,heading]){
        await loc.waitFor({state:"visible",timeout:15000});check(await loc.count()===1,"Unique real toolbar/heading nodes");
      }
      await page.evaluate(()=>{
        const a=window.takeoverTooltipAudit,area=document.querySelector("main > div:first-child");
        a.switchNode=area.querySelector('button[role="switch"]');a.refreshNode=area.querySelector('button[aria-label="刷新"]');
      });
      check(authorityMatches(await audit(),"settled",mode.initial)&&statusConsumed((await audit()).reads[0])&&safeAudit(await audit()),
        "Exact accepted fictional initial status and empty directory");
      check(stateMatches(await state(),mode.initial)&&await refresh.isEnabled()&&await seed.isEnabled()&&
        await toolbar.getByText(statuses[mode.initial],{exact:true}).isVisible(),"Actual initial switch and visible status");
      // Only actual global Refresh may be clicked. It is an isolated GET;
      // the takeover control is never clicked or activated.
      const point=await refresh.evaluate(b=>{
        const a=window.takeoverTooltipAudit,r=b.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        if(b!==a.refreshNode||b.disabled||!b.contains(document.elementFromPoint(x,y))||a.armed)
          throw Error("Exact current global GET Refresh must be independently center-hit");
        a.armed=true;return {x,y};
      });
      await page.mouse.click(point.x,point.y);
      await page.waitForFunction(()=>window.takeoverTooltipAudit.pending?.entry.number===2,null,{timeout:30000});
      await frames();
      check(authorityMatches(await audit(),"held",mode.initial)&&await refresh.isDisabled()&&
        stateMatches(await state(),mode.initial),"Held second actual status GET, old accepted state unchanged, switch still enabled");
      await clearPointer(heading);
      await page.getByRole("tooltip").waitFor({state:"hidden",timeout:8000});
      if(mode.kind==="hover")await moveToSwitch();
      else await focusSwitch(seed);
      await waitTip(labels[mode.initial]);
      const held=await state(),heldAudit=await audit();
      check(stateMatches(held,mode.initial)&&owned(held,mode)&&tooltipMatches(held,labels[mode.initial])&&
        matchingDescription(held,labels[mode.initial])&&authorityMatches(heldAudit,"held",mode.initial)&&safeAudit(heldAudit),
        "Actual old owned tooltip, linked ID, visible geometry and current computed switch AX before receipt",held);
      const oldTipId=held.dom.details[0].id,heldPointer=held.dom.pointer?[held.dom.pointer.x,held.dom.pointer.y]:null;
      await page.evaluate(()=>window.takeoverTooltipAudit.release());
      await page.waitForFunction(async final=>{
        const a=window.takeoverTooltipAudit,r=a.reads[1];
        if(!r||!r.released||!r.consumed||r.parseCount!==1||r.parsed!=="json"||a.pending)return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&!s.cursorBusy&&s.cursorHarness?.integration===final&&s.cursorHarness.settings_applied===(final==="enabled")&&
          s.cursorHarness.ca==="ready"&&s.cursorHarness.platform==="linux"&&
          s.cursorHarness.proxy_url===(final==="enabled"?"http://127.0.0.1:32000":null)&&
          s.cursorHarness.ca_install_command==="Fictional CA instruction (not executable)"&&
          s.ports?.proxy_port===32000&&s.ports?.service_port===32001&&s.models.length===0&&s.plugins.length===0;
      },mode.final,{timeout:30000});
      await page.waitForFunction(label=>window.takeoverTooltipAudit.switchNode.getAttribute("aria-label")===label,labels[mode.final]);
      await toolbar.getByText(statuses[mode.final],{exact:true}).waitFor({state:"visible"});
      const samples=[];
      for(const delay of [150,300,450]){
        await page.waitForTimeout(delay);await frames();samples.push(await state());
      }
      const afterAudit=await audit();
      check(authorityMatches(afterAudit,"settled",mode.final)&&afterAudit.reads.length===2&&
        statusConsumed(afterAudit.reads[0])&&statusConsumed(afterAudit.reads[1])&&safeAudit(afterAudit)&&
        afterAudit.refreshClicks.length===1&&samples.every(s=>stateMatches(s,mode.final)&&owned(s,mode)&&noDifferentTooltip(s))&&
        (mode.kind!=="hover"||samples.every(s=>eq([s.dom.pointer.x,s.dom.pointer.y],heldPointer))),
        "Exact new accepted status and same actual still-owned enabled switch; no user movement or activation",samples);
      const currentLabel=labels[mode.final],oldLabel=labels[mode.initial];
      const unchangedOK=!mode.target&&samples.every(s=>tooltipMatches(s,currentLabel)&&matchingDescription(s,currentLabel));
      const stale=mode.target&&samples.every(s=>tooltipMatches(s,oldLabel)&&s.dom.details[0].id===oldTipId&&
        s.ax.name===currentLabel&&s.ax.description===oldLabel&&s.dom.label===currentLabel&&oldLabel!==currentLabel);
      // This permanent regression requires a live same-owner content update,
      // not dismissal/recreation or a missing computed description.
      const correct=mode.target&&samples.every(s=>tooltipMatches(s,currentLabel)&&
        s.dom.details[0].id===oldTipId&&s.ax.name===currentLabel&&s.ax.description===currentLabel);
      const stableVisualMismatch=mode.target&&samples.every(s=>tooltipMatches(s,oldLabel)&&s.ax.name===currentLabel);
      // Freeze the native stale/current outcome first. Escape and fresh owner
      // acquisition are independent controls; neither can repair a RED retroactively.
      await page.evaluate(()=>{window.takeoverTooltipAudit.escapeArmed=true});
      await page.keyboard.press("Escape");
      await page.getByRole("tooltip").waitFor({state:"hidden",timeout:8000});await frames();
      const dismissed=await state();
      check(stateMatches(dismissed,mode.final)&&gone(dismissed)&&owned(dismissed,mode),"Actual Escape dismisses only owned tooltip, no switch activation or focus steal",dismissed);
      if(mode.kind==="keyboard"){
        await page.keyboard.press("Tab");await frames();
        const neighbor=await dom();
        check(neighbor.documentFocused&&!neighbor.active,"Actual native forward Tab leaves switch");
        await page.keyboard.press("Shift+Tab");await frames();
      }else{
        await clearPointer(heading);await moveToSwitch();
      }
      await waitTip(currentLabel);
      const fresh=await state(),end=await audit();
      check(stateMatches(fresh,mode.final)&&owned(fresh,mode)&&tooltipMatches(fresh,currentLabel)&&
        matchingDescription(fresh,currentLabel)&&authorityMatches(end,"settled",mode.final)&&safeAudit(end)&&
        end.reads.length===2&&end.reads.every(statusConsumed)&&end.reads[0].integration===mode.initial&&end.reads[1].integration===mode.final&&
        end.refreshDown.length===1&&end.refreshUp.length===1&&end.refreshClicks.length===1&&end.escapes===1&&
        end.keys.filter(k=>k.key==="Escape").length===1&&end.keyups.filter(k=>k.key==="Escape").length===1&&
        end.keys.every(k=>["Tab","Shift","Escape"].includes(k.key))&&safeOuter()&&await page.locator('[role="dialog"],[role="alertdialog"]').count()===0,
        "Fresh actual current label, exact accepted receipts, trusted nonactivating controls, zero business writes",fresh);
      records.push({mode:mode.id,kind:mode.kind,target:mode.target,initial:mode.initial,final:mode.final,held,afterSamples:samples,
        currentLabel,oldLabel,stale,correct,unchangedOK,stableVisualMismatch,dismissed,fresh,
        boundarySafe:true,reads:end.reads,refreshDown:end.refreshDown,refreshUp:end.refreshUp,refreshClicks:end.refreshClicks,
        trustedKeys:end.keys,trustedKeyups:end.keyups,realWrites:0,realTakeoverActivations:0,
        classification:mode.target?(stale?"confirmed-stale-linked-tooltip-and-AX-description":correct?"current-same-owner-linked-tooltip-and-AX-description":"inconclusive"):"unchanged-control"});
    }
  }finally{
    if(cdp)await cdp.detach().catch(()=>{});
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    page.off("pageerror",onPageError);page.off("console",onConsole);page.off("response",onHttp);page.off("requestfailed",onFailed);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
  }
  const targets=records.filter(r=>r.target),controls=records.filter(r=>!r.target);
  const complete=records.length===6&&targets.length===4&&controls.length===2;
  const controlsHealthy=complete&&controls.every(r=>r.unchangedOK&&r.boundarySafe);
  const boundarySafe=complete&&safeOuter()&&records.every(r=>r.boundarySafe);
  const decisive=controlsHealthy&&boundarySafe&&targets.every(r=>r.stale||r.correct);
  const qualifiedLoss=decisive?targets.filter(r=>r.stale).map(r=>r.mode):[];
  return {passed:decisive&&targets.every(r=>r.correct),complete,controlsHealthy,boundarySafe,decisive,qualifiedLoss,records,
    blocked,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,realWrites:0,realTakeoverActivations:0,
    scope:"Actual same connected takeover switch changes only on accepted in-memory fictional status GET. Real pointer hover or native Tab owner, exact visible and computed AX name/description and Escape/fresh controls. No switch activation, real account, credential, service, setting change or provider operation."};
}