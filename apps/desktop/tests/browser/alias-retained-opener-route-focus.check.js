async page => {
  // Retained ordinary alias row editor; real keyboard and browser history.
  // All management mutations forbidden, no provider, Save, or synthetic PUT.
  const check=(ok,m,v)=>{if(!ok)throw Error("Fixture precondition: "+m+(v===undefined?"":": "+JSON.stringify(v)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated synthetic loopback only");
  const NAME="Fictional retained alias group", ID="alias:00000000-0000-4000-8000-000000000001";
  const DRAFT="Fictional unsaved retained alias rename";
  const cases=[
    {tag:"history-away-reverse",from:"系统设置",to:"MCP 网关",key:"Shift+Tab",shift:true},
    {tag:"history-away-forward",from:"MCP 网关",to:"系统设置",key:"Tab",shift:false}
  ];
  const actualTransport=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[],records=[];
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},
    filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  const outer=route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    if(m!=="GET"||u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){
      actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.route("**/*",outer);
  await page.addInitScript(()=>{
    const b=window.retainedAliasFocusBoundary={name:null,ready:false,phase:"boot",blocked:[],forbidden:[],
      rowOpens:[],escapeKeys:[],tabKeys:[],draftInputs:[],fixtureCommitReads:0,
      openAttempts:0,fileAttempts:0,clipboardAttempts:0};
    // Neutral locale-compatible Commit fixture avoids an unrelated locale
    // mutation during the Settings route boot; ALL actual/in-page nonGET denied.
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(m!=="GET"||u.origin!==location.origin){
        b.blocked.push([m,u.origin,u.pathname]);return Promise.resolve(Response.json({message:"Read-only fixture"},{status:403}));
      }
      if(u.pathname==="/__byok-api__/api/settings/commit"&&!u.search){
        b.fixtureCommitReads++;return Promise.resolve(Response.json({model_id:"",prompt:"",prompt_locale:"zh-CN",default_prompt:"Fictional default"}));
      }
      return fn.call(window,input,init);
    };
    let wrapped=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:fn=>{wrapped=wrap(fn)}});
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardAttempts++;throw Error("No clipboard")},async writeText(){b.clipboardAttempts++;throw Error("No clipboard")},
      async read(){b.clipboardAttempts++;throw Error("No clipboard")},async write(){b.clipboardAttempts++;throw Error("No clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,name,{configurable:true,value:async()=>{b.fileAttempts++;throw Error("No picker")}});
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.fileAttempts++;return}return nativeClick.apply(this,args)};
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.fileAttempts++;return}return nativePicker.apply(this,args);
    };
    const dialog=()=>[...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find(n=>{
      const title=document.getElementById(n.getAttribute("aria-labelledby")??"");
      return n.getClientRects().length>0&&getComputedStyle(n).visibility==="visible"&&title?.textContent?.trim()==="编辑模型组";
    });
    const reject=(e,label)=>{b.forbidden.push(label);e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(el?.closest('input[type="file"]')){b.fileAttempts++;reject(e,"file");return}
      const btn=el?.closest("button,a,[role=button],[role=menuitem],[role=switch]");
      if(!btn)return;
      const txt=(btn.textContent??"").trim(),dlg=dialog();
      if(dlg){
        // Only Escape closes the editor in this fixture. No footer action,
        // links, testing, enabling or selection click may execute.
        reject(e,["dialog-click",txt]);return;
      }
      if(b.ready&&e.isTrusted&&btn.matches("nav a")&&btn.getAttribute("href")==="#/model-groups")return;
      if(b.ready&&e.isTrusted&&e.detail===0&&txt==="编辑"&&btn.parentElement?.querySelector("strong")?.textContent?.trim()===b.name){
        b.rowOpens.push({phase:b.phase,route:location.hash,trusted:true,detail:e.detail});return;
      }
      reject(e,["unexpected-activation",txt,e.isTrusted,e.detail]);
    },true);
    document.addEventListener("keydown",e=>{
      const dlg=dialog();
      if(e.key==="Tab"&&b.phase==="away-focus"){
        b.tabKeys.push({trusted:e.isTrusted,shift:e.shiftKey,route:location.hash,
          from:(document.activeElement?.textContent??"").trim()});
      }
      if(dlg&&e.key==="Escape")b.escapeKeys.push({trusted:e.isTrusted,phase:b.phase,route:location.hash});
      if(dlg&&(e.key==="Enter"||e.key===" "&&e.target instanceof Element&&!!e.target.closest("button,a,[role=button]"))){
        reject(e,["forbidden-confirm-key",e.key]);return;
      }
    },true);
    document.addEventListener("submit",e=>reject(e,"submit"),true);
    document.addEventListener("input",e=>{
      const el=e.target,dlg=dialog();
      if(dlg&&el instanceof HTMLInputElement&&dlg.contains(el))b.draftInputs.push({phase:b.phase,trusted:e.isTrusted,value:el.value});
    },true);
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const nav=page.getByRole("navigation",{name:"主菜单",exact:true});
  const dialog=page.getByRole("dialog",{name:"编辑模型组",exact:true});
  const field=dialog.getByRole("textbox",{name:"模型组名称",exact:true});
  const audit=()=>page.evaluate(()=>window.retainedAliasFocusProbe.audit());
  const phase=p=>page.evaluate(p=>{window.retainedAliasFocusBoundary.phase=p},p);
  const boundarySafe=()=>[actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0);
  const safe=s=>boundarySafe()&&!s.blocked.length&&!s.guard.blocked.length&&!s.guard.forbidden.length&&
    !s.guard.openAttempts&&!s.guard.fileAttempts&&!s.guard.clipboardAttempts&&s.sourceUnchanged&&
    s.sourceWrites===0&&s.sourceSavedCommit===null&&s.sourceEvents.every(x=>x.startsWith("GET "));
  const rawDialogs=()=>page.locator('[role="dialog"][aria-modal="true"],[role="alertdialog"][aria-modal="true"]').count();
  const focusInfo=()=>page.evaluate(()=>{
    const e=document.activeElement;
    return {tag:e?.tagName??null,label:e?.getAttribute("aria-label")??null,text:(e?.textContent??"").trim().slice(0,60),
      href:e instanceof HTMLAnchorElement?e.getAttribute("href"):null,body:e===document.body||e===document.documentElement,
      inside:!!e?.closest('[role="dialog"],[role="alertdialog"]')};
  });
  async function setup(t){
    const entry=new URL("/__byok-api__/tests/browser/aliases.html",origin);
    entry.searchParams.set("locale","zh-CN");entry.searchParams.set("retainedAliasFocus",t.tag);entry.hash="/settings";
    await page.setViewportSize({width:1280,height:960});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
    await nav.waitFor();await page.getByRole("heading",{name:"设置",exact:true}).waitFor({timeout:20000});
    await page.evaluate(async({NAME,ID})=>{
      if(!window.aliasFixture||"__TAURI_INTERNALS__" in window)throw Error("Synthetic Web only");
      const fx=window.aliasFixture,old=window.fetch,g=window.retainedAliasFocusBoundary;
      const a={id:ID,display_name:NAME,description:"Fictional inert note",enabled:false,sticky:true,
        return_mode:"new_sessions",sort_order:0,created_at_ms:100,updated_at_ms:100,targets:[]};
      const settings=structuredClone(fx.settings);
      fx.aliases=[structuredClone(a)];
      const p=window.retainedAliasFocusProbe={a,settings,reads:[],blocked:[],
        originalAliases:structuredClone(fx.aliases),originalSettings:structuredClone(fx.settings)};
      const prefix="/__byok-api__/api";
      const consume=(res,rec)=>{
        rec.status=res.status;p.reads.push(rec);
        for(const k of ["json","text"]){const fn=res[k].bind(res);res[k]=async()=>{const data=await fn();rec.parsed=k;return data}}
        return res;
      };
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(m!=="GET"||u.origin!==location.origin){p.blocked.push([m,u.pathname]);return Response.json({message:"Read-only synthetic alias catalogue"},{status:403})}
        if(u.pathname===prefix+"/aliases"&&!u.search)return consume(Response.json([a]),{path:"/aliases"});
        if(u.pathname===prefix+"/aliases/settings"&&!u.search)return consume(Response.json(settings),{path:"/aliases/settings"});
        if(u.pathname===prefix+"/aliases/metrics"&&!u.search)return consume(Response.json([{alias_id:ID,calls:0,attempts:0,switches:0,succeeded:0,running:0,failed:0}]),{path:"/aliases/metrics"});
        return old(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      p.snapshot=()=>{const s=appStore.getSnapshot();return {aliases:structuredClone(s.aliases),aliasConfigStatus:s.aliasConfigStatus,
        aliasSettings:structuredClone(s.aliasSettings),busy:s.busy,error:s.error}};
      p.audit=()=>({a,settings,snapshot:p.snapshot(),reads:structuredClone(p.reads),blocked:structuredClone(p.blocked),
        sourceUnchanged:JSON.stringify(fx.aliases)===JSON.stringify(p.originalAliases)&&JSON.stringify(fx.settings)===JSON.stringify(p.originalSettings),
        sourceWrites:fx.events.filter(e=>!e.startsWith("GET ")).length,sourceEvents:fx.events.slice(),sourceSavedCommit:fx.savedCommit,
        guard:structuredClone(g),route:location.hash});
      g.name=NAME;g.ready=true;await appStore.refreshAliases();
    },{NAME,ID});
    await page.waitForFunction(id=>{
      const p=window.retainedAliasFocusProbe,s=p.snapshot();
      return s.aliasConfigStatus==="ready"&&!s.busy&&s.aliases.length===1&&s.aliases[0].id===id&&
        ["/aliases","/aliases/settings"].every(path=>p.reads.some(r=>r.path===path&&r.status===200&&r.parsed==="json"));
    },ID,{timeout:10000});
    const initial=await audit();
    check(safe(initial)&&eq(initial.snapshot.aliases,[initial.a])&&eq(initial.snapshot.aliasSettings,initial.settings)&&
      initial.route==="#/settings"&&initial.guard.rowOpens.length===0&&await rawDialogs()===0,
      "Actual accepted inert existing group and no dialogs at first route",initial);
    await nav.getByRole("link",{name:"模型组",exact:true}).click();
    await page.waitForURL(u=>u.hash==="#/model-groups");
    const row=page.getByText(NAME,{exact:true}).locator("..");
    const opener=row.getByRole("button",{name:"编辑",exact:true});
    await opener.waitFor({state:"visible",timeout:10000});
    check(await opener.count()===1&&await opener.isEnabled(),"One real existing-group Edit opener is required");
    await opener.scrollIntoViewIfNeeded();
    const original=await opener.elementHandle();
    check(original,"No original Edit node to compare");
    return {initial,opener,original};
  }
  async function openerState(ui){
    const {opener,original}=ui;
    const count=await opener.count();
    if(count!==1)return {count,same:false,connected:false,visible:false,enabled:false,hit:false,focused:false};
    const dom=await opener.evaluate((el,prior)=>{
      const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      const h=x>=0&&y>=0&&x<innerWidth&&y<innerHeight?document.elementFromPoint(x,y):null;
      return {same:el===prior,connected:el.isConnected,visible:r.width>0&&r.height>0&&getComputedStyle(el).visibility==="visible",
        enabled:!el.disabled&&!el.matches(":disabled"),inert:!!el.closest("[inert],[hidden]"),
        hit:!!h&&(h===el||el.contains(h)),focused:el===document.activeElement};
    },original);
    return {count,...dom};
  }
  const usable=s=>s.count===1&&s.same&&s.connected&&s.visible&&s.enabled&&!s.inert&&s.hit;
  async function open(ui,label){
    check(!await dialog.isVisible()&&await rawDialogs()===0,"No retained modal before explicit fresh opening");
    await phase(label);
    await ui.opener.focus();
    let pre=await openerState(ui);
    check(usable(pre)&&pre.focused,"Actual same visible keyboard opener has focus",pre);
    await page.keyboard.press("Enter");await dialog.waitFor({state:"visible",timeout:6000});
    await page.waitForFunction(()=>!!document.activeElement?.closest('[role="dialog"][aria-modal="true"]'),{}, {timeout:6000});
    await frames();
    let p=await audit();
    check(safe(p)&&p.guard.rowOpens.at(-1)?.phase===label&&p.guard.rowOpens.at(-1)?.trusted&&
      p.guard.rowOpens.at(-1)?.detail===0&&await field.inputValue()===NAME,
      "Real keyboard opening or initial draft did not establish",p);
    return {pre,focus:await focusInfo(),opens:p.guard.rowOpens.length};
  }
  async function escape(ui,label){
    await phase(label);
    check(await dialog.isVisible()&&(await focusInfo()).inside,"Actual focus inside modal before native Escape");
    await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden",timeout:6000});await frames();
    const s=await openerState(ui),p=await audit();
    check(safe(p)&&p.guard.escapeKeys.at(-1)?.phase===label&&p.guard.escapeKeys.at(-1)?.trusted&&
      await rawDialogs()===0,"Real native Escape did not close its logical editor",p);
    return {opener:s,focus:await focusInfo(),audit:p};
  }
  try{
    for(const t of cases){
      const ui=await setup(t);
      const ordinaryOpen=await open(ui,"ordinary-open");
      const ordinaryClose=await escape(ui,"ordinary-close");
      check(usable(ordinaryClose.opener)&&ordinaryClose.opener.focused,"Same-route original opener control must pass",ordinaryClose.opener);
      const routeOpen=await open(ui,"history-open");
      await phase("draft-edit");
      await field.fill(DRAFT);check(await field.inputValue()===DRAFT,"Actual unsaved draft field did not change");
      check((await audit()).guard.draftInputs.some(x=>x.phase==="draft-edit"&&x.value===DRAFT),"Unsaved edit event missing");
      await page.goBack({waitUntil:"commit"});
      await page.waitForURL(u=>u.hash==="#/settings",{timeout:8000});
      await dialog.waitFor({state:"hidden",timeout:6000});
      const hiddenAt=await page.evaluate(()=>performance.now());
      await page.waitForTimeout(1000);await frames();
      const away={route:new URL(page.url()).hash,raw:await rawDialogs(),focusBefore:await focusInfo(),
        elapsedMs:await page.evaluate(x=>performance.now()-x,hiddenAt)};
      check(away.route==="#/settings"&&away.raw===0&&!away.focusBefore.inside&&away.elapsedMs>=700,
        "Actual prolonged hidden route and portal retirement not established",away);
      // Establish intentional focus on the other route with a real trusted
      // Tab, rather than treating a transient BODY focus as a failure.
      const from=nav.getByRole("link",{name:t.from,exact:true}),to=nav.getByRole("link",{name:t.to,exact:true});
      await from.focus();
      check(await from.evaluate(el=>el===document.activeElement),"Away keyboard focus start unavailable");
      await phase("away-focus");await page.keyboard.press(t.key);await frames();
      const awayFocus=await focusInfo(),awayAudit=await audit();
      check(await to.evaluate(el=>el===document.activeElement)&&awayAudit.guard.tabKeys.length===1&&
        awayAudit.guard.tabKeys[0].trusted&&awayAudit.guard.tabKeys[0].shift===t.shift&&awayAudit.guard.tabKeys[0].route==="#/settings"&&
        !awayFocus.inside&&!awayFocus.body&&safe(awayAudit),"Actual intentional trusted away keyboard focus not established",{awayFocus,awayAudit});
      await phase("history-return");await page.goForward({waitUntil:"commit"});
      await page.waitForURL(u=>u.hash==="#/model-groups",{timeout:8000});
      await dialog.waitFor({state:"visible",timeout:8000});
      await page.waitForFunction(()=>!!document.activeElement?.closest('[role="dialog"][aria-modal="true"]'),{}, {timeout:8000});
      await frames();
      const returned={route:new URL(page.url()).hash,raw:await rawDialogs(),focus:await focusInfo(),draft:await field.inputValue(),
        opener:await openerState(ui),audit:await audit()};
      check(returned.route==="#/model-groups"&&returned.raw===1&&returned.focus.inside&&returned.draft===DRAFT&&
        returned.opener.same&&returned.opener.connected&&returned.opener.visible&&returned.opener.enabled&&
        safe(returned.audit)&&eq(returned.audit.snapshot.aliases,[ui.initial.a])&&eq(returned.audit.snapshot.aliasSettings,ui.initial.settings),
        "Same physical row, retained unsaved draft, active modal, and frozen accepted authority must all return",returned);
      const after=await escape(ui,"history-close");
      // Actual opener must still exist, be real/enabled/visible/hit-testable
      // after dismissal. Only missing focus on this identical usable node is
      // eligible. A replaced row, clipping or bad control is inconclusive.
      check(usable(after.opener),"Returned original opener is not actually usable; cannot attribute focus loss",after.opener);
      const lostFocus=!after.opener.focused;
      const freshOpen=await open(ui,"fresh-open");
      const freshClose=await escape(ui,"fresh-close");
      check(usable(freshClose.opener)&&freshClose.opener.focused,"Fresh explicit edit/close control failed",freshClose.opener);
      const final=await audit();
      check(safe(final)&&eq(final.snapshot.aliases,[ui.initial.a])&&eq(final.snapshot.aliasSettings,ui.initial.settings)&&
        final.snapshot.aliasConfigStatus==="ready"&&final.guard.rowOpens.length===3&&final.guard.escapeKeys.length===3&&
        final.guard.rowOpens.every(x=>x.trusted&&x.detail===0)&&final.guard.escapeKeys.every(x=>x.trusted)&&
        final.guard.tabKeys.length===1&&await rawDialogs()===0,
        "Untouched accepted/source data or explicit-open/close controls not established",final);
      records.push({tag:t.tag,pass:!lostFocus,qualifiedMissingOriginalFocus:lostFocus,ordinaryOpen,ordinaryClose,routeOpen,
        away,awayFocus,returned,after,freshOpen,freshClose,final});
      await ui.original.dispose();
    }
  }finally{await page.unroute("**/*",outer);for(const [k,v] of Object.entries(handlers))page.off(k,v)}
  const complete=records.length===cases.length;
  const controlsHealthy=complete&&records.every(r=>r.ordinaryClose.opener.focused&&r.freshClose.opener.focused);
  return {passed:complete&&controlsHealthy&&boundarySafe()&&records.every(r=>r.pass),
    coverageComplete:complete,controlsHealthy,boundarySafe:boundarySafe(),accepted:records.filter(r=>r.pass).length,tests:cases.length,
    qualifiedMissingOriginalFocus:complete&&controlsHealthy&&boundarySafe()?records.filter(r=>r.qualifiedMissingOriginalFocus).map(r=>r.tag):[],
    records,actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,realWrites:0,fakeWrites:0,realProviderCalls:0,
    scope:"Only stable ordinary existing alias row, actual keyboard Enter/Escape and Back/Forward with intentional trusted Tab on the other route; no Save or data mutation."};
}
