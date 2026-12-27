async page => {
  // Local-only target drag identity across an accepted fake alias catalog update.
  // No Save, PUT, model selection, delete, provider, or real API operation.
  const check=(ok,m,v)=>{if(!ok)throw Error(m+(v===undefined?"":": "+JSON.stringify(v)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated synthetic loopback only");
  const ID="alias:00000000-0000-4000-8000-0000000000d1", NAME="Fictional local drag group";
  const models=[
    {key:"A",hash:"caff0000000000a1",id:"00000000-0000-4000-8000-0000000000a1",label:"Fictional drag target A"},
    {key:"B",hash:"caff0000000000b1",id:"00000000-0000-4000-8000-0000000000b1",label:"Fictional drag target B"},
    {key:"C",hash:"caff0000000000c1",id:"00000000-0000-4000-8000-0000000000c1",label:"Fictional drag target C"}
  ];
  const byKey=k=>models.find(x=>x.key===k);
  const targets=keys=>keys.map(k=>({id:byKey(k).id,source:{type:"api",model_hash:byKey(k).hash},enabled:true}));
  const cases=[
    {tag:"trusted-pointer-no-refresh",method:"pointer-control",remote:null,drop:"C",expected:["B","C","A"],control:true},
    {tag:"trusted-pointer-accepted-order",method:"pointer-held",remote:["C","A","B"],drop:"B",expected:["C","B","A"]},
    {tag:"dom-accepted-order",method:"dom-held",remote:["C","A","B"],drop:"B",expected:["C","B","A"]},
    {tag:"dom-source-removed",method:"dom-held",remote:["C","B"],drop:"B",expected:["C","B"]}
  ];
  const actualTransport=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[],records=[];
  const onError=e=>pageErrors.push(String(e));
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])};
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true);
  page.on("pageerror",onError);page.on("console",onConsole);page.on("response",onResponse);
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  const guard=route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    const apiPath=u.pathname==="/api"||u.pathname.startsWith("/api/")||u.pathname==="/__byok-api__/api"||u.pathname.startsWith("/__byok-api__/api/");
    if(m!=="GET"||u.origin!==origin||apiPath){actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient")}
    return route.fallback();
  };
  await page.route("**/*",guard);
  await page.addInitScript(()=>{
    const g=window.aliasTargetDragBoundary={forbiddenClicks:[],blocked:[],clipboardAttempts:0,openAttempts:0,fileAttempts:0,
      events:[],sourceNode:null,fixtureCommitReads:0};
    // Deny all mutations even during setup and through the demo wrapper.
    // Exact fake locale-matched Commit GET prevents a cached sibling's automatic
    // locale PATCH; no write is allowed, including fake writes.
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
      const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(method!=="GET"||u.origin!==location.origin){
        g.blocked.push([method,u.origin,u.pathname]);return Promise.resolve(Response.json({message:"Fixture denies every mutation"},{status:403}));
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
    const reject=(e,label)=>{g.forbiddenClicks.push(label);e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(el?.closest('input[type="file"]')){g.fileAttempts++;e.preventDefault();e.stopImmediatePropagation();return}
      const btn=el?.closest("button,a,[role=button],[role=menuitem]");
      if(!btn)return;
      const text=(btn.textContent??"").trim();
      if(/^(保存|删除|测试|取消测试|确认|新建模型组|保存并测试|确认导入)$/.test(text)||el?.closest("[role=option]"))reject(e,text||"option");
    },true);
    const row=e=>{
      const el=e.target instanceof Element?e.target:null;
      const r=el?.closest('[draggable="true"]');
      const dlg=r?.closest('[role="dialog"]');
      const id=dlg?.getAttribute("aria-labelledby");
      if(!r||!dlg||document.getElementById(id??"")?.textContent?.trim()!=="编辑模型组")return null;
      const title=r.querySelector("span")?.textContent?.trim()??"";
      return /^[123]\. Fictional drag target [ABC]$/.test(title)?{r,title}:null;
    };
    // Capture source and target prior to React updates. Bubble dragstart reads
    // the data set by React's handler, not the initially empty data store.
    document.addEventListener("dragstart",e=>{
      const a=row(e);if(!a)return;
      g.sourceNode=a.r;
      g.events.push({kind:"start",title:a.title,trusted:e.isTrusted,data:null,time:performance.now()});
    },true);
    document.addEventListener("dragstart",e=>{
      const a=row(e);if(!a)return;
      const latest=g.events.at(-1);
      if(latest?.kind==="start")latest.data=e.dataTransfer?.getData("text/plain")??null;
    });
    document.addEventListener("drop",e=>{
      const a=row(e);if(!a)return;
      g.events.push({kind:"drop",title:a.title,trusted:e.isTrusted,data:e.dataTransfer?.getData("text/plain")??null,time:performance.now()});
    },true);
    document.addEventListener("dragend",e=>{
      const a=row(e);
      if(a||g.sourceNode)g.events.push({kind:"end",title:a?.title??null,trusted:e.isTrusted,time:performance.now()});
    },true);
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const nav=page.getByRole("navigation").getByRole("link",{name:"模型组",exact:true});
  const dialog=page.getByRole("dialog",{name:"编辑模型组",exact:true});
  const cancel=dialog.getByRole("button",{name:"取消",exact:true});
  const row=k=>dialog.locator('[draggable="true"]').filter({hasText:byKey(k).label});
  const rowLabel=k=>row(k).getByText(new RegExp("^[123]\\. "+byKey(k).label+"$"));
  const audit=()=>page.evaluate(()=>window.aliasTargetDragProbe.audit());
  const order=async()=>{
    const actual=await dialog.locator('[draggable="true"]').evaluateAll(rs=>rs.map(r=>r.querySelector("span")?.textContent?.trim()??""));
    check(actual.every(x=>/^[123]\. Fictional drag target [ABC]$/.test(x)),"Unexpected/nonunique target row labels",actual);
    const sorted=actual.slice().sort((a,b)=>Number(a.split(".")[0])-Number(b.split(".")[0]));
    check(sorted.every((x,i)=>x.startsWith((i+1)+". ")),"Noncontiguous target row numbers",actual);
    return sorted.map(x=>x.at(-1));
  };
  async function waitOrder(keys){
    try{
      for(let i=0;i<keys.length;i++)await dialog.getByText((i+1)+". "+byKey(keys[i]).label,{exact:true}).waitFor({state:"visible",timeout:4000});
      await frames();
      return eq(await order(),keys);
    }catch{return false}
  }
  const safe=s=>s.blocked.length===0&&s.underlyingWrites.length===0&&s.guard.blocked.length===0&&s.guard.forbiddenClicks.length===0&&
    s.guard.openAttempts===0&&s.guard.fileAttempts===0&&s.guard.clipboardAttempts===0&&!s.savedCommit&&
    [actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0);
  async function setup(t){
    const entry=new URL("/__byok-api__/tests/browser/aliases.html",origin);
    entry.searchParams.set("locale","zh-CN");entry.searchParams.set("aliasTargetDragAuthority",t.tag);entry.hash="/harness/cursor";
    await page.setViewportSize({width:1280,height:900});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});await nav.waitFor();
    await page.evaluate(async({ID,NAME,models})=>{
      if(!window.aliasFixture||"__TAURI_INTERNALS__" in window)throw Error("Synthetic Web only");
      const f=window.aliasFixture,old=window.fetch,g=window.aliasTargetDragBoundary;
      const config=models.map((x,i)=>({
        model_hash:x.hash,sort_order:i,display_name:x.label,group_name:null,type:"openai",
        base_url:"http://127.0.0.1:"+(9+i),api_key:"fictional-marker-"+x.key,use_full_url:false,model_id:"fictional-model-"+x.key,
        tooltip_data:"Fictional target "+x.key,reasoning_effort:null,openai_endpoint:"/v1/responses",openai_extra_params_enabled:false,
        openai_extra_params:{},custom_headers_enabled:false,custom_headers:{},strip_images:false,anthropic_extra_params_enabled:false,
        anthropic_extra_params:{},context_window_tokens:null,max_completion_tokens:null,anthropic_max_tokens:null,anthropic_thinking_effort:null,
        thinking_budget_tokens:null,system_prompt_enabled:false,system_prompt:"",system_prompt_position:"before",created_at_ms:1,updated_at_ms:1
      }));
      const target=k=>{const x=models.find(x=>x.key===k);return {id:x.id,source:{type:"api",model_hash:x.hash},enabled:true}};
      const base={id:ID,display_name:NAME,description:"Fictional unmodified group description",enabled:true,sticky:true,return_mode:"new_sessions",
        sort_order:0,created_at_ms:100,updated_at_ms:100,targets:["A","B","C"].map(target)};
      f.aliases=[structuredClone(base)];
      const p=window.aliasTargetDragProbe={phase:"initial",reads:[],blocked:[],base};
      function readResponse(res,path){
        const r={phase:p.phase,path,status:res.status,consumed:null};p.reads.push(r);
        for(const kind of ["json","text"]){
          const parse=res[kind].bind(res);res[kind]=async()=>{const v=await parse();r.consumed=kind;return v};
        }
        return res;
      }
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||method!=="GET"){
          p.blocked.push([method,u.pathname]);return Response.json({message:"Fixture denies all writes"},{status:403});
        }
        const prefix="/__byok-api__/api";
        if(u.pathname===prefix+"/models")return readResponse(Response.json(config),"/models");
        if(u.pathname===prefix+"/aliases")return readResponse(Response.json(f.aliases),"/aliases");
        if(u.pathname===prefix+"/aliases/settings")return readResponse(await old(input,init),"/aliases/settings");
        if(u.pathname===prefix+"/channels")return Response.json({selection:{mode:"all"},channels:[]});
        return old(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      p.snapshot=()=>{
        const s=appStore.getSnapshot();return {aliases:structuredClone(s.aliases),models:s.models.map(m=>m.model_hash),
          status:s.aliasConfigStatus,busy:s.busy};
      };
      p.publish=async keys=>{
        p.phase="publication";
        f.aliases=[{...structuredClone(base),updated_at_ms:200,targets:keys.map(target)}];
        await appStore.refreshAliases();p.phase="settled";
        return p.audit();
      };
      p.audit=()=>{
        const current=Array.from(document.querySelectorAll('[role="dialog"] [draggable="true"]'))
          .find(r=>r.querySelector("span")?.textContent?.trim().endsWith("Fictional drag target A"));
        return {snapshot:p.snapshot(),mockAliases:structuredClone(f.aliases),reads:structuredClone(p.reads),blocked:structuredClone(p.blocked),
          underlyingWrites:f.events.filter(e=>!e.startsWith("GET ")),savedCommit:f.savedCommit,
          guard:{forbiddenClicks:g.forbiddenClicks.slice(),blocked:g.blocked.slice(),clipboardAttempts:g.clipboardAttempts,
            openAttempts:g.openAttempts,fileAttempts:g.fileAttempts,events:structuredClone(g.events),sourceConnected:!!g.sourceNode?.isConnected,
            sourceSameNode:!!current&&current===g.sourceNode,fixtureCommitReads:g.fixtureCommitReads}};
      };
      await appStore.refresh();
    },{ID,NAME,models});
    const initial=await audit();
    check(safe(initial)&&initial.snapshot.status==="ready"&&initial.snapshot.aliases.length===1&&!initial.snapshot.busy&&
      initial.snapshot.aliases[0].id===ID&&initial.snapshot.aliases[0].created_at_ms===100&&initial.snapshot.aliases[0].updated_at_ms===100&&
      eq(initial.snapshot.aliases[0].targets,targets(["A","B","C"]))&&eq(initial.snapshot.models,models.map(x=>x.hash))&&
      ["/aliases","/aliases/settings"].every(path=>initial.reads.some(r=>r.phase==="initial"&&r.path===path&&r.status===200&&r.consumed==="json")),
      "Initial actual accepted standalone alias catalog absent",initial);
    await nav.click();await page.waitForURL(u=>u.hash==="#/model-groups");await frames();
    const edit=page.getByText(NAME,{exact:true}).locator("xpath=..").getByRole("button",{name:"编辑",exact:true});
    await edit.waitFor();check(await edit.count()===1,"Unique exact editor opener missing");
    await edit.click();await dialog.waitFor();check(await waitOrder(["A","B","C"]),"Initial actual editor target order absent");
    return {initial,edit};
  }
  async function publish(t){
    if(!t.remote)return {published:null,rendered:true,after:await audit()};
    const published=await page.evaluate(keys=>window.aliasTargetDragProbe.publish(keys),t.remote);
    check(safe(published)&&published.snapshot.status==="ready"&&published.snapshot.aliases.length===1&&
      published.snapshot.aliases[0].id===ID&&published.snapshot.aliases[0].created_at_ms===100&&published.snapshot.aliases[0].updated_at_ms===200&&
      eq(published.snapshot.aliases[0].targets,targets(t.remote))&&eq(published.mockAliases,published.snapshot.aliases)&&
      ["/aliases","/aliases/settings"].every(path=>published.reads.some(r=>r.phase==="publication"&&r.path===path&&r.status===200&&r.consumed==="json")),
      "Actual consumed accepted remote order/same identity absent",published);
    // Original main has no visible rebase; that is not evidence of a
    // drag-index mistake. Only classify cases after this precondition holds.
    const rendered=await waitOrder(t.remote);
    return {published,rendered,after:await audit()};
  }
  async function point(k){
    const label=rowLabel(k);await label.scrollIntoViewIfNeeded();check(await label.count()===1,"Unique actual row title absent");
    const rect=await label.boundingBox();
    check(!!rect&&rect.width>1&&rect.height>1,"Target not visibly positioned");
    const p={x:rect.x+Math.min(rect.width/2,40),y:rect.y+rect.height/2};
    const hit=await label.evaluate((el,p)=>{const h=document.elementFromPoint(p.x,p.y);return h===el||el.contains(h)},p);
    check(hit,"Pointer target not hit-testable");return p;
  }
  async function nativeHeld(t){
    let down=false,middle=null,begin=null,problem=null;
    try{
      const a=await point("A");
      await page.mouse.move(a.x,a.y);await page.mouse.down();down=true;
      // Actual native drag threshold; move twice so Chromium generates
      // dragstart/dragover before the accepted catalog read.
      await page.mouse.move(a.x+12,a.y,{steps:3});
      await page.mouse.move(a.x+20,a.y,{steps:2});
      try{await page.waitForFunction(()=>window.aliasTargetDragBoundary.events.some(e=>e.kind==="start"),{},{timeout:4000})}
      catch{problem="no trusted browser dragstart while pointer held";return {middle,begin,problem}}
      begin=await audit();
      const start=begin.guard.events.find(e=>e.kind==="start");
      if(!start?.trusted||start.title!=="1. "+byKey("A").label||start.data!==byKey("A").id||
        begin.guard.events.some(e=>e.kind==="end"||e.kind==="drop")){
        problem="native dragstart/source/transfer/held prerequisite not established";return {middle,begin,problem};
      }
      middle=await publish(t);
      if(!middle.rendered||!middle.after.guard.sourceSameNode||!middle.after.guard.sourceConnected||
        middle.after.guard.events.some(e=>e.kind==="end"||e.kind==="drop")){
        problem="browser cancelled held drag, source changed, or accepted order not rendered";return {middle,begin,problem};
      }
      const destination=await point(t.drop);
      await page.mouse.move(destination.x,destination.y,{steps:8});
      await page.mouse.move(destination.x+1,destination.y,{steps:1});
      await page.mouse.up();down=false;
      try{await page.waitForFunction(()=>window.aliasTargetDragBoundary.events.some(e=>e.kind==="drop"),{},{timeout:4000})}
      catch{problem="native drop not delivered to an actual editor row"}
      return {middle,begin,problem};
    }finally{if(down)await page.mouse.up().catch(()=>{});}
  }
  async function domHeld(t){
    // As in historical alias-reorder-identity, deterministic actual DOM
    // event handlers with one DataTransfer; explicitly untrusted/synthetic.
    const transfer=await page.evaluateHandle(()=>new DataTransfer());
    let middle=null,begin=null,problem=null;
    try{
      await row("A").dispatchEvent("dragstart",{dataTransfer:transfer});
      await frames();begin=await audit();
      const start=begin.guard.events.find(e=>e.kind==="start");
      if(start?.trusted!==false||start.title!=="1. "+byKey("A").label||start.data!==byKey("A").id||
        begin.guard.events.some(e=>e.kind==="end"||e.kind==="drop")){
        problem="DOM dragstart/shared transfer did not establish source";return {middle,begin,problem};
      }
      middle=await publish(t);
      const removed=!t.remote.includes("A");
      if(!middle.rendered||(!removed&&(!middle.after.guard.sourceSameNode||!middle.after.guard.sourceConnected))||
        (removed&&middle.after.guard.sourceConnected)||middle.after.guard.events.some(e=>e.kind==="end"||e.kind==="drop")){
        problem="accepted order not rendered or source identity/detachment not established";return {middle,begin,problem};
      }
      await row(t.drop).dispatchEvent("dragover",{dataTransfer:transfer});
      await row(t.drop).dispatchEvent("drop",{dataTransfer:transfer});
      await frames();
      if(await row("A").count()===1)await row("A").dispatchEvent("dragend",{dataTransfer:transfer});
      return {middle,begin,problem};
    }finally{await transfer.dispose()}
  }
  try{
    for(const t of cases){
      const {initial,edit}=await setup(t);
      let middle=null,begin=null,problem=null;
      if(t.method==="pointer-control"){
        await row("A").dragTo(row(t.drop),{sourcePosition:{x:16,y:18},targetPosition:{x:16,y:18}});
      }else{
        const r=t.method==="pointer-held"?await nativeHeld(t):await domHeld(t);
        middle=r.middle;begin=r.begin;problem=r.problem;
      }
      await frames();await page.waitForTimeout(200);await frames();
      const settled=await audit(),actual=await order();
      const starts=settled.guard.events.filter(e=>e.kind==="start"),drops=settled.guard.events.filter(e=>e.kind==="drop");
      const desiredTrusted=t.method!=="dom-held",destinationOrder=t.remote??["A","B","C"],
        destinationTitle=(destinationOrder.indexOf(t.drop)+1)+". "+byKey(t.drop).label;
      const eventCoverage=starts.length===1&&drops.length===1&&starts[0].trusted===desiredTrusted&&drops[0].trusted===desiredTrusted&&
        starts[0].title==="1. "+byKey("A").label&&starts[0].data===byKey("A").id&&drops[0].title===destinationTitle&&
        drops[0].data===byKey("A").id&&drops[0].time>=starts[0].time;
      const accepted=middle?.published?.snapshot??initial.snapshot;
      const expectedBefore=t.remote??["A","B","C"];
      // If a held pointer was cancelled before publication, the accepted
      // state remains A/B/C. In that case report incomplete, never false RED.
      const actualAuthorityBefore=middle?.published?expectedBefore:["A","B","C"];
      check(safe(settled)&&eq(settled.snapshot.aliases,accepted.aliases)&&eq(settled.mockAliases,accepted.aliases),
        "Drag changed actual accepted/fake rows or violated transport boundary",settled);
      const covered=!problem&&eventCoverage&&(t.control||!!middle?.rendered);
      const correct=covered&&eq(actual,t.expected);
      // Index-retarget signature: C (old index0) moved instead of A after C,A,B;
      // or C moved when A was absent. Distinguish generic incomplete behavior.
      const oldIndexWrong=t.remote&&(t.remote.includes("A")?eq(actual,["A","B","C"]):eq(actual,["B","C"]));
      await cancel.click();await dialog.waitFor({state:"hidden"});await edit.click();await dialog.waitFor();
      check(await waitOrder(actualAuthorityBefore),"Cancel/reopen did not restore accepted remote list");
      await cancel.click();await dialog.waitFor({state:"hidden"});
      const final=await audit();
      check(safe(final)&&eq(final.snapshot.aliases,accepted.aliases)&&eq(final.mockAliases,accepted.aliases),"Canceled drag altered actual authority",final);
      records.push({tag:t.tag,method:t.method,initial,begin,middle,problem,settled,actual,expected:t.expected,eventCoverage,covered,correct,oldIndexWrong,final});
    }
  }finally{
    await page.unroute("**/*",guard);page.off("pageerror",onError);page.off("console",onConsole);page.off("response",onResponse);
    page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
  }
  const boundarySafe=[actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0);
  const controlsHealthy=records.some(r=>r.tag==="trusted-pointer-no-refresh"&&r.correct);
  const coverageComplete=records.length===cases.length&&records.every(r=>r.covered);
  const qualifies=r=>controlsHealthy&&boundarySafe&&r.covered&&r.oldIndexWrong;
  return {passed:boundarySafe&&controlsHealthy&&coverageComplete&&records.every(r=>r.correct),controlsHealthy,boundarySafe,coverageComplete,
    accepted:records.filter(r=>r.correct).length,tests:cases.length,
    qualifiedTrustedIndexWrong:records.filter(r=>r.method==="pointer-held"&&qualifies(r)).map(r=>r.tag),
    qualifiedDeterministicIndexWrong:records.filter(r=>r.method==="dom-held"&&qualifies(r)).map(r=>r.tag),
    records,actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,realWrites:0,realDeletes:0,
    scope:"Actual trusted pointer distinguished from deterministic untrusted DOM drag handlers; all local only, no Save/PUT/provider"};
}
