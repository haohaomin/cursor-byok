async (page,{entry="new"}={}) => {
  // Alias toolbar opener ownership V2: stricter actual native direction and document focus oracle. Synthetic Web only. No Save, test, enable,
  // file picker, export, actual API, or write of any kind.
  const check=(ok,m,v)=>{if(!ok)throw Error("Fixture precondition: "+m+(v===undefined?"":": "+JSON.stringify(v)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="alias-new-toolbar-opener-route-focus-v2"&&
      !("aliasFixture" in window)&&!("__TAURI_INTERNALS__" in window)),"Actual neutral synthetic loopback bootstrap only");
  const NAME="Fictional inert toolbar alias group",ID="alias:00000000-0000-4000-8000-000000000001";
  const allScenarios=[
    {tag:"settings-reverse-escape",kind:"settings",label:"模型组设置",title:"模型组设置",
      old:"600",edit:"900",neighbor:"refresh",key:"Shift+Tab",close:"Escape",awayFrom:"系统设置",awayTo:"MCP 网关",awayKey:"Shift+Tab"},
    {tag:"settings-forward-cancel",kind:"settings",label:"模型组设置",title:"模型组设置",
      old:"600",edit:"900",neighbor:"new",key:"Tab",close:"Cancel",awayFrom:"MCP 网关",awayTo:"系统设置",awayKey:"Tab"},
    {tag:"new-reverse-cancel",kind:"new",label:"新建模型组",title:"编辑模型组",
      old:"",edit:"Fictional unsaved new alias",neighbor:"settings",key:"Shift+Tab",close:"Cancel",awayFrom:"系统设置",awayTo:"MCP 网关",awayKey:"Shift+Tab"},
    {tag:"new-forward-escape",kind:"new",label:"新建模型组",title:"编辑模型组",
      old:"",edit:"Fictional unsaved new alias",neighbor:"group-switch",key:"Tab",close:"Escape",awayFrom:"MCP 网关",awayTo:"系统设置",awayKey:"Tab"}
  ];
  check(["all","settings","new"].includes(entry),"Requested toolbar entry scope");
  const scenarios=allScenarios.filter(t=>entry==="all"||t.kind===entry);
  const records=[],actualTransport=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[];
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},
    filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  const outer=route=>{
    const r=route.request(),u=new URL(r.url()),method=r.method().toUpperCase();
    if(method!=="GET"||u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){
      actualTransport.push([method,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.route("**/*",outer);
  await page.addInitScript(()=>{
    const g=window.toolbarAliasBoundary={ready:false,title:null,label:null,phase:"boot",blocked:[],forbidden:[],
      opens:[],closes:[],keys:[],keyups:[],draftInputs:[],fixtureCommitReads:0,openAttempts:0,fileAttempts:0,clipboardAttempts:0};
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
      const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(method!=="GET"||u.origin!==location.origin){
        g.blocked.push([method,u.origin,u.pathname]);return Promise.resolve(Response.json({message:"Read-only synthetic"}, {status:403}));
      }
      if(u.pathname==="/__byok-api__/api/settings/commit"&&!u.search){
        g.fixtureCommitReads++;return Promise.resolve(Response.json({model_id:"",prompt:"",prompt_locale:"zh-CN",default_prompt:"Fictional default"}));
      }
      return fn.call(window,input,init);
    };
    let wrapped=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:fn=>{wrapped=wrap(fn)}});
    window.open=()=>{g.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){g.clipboardAttempts++;throw Error("No clipboard")},async writeText(){g.clipboardAttempts++;throw Error("No clipboard")},
      async read(){g.clipboardAttempts++;throw Error("No clipboard")},async write(){g.clipboardAttempts++;throw Error("No clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,name,{configurable:true,value:async()=>{g.fileAttempts++;throw Error("No picker")}});
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){g.fileAttempts++;return}return nativeClick.apply(this,args)};
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){g.fileAttempts++;return}return nativePicker.apply(this,args);
    };
    const dialog=()=>[...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find(n=>{
      const title=document.getElementById(n.getAttribute("aria-labelledby")??"");
      return n.getClientRects().length>0&&getComputedStyle(n).visibility==="visible"&&title?.textContent?.trim()===g.title;
    });
    const reject=(e,label)=>{g.forbidden.push(label);e.preventDefault();e.stopImmediatePropagation()};
    const isCancel=e=>e instanceof HTMLButtonElement&&e.textContent?.trim()==="取消"&&
      !!dialog()?.contains(e)&&g.phase.endsWith("-close");
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(el?.closest('input[type="file"]')){g.fileAttempts++;reject(e,"file");return}
      const btn=el?.closest("button,a,[role=button],[role=menuitem],[role=switch]");
      if(!btn)return;
      const txt=(btn.textContent??"").trim(),dl=dialog();
      if(dl){
        if(isCancel(btn)&&e.isTrusted&&e.detail===0){
          g.closes.push({phase:g.phase,route:location.hash,kind:"Cancel",trusted:true,detail:e.detail});return;
        }
        reject(e,["dialog-click",txt,e.isTrusted,e.detail]);return;
      }
      if(g.ready&&e.isTrusted&&btn.matches("nav a")&&btn.getAttribute("href")==="#/model-groups")return;
      if(g.ready&&e.isTrusted&&e.detail===0&&btn instanceof HTMLButtonElement&&txt===g.label&&
          !!btn.closest("main")&&g.phase.endsWith("-open")){
        g.opens.push({phase:g.phase,route:location.hash,trusted:true,detail:e.detail});return;
      }
      reject(e,["unexpected-activation",txt,e.isTrusted,e.detail]);
    },true);
    document.addEventListener("keydown",e=>{
      const dl=dialog(),target=e.target;
      if(e.key==="Tab")g.keys.push({phase:g.phase,trusted:e.isTrusted,shift:e.shiftKey,route:location.hash,
        documentFocused:document.hasFocus(),from:(document.activeElement?.textContent??"").trim().slice(0,80)});
      if(dl&&e.key==="Escape"){
        g.closes.push({phase:g.phase,route:location.hash,kind:"Escape",trusted:e.isTrusted});return;
      }
      if(dl&&(e.key==="Enter"||e.key===" "&&target instanceof Element&&!!target.closest("button,a,[role=button]"))){
        if(e.key==="Enter"&&isCancel(target)&&e.isTrusted)return;
        reject(e,["forbidden-confirm-key",e.key]);return;
      }
    },true);
    document.addEventListener("keyup",e=>{
      if(e.key==="Tab")g.keyups.push({phase:g.phase,trusted:e.isTrusted,shift:e.shiftKey,route:location.hash,
        documentFocused:document.hasFocus()});
    },true);
    document.addEventListener("submit",e=>reject(e,"submit"),true);
    document.addEventListener("input",e=>{
      const el=e.target,dl=dialog();
      if(dl&&el instanceof HTMLInputElement&&dl.contains(el))g.draftInputs.push({phase:g.phase,trusted:e.isTrusted,value:el.value});
    },true);
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const nav=page.getByRole("navigation",{name:"主菜单",exact:true});
  const rawDialogs=()=>page.locator('[role="dialog"][aria-modal="true"],[role="alertdialog"][aria-modal="true"]').count();
  const audit=()=>page.evaluate(()=>window.toolbarAliasProbe.audit());
  const phase=p=>page.evaluate(p=>{window.toolbarAliasBoundary.phase=p},p);
  const boundarySafe=()=>[actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0);
  const safe=s=>boundarySafe()&&!s.blocked.length&&!s.guard.blocked.length&&!s.guard.forbidden.length&&
    !s.guard.openAttempts&&!s.guard.fileAttempts&&!s.guard.clipboardAttempts&&s.sourceUnchanged&&s.sourceWrites===0&&
    s.sourceSavedCommit===null&&s.sourceEvents.every(x=>x.startsWith("GET "));
  const focusInfo=()=>page.evaluate(()=>{
    const e=document.activeElement,rect=e?.getBoundingClientRect?.();
    const nativeControl=e instanceof HTMLButtonElement||e instanceof HTMLInputElement||e instanceof HTMLSelectElement||
      e instanceof HTMLTextAreaElement||(e instanceof HTMLAnchorElement&&e.hasAttribute("href"));
    const semanticControl=e instanceof HTMLElement&&e.tabIndex>=0&&
      ["button","link","switch","checkbox","radio","menuitem","option","tab","textbox","combobox"].includes(e.getAttribute("role"));
    const x=rect?rect.left+rect.width/2:-1,y=rect?rect.top+rect.height/2:-1;
    const hit=x>=0&&y>=0&&x<innerWidth&&y<innerHeight?document.elementFromPoint(x,y):null;
    return {tag:e?.tagName??null,label:e?.getAttribute("aria-label")??null,text:(e?.textContent??"").trim().slice(0,80),
      href:e instanceof HTMLAnchorElement?e.getAttribute("href"):null,body:e===document.body||e===document.documentElement,
      inside:!!e?.closest('[role="dialog"],[role="alertdialog"]'),route:location.hash,documentFocused:document.hasFocus(),
      concreteControl:!!(nativeControl||semanticControl),connected:!!e?.isConnected,centerHit:!!hit&&!!e?.contains(hit),
      visible:!!rect&&rect.width>0&&rect.height>0&&getComputedStyle(e).visibility==="visible"&&
        getComputedStyle(e).display!=="none"&&Number(getComputedStyle(e).opacity)>0&&
        !e.closest("[inert],[hidden],[aria-hidden=true]"),
      enabled:!!e&&e.disabled!==true&&e.getAttribute("aria-disabled")!=="true"&&!e.matches(":disabled")};
  });
  const locator=t=>page.locator("main button").filter({hasText:new RegExp("^"+t.label+"$")});
  const neighbor=t=>t.neighbor==="refresh"?page.getByRole("button",{name:"刷新",exact:true}):
    t.neighbor==="settings"?page.getByRole("button",{name:"模型组设置",exact:true}):
    t.neighbor==="new"?page.getByRole("button",{name:"新建模型组",exact:true}):
    page.getByText(NAME,{exact:true}).locator("..").getByRole("switch",{name:"启用模型组",exact:true});
  const state=async(node,handle)=>{
    const count=await node.count();
    if(count!==1)return {count,same:false,connected:false,visible:false,enabled:false,hit:false,focused:false};
    return {count,...await node.evaluate((el,prior)=>{
      const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      const h=x>=0&&y>=0&&x<innerWidth&&y<innerHeight?document.elementFromPoint(x,y):null;
      return {same:prior===null?null:el===prior,connected:el.isConnected,visible:r.width>0&&r.height>0&&getComputedStyle(el).visibility==="visible",
        enabled:!el.disabled&&!el.matches(":disabled"),inert:!!el.closest("[inert],[hidden]"),hit:!!h&&(h===el||el.contains(h)),
        focused:el===document.activeElement,documentFocused:document.hasFocus()};
    },handle??null)};
  };
  const usable=s=>s.count===1&&s.connected&&s.visible&&s.enabled&&!s.inert&&s.hit;
  async function setup(t){
    const entry=new URL("/__byok-api__/tests/browser/aliases.html",origin);
    entry.searchParams.set("locale","zh-CN");entry.searchParams.set("toolbarAliasFocus",t.tag);entry.hash="/settings";
    await page.setViewportSize({width:1280,height:960});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
    await nav.waitFor();await page.getByRole("heading",{name:"设置",exact:true}).waitFor({timeout:20000});
    await page.evaluate(async({NAME,ID,title,label})=>{
      if(!window.aliasFixture||"__TAURI_INTERNALS__" in window)throw Error("Synthetic Web only");
      const fx=window.aliasFixture,old=window.fetch,g=window.toolbarAliasBoundary;
      const a={id:ID,display_name:NAME,description:"Fictional inert note",enabled:false,sticky:true,
        return_mode:"new_sessions",sort_order:0,created_at_ms:100,updated_at_ms:100,targets:[]};
      const settings=structuredClone(fx.settings);
      fx.aliases=[structuredClone(a)];
      const p=window.toolbarAliasProbe={a,settings,reads:[],blocked:[],
        originalAliases:structuredClone(fx.aliases),originalSettings:structuredClone(fx.settings)};
      const prefix="/__byok-api__/api";
      const consume=(res,rec)=>{
        rec.status=res.status;p.reads.push(rec);
        for(const k of ["json","text"]){const fn=res[k].bind(res);res[k]=async()=>{const data=await fn();rec.parsed=k;return data}}
        return res;
      };
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(method!=="GET"||u.origin!==location.origin){p.blocked.push([method,u.pathname]);return Response.json({message:"Read-only synthetic alias catalogue"},{status:403})}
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
      g.title=title;g.label=label;g.ready=true;await appStore.refreshAliases();
    },{NAME,ID,title:t.title,label:t.label});
    await page.waitForFunction(id=>{
      const p=window.toolbarAliasProbe,s=p.snapshot();
      return s.aliasConfigStatus==="ready"&&!s.busy&&s.aliases.length===1&&s.aliases[0].id===id&&
        ["/aliases","/aliases/settings"].every(path=>p.reads.some(r=>r.path===path&&r.status===200&&r.parsed==="json"));
    },ID,{timeout:10000});
    const initial=await audit();
    check(safe(initial)&&eq(initial.snapshot.aliases,[initial.a])&&eq(initial.snapshot.aliasSettings,initial.settings)&&
      initial.snapshot.aliasSettings.authorization_seconds===600&&initial.route==="#/settings"&&await rawDialogs()===0,
      "Actual accepted fixture authority at first route",initial);
    await nav.getByRole("link",{name:"模型组",exact:true}).click();
    await page.waitForURL(u=>u.hash==="#/model-groups");
    await page.getByText(NAME,{exact:true}).waitFor({timeout:10000});
    const opener=locator(t),dialog=page.getByRole("dialog",{name:t.title,exact:true}),field=t.kind==="settings"?
      dialog.getByRole("spinbutton",{name:"授权失败冷却（秒）",exact:false}):
      dialog.getByRole("textbox",{name:"模型组名称",exact:true});
    await opener.waitFor({state:"visible",timeout:10000});
    const original=await opener.elementHandle();
    check(original&&usable(await state(opener,original)),"One actual initial toolbar opener",await state(opener,original));
    return {initial,opener,dialog,field,original};
  }
  async function open(ui,t,label,identity){
    check(await rawDialogs()===0,"No modal before explicit fresh opening");
    await phase(label);await ui.opener.focus();
    const pre=await state(ui.opener,identity);
    check(usable(pre)&&pre.same&&pre.focused&&pre.documentFocused,"Actual keyboard opener and document focus",pre);
    await page.keyboard.press("Enter");await ui.dialog.waitFor({state:"visible",timeout:8000});
    await page.waitForFunction(()=>!!document.activeElement?.closest('[role="dialog"][aria-modal="true"]'),{}, {timeout:8000});await frames();
    const p=await audit();
    check(safe(p)&&p.guard.opens.at(-1)?.phase===label&&p.guard.opens.at(-1)?.trusted&&
      p.guard.opens.at(-1)?.detail===0&&await ui.field.inputValue()===t.old,"Fresh accepted keyboard opening and draft",p);
    return pre;
  }
  async function close(ui,t,label,identity){
    await phase(label);
    check(await ui.dialog.isVisible()&&(await focusInfo()).inside,"Actual modal focus before user close");
    if(t.close==="Cancel"){
      const cancel=ui.dialog.getByRole("button",{name:"取消",exact:true});
      await cancel.focus();check(await cancel.evaluate(e=>e===document.activeElement),"Actual Cancel focus");
      await page.keyboard.press("Enter");
    } else await page.keyboard.press("Escape");
    await ui.dialog.waitFor({state:"hidden",timeout:8000});await frames();
    const s=await state(ui.opener,identity),p=await audit();
    check(safe(p)&&p.guard.closes.at(-1)?.phase===label&&p.guard.closes.at(-1)?.kind===t.close&&
      p.guard.closes.at(-1)?.trusted&&await rawDialogs()===0,"Actual keyboard dismissal with no portal",p);
    return {opener:s,focus:await focusInfo()};
  }
  async function natural(ui,t,label){
    // No post-dismissal manual focus, no DOM dispatch. Compare the known
    // adjacent control from ordinary/fresh close against reentry.
    await phase(label);
    const next=neighbor(t);
    check(await next.count()===1&&await next.isVisible()&&await next.isEnabled(),"One actual adjacent focus control");
    const before=await focusInfo();
    check(before.documentFocused&&before.route==="#/model-groups","Browser document must own focus before native direction",before);
    await page.keyboard.press(t.key);await frames();
    const first=await focusInfo(),hit=await next.evaluate(el=>el===document.activeElement);
    await page.evaluate(()=>{window.toolbarAliasNaturalFocusNode=document.activeElement});
    await page.waitForTimeout(300);await frames();
    const later=await focusInfo(),still=await next.evaluate(el=>el===document.activeElement),
      sameActive=await page.evaluate(()=>!!window.toolbarAliasNaturalFocusNode?.isConnected&&
        window.toolbarAliasNaturalFocusNode===document.activeElement),p=await audit();
    const ev=p.guard.keys.filter(x=>x.phase===label),ups=p.guard.keyups.filter(x=>x.phase===label);
    const exactEvent=x=>x?.trusted===true&&x.shift===(t.key==="Shift+Tab")&&x.route==="#/model-groups"&&x.documentFocused;
    // If browser chrome consumes the key-up or takes document focus, the
    // physical navigation precondition failed. Do not repair/retry the focus
    // or interpret it as a product loss.
    check(safe(p)&&ev.length===1&&ups.length===1&&exactEvent(ev[0])&&exactEvent(ups[0])&&
      first.documentFocused&&later.documentFocused&&first.route==="#/model-groups"&&later.route==="#/model-groups",
      "Actual in-document trusted directional Tab down/up; browser-chrome focus is inconclusive",{ev,ups,before,first,later});
    const concrete=s=>s.documentFocused&&s.route==="#/model-groups"&&!s.body&&!s.inside&&
      s.concreteControl&&s.connected&&s.visible&&s.enabled&&s.centerHit;
    const wrongConcrete=!hit&&!still&&sameActive&&concrete(first)&&concrete(later);
    return {hit,still,first,later,before,sameActive,wrongConcrete,event:ev[0],keyUp:ups[0]};
  }
  try{
    for(const t of scenarios){
      const ui=await setup(t);
      const ordinaryOpen=await open(ui,t,"ordinary-open",ui.original);
      const ordinaryClose=await close(ui,t,"ordinary-close",ui.original);
      check(usable(ordinaryClose.opener)&&ordinaryClose.opener.same&&ordinaryClose.opener.focused&&ordinaryClose.opener.documentFocused,
        "Ordinary same-page close control",ordinaryClose);
      const ordinaryNext=await natural(ui,t,"ordinary-next");
      check(ordinaryNext.hit&&ordinaryNext.still,"Ordinary actual keyboard neighbor and intentional focus persist",ordinaryNext);
      const historyOpen=await open(ui,t,"history-open",ui.original);
      await phase("draft-edit");await ui.field.fill(t.edit);
      check(await ui.field.inputValue()===t.edit&&
        (await audit()).guard.draftInputs.some(x=>x.phase==="draft-edit"&&x.value===t.edit),"Actual unsaved draft input");
      await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/settings",{timeout:8000});
      await ui.dialog.waitFor({state:"hidden",timeout:8000});
      const hiddenAt=await page.evaluate(()=>performance.now());
      await page.waitForTimeout(1000);await frames();
      const away={route:new URL(page.url()).hash,raw:await rawDialogs(),focus:await focusInfo(),
        originalConnected:await ui.original.evaluate(e=>e.isConnected),toolbarCount:await ui.opener.count(),
        elapsedMs:await page.evaluate(x=>performance.now()-x,hiddenAt)};
      check(away.route==="#/settings"&&away.raw===0&&!away.focus.inside&&!away.originalConnected&&
        away.toolbarCount===0&&away.elapsedMs>=700,"Actual hidden route removed its toolbar node, not merely style-hidden",away);
      const from=nav.getByRole("link",{name:t.awayFrom,exact:true}),to=nav.getByRole("link",{name:t.awayTo,exact:true});
      await from.focus();check(await from.evaluate(e=>e===document.activeElement),"Away focus anchor");
      await phase("intentional-away");await page.keyboard.press(t.awayKey);await frames();
      await page.waitForTimeout(300);await frames();
      const awayIntent=await focusInfo(),ap=await audit(),ae=ap.guard.keys.filter(x=>x.phase==="intentional-away"),
        au=ap.guard.keyups.filter(x=>x.phase==="intentional-away");
      const awayEvent=x=>x?.trusted===true&&x.shift===(t.awayKey==="Shift+Tab")&&x.route==="#/settings"&&x.documentFocused;
      check(await to.evaluate(e=>e===document.activeElement)&&awayIntent.documentFocused&&!awayIntent.body&&!awayIntent.inside&&
        ae.length===1&&au.length===1&&awayEvent(ae[0])&&awayEvent(au[0])&&safe(ap),
        "Real intentional in-document away keyboard focus remains, no hidden-modal steal",{awayIntent,ae,au});
      await phase("history-return");await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/model-groups",{timeout:8000});
      await ui.dialog.waitFor({state:"visible",timeout:8000});
      await page.waitForFunction(()=>!!document.activeElement?.closest('[role="dialog"][aria-modal="true"]'),{}, {timeout:8000});
      await frames();
      // Wait for the active page's refresh to settle before examining its newly
      // mounted toolbar button. The background may properly be inert meanwhile.
      await page.waitForFunction(label=>[...document.querySelectorAll("main button")].some(b=>b.textContent?.trim()===label&&!b.disabled),t.label,{timeout:8000});
      const replacement=await ui.opener.elementHandle();check(replacement,"New actual toolbar node");
      const different=await ui.opener.evaluate((e,old)=>e!==old&&e.isConnected,ui.original);
      const returned={route:new URL(page.url()).hash,raw:await rawDialogs(),focus:await focusInfo(),draft:await ui.field.inputValue(),
        oldDisconnected:!await ui.original.evaluate(e=>e.isConnected),different,opener:await state(ui.opener,replacement),audit:await audit()};
      check(returned.route==="#/model-groups"&&returned.raw===1&&returned.focus.inside&&returned.draft===t.edit&&
        returned.oldDisconnected&&returned.different&&returned.opener.same&&returned.opener.connected&&returned.opener.visible&&returned.opener.enabled&&
        safe(returned.audit)&&eq(returned.audit.snapshot.aliases,[ui.initial.a])&&eq(returned.audit.snapshot.aliasSettings,ui.initial.settings),
        "Actual distinct current toolbar node, retained modal/draft and accepted authority",returned);
      const after=await close(ui,t,"history-close",replacement);
      check(usable(after.opener)&&after.opener.same,"Current replacement is independently usable, not a hidden/clipped item",after.opener);
      const next=await natural(ui,t,"history-next");
      // This scenario qualifies only if missing replacement focus AND concrete
      // wrong native keyboard continuation. If focus is lost but the user can
      // continue to the same adjacent control, report as unqualified.
      const lost=!after.opener.focused;
      const wrongConcrete=next.wrongConcrete;
      const freshOpen=await open(ui,t,"fresh-open",replacement);
      const freshClose=await close(ui,t,"fresh-close",replacement);
      check(usable(freshClose.opener)&&freshClose.opener.same&&freshClose.opener.focused&&freshClose.opener.documentFocused,"Fresh current toolbar opener control",freshClose);
      const freshNext=await natural(ui,t,"fresh-next");
      check(freshNext.hit&&freshNext.still,"Fresh actual keyboard neighbor and intentional focus persist",freshNext);
      const final=await audit();
      check(safe(final)&&eq(final.snapshot.aliases,[ui.initial.a])&&eq(final.snapshot.aliasSettings,ui.initial.settings)&&
        final.snapshot.aliasConfigStatus==="ready"&&final.guard.opens.length===3&&final.guard.closes.length===3&&
        final.guard.opens.every(x=>x.trusted&&x.detail===0)&&final.guard.closes.every(x=>x.trusted)&&
        final.guard.keys.length===4&&final.guard.keyups.length===4&&
        final.guard.keys.every(x=>x.trusted&&x.documentFocused)&&final.guard.keyups.every(x=>x.trusted&&x.documentFocused)&&await rawDialogs()===0,
        "Untouched authority and exactly three explicit opens/closes, four in-document trusted Tab down/up events",final);
      records.push({tag:t.tag,kind:t.kind,direction:t.key,pass:!lost&&after.opener.documentFocused&&next.hit&&next.still,
        naturalRecovery:next.hit&&next.still,qualifiedScenarioLoss:lost&&wrongConcrete,
        ordinaryOpen,ordinaryClose,ordinaryNext,historyOpen,away,awayIntent,returned,after,next,freshOpen,freshClose,freshNext,final});
      await replacement.dispose();await ui.original.dispose();
    }
  } finally {await page.unroute("**/*",outer);for(const [k,v] of Object.entries(handlers))page.off(k,v)}
  const complete=records.length===scenarios.length;
  const controlsHealthy=complete&&records.every(r=>r.ordinaryClose.opener.focused&&r.ordinaryNext.hit&&r.ordinaryNext.still&&
    r.ordinaryNext.sameActive&&r.freshClose.opener.focused&&r.freshNext.hit&&r.freshNext.still&&r.freshNext.sameActive);
  const safeComplete=complete&&controlsHealthy&&boundarySafe();
  const byEntry=["settings","new"].filter(kind=>entry==="all"||entry===kind).map(kind=>{
    const rows=records.filter(r=>r.kind===kind),bothDirections=rows.length===2&&new Set(rows.map(r=>r.direction)).size===2;
    const naturalRecoveryEither=rows.some(r=>r.naturalRecovery);
    const bothDirectionsLost=safeComplete&&bothDirections&&!naturalRecoveryEither&&rows.every(r=>r.qualifiedScenarioLoss);
    return {kind,tests:rows.length,accepted:rows.filter(r=>r.pass).length,bothDirections,naturalRecoveryEither,bothDirectionsLost,
      qualifiedScenarios:safeComplete?rows.filter(r=>r.qualifiedScenarioLoss).map(r=>r.tag):[],
      qualified:bothDirectionsLost?rows.map(r=>r.tag):[]};
  });
  return {passed:safeComplete&&records.every(r=>r.pass),marker:"alias-new-toolbar-opener-route-focus-v2",
    coverageComplete:complete,controlsHealthy,boundarySafe:boundarySafe(),accepted:records.filter(r=>r.pass).length,tests:scenarios.length,
    qualifiedScenarioLosses:safeComplete?records.filter(r=>r.qualifiedScenarioLoss).map(r=>r.tag):[],
    qualifiedLoss:byEntry.flatMap(x=>x.qualified),byEntry,
    records,actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,realWrites:0,fakeWrites:0,realProviderCalls:0,
    scope:"Alias toolbar remount after browser history; trusted in-document down/up and sustained concrete wrong native control, independent directions paired per Settings/New. No Save, test, enable or data mutation."};
}
