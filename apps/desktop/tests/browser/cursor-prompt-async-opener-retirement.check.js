// Independent pending-focus retirement supplement derived from frozen V2. Actual trusted blank pointer and native Tab/Shift+Tab, never save.
async page=>{
  const check=(ok,why)=>{if(!ok)throw Error("Fixture precondition: "+why)};
  const initial=new URL(page.url()),origin=initial.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&initial.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="cursor-prompt-async-opener-retirement-v1"),"Exact neutral isolated bootstrap");
  const modes=[
    {tag:"held-owned-cancel",target:true,cancel:true},
    {tag:"held-blank-cancel",control:true,cancel:true,blank:true},
    {tag:"held-native-tab-cancel",control:true,cancel:true,nativeTab:"Tab"},
    {tag:"held-native-shift-tab-cancel",control:true,cancel:true,nativeTab:"Shift+Tab"}
  ];
  const raw=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[],requestFailures=[],results=[];
  const onError=()=>pageErrors.push(true),onConsole=m=>{if(m.type()==="error")consoleErrors.push(true)};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})};
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})},onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true),onFail=r=>requestFailures.push({method:r.method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText??null});
  page.on("pageerror",onError);page.on("console",onConsole);page.on("response",onResponse);
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);page.on("requestfailed",onFail);
  const guard=route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    if(m!=="GET"||(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      raw.push({method:m,path:u.pathname,external:u.origin!==origin});return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  await page.addInitScript(modeNames=>{
    if(window!==window.top)return;
    const u0=new URL(location.href),tag=u0.searchParams.get("promptFocus");
    if(u0.pathname!=="/__byok-api__/tests/browser/cursor-prompts.html"||u0.hash!=="#/calls"||
      u0.searchParams.get("locale")!=="zh-CN"||!modeNames.includes(tag)||"__TAURI_INTERNALS__" in window)
      throw Error("Unexpected non-synthetic prompt route");
    const b=window.promptAsyncFocusBoundary={tag,bootTime:performance.timeOrigin,denied:[],blocked:[],fetchAssignments:0,commitReads:[],
      openCalls:0,clipboardCalls:0,fileCalls:0,ready:false,clicks:[],openArm:false,cancelArm:false,awayArm:false,
      blankArm:false,tabArm:null,tabUp:null,pointerTrace:[],tabTrace:[]};
    const prefix="/__byok-api__/api",rawAPI=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
    const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
      "/settings/observability","/settings/ports","/settings/token-pricing","/settings/pricing","/settings/model-pricing",
      "/harness/cursor/status","/plugins","/plugins/runtime","/settings/theme","/settings/desktop","/settings/commit",
      "/settings/tab","/settings/proxy","/settings/external-api","/settings/app-api","/settings/cursor-prompts",
      "/settings/compaction","/settings/compaction/prompt-files","/settings/image-generation","/settings/storage/statistics","/settings/cheaper-explore"]);
    const reject=(m,u,why)=>{b.denied.push({method:m,path:u.pathname,why});return Promise.resolve(Response.json({message:"Strict synthetic GET-only prompt focus fixture"},{status:403}))};
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||m!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))return reject(m,u,"transport");
      if(rawAPI.test(u.pathname)){
        if(!u.pathname.startsWith(prefix+"/"))return reject(m,u,"raw API");
        const path=u.pathname.slice(prefix.length);
        if(!allowed.has(path))return reject(m,u,"unknown read/operation");
        if(path==="/llm-calls"?u.search!=="?limit=200":path!=="/overview"&&!!u.search)return reject(m,u,"query");
        if(path==="/settings/commit"){
          const response=Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:"zh-CN",default_prompt:"FIXTURE ONLY"});
          const receipt={parseCount:0,parsed:null,consumed:false};
          b.commitReads.push(receipt);
          for(const kind of ["json","text"]){
            const parse=response[kind].bind(response);
            response[kind]=async(...args)=>{receipt.parseCount++;const data=await parse(...args);receipt.parsed=kind;receipt.consumed=response.bodyUsed;return data};
          }
          return Promise.resolve(response);
        }
      }
      return fn.call(window,input,init);
    };
    let current=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>current,set:fn=>{b.fetchAssignments++;current=wrap(fn)}});
    const stop=(e,why)=>{b.blocked.push({kind:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("keydown",e=>{
      if(e.key==="Tab"&&b.tabArm!==null){
        const f=window.promptAsyncFocusFixture,wanted=b.tabArm;
        if(!(b.ready&&e.isTrusted&&f?.pending&&f?.mode.nativeTab===wanted&&e.shiftKey===(wanted==="Shift+Tab")&&
          !e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.repeat&&document.activeElement===document.body)){
          stop(e,"Unqualified actual pending Tab");return;
        }
        b.tabArm=null;b.tabUp=wanted;b.tabTrace.push({phase:"down",direction:wanted,trusted:true,bodyBefore:true});
      }
      if(e.key==="Enter"||e.key===" "){
        const f=window.promptAsyncFocusFixture,el=e.target;
        if(!(b.ready&&e.isTrusted&&e.key==="Enter"&&el===document.activeElement&&
          ((b.openArm&&el===f?.opener)||(b.awayArm&&el===f?.awayLink))))stop(e,"unauthorized keyboard activation");
      }
      if(e.key==="Escape"){
        const f=window.promptAsyncFocusFixture;
        if(!(b.ready&&e.isTrusted&&f?.escapeArmed&&document.activeElement?.closest('[role="dialog"]')))
          stop(e,"unauthorized Escape");
        else f.escapeArmed=false;
      }
    },true);
    document.addEventListener("keyup",e=>{
      if(e.key!=="Tab"||b.tabUp===null)return;
      const wanted=b.tabUp;
      if(!(e.isTrusted&&e.shiftKey===(wanted==="Shift+Tab"))){stop(e,"Invalid actual pending Tab release");return;}
      b.tabUp=null;b.tabTrace.push({phase:"up",direction:wanted,trusted:true});
    },true);
    for(const phase of ["pointerdown","pointerup"])document.addEventListener(phase,e=>{
      const f=window.promptAsyncFocusFixture;
      const buttonState=phase==="pointerdown"?1:0;
      const native=b.ready&&e.isTrusted&&e.button===0&&e.buttons===buttonState&&e.pointerType==="mouse";
      if(native&&b.blankArm&&f?.mode.blank&&f.pending&&e.target===f.blankHeader){
        b.pointerTrace.push({phase,kind:"blank",trusted:true,actualHeader:true});return;
      }
      if(native&&b.cancelArm&&f?.cancelButton?.contains(e.target)&&!f.cancelButton.disabled&&!f.pending){
        b.pointerTrace.push({phase,kind:"cancel",trusted:true,actualButton:true});return;
      }
      stop(e,"Unauthorized actual pointer action");
    },true);
    document.addEventListener("click",e=>{
      const f=window.promptAsyncFocusFixture;
      if(b.ready&&e.isTrusted&&b.blankArm&&f?.mode.blank&&f.pending&&e.target===f.blankHeader&&e.detail>0){
        b.blankArm=false;b.clicks.push({kind:"blank",trusted:true,detail:e.detail});return;
      }
      const el=e.target instanceof Element?e.target.closest("button,a,[role=button],[role=switch],[role=menuitem]"):null;
      if(!el){if(e.isTrusted&&e.detail>0)stop(e,"Unarmed non-control click");return;}
      if(!(b.ready&&e.isTrusted))return stop(e,"unauthorized click");
      if(b.openArm&&el===f?.opener&&!el.disabled&&e.detail===0&&document.activeElement===el){
        b.openArm=false;f.openClicked=true;b.clicks.push({kind:"open",trusted:true,detail:e.detail});return;
      }
      if(b.awayArm&&el===f?.awayLink&&e.detail===0&&document.activeElement===el){
        b.awayArm=false;b.clicks.push({kind:"away",trusted:true,detail:e.detail});return;
      }
      if(b.cancelArm&&el===f?.cancelButton&&!el.disabled&&e.detail>0){
        b.cancelArm=false;b.clicks.push({kind:"cancel",trusted:true,detail:e.detail});return;
      }
      stop(e,"unauthorized actual actionable click");
    },true);
    for(const kind of ["input","change","submit"])document.addEventListener(kind,e=>stop(e,"No user draft change or submit"),true);
    window.open=()=>{b.openCalls++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{b.clipboardCalls++;throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])Object.defineProperty(window,k,{configurable:true,value:async()=>{b.fileCalls++;throw Error("No picker")}});
    const click=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.fileCalls++;return}return click.apply(this,args)};
  },modes.map(m=>m.tag));
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const safe=()=>[raw,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,requestFailures].every(a=>a.length===0);
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const audit=()=>page.evaluate(()=>{
    const b=window.promptAsyncFocusBoundary,f=window.promptAsyncFocusFixture;
    return {denied:b.denied,blocked:b.blocked,clicks:b.clicks,openCalls:b.openCalls,clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls,
      openArm:b.openArm,cancelArm:b.cancelArm,awayArm:b.awayArm,escapeArmed:f.escapeArmed,
      blankArm:b.blankArm,tabArm:b.tabArm,tabUp:b.tabUp,pointerTrace:b.pointerTrace,tabTrace:b.tabTrace,
      initialReads:f.initialReads.map(x=>({...x})),commitReads:b.commitReads.map(x=>({...x})),explicit:f.explicit?{...f.explicit}:null,pending:!!f.pending,
      fixtureUnchanged:JSON.stringify(window.promptFixture.settings)===f.originalSettings&&JSON.stringify(window.promptFixture.defaults)===f.originalDefaults,
      writes:window.promptFixture.saves.length,route:location.hash};
  });
  const cleanAudit=a=>!a.denied.length&&!a.blocked.length&&!a.openCalls&&!a.clipboardCalls&&!a.fileCalls&&a.fixtureUnchanged&&a.writes===0;
  const focus=()=>page.evaluate(()=>{
    const f=window.promptAsyncFocusFixture,a=document.activeElement;
    let kind="outside";
    if(a===f.opener)kind="opener";else if(a===f.previous)kind="previous";else if(a===f.next)kind="next";
    else if(a===f.intentional)kind="intentional";else if(a===document.body||a===document.documentElement||!a)kind="body";
    else if(a.closest('[role="dialog"]'))kind="dialog";else if(a===f.awayLink)kind="away-link";
    return {kind,tag:a?.tagName??null,insideSettings:!!a?.closest("main")&&location.hash==="#/settings",route:location.hash};
  });
  const local=s=>["opener","previous","next"].includes(s.kind)&&s.route==="#/settings";
  const pressTab=async key=>{await page.keyboard.press(key);await frames();return {direction:key,...await focus()}};
  const checkGeometry=async opener=>{
    // Observe focus BEFORE geometry recovery. Scrolling is not focusing;
    // real unchanged original button must be enabled, visible and center-hit.
    const before=await focus();
    await page.evaluate(()=>{window.promptAsyncFocusFixture.geometryFocus=document.activeElement});
    await opener.scrollIntoViewIfNeeded();await frames();
    const read=()=>opener.evaluate(b=>{
      const f=window.promptAsyncFocusFixture,r=b.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2,hit=document.elementFromPoint(x,y);
      return {same:b===f.opener,connected:b.isConnected,enabled:!b.disabled,visible:r.width>0&&r.height>0,x,y,hit:!!hit&&b.contains(hit),
        label:b.textContent.trim(),expectedLabel:f.mode.sync?"提示词设置":"编辑提示词",neighborsCurrent:[f.previous,f.next].every(n=>!!n?.isConnected&&!n.matches(":disabled")&&!n.closest("[inert],[hidden]"))};
    });
    let first=await read(),waited=false;
    if(!first.hit&&first.same&&first.enabled&&first.visible){
      // Never clear a legitimate expected read-error toast; only await
      // natural dismissal and the exact same original center hit.
      const expected=await page.evaluate(({x,y})=>{
        const h=document.elementFromPoint(x,y)?.closest('[role="status"]'),region=h?.parentElement;
        return !!h&&h.textContent.trim()==="Synthetic current prompt read failed"&&region?.parentElement===document.body&&
          region.getAttribute("aria-live")==="polite"&&getComputedStyle(region).position==="fixed";
      },first);
      if(expected){
        await page.waitForFunction(()=>![...document.querySelectorAll('[role="status"]')].some(x=>x.textContent.trim()==="Synthetic current prompt read failed"),null,{timeout:6500});
        await frames();first=await read();waited=true;
      }
    }
    await frames();const second=await read(),after=await focus();
    check([first,second].every(x=>x.same&&x.connected&&x.enabled&&x.visible&&x.hit&&x.label===x.expectedLabel&&x.neighborsCurrent),
      "Exact same enabled reachable opener + natural local neighbors must exist at observation");
    check(equal(before,after)&&await page.evaluate(()=>window.promptAsyncFocusFixture.geometryFocus===document.activeElement),"Geometry observation changed actual focus node");
    return {first,second,waited,before,after};
  };
  async function continuity(opener){
    const samples=[];for(let i=0;i<3;i++){await frames();samples.push(await focus())}
    const current=samples.at(-1),geometry=await checkGeometry(opener);
    const steps=[];
    if(local(current))return {healthy:true,qualified:false,samples,steps,geometry,exact:current.kind==="opener"};
    let recovered=false;
    for(let i=0;i<2&&!recovered;i++){const s=await pressTab("Tab");steps.push(s);recovered=local(s)}
    if(!recovered)for(let i=0;i<2&&!recovered;i++){const s=await pressTab("Shift+Tab");steps.push(s);recovered=local(s)}
    const sustainedOutside=samples.every(s=>!local(s)&&s.route==="#/settings");
    const bothConcrete=["Tab","Shift+Tab"].every(k=>steps.some(s=>s.direction===k&&["outside","away-link"].includes(s.kind)&&s.route==="#/settings"));
    const qualified=sustainedOutside&&!recovered&&bothConcrete&&steps.every(s=>!local(s)&&s.kind!=="dialog"&&s.route==="#/settings");
    return {healthy:recovered,qualified,samples,steps,geometry,exact:false,bothConcrete,sustainedOutside};
  }
  try{
    for(const mode of modes){
      const entry=new URL("/__byok-api__/tests/browser/cursor-prompts.html",origin);
      entry.searchParams.set("locale","zh-CN");entry.searchParams.set("promptFocus",mode.tag);entry.hash="/calls";
      await page.setViewportSize({width:1100,height:760});
      await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(async()=>{
        if(!window.promptFixture)return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        const s=appStore.getSnapshot();return !s.busy&&s.callsRead==="ready"&&s.calls.some(c=>c.call_id==="mock-call-001");
      },null,{timeout:30000});
      await frames();
      await page.evaluate(mode=>{
        const b=window.promptAsyncFocusBoundary,old=window.promptFixture,prior=window.fetch.bind(window);
        if(!b||!old||b.tag!==mode.tag||b.bootTime!==performance.timeOrigin||b.denied.length||b.blocked.length||b.fetchAssignments<2||
          old.saves.length||window.promptAsyncFocusFixture||"__TAURI_INTERNALS__" in window)throw Error("Fresh read-only fixture startup");
        const settings={enabled:false,common_prefix:"",modes:{}};
        const defaults=Object.fromEntries(["agent","ask","plan","debug","multitask","subagent","compaction"].map(k=>[k,"Fictional "+k+" focus marker"]));
        const f=window.promptAsyncFocusFixture={mode,initialReads:[],explicit:null,pending:null,openClicked:false,escapeArmed:false,
          originalSettings:JSON.stringify(old.settings),originalDefaults:JSON.stringify(old.defaults)};
        const response=()=>Response.json({settings,defaults,max_document_bytes:65536});
        const track=(res,entry)=>{
          for(const kind of ["json","text"]){const parse=res[kind].bind(res);res[kind]=async(...args)=>{entry.parseCount++;const data=await parse(...args);entry.parsed=kind;entry.consumed=res.bodyUsed;return data}}
          return res;
        };
        window.fetch=(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
          const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(u.origin!==location.origin||m!=="GET")throw Error("Unexpected transport wrapper");
          if(u.pathname!=="/__byok-api__/api/settings/cursor-prompts")return prior(input,init);
          if(u.search)throw Error("Unexpected prompt read query");
          const entry={status:200,held:false,parseCount:0,parsed:null,consumed:false,released:false};
          if(!f.openClicked){
            f.initialReads.push(entry);entry.released=true;return Promise.resolve(track(response(),entry));
          }
          if(mode.sync)throw Error("Synchronous Commit control must not issue an explicit Cursor prompt read");
          if(f.explicit||f.pending)throw Error("Unarmed duplicate explicit prompt read");
          f.explicit=entry;
          if(mode.immediate){entry.released=true;return Promise.resolve(track(response(),entry))}
          entry.held=true;entry.status="held";return new Promise(resolve=>{f.pending={resolve,entry}});
        };
        f.release=()=>{
          if(!f.pending)throw Error("No held fictional read");
          const {resolve,entry}=f.pending;f.pending=null;entry.released=true;entry.status=mode.failure?503:200;
          resolve(track(mode.failure?Response.json({message:"Synthetic current prompt read failed"},{status:503}):response(),entry));
        };
        b.ready=true;location.hash="/settings";
      },mode);
      const openerLabel=mode.sync?"提示词设置":"编辑提示词",dialogLabel=mode.sync?"提示词设置":"Cursor 模式提示词";
      const opener=page.getByRole("button",{name:openerLabel,exact:true});
      const dialog=page.getByRole("dialog",{name:dialogLabel,exact:true});
      const field=dialog.getByRole("textbox",{name:mode.sync?"提交信息提示词":"模式提示词内容",exact:true});
      await opener.waitFor({state:"visible",timeout:60000});
      await page.waitForFunction(()=>{const f=window.promptAsyncFocusFixture;return f.initialReads.length>0&&f.initialReads.every(x=>x.released&&x.consumed&&x.parsed==="json"&&x.parseCount===1)});
      if(mode.sync)await page.waitForFunction(()=>{const b=window.promptAsyncFocusBoundary;return b.commitReads.length===1&&b.commitReads[0].parseCount===1&&b.commitReads[0].parsed==="json"&&b.commitReads[0].consumed});
      check(await opener.count()===1&&await opener.isEnabled(),"Actual unique current prompt opener ready");
      await opener.evaluate(el=>{const f=window.promptAsyncFocusFixture;if(!el.closest("main")||el.disabled)throw Error("Invalid prompt opener");f.opener=el;});
      await opener.scrollIntoViewIfNeeded();await opener.focus();check((await focus()).kind==="opener","Actual initial keyboard starting control");
      // Establish real preceding and following native stops before activation.
      await page.keyboard.press("Shift+Tab");await frames();
      await page.evaluate(()=>{const a=document.activeElement,f=window.promptAsyncFocusFixture;if(!a||a===document.body||a===f.opener||!a.closest("main"))throw Error("No real previous local focus");f.previous=a});
      await page.keyboard.press("Tab");await frames();check((await focus()).kind==="opener","Real Tab enters exact opener");
      await page.keyboard.press("Tab");await frames();
      await page.evaluate(()=>{const a=document.activeElement,f=window.promptAsyncFocusFixture;if(!a||a===document.body||a===f.opener||!a.closest("main"))throw Error("No real following local focus");f.next=a});
      await page.keyboard.press("Shift+Tab");await frames();check((await focus()).kind==="opener","Real Shift+Tab returns to opener");
      await checkGeometry(opener);
      const beforeOpenAudit=await audit();
      if(mode.sync)check(cleanAudit(beforeOpenAudit)&&beforeOpenAudit.commitReads.length===1&&beforeOpenAudit.commitReads[0].consumed&&beforeOpenAudit.commitReads[0].parseCount===1&&!beforeOpenAudit.explicit&&!beforeOpenAudit.pending,"Accepted fictional Commit view before synchronous opener");
      await page.evaluate(()=>{window.promptAsyncFocusBoundary.openArm=true});
      await page.keyboard.press("Enter");
      if(!mode.sync)await page.waitForFunction(()=>!!window.promptAsyncFocusFixture.explicit);
      let held=null,away=null,intention=null,retirement=null;
      if(!mode.immediate&&!mode.sync){
        // Chromium can commit the disabled attribute before native blur runs.
        // Keep the read pending and wait for both conditions on the same opener.
        await page.waitForFunction(()=>{
          const f=window.promptAsyncFocusFixture;
          return !!f.pending&&f.opener.isConnected&&f.opener.disabled&&document.activeElement===document.body;
        });
        check(!await dialog.isVisible(),"No editor before explicit accepted held receipt");
        const a=await audit();check(cleanAudit(a)&&a.pending&&a.explicit.held&&!a.explicit.released&&!a.explicit.consumed&&a.explicit.parseCount===0,"Actual held read and native disabled opener");
        held={focus:await focus(),openerDisabled:true};
        check(held.focus.kind==="body"&&held.focus.route==="#/settings","Actual native disabled opener must leave neutral BODY in this supplement");
        if(mode.blank){
          // The real current card header has title and button separated by
          // empty flex space. Only a genuine non-actionable header hit is armed.
          const point=await page.evaluate(()=>{
            const f=window.promptAsyncFocusFixture,b=window.promptAsyncFocusBoundary,button=f.opener,header=button?.parentElement;
            if(!header||header.tagName!=="HEADER"||header.children.length!==2||!header.closest("section")||!header.closest("main")||
              header.matches("[tabindex],button,a,input,select,textarea,[contenteditable],[role]")||header.children[0].textContent.trim()!=="Cursor 模式提示词"||header.children[1]!==button)
              throw Error("No exact actual noninteractive prompt card header");
            const title=header.children[0],t=title.getBoundingClientRect(),o=button.getBoundingClientRect(),h=header.getBoundingClientRect();
            const left=t.right,right=o.left,x=(left+right)/2,y=(h.top+h.bottom)/2;
            if(right-left<20||h.height<10||x<1||x>=innerWidth-1||y<1||y>=innerHeight-1||document.elementFromPoint(x,y)!==header||
              !button.disabled||document.activeElement!==document.body||!f.pending||b.blankArm)
              throw Error("No visible, hit-tested blank region between real title and disabled opener");
            f.blankHeader=header;b.blankArm=true;
            return {x,y,gap:right-left,hitExact:true,nonInteractive:true,bodyBefore:true};
          });
          await page.mouse.click(point.x,point.y);await frames();
          const after=await focus(),a=await audit();
          check(after.kind==="body"&&after.route==="#/settings"&&a.pending&&!a.blankArm&&
            equal(a.pointerTrace.map(x=>[x.phase,x.kind,x.trusted]),[["pointerdown","blank",true],["pointerup","blank",true]])&&
            a.clicks.at(-1)?.kind==="blank"&&a.clicks.at(-1)?.trusted===true&&cleanAudit(a),
            "Actual trusted blank pointer must retire intent without activating anything and leave BODY");
          await page.evaluate(()=>{window.promptAsyncFocusFixture.retiredTarget=document.activeElement});
          retirement={kind:"blank",point,after,actualNeutral:true};
        }else if(mode.nativeTab){
          await page.evaluate(direction=>{const b=window.promptAsyncFocusBoundary,f=window.promptAsyncFocusFixture;
            if(!f.pending||!f.opener.disabled||document.activeElement!==document.body||b.tabArm!==null)throw Error("Native Tab starting state not real");
            b.tabArm=direction;
          },mode.nativeTab);
          await page.keyboard.press(mode.nativeTab);await frames();
          const after=await focus(),a=await audit();
          check(after.route==="#/settings"&&!["opener","dialog"].includes(after.kind)&&a.pending&&a.tabArm===null&&a.tabUp===null&&
            equal(a.tabTrace,[{phase:"down",direction:mode.nativeTab,trusted:true,bodyBefore:true},{phase:"up",direction:mode.nativeTab,trusted:true}])&&cleanAudit(a),
            "One actual trusted Tab/release while original native opener disabled");
          const actual=await page.evaluate(()=>{
            const f=window.promptAsyncFocusFixture,a=document.activeElement;
            if(!a||!a.isConnected||a===f.opener||a.closest('[role="dialog"]')||a.matches(":disabled"))throw Error("Invalid actual Tab focus");
            const neutral=a===document.body||a===document.documentElement;
            f.retiredTarget=a;
            if(!neutral)f.intentional=a;
            return {neutral,tag:a.tagName};
          });
          retirement={kind:"native-tab",direction:mode.nativeTab,after,actualNeutral:actual.neutral,actualTag:actual.tag};
        }else if(mode.away){
          const nav=page.locator('nav a[href="#/harness/cursor"]');await nav.waitFor();check(await nav.count()===1,"Exact safe deliberate navigation link");
          await nav.evaluate(el=>{window.promptAsyncFocusFixture.awayLink=el;window.promptAsyncFocusBoundary.awayArm=true});
          await nav.focus();await page.keyboard.press("Enter");await page.waitForURL(u=>u.hash==="#/harness/cursor");await frames();
          await page.evaluate(()=>{const f=window.promptAsyncFocusFixture,a=document.activeElement;
            if(!a||a===document.body||!a.isConnected||a.closest('[role="dialog"]')||a!==f.awayLink)throw Error("No actual intentional route-link focus after navigation");
            f.awayFocus=a;});
          away={before:await focus()};
        }else if(mode.intentional){
          // Explicit deliberate movement, never used to repair failed continuity.
          await page.evaluate(()=>window.promptAsyncFocusFixture.next.focus({preventScroll:true}));
          await page.keyboard.press("Tab");await frames();
          await page.evaluate(()=>{const f=window.promptAsyncFocusFixture,a=document.activeElement;
            if(!a||a===document.body||a===f.opener||!a.closest("main")||a.matches(":disabled"))throw Error("No actual independent native focus");
            f.intentional=a;});
          intention={before:await focus()};
        }
        await page.evaluate(()=>window.promptAsyncFocusFixture.release());
      }
      if(!mode.sync)await page.waitForFunction(status=>{const a=window.promptAsyncFocusFixture.explicit;return a.status===status&&a.released&&a.consumed&&a.parseCount===1&&a.parsed===(status===503?"text":"json")},mode.failure?503:200);
      let outcome;
      if(mode.away){
        await frames();await frames();
        const sameFocus=await page.evaluate(()=>window.promptAsyncFocusFixture.awayFocus===document.activeElement);
        const route=new URL(page.url()).hash;
        outcome={healthy:route==="#/harness/cursor"&&!await dialog.isVisible()&&sameFocus,qualified:false,sameFocus,route,after:await focus()};
      }else if(mode.failure){
        await page.getByText("Synthetic current prompt read failed",{exact:true}).waitFor({state:"visible"});
        await opener.waitFor({state:"visible"});check(!await dialog.isVisible()&&await opener.isEnabled(),"Failed read must re-enable exact opener without opening editor");
        outcome=await continuity(opener);
      }else{
        await dialog.waitFor({state:"visible"});
        await field.waitFor();check(await field.inputValue()===(mode.sync?"FIXTURE ONLY":"Fictional agent focus marker"),"Actual accepted synthetic editor marker");
        await frames();check((await focus()).kind==="dialog","Actual modal received focus");
        if(mode.cancel){
          const cancel=dialog.getByRole("button",{name:"取消",exact:true});
          check(await cancel.count()===1&&await cancel.isEnabled(),"Actual Cancel available");
          await cancel.evaluate(el=>{window.promptAsyncFocusFixture.cancelButton=el;window.promptAsyncFocusBoundary.cancelArm=true});
          await cancel.click();
        }else{
          await page.evaluate(()=>{window.promptAsyncFocusFixture.escapeArmed=true});
          await page.keyboard.press("Escape");
        }
        await dialog.waitFor({state:"hidden"});await frames();
        check(await opener.isEnabled(),"Original prompt opener available after local close");
        if(retirement){
          const observations=[];
          for(let i=0;i<3;i++){await frames();observations.push({focus:await focus(),sameTarget:await page.evaluate(()=>window.promptAsyncFocusFixture.retiredTarget===document.activeElement)});}
          const geometry=await checkGeometry(opener);
          const noSteal=observations.every(x=>x.sameTarget&&x.focus.kind!=="opener"&&x.focus.kind!=="dialog"&&x.focus.route==="#/settings");
          // User's next native navigation may legitimately arrive at the old
          // opener; this is NOT an automatic focus steal. Record, don't impose
          // any specific next/previous identity after deliberate retirement.
          const natural=await pressTab(mode.nativeTab??"Tab");
          outcome={healthy:noSteal&&natural.route==="#/settings"&&natural.kind!=="dialog",qualified:false,noSteal,observations,geometry,natural};
        }else if(mode.intentional){
          const sameFocus=await page.evaluate(()=>window.promptAsyncFocusFixture.intentional===document.activeElement);
          outcome={healthy:sameFocus,qualified:false,sameFocus,after:await focus()};
        }else {
          outcome=await continuity(opener);
          outcome={...outcome,healthy:outcome.exact===true,qualified:outcome.qualified};
        }
        if(mode.sync)outcome={...outcome,independentSyncFocus:outcome.exact===true,controlWouldQualify:outcome.qualified,healthy:outcome.healthy&&outcome.exact===true,qualified:false};
      }
      const a=await audit();
      const expectedClicks=mode.blank?["open","blank","cancel"]:mode.away?["open","away"]:mode.cancel?["open","cancel"]:["open"];
      const expectedPointer=mode.blank?[["pointerdown","blank",true],["pointerup","blank",true],["pointerdown","cancel",true],["pointerup","cancel",true]]:[["pointerdown","cancel",true],["pointerup","cancel",true]];
      const expectedTab=mode.nativeTab?[{phase:"down",direction:mode.nativeTab,trusted:true,bodyBefore:true},{phase:"up",direction:mode.nativeTab,trusted:true}]:[];
      const readProof=mode.sync?!a.explicit&&equal(a.commitReads,beforeOpenAudit.commitReads)&&a.commitReads.length===1&&a.commitReads[0].consumed&&
        a.commitReads[0].parseCount===1&&a.commitReads[0].parsed==="json"&&equal(a.initialReads,beforeOpenAudit.initialReads):
        !!a.explicit&&a.explicit.released&&a.explicit.consumed&&a.explicit.parseCount===1;
      check(cleanAudit(a)&&a.initialReads.length>=1&&a.initialReads.every(x=>x.released&&x.consumed&&x.parsed==="json"&&x.parseCount===1)&&
        readProof&&!a.pending&&!a.openArm&&!a.cancelArm&&!a.awayArm&&!a.escapeArmed&&!a.blankArm&&a.tabArm===null&&a.tabUp===null&&
        equal(a.pointerTrace.map(x=>[x.phase,x.kind,x.trusted]),expectedPointer)&&equal(a.tabTrace,expectedTab)&&
        equal(a.clicks.map(x=>x.kind),expectedClicks)&&a.clicks.every(x=>x.trusted)&&safe(),"Exact safe read, trusted blank/Tab/Cancel and no-write budget");
      results.push({tag:mode.tag,control:!!mode.control,target:!!mode.target,held,away,intention,retirement,outcome,audit:a,passed:outcome.healthy});
    }
  }finally{
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    page.off("pageerror",onError);page.off("console",onConsole);page.off("response",onResponse);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);page.off("requestfailed",onFail);
  }
  const complete=results.length===modes.length&&results.filter(r=>r.target).length===1,controlsHealthy=results.filter(r=>r.control).length===3&&results.filter(r=>r.control).every(r=>r.passed);
  const ownedExact=results.find(r=>r.target)?.outcome.exact===true;
  // The existing owned focus-positive is expected to fail old main; this
  // supplement doesn't declare a new product defect from any negative control.
  return {passed:complete&&safe()&&controlsHealthy&&ownedExact,complete,controlsHealthy,ownedExact,boundarySafe:safe(),
    results,raw,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,requestFailures,realWrites:0,
    boundary:"Actual pending trusted blank pointer and native Tab/Shift+Tab, then accepted local prompt editor Cancel. Deliberate focus retirement controls; fictional GET only, no Save/real provider or action."};
}
