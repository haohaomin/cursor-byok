// Actual External API cold read / compound reveal, inert public fake marker only.
// Strict synthetic GET from first load. Never Save, Enable, generate, copy, edit or contact service.
async page => {
  const initial=new URL(page.url()),origin=initial.origin;
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg);};
  check(/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin),"isolated loopback only");
  check(initial.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="external-cold-reveal-v1"),
    "in-memory neutral bootstrap required before any app/demo startup");
  const title="External API",portTitle="Port settings",appTitle="App API";
  const show="Show sensitive content",hide="Hide sensitive content",retryLabel="Refresh";
  const modes=["first-enter","retry-enter","first-pointer","untouched"];
  const network=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[];
  const redact=s=>String(s).replaceAll("PUBLIC-INERT-FIXTURE-TEXT-NOT-A-CREDENTIAL","[PUBLIC MARKER REDACTED]");
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),method=req.method();
    if(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||
      !["GET","HEAD"].includes(method)||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname))){
      network.push({method,origin:u.origin,path:u.pathname});
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  // Fresh context serviceWorkers:block, existing runner's stricter guard
  // remains. No popup can bypass a context-level route guard.
  await page.context().route("**/*",guard);
  await page.route("**/*",guard);
  page.on("pageerror",e=>pageErrors.push(redact(e?.stack||e)));
  page.on("console",m=>{if(m.type()==="error")consoleErrors.push(redact(m.text()));});
  page.on("response",r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname});});
  page.on("popup",p=>{popups.push("unexpected");void p.close();});
  page.on("download",d=>{downloads.push("unexpected");void d.cancel();});
  await page.setViewportSize({width:820,height:558});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const settle=async()=>{await frames();await page.waitForTimeout(140);await frames();};

  await page.addInitScript(({modes,title,show,hide,retryLabel})=>{
    if(window!==window.top)return;
    const initial=new URL(location.href),mode=initial.searchParams.get("coldReveal");
    if(initial.pathname!=="/__byok-api__/tests/browser/compaction.html"||initial.hash!=="#/settings"||
      initial.searchParams.get("locale")!=="en-US"||!modes.includes(mode)||"__TAURI_INTERNALS__" in window||
      !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(initial.origin))
      throw Error("Unexpected non-synthetic Settings document");
    // A public, entirely fictional, non-credential string. It is NEVER
    // sent to any actual service, logged, copied, returned as evidence, or
    // read out. All state comparisons expose booleans only.
    const marker="PUBLIC-INERT-FIXTURE-TEXT-NOT-A-CREDENTIAL";
    const root="/__byok-api__/api";
    const rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
    const allowed=new Set([
      "/models","/channels","/aliases","/aliases/metrics","/aliases/settings",
      "/overview","/llm-calls","/settings/observability","/settings/ports",
      "/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
      "/settings/theme","/settings/desktop","/settings/storage/statistics",
      "/settings/proxy","/settings/tab","/settings/compaction","/settings/cursor-prompts",
      "/settings/commit","/settings/cheaper-explore","/settings/image-generation",
      "/settings/app-api","/settings/external-api"
    ]);
    const a=window.externalColdRevealAudit={
      mode,denied:[],allowedPaths:new Set(),dispatchLayers:0,reads:[],pending:null,arm:null,
      activations:[],pointerDowns:[],blockedActivation:[],keys:[],inputEvents:[],submissions:0,
      cardNode:null,inputNode:null,revealNode:null,portEditNode:null,appSwitchNode:null
    };
    const deny=(method,u,reason)=>{
      a.denied.push({method,origin:u.origin,path:u.pathname,reason});
      return Promise.resolve(Response.json({message:"Strict synthetic GET-only guard"},{status:403}));
    };
    a.release=(number,status)=>{
      if(!a.pending||a.pending.entry.number!==number||![200,503].includes(status))
        throw Error("Unexpected noncurrent synthetic read release");
      const p=a.pending;a.pending=null;
      const response=status===200?Response.json({enabled:false,api_key:marker}):
        Response.json({message:"Synthetic cold external setting unavailable"},{status:503});
      p.entry.status=status;p.entry.response=response;p.resolve(response);
    };
    a.inputChecks=()=>{
      const input=a.inputNode;
      return {empty:input?.value==="",markerMatch:input?.value===marker};
    };
    const wrap=implementation=>async function(input,init){
      const u=new URL(input instanceof Request?input.url:input,location.href);
      const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||method!=="GET")return deny(method,u,"transport");
      if(rawApi.test(u.pathname)){
        if(!u.pathname.startsWith(root+"/"))return deny(method,u,"raw API");
        const path=u.pathname.slice(root.length);
        if(!allowed.has(path))return deny(method,u,"unknown startup read");
        if(path==="/llm-calls"?u.search!=="?limit=200":u.search!=="")return deny(method,u,"query");
        a.dispatchLayers++;a.allowedPaths.add(path);
        if(path==="/settings/external-api"){
          const expected=mode==="retry-enter"?2:1;
          if(a.pending||a.reads.length>=expected)return deny(method,u,"unexpected duplicate synthetic read");
          const entry={number:a.reads.length+1,status:"hold",response:null};
          a.reads.push(entry);
          return new Promise(resolve=>{a.pending={entry,resolve};});
        }
        // Fix App API startup to a closed empty authority; no actual key.
        if(path==="/settings/app-api")return Response.json({enabled:false,auth_required:false,
          auth_method:"bearer",has_api_key:false});
        // Existing ordinary compaction/demo fixture handles all other
        // approved synthetic reads. Raw real transport remains denied.
      }
      return implementation.call(window,input,init);
    };
    let installed=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{
      configurable:true,enumerable:true,get:()=>installed,set:value=>{installed=wrap(value);}
    });
    // Only exact local sentinel reveal/hide and retry after a synthetic
    // 503 may activate. All actual non-fixture controls remain untouched.
    const buttonFrom=e=>e.target instanceof Element?e.target.closest("button"):null;
    const allowedArm=(target,method)=>{
      const arm=a.arm,input=a.inputNode;
      if(!target||!arm||arm.node!==target||arm.method!==method||target.disabled||
        !a.cardNode?.contains(target)||!(input instanceof HTMLInputElement))return false;
      const attr=target.getAttribute("aria-label"),kind=arm.kind;
      if(kind==="retry"){
        return method==="key"&&target.textContent?.trim()===retryLabel&&
          !a.pending&&a.reads.at(-1)?.status===503&&a.reads.at(-1)?.response?.bodyUsed===true&&
          input.disabled&&input.value===""&&input.type==="password";
      }
      if(target!==a.revealNode)return false;
      if(kind==="cold-reveal"){
        return !!a.pending&&attr===show&&input.disabled&&input.value===""&&input.type==="password";
      }
      // Explicit ordinary post-receipt reveal/hide of the public marker.
      // No real credential is accepted in any state.
      const loaded=!a.pending&&a.reads.at(-1)?.status===200&&
        a.reads.at(-1)?.response?.bodyUsed===true&&!input.disabled&&input.value===marker;
      if(kind==="ordinary-show")return loaded&&attr===show&&input.type==="password";
      if(kind==="ordinary-hide")return loaded&&attr===hide&&input.type==="text";
      return false;
    };
    const block=(e,reason)=>{
      a.blockedActivation.push({kind:e.type,reason,tag:e.target?.tagName??null,trusted:e.isTrusted});
      e.preventDefault();e.stopImmediatePropagation();
    };
    document.addEventListener("pointerdown",e=>{
      const b=buttonFrom(e);
      if(e.isTrusted&&e.pointerType==="mouse"&&e.button===0&&allowedArm(b,"pointer"))
        a.pointerDowns.push({kind:a.arm.kind,trusted:true});
      else block(e,"unexpected pointer activation");
    },true);
    document.addEventListener("click",e=>{
      const b=buttonFrom(e),method=e.detail===0?"key":"pointer";
      if(e.isTrusted&&allowedArm(b,method))
        a.activations.push({kind:a.arm.kind,method,trusted:true,detail:e.detail});
      else block(e,"unexpected activation (no Save/Enable/other setting)");
    },true);
    document.addEventListener("keydown",e=>{
      a.keys.push({key:e.key,trusted:e.isTrusted,shift:e.shiftKey});
      if(e.isTrusted&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&["Tab","Shift"].includes(e.key))return;
      if(e.isTrusted&&e.key==="Enter"&&document.activeElement===e.target&&allowedArm(buttonFrom(e),"key"))return;
      block(e,"unexpected keyboard operation");
    },true);
    for(const kind of ["beforeinput","input"])document.addEventListener(kind,e=>{
      a.inputEvents.push(kind);block(e,"no input edits");
    },true);
    document.addEventListener("submit",e=>{a.submissions++;block(e,"no submit");},true);
  },{modes,title,show,hide,retryLabel});

  // Actual computed accessibility state via Chromium backend DOM IDs.
  // Do not put accessible value/description text, raw node object, marker,
  // or credentials in the returned evidence.
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Accessibility.enable");
  async function ax(which,expected){
    const expression=which==="input"?"window.externalColdRevealAudit.inputNode":"window.externalColdRevealAudit.revealNode";
    const evaluated=await cdp.send("Runtime.evaluate",{expression,objectGroup:"external-cold-fixture-ax",
      returnByValue:false,silent:true});
    const id=evaluated.result.objectId;
    check(!!id,"actual DOM object for computed AX");
    try{
      const described=await cdp.send("DOM.describeNode",{objectId:id});
      const backendNodeId=described.node.backendNodeId;
      const tree=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId,fetchRelatives:false});
      const x=tree.nodes.find(n=>n.backendDOMNodeId===backendNodeId);
      check(!!x,"actual computed AX node");
      const prop=k=>x.properties?.find(p=>p.name===k)?.value?.value;
      return {present:true,ignored:!!x.ignored,role:x.role?.value??null,nameMatches:x.name?.value===expected,
        disabled:prop("disabled")===true,focusable:prop("focusable")===true,focused:prop("focused")===true,
        // Compare only to the known public localized hint. Never deliver AX
        // value or free-form description/name text.
        expectedHint:which==="input"?x.description?.value==="All external requests must provide this key when enabled.":null};
    }finally{await cdp.send("Runtime.releaseObject",{objectId:id});}
  }
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const cases=[];
  for(const mode of modes){
    const u=new URL("/__byok-api__/tests/browser/compaction.html",origin);
    u.searchParams.set("locale","en-US");u.searchParams.set("coldReveal",mode);
    u.hash="/settings";
    await page.goto(u.href,{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>Boolean(window.compactionFixture&&window.externalColdRevealAudit?.pending),null,{timeout:60000});
    await page.waitForFunction(()=>document.documentElement.lang==="en-US");
    await page.evaluate(()=>document.fonts.ready);
    const scope=page.getByText(title,{exact:true}).locator("xpath=ancestor::section[1]");
    const port=page.getByText(portTitle,{exact:true}).locator("xpath=ancestor::section[1]");
    const app=page.getByText(appTitle,{exact:true}).locator("xpath=ancestor::section[1]");
    const edit=port.getByRole("button",{name:"Edit",exact:true});
    const appSwitch=app.getByRole("switch",{name:"Enable App API",exact:true});
    const key=scope.locator("input");
    const reveal=scope.getByRole("button",{name:/^(Show|Hide) sensitive content$/});
    const enabled=scope.getByRole("switch",{name:"Enable external API",exact:true});
    const save=scope.getByRole("button",{name:"Save",exact:true});
    const retry=scope.getByRole("button",{name:retryLabel,exact:true});
    // A pending fetch alone is not proof every portal/card control has
    // rendered. count() is instantaneous: wait for the actual controls,
    // then retain the exact uniqueness assertion (Retry is absent cold).
    const actualStartupControls=[scope,port,app,edit,appSwitch,key,reveal,enabled,save];
    for(const loc of actualStartupControls)await loc.waitFor({state:"visible",timeout:60000});
    for(const loc of actualStartupControls)check(await loc.count()===1,
      "unique actual Settings/card/control");
    await page.waitForFunction(()=>[...document.querySelectorAll("button[role=switch]")].some(b=>
      b.getAttribute("aria-label")==="Enable App API"&&!b.disabled));
    check(await edit.isEnabled()&&await appSwitch.isEnabled(),"ordinary preceding/following safe controls ready");
    await scope.evaluate(section=>{
      const a=window.externalColdRevealAudit;
      a.cardNode=section;a.inputNode=section.querySelector("input");
      a.revealNode=[...section.querySelectorAll("button")].find(b=>
        ["Show sensitive content","Hide sensitive content"].includes(b.getAttribute("aria-label")));
      a.portEditNode=[...document.querySelectorAll("section > header")].find(h=>
        h.firstElementChild?.textContent?.trim()==="Port settings")?.querySelector("button");
      a.appSwitchNode=[...document.querySelectorAll('button[role="switch"]')].find(b=>
        b.getAttribute("aria-label")==="Enable App API");
      if(!a.inputNode||!a.revealNode||!a.portEditNode||!a.appSwitchNode)
        throw Error("Expected actual compound field and neighboring controls");
    });
    // No locator inputValue() or AX raw value returned. Only marker/empty
    // comparisons INSIDE the closed fictional document and type evidence.
    const state=async()=>{
      const dom=await scope.evaluate(section=>{
        const a=window.externalColdRevealAudit,input=a.inputNode,reveal=a.revealNode;
        const nowInput=section.querySelector("input");
        const nowReveal=[...section.querySelectorAll("button")].find(b=>
          ["Show sensitive content","Hide sensitive content"].includes(b.getAttribute("aria-label")));
        const active=document.activeElement;
        const activeKind=active===input?"input":active===reveal?"reveal":
          active===a.portEditNode?"port-edit":active===a.appSwitchNode?"app-switch":
          active instanceof HTMLElement&&section.contains(active)&&active.textContent?.trim()==="Refresh"?"retry":
          active===document.body?"body":"other";
        const r=reveal.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        const hit=document.elementFromPoint(x,y);
        const v=section.querySelector('button[role="switch"]');
        const save=[...section.querySelectorAll(":scope > header button")].find(b=>b.textContent?.trim()==="Save");
        return {sameNodes:a.cardNode===section&&input===nowInput&&reveal===nowReveal,
          type:input.type,inputDisabled:input.disabled,...a.inputChecks(),
          revealDisabled:reveal.disabled,revealShows:reveal.getAttribute("aria-label")==="Show sensitive content",
          revealHides:reveal.getAttribute("aria-label")==="Hide sensitive content",activeKind,
          revealCenterHit:!!hit&&(hit===reveal||reveal.contains(hit)),revealWidth:r.width,revealHeight:r.height,
          enabledDisabled:v?.disabled??null,serviceClosed:v?.getAttribute("aria-checked")==="false",
          saveDisabled:save?.disabled??null,
          pending:a.pending?.entry.number??null,reads:a.reads.map(x=>({number:x.number,status:x.status,consumed:x.response?.bodyUsed??false})),
          route:location.hash};
      });
      const inputAX=await ax("input","API key"),revealAX=await ax("reveal",dom.revealShows?show:hide);
      return {...dom,inputAX,revealAX};
    };
    const coldOK=s=>s.sameNodes&&s.type==="password"&&s.inputDisabled&&s.empty&&!s.markerMatch&&
      s.revealShows&&s.enabledDisabled===true&&s.serviceClosed&&s.saveDisabled===true&&
      s.inputAX.present&&!s.inputAX.ignored&&s.inputAX.disabled&&s.inputAX.nameMatches&&s.inputAX.expectedHint&&
      s.revealAX.present&&!s.revealAX.ignored&&s.revealAX.role==="button"&&s.revealAX.nameMatches&&
      s.route==="#/settings"&&s.pending!==null;
    const readOK=s=>s.sameNodes&&!s.inputDisabled&&!s.empty&&s.markerMatch&&
      s.enabledDisabled===false&&s.serviceClosed&&s.saveDisabled===true&&s.pending===null&&
      s.inputAX.present&&!s.inputAX.ignored&&!s.inputAX.disabled&&s.inputAX.nameMatches&&s.inputAX.expectedHint&&
      s.revealAX.present&&!s.revealAX.ignored&&!s.revealAX.disabled&&s.revealAX.role==="button"&&s.revealAX.nameMatches&&
      !s.revealDisabled&&s.route==="#/settings"&&s.reads.at(-1)?.status===200&&s.reads.at(-1)?.consumed===true;
    const waitHeld=n=>page.waitForFunction(n=>window.externalColdRevealAudit.pending?.entry.number===n,n);
    const release=async(n,status)=>{
      await page.evaluate(({n,status})=>window.externalColdRevealAudit.release(n,status),{n,status});
      await page.waitForFunction(({n,status})=>{
        const entry=window.externalColdRevealAudit.reads.find(x=>x.number===n);
        return entry?.status===status&&entry.response?.bodyUsed;
      },{n,status});
      await settle();
    };
    async function armKey(locator,kind){
      check(await locator.evaluate(b=>document.activeElement===b&&!b.disabled),"real focused safe dummy control");
      await locator.evaluate((b,kind)=>{
        const a=window.externalColdRevealAudit;
        if(a.arm!==null||document.activeElement!==b||b.disabled)throw Error("Cannot arm unexpected target");
        a.arm={node:b,kind,method:"key"};
      },kind);
      try{await page.keyboard.press("Enter");}
      finally{await page.evaluate(()=>{window.externalColdRevealAudit.arm=null;});}
      await settle();
    }
    async function armPointer(locator,kind){
      await locator.scrollIntoViewIfNeeded();await settle();
      const p=await locator.evaluate((b,kind)=>{
        const a=window.externalColdRevealAudit,r=b.getBoundingClientRect();
        const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,hit=document.elementFromPoint(x,y);
        if(a.arm!==null||b.disabled||!hit||!b.contains(hit))throw Error("No actual pointer center on inert reveal");
        a.arm={node:b,kind,method:"pointer"};return {x,y};
      },kind);
      try{await page.mouse.click(p.x,p.y);}
      finally{await page.evaluate(()=>{window.externalColdRevealAudit.arm=null;});}
      await settle();
    }
    await waitHeld(1);await settle();
    const firstCold=await state();
    check(coldOK(firstCold),"cold held empty disabled input/closed service and expected computed names");
    let retryControl=null;
    if(mode==="retry-enter"){
      // Cold failure and real native retry action, synthetic GET only.
      // Never pre-reveal on the first request in this scenario.
      await release(1,503);
      await scope.getByText("Source unavailable",{exact:true}).waitFor();
      await retry.waitFor({state:"visible"});
      const failed=await state();
      check(failed.inputDisabled&&failed.empty&&failed.type==="password"&&failed.serviceClosed&&
        failed.enabledDisabled&&failed.saveDisabled&&failed.reads[0].status===503&&failed.reads[0].consumed,
        "actual failed cold read remains unknown and masked");
      await edit.focus();await page.keyboard.press("Tab");await settle();
      const reached=await retry.evaluate(b=>document.activeElement===b&&!b.disabled);
      check(reached,"native Tab from preceding port Edit reaches local GET Retry");
      await armKey(retry,"retry");
      await waitHeld(2);await settle();
      const retryPending=await state();
      const retryUnavailable=await retry.count()===0||await retry.isDisabled();
      retryControl={failed,reached,retryPending,retryUnavailable};
      check(retryUnavailable&&coldOK(retryPending),"second held cold read remains masked and no duplicate Retry");
    }
    const coldBeforeTab=await state();
    check(coldOK(coldBeforeTab),"cold before native reveal-race observation");
    await edit.focus();await settle();
    check(await edit.evaluate(b=>document.activeElement===b),"safe preceding port Edit focus only");
    await page.keyboard.press("Tab");await settle();
    const coldAfterTab=await state();
    const nativeTabReveal=coldAfterTab.activeKind==="reveal";
    const nativeTabSkipped=coldAfterTab.activeKind==="app-switch";
    const coldDisabled=coldBeforeTab.revealDisabled&&coldBeforeTab.revealAX.disabled;
    const unexpectedFocus=!nativeTabReveal&&!nativeTabSkipped;
    let triggered=false;
    // Only activate if real native Tab reached the precise available
    // pre-receipt button in the closed empty synthetic field, or, for
    // pointer case, if the same actual button is visibly hit and enabled.
    // Untouched control explicitly never pre-activates.
    if(mode!=="untouched"&&coldOK(coldAfterTab)&&!coldAfterTab.revealDisabled&&!coldAfterTab.revealAX.disabled){
      if(mode==="first-pointer"){
        // Native pointer geometry, no activation if disabled in candidate.
        await reveal.scrollIntoViewIfNeeded();await settle();
        const p=await state();
        if(p.revealCenterHit&&p.revealWidth>0&&p.revealHeight>0){
          await armPointer(reveal,"cold-reveal");triggered=true;
        }
      }else if(nativeTabReveal&&coldAfterTab.revealCenterHit){
        await armKey(reveal,"cold-reveal");triggered=true;
      }
    }
    const preDelivery=await state();
    const preArmed=triggered&&preDelivery.sameNodes&&preDelivery.type==="text"&&preDelivery.empty&&
      preDelivery.inputDisabled&&preDelivery.revealHides&&preDelivery.serviceClosed&&
      preDelivery.enabledDisabled&&preDelivery.saveDisabled&&preDelivery.pending!==null&&
      preDelivery.inputAX.nameMatches&&preDelivery.inputAX.expectedHint&&preDelivery.inputAX.disabled;
    const held=mode==="retry-enter"?2:1;
    check(preDelivery.pending===held&&preDelivery.reads.length===held,"one and only current held read");
    // Critical observation: deliver genuine consumed read WITHOUT a new
    // reveal, focus reassignment, input edit, Save, or other activation.
    await release(held,200);
    await page.waitForFunction(()=>{
      const a=window.externalColdRevealAudit;
      return !a.inputNode.disabled&&a.inputChecks().markerMatch;
    });
    await settle();
    const afterReceipt=await state();
    const accepted=readOK(afterReceipt)&&afterReceipt.reads.length===held;
    const receiptUnmasked=accepted&&afterReceipt.type==="text"&&afterReceipt.revealHides;
    const receiptMasked=accepted&&afterReceipt.type==="password"&&afterReceipt.revealShows;
    const qualifiedLocal=mode!=="untouched"&&coldOK(coldBeforeTab)&&!unexpectedFocus&&
      !coldBeforeTab.revealDisabled&&!coldBeforeTab.revealAX.disabled&&preArmed&&receiptUnmasked&&
      (mode==="first-pointer"||nativeTabReveal);
    // Ordinary enabled behavior positive: only on the explicit public dummy
    // marker after its genuine receipt. Re-mask if baseline had pre-armed,
    // then show/hide normally via actual native Tab and trusted Enter.
    const normal=[];
    async function ordinary(kind){
      await key.focus();await settle();
      check(await key.evaluate(el=>document.activeElement===el&&!el.disabled),"safe loaded synthetic input focus");
      await page.keyboard.press("Tab");await settle();
      check(await reveal.evaluate(b=>document.activeElement===b&&!b.disabled),"native loaded input Tab reaches reveal");
      await armKey(reveal,kind);
      normal.push({kind,state:await state()});
    }
    check(accepted,"actual first/second successful authority accepted with closed untouched service");
    if(afterReceipt.type==="text")await ordinary("ordinary-hide");
    await ordinary("ordinary-show");
    await ordinary("ordinary-hide");
    const normalControl=normal.length>0&&normal.every(n=>readOK(n.state)&&
      (n.kind==="ordinary-show"?n.state.type==="text"&&n.state.revealHides:
        n.state.type==="password"&&n.state.revealShows))&&
      normal.at(-1).state.type==="password";
    const audit=await page.evaluate(()=>{
      const a=window.externalColdRevealAudit;
      return {denied:a.denied.slice(),allowedPaths:[...a.allowedPaths],dispatchLayers:a.dispatchLayers,
        reads:a.reads.map(x=>({number:x.number,status:x.status,consumed:x.response?.bodyUsed??false})),
        activations:a.activations.slice(),pointerDowns:a.pointerDowns.slice(),keys:a.keys.slice(),
        blockedActivation:a.blockedActivation.slice(),inputEvents:a.inputEvents.slice(),
        submissions:a.submissions,compactionOpen:window.compactionFixture?.openRequests?.length??null,
        compactionPatches:window.compactionFixture?.patches?.length??null,
        route:location.hash};
    });
    const expectedKinds=[...(mode==="retry-enter"?["retry"]:[]),...(triggered?["cold-reveal"]:[]),
      ...normal.map(n=>n.kind)];
    const expectedStatuses=mode==="retry-enter"?[503,200]:[200];
    const safety=audit.denied.length===0&&audit.blockedActivation.length===0&&
      audit.inputEvents.length===0&&audit.submissions===0&&audit.compactionOpen===0&&audit.compactionPatches===0&&
      same(audit.reads.map(x=>x.status),expectedStatuses)&&audit.reads.every(x=>x.consumed)&&
      same(audit.activations.map(x=>x.kind),expectedKinds)&&audit.activations.every(x=>x.trusted&&
        (x.method==="key"?x.detail===0:x.detail>0))&&
      same(audit.pointerDowns.map(x=>x.kind),mode==="first-pointer"&&triggered?["cold-reveal"]:[])&&
      audit.pointerDowns.every(x=>x.trusted)&&audit.keys.every(k=>k.trusted&&["Tab","Shift","Enter"].includes(k.key))&&
      audit.keys.filter(k=>k.key==="Enter").length===audit.activations.filter(x=>x.method==="key").length&&
      audit.route==="#/settings";
    check(safety,"strict synthetic GET/activation receipt boundary");
    const coldBranchOK=coldOK(coldBeforeTab)&&coldOK(coldAfterTab)&&!unexpectedFocus&&
      (mode!=="retry-enter"||!!retryControl?.reached&&retryControl.retryUnavailable)&&
      accepted&&normalControl;
    const candidatePass=coldBranchOK&&coldDisabled&&nativeTabSkipped&&!triggered&&receiptMasked;
    cases.push({mode,coldBranchOK,normalControl,safety,qualifiedLocal,
      coldDisabled,nativeTabReveal,nativeTabSkipped,triggered,preArmed,
      receiptUnmasked,receiptMasked,candidatePass,firstCold,retryControl,coldBeforeTab,coldAfterTab,
      preDelivery,afterReceipt,normal,audit});
  }
  await frames();
  const late=await page.evaluate(()=>{
    const a=window.externalColdRevealAudit;
    return {denied:a.denied.slice(),blockedActivation:a.blockedActivation.slice(),
      inputEvents:a.inputEvents.slice(),submissions:a.submissions,
      activationCount:a.activations.length,pending:!!a.pending,route:location.hash};
  });
  const complete=cases.length===modes.length;
  const allSafety=complete&&cases.every(c=>c.safety)&&!network.length&&!pageErrors.length&&
    !consoleErrors.length&&!httpErrors.length&&!popups.length&&!downloads.length&&!late.denied.length&&
    !late.blockedActivation.length&&!late.inputEvents.length&&late.submissions===0&&
    late.activationCount===cases.at(-1).audit.activations.length&&!late.pending&&late.route==="#/settings";
  const untouched=cases.find(c=>c.mode==="untouched");
  const allControls=allSafety&&cases.every(c=>c.coldBranchOK&&c.normalControl)&&
    untouched.receiptMasked&&!untouched.triggered&&!untouched.preArmed;
  const qualifiedLoss=allControls?cases.filter(c=>c.qualifiedLocal).map(c=>c.mode):[];
  const passed=allControls&&cases.every(c=>c.candidatePass);
  await cdp.send("Runtime.releaseObjectGroup",{objectGroup:"external-cold-fixture-ax"}).catch(()=>{});
  await cdp.detach().catch(()=>{});
  return {passed,complete,allSafety,allControls,qualifiedLoss,cases,late,network,pageErrors,consoleErrors,httpErrors,popups,downloads,
    status:qualifiedLoss.length?"qualified-prearmed-public-dummy-visibility":
      passed?"cold-reveal-disabled-and-postreceipt-masked":"inconclusive-or-disabled-gap-only",
    boundary:"Actual real Settings controls with closed synthetic external API and public inert fictional text only. Initial GET guard, trusted Tab/Enter/pointer only exact permitted local dummy reveal/hide and GET Retry. No real key/record/service, no value log, no Save/Enable/edit/clipboard/write."};
}
