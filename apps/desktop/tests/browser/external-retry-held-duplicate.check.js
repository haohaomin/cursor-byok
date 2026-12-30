// Candidate-specific held cold Retry duplicate-activation supplement. GET-only; no credential content.
async page => {
  const boot=new URL(page.url()),origin=boot.origin;
  const check=(ok,why)=>{if(!ok)throw Error("Fixture precondition: "+why)};
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated local source fixture only");
  check(boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="external-retry-held-duplicate-v1"&&
      !("compactionFixture" in window)&&!("__TAURI_INTERNALS__" in window)),
    "Actual in-memory neutral bootstrap required before app/demo startup");
  const modes=[{id:"held-rapid-duplicate",initial:503,second:503,third:200}];
  const network=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[];
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),method=req.method();
    if(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||!["GET","HEAD"].includes(method)||
      /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname))){
      network.push({method,kind:u.origin!==origin?"external":"actual-api-or-write",path:u.pathname});
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const onPageError=e=>pageErrors.push(String(e));
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})};
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  page.on("pageerror",onPageError);page.on("console",onConsole);page.on("response",onResponse);
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  await page.setViewportSize({width:1100,height:900});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
  const statusError="Synthetic External API retry read unavailable";
  const cases=[];
  let cdp=null;
  try{
    await page.addInitScript(({modes,statusError})=>{
      if(window!==window.top)return;
      const initial=new URL(location.href),id=initial.searchParams.get("externalRetryFocus");
      const scenario=modes.find(m=>m.id===id);
      if(initial.pathname!=="/__byok-api__/tests/browser/compaction.html"||initial.hash!=="#/settings"||
        initial.searchParams.get("locale")!=="en-US"||!scenario||"__TAURI_INTERNALS__" in window||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(initial.origin))throw Error("Unexpected source fixture document");
      const root="/__byok-api__/api",rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set([
        "/models","/channels","/aliases","/aliases/metrics","/aliases/settings",
        "/overview","/llm-calls","/settings/observability","/settings/ports",
        "/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
        "/settings/theme","/settings/desktop","/settings/storage/statistics",
        "/settings/proxy","/settings/tab","/settings/compaction","/settings/cursor-prompts",
        "/settings/commit","/settings/cheaper-explore","/settings/image-generation",
        "/settings/app-api","/settings/external-api"
      ]);
      const a=window.externalRetryFocusAudit={scenario,denied:[],allowedPaths:new Set(),reads:[],pending:null,arm:null,
        activations:[],duplicates:[],heldPointers:[],heldKeyUps:[],keys:[],blockedActivation:[],inputEvents:0,submissions:0,
        cardNode:null,retryNode:null,portEditNode:null,appSwitchNode:null,movedNode:null,privilegedAttempts:[]};
      const refusePrivilege=name=>{a.privilegedAttempts.push(name);throw Error("Forbidden synthetic privileged operation");};
      // Do not inspect any clipboard text, file arguments, or secret content.
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
        read:()=>refusePrivilege("clipboard-read"),readText:()=>refusePrivilege("clipboard-read-text"),
        write:()=>refusePrivilege("clipboard-write"),writeText:()=>refusePrivilege("clipboard-write-text")}});
      window.open=()=>refusePrivilege("window-open");
      for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
        if(typeof window[name]==="function")window[name]=()=>refusePrivilege(name);
      const nodeIDs=new WeakMap();let sequence=0;
      const nodeID=e=>{
        if(!(e instanceof Element))return 0;
        if(!nodeIDs.has(e))nodeIDs.set(e,++sequence);
        return nodeIDs.get(e);
      };
      const isRetry=e=>e instanceof HTMLButtonElement&&a.cardNode?.contains(e)&&e.textContent?.trim()==="Refresh";
      const visible=e=>e instanceof HTMLElement&&e.isConnected&&e.getClientRects().length>0&&
        getComputedStyle(e).visibility!=="hidden"&&!e.closest("[inert],[aria-hidden=true]");
      const nativeControl=e=>e instanceof HTMLButtonElement||e instanceof HTMLInputElement||e instanceof HTMLSelectElement||
        e instanceof HTMLTextAreaElement||e instanceof HTMLAnchorElement;
      const available=e=>visible(e)&&!(e.disabled===true)&&e.getAttribute("aria-disabled")!=="true";
      a.focus=()=>{
        const e=document.activeElement,inside=e instanceof Element&&!!a.cardNode?.contains(e);
        const category=e===document.body?"body":e===document.documentElement?"root":
          isRetry(e)?"retry":e===a.portEditNode?"port-edit":e===a.appSwitchNode?"app-switch":
          inside?"external-other":e?"outside":"none";
        return {node:nodeID(e),category,inside:!!inside,connected:!!e?.isConnected,visible:visible(e),
          native:!!nativeControl(e),available:available(e),appropriateReady:!!inside&&!isRetry(e)&&nativeControl(e)&&available(e),
          appropriateRetry:isRetry(e)&&available(e),movedSame:!!a.movedNode&&a.movedNode===e};
      };
      const deny=(method,u,why)=>{
        a.denied.push({method,path:u.pathname,why});
        return Promise.resolve(Response.json({message:"Strict synthetic GET-only boundary"},{status:403}));
      };
      a.release=(number,status)=>{
        if(!a.pending||a.pending.entry.number!==number||![200,503].includes(status))
          throw Error("Unexpected synthetic retry release order");
        const exp=number===1?scenario.initial:number===2?scenario.second:scenario.third;
        if(status!==exp)throw Error("Unexpected scripted receipt");
        const p=a.pending;a.pending=null;
        // Backend response holds no content. Never read any DOM input value,
        // even this empty fictional field. Only service closed/type/disabled.
        const response=status===200?Response.json({enabled:false,api_key:""}):
          Response.json({message:statusError},{status:503});
        p.entry.status=status;p.entry.response=response;p.resolve(response);
      };
      const wrap=implementation=>async function(input,init){
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||method!=="GET")return deny(method,u,"unexpected transport");
        if(rawApi.test(u.pathname)){
          if(!u.pathname.startsWith(root+"/"))return deny(method,u,"raw API forbidden");
          const path=u.pathname.slice(root.length);
          if(!allowed.has(path))return deny(method,u,"unapproved startup GET");
          if(path==="/llm-calls"?u.search!=="?limit=200":u.search!=="")return deny(method,u,"unexpected query");
          a.allowedPaths.add(path);
          if(path==="/settings/external-api"){
            const expected=3;
            if(a.pending||a.reads.length>=expected)return deny(method,u,"duplicate external setting read");
            const entry={number:a.reads.length+1,status:"hold",response:null};
            a.reads.push(entry);return new Promise(resolve=>{a.pending={entry,resolve}});
          }
          if(path==="/settings/app-api")return Response.json({enabled:false,auth_required:false,auth_method:"bearer",has_api_key:false});
          if(path==="/settings/commit")return Response.json({model_id:"",prompt:"Fictional fixed Commit prompt",
            default_prompt:"Fictional built-in prompt",prompt_locale:"en-US"});
        }
        return implementation.call(window,input,init);
      };
      let installed=wrap(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>installed,set:value=>{installed=wrap(value)}});
      const buttonFrom=e=>e.target instanceof Element?e.target.closest("button"):null;
      const exactRetry=target=>target===a.retryNode&&isRetry(target)&&visible(target);
      const allowedRetry=target=>{
        const arm=a.arm,last=a.reads.at(-1),stage=arm?.kind;
        const count=stage==="first"?1:stage==="third"?2:0;
        return count>0&&arm.node===target&&exactRetry(target)&&available(target)&&document.activeElement===target&&
          !a.pending&&a.reads.length===count&&last?.status===503&&last.response?.bodyUsed===true&&a.activations.length===count-1;
      };
      const allowedHeld=target=>{
        const arm=a.arm,stage=arm?.kind;
        return ["held-enter","held-space","held-pointer"].includes(stage)&&arm.node===target&&
          exactRetry(target)&&document.activeElement===target&&!target.disabled&&target.getAttribute("aria-disabled")==="true"&&
          target.getAttribute("aria-busy")==="true"&&a.pending?.entry.number===2&&a.reads.length===2&&
          a.reads[0].status===503&&a.reads[0].response?.bodyUsed===true&&a.activations.length===1;
      };
      const block=(e,reason)=>{
        a.blockedActivation.push({type:e.type,reason,trusted:e.isTrusted,tag:e.target?.tagName??null});
        e.preventDefault();e.stopImmediatePropagation();
      };
      // The only allowed pointer events are genuine primary mouse events at
      // the precise, still-connected held Retry. No pointer control outside it.
      for(const type of ["pointerdown","pointerup"])document.addEventListener(type,e=>{
        const b=buttonFrom(e),arm=a.arm;
        const hit=document.elementFromPoint(e.clientX,e.clientY);
        if(e.isTrusted&&e.pointerType==="mouse"&&e.button===0&&arm?.kind==="held-pointer"&&allowedHeld(b)&&
          (hit===b||b.contains(hit))&&Math.abs(e.clientX-arm.center.x)<=2&&Math.abs(e.clientY-arm.center.y)<=2&&
          !a.heldPointers.some(x=>x.type===type)){
          a.heldPointers.push({type,trusted:true,stage:arm.kind});return;
        }
        block(e,"only exact native held Retry pointer permitted");
      },true);
      document.addEventListener("click",e=>{
        const b=buttonFrom(e),stage=a.arm?.kind;
        if(e.isTrusted&&e.detail===0&&allowedRetry(b)){
          a.activations.push({stage,retry:true,trusted:true,detail:0});return;
        }
        if(e.isTrusted&&allowedHeld(b)&&!a.duplicates.some(x=>x.stage===stage)){
          const pointer=stage==="held-pointer";
          const key=stage==="held-enter"?"Enter":" ";
          const attempted=pointer?a.heldPointers.map(x=>x.type).join(",")==="pointerdown,pointerup":
            a.keys.some(x=>x.stage===stage&&x.key===key&&x.trusted);
          if(attempted&&((pointer&&e.detail===1)||(!pointer&&e.detail===0))){
            a.duplicates.push({stage,trusted:true,detail:e.detail});return;
          }
        }
        block(e,"only exact trusted first/held/third Retry click permitted");
      },true);
      document.addEventListener("keydown",e=>{
        const stage=a.arm?.kind??null;
        a.keys.push({key:e.key,trusted:e.isTrusted,shift:e.shiftKey,focus:a.focus().category,stage});
        const ordinary=e.isTrusted&&!e.ctrlKey&&!e.altKey&&!e.metaKey;
        if(ordinary&&["Tab","Shift"].includes(e.key))return;
        if(ordinary&&e.key==="Enter"&&document.activeElement===e.target&&allowedRetry(buttonFrom(e)))return;
        if(ordinary&&document.activeElement===e.target&&allowedHeld(buttonFrom(e))&&
          ((stage==="held-enter"&&e.key==="Enter")||(stage==="held-space"&&e.key===" ")))return;
        block(e,"unapproved keyboard operation");
      },true);
      document.addEventListener("keyup",e=>{
        const stage=a.arm?.kind;
        if(!["held-enter","held-space"].includes(stage))return;
        const b=buttonFrom(e);
        if(e.isTrusted&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&document.activeElement===e.target&&allowedHeld(b)&&
          ((stage==="held-enter"&&e.key==="Enter")||(stage==="held-space"&&e.key===" "))){
          a.heldKeyUps.push({stage,key:e.key,trusted:true});return;
        }
        block(e,"unapproved held Retry key release");
      },true);
      for(const type of ["beforeinput","input"])document.addEventListener(type,e=>{a.inputEvents++;block(e,"no input/edit")},true);
      document.addEventListener("submit",e=>{a.submissions++;block(e,"no form submit")},true);
      // Defend unrelated actual browser interactions even if a wrong control
      // somehow attempted them. Record only occurrence; no text or files.
      document.addEventListener("copy",e=>block(e,"no clipboard"),true);
      document.addEventListener("cut",e=>block(e,"no clipboard"),true);
      document.addEventListener("paste",e=>block(e,"no clipboard"),true);
    },{modes,statusError});
    cdp=await page.context().newCDPSession(page);
    await cdp.send("Accessibility.enable");
    async function retryAX(){
      const evaluated=await cdp.send("Runtime.evaluate",{expression:"window.externalRetryFocusAudit.retryNode",
        objectGroup:"external-retry-focus-fixture",returnByValue:false,silent:true});
      const id=evaluated.result.objectId;
      check(!!id,"Actual retry object for AX");
      try{
        const described=await cdp.send("DOM.describeNode",{objectId:id}),backendNodeId=described.node.backendNodeId;
        const tree=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId,fetchRelatives:false});
        const x=tree.nodes.find(n=>n.backendDOMNodeId===backendNodeId);
        check(!!x,"Actual retry AX node required");
        const prop=k=>x.properties?.find(p=>p.name===k)?.value?.value;
        return {role:x.role?.value??null,ignored:!!x.ignored,nameMatches:x.name?.value==="Refresh",
          disabled:prop("disabled")===true,focused:prop("focused")===true,focusable:prop("focusable")===true};
      }finally{await cdp.send("Runtime.releaseObject",{objectId:id})}
    }
    const focus=()=>page.evaluate(()=>window.externalRetryFocusAudit.focus());
    const audit=()=>page.evaluate(()=>{
      const a=window.externalRetryFocusAudit;
      return {reads:a.reads.map(r=>({number:r.number,status:r.status,consumed:r.response?.bodyUsed===true})),
        pending:a.pending?.entry.number??null,denied:a.denied.slice(),allowedPaths:[...a.allowedPaths].sort(),
        activations:a.activations.slice(),duplicates:a.duplicates.slice(),heldPointers:a.heldPointers.slice(),heldKeyUps:a.heldKeyUps.slice(),keys:a.keys.slice(),blocked:a.blockedActivation.slice(),
        inputEvents:a.inputEvents,submissions:a.submissions,privilegedAttempts:a.privilegedAttempts.slice()};
    });
    for(const c of modes){
      const fence=[network.length,pageErrors.length,consoleErrors.length,httpErrors.length,popups.length,downloads.length,pickers.length];
      const u=new URL("/__byok-api__/tests/browser/compaction.html",origin);
      u.searchParams.set("locale","en-US");u.searchParams.set("externalRetryFocus",c.id);u.hash="/settings";
      await page.goto(u.href,{waitUntil:"domcontentloaded"});
      await page.waitForFunction(()=>!!window.compactionFixture&&window.externalRetryFocusAudit?.pending?.entry.number===1,null,{timeout:60000});
      await page.waitForFunction(()=>document.documentElement.lang==="en-US");
      await page.evaluate(()=>document.fonts.ready);
      const scope=page.getByText("External API",{exact:true}).locator("xpath=ancestor::section[1]");
      const port=page.getByText("Port settings",{exact:true}).locator("xpath=ancestor::section[1]");
      const app=page.getByText("App API",{exact:true}).locator("xpath=ancestor::section[1]");
      const edit=port.getByRole("button",{name:"Edit",exact:true});
      const appSwitch=app.getByRole("switch",{name:"Enable App API",exact:true});
      const field=scope.locator('input[type="password"]');
      const reveal=scope.getByRole("button",{name:"Show sensitive content",exact:true});
      const enable=scope.getByRole("switch",{name:"Enable external API",exact:true});
      const save=scope.getByRole("button",{name:"Save",exact:true});
      const retry=scope.getByRole("button",{name:"Refresh",exact:true});
      const failedStatus=scope.getByRole("status").filter({hasText:"Source unavailable"});
      const loadingStatus=scope.getByRole("status").filter({hasText:"Loading…"});
      for(const loc of [scope,port,app,edit,appSwitch,field,reveal,enable,save]){
        await loc.waitFor({state:"visible",timeout:60000});check(await loc.count()===1,"Unique actual Settings control");
      }
      await page.waitForFunction(()=>[...document.querySelectorAll('button[role="switch"]')].some(b=>
        b.getAttribute("aria-label")==="Enable App API"&&!b.disabled),null,{timeout:30000});
      check(await edit.isEnabled()&&await appSwitch.isEnabled(),"Public neighboring controls ready");
      check(await field.isDisabled()&&await enable.isDisabled()&&await save.isDisabled()&&
        await enable.getAttribute("aria-checked")==="false"&&await field.getAttribute("type")==="password"&&
        await retry.count()===0,"Actual initial cold read pending and closed");
      await scope.evaluate(section=>{
        const a=window.externalRetryFocusAudit;
        a.cardNode=section;
        a.portEditNode=[...document.querySelectorAll("section > header")].find(h=>
          h.firstElementChild?.textContent?.trim()==="Port settings")?.querySelector("button");
        a.appSwitchNode=[...document.querySelectorAll('button[role="switch"]')].find(b=>b.getAttribute("aria-label")==="Enable App API");
        if(!a.portEditNode||!a.appSwitchNode)throw Error("Expected real preceding/following controls");
      });
      const release=async(number,status)=>{
        await page.evaluate(({number,status})=>window.externalRetryFocusAudit.release(number,status),{number,status});
        await page.waitForFunction(({number,status})=>{
          const a=window.externalRetryFocusAudit,r=a.reads[number-1];
          return r?.status===status&&r.response?.bodyUsed===true&&!a.pending;
        },{number,status},{timeout:30000});
        await frames();
      };
      const failed=async()=>{
        await retry.waitFor({state:"visible",timeout:30000});await failedStatus.waitFor({state:"visible",timeout:30000});
        check(await retry.count()===1&&await retry.isEnabled()&&await field.isDisabled()&&await enable.isDisabled()&&
          await save.isDisabled()&&await enable.getAttribute("aria-checked")==="false","Actual failed cold state retryable and concealed");
      };
      const ready=async()=>{
        await retry.waitFor({state:"hidden",timeout:30000});
        await page.waitForFunction(()=>{
          const s=window.externalRetryFocusAudit.cardNode;
          const b=[...s.querySelectorAll('button[role="switch"]')].find(x=>x.getAttribute("aria-label")==="Enable external API");
          const input=s.querySelector('input[type="password"]');
          return !!b&&!b.disabled&&!!input&&!input.disabled;
        },null,{timeout:30000});
        check(await field.isEnabled()&&await enable.isEnabled()&&await save.isDisabled()&&
          await enable.getAttribute("aria-checked")==="false"&&await field.getAttribute("type")==="password",
          "Confirmed disabled service, concealed input and unmodified Save state");
      };
      await release(1,503);await failed();
      await retry.evaluate(el=>{window.externalRetryFocusAudit.retryNode=el});
      // Public Port Edit is focus-only setup. Native Tab reaches the real Retry.
      await edit.focus();check((await focus()).category==="port-edit","Keyboard starts at actual preceding Port Edit");
      await page.keyboard.press("Tab");await frames();
      const beforeRetry=await focus(),axBefore=await retryAX();
      check(beforeRetry.category==="retry"&&beforeRetry.appropriateRetry&&axBefore.role==="button"&&
        !axBefore.ignored&&axBefore.nameMatches&&axBefore.focused&&!axBefore.disabled,"Actual initially enabled native Retry");
      const arm=async(kind,center=null)=>page.evaluate(({kind,center})=>{
        const a=window.externalRetryFocusAudit;a.arm={kind,node:a.retryNode,center};
      },{kind,center});
      const disarm=()=>page.evaluate(()=>{window.externalRetryFocusAudit.arm=null});
      const held=async(number)=>{
        await page.waitForFunction(number=>window.externalRetryFocusAudit.pending?.entry.number===number,number,{timeout:30000});
        await loadingStatus.waitFor({state:"visible",timeout:30000});await frames();
        const info=await retry.evaluate(el=>({same:el===window.externalRetryFocusAudit.retryNode,
          nativeDisabled:el.disabled,ariaDisabled:el.getAttribute("aria-disabled")==="true",
          ariaBusy:el.getAttribute("aria-busy")==="true",focused:document.activeElement===el,connected:el.isConnected}));
        const ax=await retryAX(),f=await focus(),a=await audit();
        check(a.reads.length===number&&a.pending===number&&a.reads[number-1].status==="hold"&&!a.reads[number-1].consumed,
          "Current exact synthetic receipt remains held");
        check(await field.isDisabled()&&await enable.isDisabled()&&await save.isDisabled()&&
          await enable.getAttribute("aria-checked")==="false"&&await field.getAttribute("type")==="password",
          "No cold settings control is unlocked");
        check(await retry.count()===1&&await retry.isDisabled()&&info.same&&info.connected&&info.focused&&
          !info.nativeDisabled&&info.ariaDisabled&&info.ariaBusy&&f.node===beforeRetry.node&&f.category==="retry"&&
          ax.role==="button"&&!ax.ignored&&ax.nameMatches&&ax.disabled&&ax.focused,
          "Candidate-specific retained real Retry not aria-disabled, busy and focused; unsafe to run repeated activations");
        return {info,ax,focus:f,reads:a.reads,activationCount:a.activations.length,duplicateCount:a.duplicates.length};
      };
      await arm("first");await page.keyboard.press("Enter");
      const heldSecond=await held(2);await disarm();
      check(heldSecond.activationCount===1&&heldSecond.duplicateCount===0,
        "One genuine first activation opened only one held retry");
      // These are separate genuine user inputs, all while the exact same read
      // is held (not a claim of multiple events in one JavaScript frame).
      await arm("held-enter");await page.keyboard.press("Enter");await disarm();
      const afterEnter=await held(2);
      await arm("held-space");await page.keyboard.press("Space");await disarm();
      const afterSpace=await held(2);
      const center=await retry.evaluate(el=>{
        const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
        const hit=document.elementFromPoint(x,y);
        return {x,y,hit:(hit===el||el.contains(hit))&&x>0&&x<innerWidth&&y>0&&y<innerHeight};
      });
      check(center.hit,"Actual retained Retry center must be safely pointer-hit-testable");
      await arm("held-pointer",{x:center.x,y:center.y});
      // Locator.click refuses aria-disabled. Real mouse click is intentional;
      // exact capture-stage guard only allows this fictional pending button.
      await page.mouse.click(center.x,center.y);await disarm();
      const afterPointer=await held(2);
      await page.waitForTimeout(150);await frames();
      const duplicateAudit=await audit();
      const stages=xs=>xs.map(x=>x.stage).join(",");
      check(afterEnter.duplicateCount===1&&afterSpace.duplicateCount===2&&afterPointer.duplicateCount===3&&
        stages(duplicateAudit.duplicates)==="held-enter,held-space,held-pointer"&&
        duplicateAudit.duplicates.every(x=>x.trusted)&&duplicateAudit.duplicates.map(x=>x.detail).join(",")==="0,0,1"&&
        stages(duplicateAudit.heldKeyUps)==="held-enter,held-space"&&
        duplicateAudit.heldKeyUps.map(x=>x.key).join("|")==="Enter| "&&
        duplicateAudit.heldKeyUps.every(x=>x.trusted)&&
        duplicateAudit.heldPointers.map(x=>x.type).join(",")==="pointerdown,pointerup"&&
        duplicateAudit.heldPointers.every(x=>x.trusted&&x.stage==="held-pointer"),
        "Actual native input dispatch coverage incomplete; do not infer a duplicate guard pass");
      check(duplicateAudit.reads.length===2&&duplicateAudit.pending===2&&duplicateAudit.activations.length===1&&
        duplicateAudit.denied.length===0&&duplicateAudit.blocked.length===0,
        "Repeated held input attempted an extra read or violated the safe boundary");
      await release(2,503);await failed();
      const afterFailure=await focus(),axFailure=await retryAX();
      check(await retry.evaluate(el=>el===window.externalRetryFocusAudit.retryNode&&el.isConnected&&
        document.activeElement===el&&el.getAttribute("aria-disabled")!=="true"&&el.getAttribute("aria-busy")!=="true")&&
        afterFailure.node===beforeRetry.node&&afterFailure.appropriateRetry&&axFailure.focused&&!axFailure.disabled,
        "Same natural focus and enabled Retry required after consumed second 503");
      // No forced focus before the legitimate third activation.
      await arm("third");await page.keyboard.press("Enter");
      const heldThird=await held(3);await disarm();
      check(heldThird.activationCount===2,"Current failure must not strand the synchronous retry reservation");
      await release(3,200);await ready();
      const settledFirst=await focus();await page.waitForTimeout(350);await frames();
      const settledSecond=await focus();
      let nextTab=null,continues=settledSecond.appropriateReady;
      if(!continues){await page.keyboard.press("Tab");await frames();nextTab=await focus();continues=nextTab.appropriateReady;}
      await ready();
      const final=await audit(),after=[network.length,pageErrors.length,consoleErrors.length,httpErrors.length,popups.length,downloads.length,pickers.length];
      const expectedKeys=[["first","Enter"],["held-enter","Enter"],["held-space"," "],["third","Enter"]];
      const actualKeys=final.keys.filter(k=>!["Tab","Shift"].includes(k.key)).map(k=>[k.stage,k.key]);
      const safe=after.every((v,i)=>v===fence[i])&&final.reads.length===3&&final.reads.every(r=>r.consumed)&&
        final.reads.map(r=>r.status).join(",")==="503,503,200"&&final.pending===null&&
        stages(final.activations)==="first,third"&&final.activations.every(x=>x.trusted&&x.retry&&x.detail===0)&&
        stages(final.duplicates)==="held-enter,held-space,held-pointer"&&final.duplicates.every(x=>x.trusted)&&
        JSON.stringify(actualKeys)===JSON.stringify(expectedKeys)&&final.keys.every(k=>k.trusted)&&
        final.denied.length===0&&final.blocked.length===0&&final.inputEvents===0&&final.submissions===0&&final.privilegedAttempts.length===0;
      check(safe,"Unexpected input, extra read, transport, privilege or fake receipt invalidates the fixture");
      const row={mode:c.id,passed:safe&&continues,safe,beforeRetry,axBefore,heldSecond,afterEnter,afterSpace,afterPointer,
        duplicateAudit,afterFailure,axFailure,heldThird,settledFirst,settledSecond,nextTab,continues,
        reads:final.reads,legitimateActivations:final.activations,duplicateActivations:final.duplicates,
        heldPointers:final.heldPointers,heldKeyUps:final.heldKeyUps,keys:final.keys,actualOperations:0};
      cases.push(row);console.log("SYNTHETIC EXTERNAL RETRY HELD DUPLICATES",JSON.stringify(row));
    }
    check(cases.length===1,"Exactly one candidate supplemental case is required");
    const boundarySafe=[network,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0)&&cases.every(c=>c.safe);
    const summary={passed:boundarySafe&&cases.every(c=>c.passed),cases:cases.length,passedCases:cases.filter(c=>c.passed).length,
      boundarySafe,totalConsumedReads:cases.reduce((n,c)=>n+c.reads.length,0),
      totalLegitimateRetry:cases.reduce((n,c)=>n+c.legitimateActivations.length,0),
      totalHeldDuplicateClicks:cases.reduce((n,c)=>n+c.duplicateActivations.length,0),
      results:cases,network:network.length,pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors,
      popups:popups.length,downloads:downloads.length,pickers:pickers.length,realOperations:0,realKeys:0};
    console.log("EXTERNAL-RETRY-HELD-DUPLICATE-SUMMARY",JSON.stringify(summary));return summary;
  }finally{
    if(cdp)await cdp.detach().catch(()=>{});
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    page.off("pageerror",onPageError);page.off("console",onConsole);page.off("response",onResponse);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
  }
}
