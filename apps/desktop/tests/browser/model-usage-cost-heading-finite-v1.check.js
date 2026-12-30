async function(page){
  const check=(ok,msg,d)=>{if(!ok)throw Error("Fixture precondition: "+msg+(d===undefined?"":" "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const origin=new URL(page.url()).origin,boot=new URL(page.url()),marker="model-usage-cost-heading-finite-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&!boot.search&&!boot.hash&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&typeof window.__usageHeadingMount==="function"&&
      !document.querySelector("[data-usage-heading-host]")&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral built entry");
  const scenes=[
    {id:"zh-light",locale:"zh-CN",theme:"default-light",cost:"价值估算",by:"按模型统计",labels:["非缓存输入","输出","缓存读取","缓存写入"]},
    {id:"en-dark",locale:"en-US",theme:"default-dark",cost:"Estimated value",by:"By model",labels:["Uncached input","Output","Cache read","Cache write"]},
  ];
  // Independent explicitly frozen synthetic numeric and display expectations.
  const source=[
    {name:"Fictional ordinary cost",tokens:[1_000_000,2_000_000,250_000,0],tokenUsage:3_250_000,prices:[2,3,4,5]},
    {name:"Fictional genuine overflow",tokens:[2_000_000,0,0,0],tokenUsage:2_000_000,prices:[Number.MAX_VALUE,0,0,0]},
    {name:"Fictional finite heading",tokens:[1,1,1,1],tokenUsage:4,prices:[1e308,1e308,1e308,1e308]},
  ];
  const golden=[
    {name:source[0].name,heading:"$9.0000",values:["$2.0000","$6.0000","$1.0000","$0.0000"]},
    {name:source[1].name,heading:"$Infinity",values:["$Infinity","$0.0000","$0.0000","$0.0000"]},
    {name:source[2].name,heading:"$4e+302",values:["$1e+302","$1e+302","$1e+302","$1e+302"]},
  ];
  check([1e308,1e302,4e302].every(Number.isFinite)&&source[2].prices.every(x=>x>=0)&&source[2].tokens.every(x=>x===1),
    "Finite component products, finite component costs and finite total mathematically predeclared");
  const rawDenied=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[],sockets=[];
  const guard=route=>{const r=route.request(),u=new URL(r.url());
    if(r.method()!=="GET"||r.postData()!==null||u.origin!==origin||u.search||
      /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){
      rawDenied.push([r.method(),u.origin,u.pathname]);return route.abort("blockedbyclient")}
    return route.fallback()
  };
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    requestfailed:r=>requestFailures.push([r.request().method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},
    filechooser:()=>pickers.push(true),websocket:()=>sockets.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  await page.evaluate(()=>{
    const a=window.usageHeadingAudit={phase:null,blocked:[],keys:[],clicks:[],fetch:0,xhr:0,socket:0,open:0,clipboard:0,files:0,submits:0,beacon:0};
    const scope=()=>{const host=document.querySelector("[data-usage-heading-host]"),opener=host?.querySelector("[data-fixture-cost-opener]");
      const ds=[...document.querySelectorAll('[role="dialog"]')];return {opener,dialog:ds.length===1?ds[0]:null}};
    const stop=(e,why)=>{a.blocked.push({event:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const {opener}=scope();
      if(a.phase?.kind==="open"&&e.isTrusted&&e.detail===0&&opener?.isConnected&&opener.contains(e.target)){
        a.clicks.push({scene:a.phase.scene,trusted:e.isTrusted,detail:e.detail});return}
      stop(e,"Only fictional read-only display opener");
    },true);
    for(const type of ["keydown","keyup"])document.addEventListener(type,e=>{
      const p=a.phase,{opener,dialog}=scope(),active=document.activeElement,
        owner=active===opener?"opener":dialog?.contains(active)?"dialog":"other",down=type==="keydown";
      const rec={scene:p?.scene,kind:p?.kind,type,key:e.key,owner,trusted:e.isTrusted,focused:document.hasFocus()};a.keys.push(rec);
      const okay=p?.kind==="open"&&e.key==="Enter"&&(down?owner==="opener":owner==="opener"||owner==="dialog")||
        p?.kind==="close"&&e.key==="Escape"&&(down?owner==="dialog":owner==="dialog"||owner==="opener");
      if(!okay||!rec.focused||!e.isTrusted||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.repeat)
        stop(e,"Only trusted local Enter/Escape");
    },true);
    for(const k of ["pointerdown","pointerup","dblclick","auxclick","contextmenu","wheel","beforeinput","input","change","copy","cut","paste"])
      document.addEventListener(k,e=>stop(e,"No pointer action, editing or clipboard"),{capture:true,passive:false});
    document.addEventListener("submit",e=>{++a.submits;stop(e,"No submission")},true);
    window.fetch=()=>{++a.fetch;return Promise.reject(Error("No fixture transport"))};
    window.XMLHttpRequest=function(){++a.xhr;throw Error("No XHR")};
    window.WebSocket=function(){++a.socket;throw Error("No socket")};
    window.EventSource=function(){++a.socket;throw Error("No EventSource")};
    navigator.sendBeacon=()=>{++a.beacon;return false};
    window.open=()=>{++a.open;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["read","readText","write","writeText"].map(k=>[k,async()=>{++a.clipboard;throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,k,{configurable:true,value:async()=>{++a.files;throw Error("No physical file")},});
    const click=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){++a.files;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;
    if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file"){++a.files;return}return picker.apply(this,args)};
  });
  const snap=()=>page.evaluate(()=>window.usageHeadingFixture.snapshot());
  const frame=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))});
  const quiet=async()=>{for(let i=0;i<8;i++){await frame();await page.waitForTimeout(80);const a=await snap();await frame();await page.waitForTimeout(80);const b=await snap();
    if(eq(a,b))return b}throw Error("Fixture did not settle")};
  const audit=()=>page.evaluate(()=>{const a=window.usageHeadingAudit;return {phase:a.phase,blocked:a.blocked,keys:a.keys,clicks:a.clicks,
    fetch:a.fetch,xhr:a.xhr,socket:a.socket,open:a.open,clipboard:a.clipboard,files:a.files,submits:a.submits,beacon:a.beacon}});
  const clean=()=>[rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,sockets].every(x=>!x.length);
  const safe=a=>!a.phase&&!a.blocked.length&&[a.fetch,a.xhr,a.socket,a.open,a.clipboard,a.files,a.submits,a.beacon].every(x=>x===0);
  const sample=(dialog,title)=>dialog.evaluate((el,title)=>{
    const visible=node=>{
      if(!node||!node.isConnected||getComputedStyle(node).visibility!=="visible")return false;
      const r=node.getBoundingClientRect(),d=el.getBoundingClientRect();
      return r.width>0&&r.height>0&&r.top>=d.top&&r.bottom<=d.bottom+1&&r.left>=d.left&&r.right<=d.right+1&&
        r.top>=0&&r.bottom<=innerHeight+1&&r.left>=0&&r.right<=innerWidth+1&&
        node.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))
    };
    const textVisible=(node,row)=>{
      if(!node||!node.textContent.trim())return false;
      const range=document.createRange();range.selectNodeContents(node);const boxes=[...range.getClientRects()],r=row.getBoundingClientRect();
      return boxes.length>0&&boxes.every(b=>b.width>0&&b.height>0&&b.left>=r.left-.5&&b.right<=r.right+.5&&
        b.top>=r.top-.5&&b.bottom<=r.bottom+.5&&b.left>=0&&b.right<=innerWidth+.5&&b.top>=0&&b.bottom<=innerHeight+.5)
    };
    return [...el.querySelectorAll("article")].map(row=>{
      const strong=row.querySelector("strong"),pairs=[...row.querySelectorAll("dl > div")],
        headings=[...row.querySelectorAll("span[title]")].filter(x=>x.title===title);
      return {name:strong?.textContent.trim(),aria:row.getAttribute("aria-label"),
        labels:pairs.map(p=>p.querySelector("dt")?.textContent.trim()),values:pairs.map(p=>p.querySelector("dd")?.textContent.trim()),
        valueTitles:pairs.map(p=>p.querySelector("dd")?.title),heading:headings.length===1?headings[0].textContent.trim():null,
        headingCount:headings.length,headingTitle:headings[0]?.title??null,
        visible:visible(row),textVisible:textVisible(strong,row)&&pairs.every(p=>textVisible(p.querySelector("dt"),row)&&
          textVisible(p.querySelector("dd"),row))&&headings.every(h=>textVisible(h,row))}
    });
  },title);
  const records=[];
  try{
    await page.setViewportSize({width:1100,height:1000});
    for(const scene of scenes){
      await page.emulateMedia({colorScheme:scene.theme==="default-light"?"light":"dark",reducedMotion:"reduce",forcedColors:"none"});
      const beforeAudit=await audit();check(safe(beforeAudit)&&await page.locator("[data-usage-heading-host]").count()===0,"Fresh guarded scene");
      await page.evaluate(id=>{window.usageHeadingFixture=window.__usageHeadingMount(id)},scene.id);
      await page.waitForFunction(id=>{const s=window.usageHeadingFixture.snapshot();
        return s.scene===id&&s.active&&document.querySelector('[data-usage-heading-scene="'+id+'"][data-active="true"]')},scene.id);
      const initial=await quiet(),opener=page.locator("[data-fixture-cost-opener]"),
        dialog=page.getByRole("dialog",{name:scene.cost+" · "+scene.by,exact:true});
      const authority=initial.active&&initial.metric===null&&initial.opens===0&&initial.closes===0&&initial.commits>=1&&
        initial.unique&&initial.overrides===2&&eq(initial.inputs,source)&&
        await page.evaluate(s=>document.documentElement.lang===s.locale&&document.documentElement.dataset.theme===s.theme,scene);
      check(authority&&await opener.count()===1&&await opener.isVisible()&&await opener.isEnabled(),"Accepted actual immutable fixture props and exact opener",initial);
      await opener.focus();check(await opener.evaluate(el=>el===document.activeElement&&document.hasFocus()),"Real local focus");
      await page.evaluate(id=>{window.usageHeadingAudit.phase={scene:id,kind:"open"}},scene.id);
      await page.keyboard.press("Enter");await dialog.waitFor({state:"visible"});
      await page.waitForFunction(()=>{const ds=[...document.querySelectorAll('[role="dialog"]')];
        return ds.length===1&&ds[0].contains(document.activeElement)&&document.hasFocus()&&ds[0].querySelectorAll("article").length===3});
      await page.evaluate(()=>{window.usageHeadingAudit.phase=null});
      await quiet();await frame();const first=await sample(dialog,scene.cost);await page.waitForTimeout(100);await frame();const second=await sample(dialog,scene.cost);
      const opened=await quiet();check(eq(first,second)&&opened.metric==="cost"&&opened.opens===1&&opened.closes===0&&eq(opened.inputs,source),"Stable actual visible cost DOM",second);
      const allDetails=second.length===3&&second.every((r,i)=>r.name===golden[i].name&&r.aria===r.name&&r.visible&&r.textVisible&&
        r.headingCount===1&&r.headingTitle===scene.cost&&eq(r.labels,scene.labels)&&eq(r.values,golden[i].values)&&eq(r.valueTitles,r.values));
      const ordinary=allDetails&&second[0].heading===golden[0].heading,overflow=allDetails&&second[1].heading===golden[1].heading;
      const beforeClose=await audit();check(safe(beforeClose)&&clean(),"No privileged transport or action while open");
      await page.evaluate(id=>{window.usageHeadingAudit.phase={scene:id,kind:"close"}},scene.id);
      await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});
      await page.waitForFunction(()=>document.activeElement===document.querySelector("[data-fixture-cost-opener]")&&document.hasFocus());
      await page.evaluate(()=>{window.usageHeadingAudit.phase=null});
      const closed=await quiet(),end=await audit(),keys=end.keys.slice(beforeAudit.keys.length),clicks=end.clicks.slice(beforeAudit.clicks.length);
      const focusRestored=await opener.evaluate(el=>el===document.activeElement&&document.hasFocus());
      const exactKeys=keys.length===4&&keys.every((k,i)=>k.scene===scene.id&&k.kind===(i<2?"open":"close")&&
        k.type===(i%2===0?"keydown":"keyup")&&k.key===(i<2?"Enter":"Escape")&&k.trusted&&k.focused&&
        (i!==0||k.owner==="opener")&&(i!==2||k.owner==="dialog"));
      const controlsHealthy=authority&&ordinary&&overflow&&focusRestored&&exactKeys&&clicks.length===1&&clicks[0].scene===scene.id&&clicks[0].trusted&&clicks[0].detail===0&&
        closed.metric===null&&closed.active&&closed.opens===1&&closed.closes===1&&eq(closed.inputs,source)&&safe(end)&&clean();
      const qualified=controlsHealthy&&second[2].heading==="$Infinity",correct=controlsHealthy&&second[2].heading===golden[2].heading;
      records.push({scene:scene.id,authority,allDetails,ordinary,overflow,controlsHealthy,qualified,correct,focusRestored,initial,opened,rows:second,closed,keys,clicks,realOperations:0});
      await page.evaluate(()=>{window.usageHeadingFixture.dispose();delete window.usageHeadingFixture});await frame();
      check(await page.locator("[data-usage-heading-host]").count()===0&&await page.locator('[role="dialog"]').count()===0,"Scene disposed");
    }
  }finally{
    await page.evaluate(()=>{if(window.usageHeadingFixture){window.usageHeadingFixture.dispose();delete window.usageHeadingFixture}}).catch(()=>{});
    await page.emulateMedia({colorScheme:null,reducedMotion:null,forcedColors:null});
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const boundary=await audit(),complete=records.length===2,controlsHealthy=complete&&records.every(r=>r.controlsHealthy),
    boundarySafe=clean()&&safe(boundary),qualifiedFiniteHeadingRoundtrip=controlsHealthy&&boundarySafe&&records.every(r=>r.qualified),
    passed=controlsHealthy&&boundarySafe&&records.every(r=>r.correct);
  return {passed,complete,controlsHealthy,boundarySafe,decisive:qualifiedFiniteHeadingRoundtrip||passed,qualifiedFiniteHeadingRoundtrip,
    records,boundary,rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,sockets,realOperations:0,
    scope:"Actual isolated production-built ModelUsageDialog inside real active KeepAlive, two locale/theme scenes, three visible fictional legal pricing rows. Only local read-only Enter/Escape display. A finite component/total heading must be finite; ordinary and genuinely unrepresentable totals unchanged. No billing, real configuration, provider, account, service, file or network operation."};
}
