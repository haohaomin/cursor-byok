async function(page){
  const check=(ok,msg,d)=>{if(!ok)throw Error("Fixture precondition: "+msg+(d===undefined?"":" "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const origin=new URL(page.url()).origin,boot=new URL(page.url()),marker="model-usage-token-price-lookup-v1",N=2048;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&!boot.search&&!boot.hash&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&typeof window.__usagePriceLookupMount==="function"&&
      !document.querySelector("[data-usage-price-host]")&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral built entry");
  const scenes=[
    {id:"zh-light",locale:"zh-CN",theme:"default-light",labels:{tokens:"Token 消耗",calls:"LLM 调用",cache:"缓存命中率",cost:"价值估算",
      success:"成功",failure:"异常",input:"非缓存输入",output:"输出",read:"缓存读取",write:"缓存写入",noData:"暂无数据",by:"按模型统计"}},
    {id:"en-dark",locale:"en-US",theme:"default-dark",labels:{tokens:"Token usage",calls:"LLM calls",cache:"Cache hit rate",cost:"Estimated value",
      success:"Successful",failure:"Failed",input:"Uncached input",output:"Output",read:"Cache read",write:"Cache write",noData:"No data",by:"By model"}},
  ];
  const rawDenied=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[],sockets=[];
  const guard=route=>{const r=route.request(),u=new URL(r.url());
    if(r.method()!=="GET"||r.postData()!==null||u.origin!==origin||u.search||
      /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){rawDenied.push([r.method(),u.origin,u.pathname]);return route.abort("blockedbyclient")}
    return route.fallback()
  };
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},response:r=>{
    if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},requestfailed:r=>requestFailures.push([r.method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},
    filechooser:()=>pickers.push(true),websocket:()=>sockets.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  await page.evaluate(()=>{
    const a=window.usagePriceAudit={phase:null,blocked:[],keys:[],clicks:[],fetch:0,xhr:0,socket:0,open:0,clipboard:0,files:0,submits:0};
    const scope=()=>{
      const p=a.phase,host=document.querySelector("[data-usage-price-host]"),
        opener=p&&host?.querySelector('[data-fixture-usage-open="'+p.metric+'"]'),dialogs=[...document.querySelectorAll('[role="dialog"]')];
      return {opener,dialog:dialogs.length===1?dialogs[0]:null}
    };
    const stop=(e,why)=>{a.blocked.push({event:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const {opener}=scope();
      if(a.phase?.kind==="open"&&e.isTrusted&&e.detail===0&&opener?.isConnected&&opener.contains(e.target)){
        a.clicks.push({scene:a.phase.scene,metric:a.phase.metric,generation:a.phase.generation,trusted:e.isTrusted,detail:e.detail});return
      }
      stop(e,"No real activation; only fictional local display opener")
    },true);
    for(const type of ["keydown","keyup"])document.addEventListener(type,e=>{
      const p=a.phase,{opener,dialog}=scope(),active=document.activeElement,owner=active===opener?"opener":dialog?.contains(active)?"dialog":"other",down=type==="keydown";
      const rec={scene:p?.scene,generation:p?.generation,metric:p?.metric,kind:p?.kind,type,key:e.key,owner,trusted:e.isTrusted,focused:document.hasFocus()};
      a.keys.push(rec);
      const okay=p?.kind==="open"&&e.key==="Enter"&&(down?owner==="opener":owner==="opener"||owner==="dialog")||
        p?.kind==="close"&&e.key==="Escape"&&(down?owner==="dialog":owner==="dialog"||owner==="opener");
      if(!okay||!rec.focused||!e.isTrusted||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.repeat)
        stop(e,"Only exact local read-only display Enter/Escape")
    },true);
    for(const k of ["pointerdown","pointerup","dblclick","auxclick","contextmenu","wheel","beforeinput","input","change","copy","cut","paste"])
      document.addEventListener(k,e=>stop(e,"No pointer, editing or clipboard"),{capture:true,passive:false});
    document.addEventListener("submit",e=>{++a.submits;stop(e,"No submission")},true);
    window.fetch=()=>{++a.fetch;return Promise.reject(Error("No fixture transport"))};
    window.XMLHttpRequest=function(){++a.xhr;throw Error("No fixture XHR")};
    window.WebSocket=function(){++a.socket;throw Error("No fixture socket")};
    window.EventSource=function(){++a.socket;throw Error("No event source")};
    window.open=()=>{++a.open;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["read","readText","write","writeText"].map(k=>[k,async()=>{++a.clipboard;throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,k,{configurable:true,value:async()=>{++a.files;throw Error("No file operation")}});
    const click=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){++a.files;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;
    if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file"){++a.files;return}return picker.apply(this,args)};
  });
  const snap=()=>page.evaluate(()=>window.usagePriceFixture.snapshot());
  const frames=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))});
  const settle=async()=>{for(let i=0;i<10;i++){
    await frames();await page.waitForTimeout(100);const a=await snap();await frames();await page.waitForTimeout(100);const b=await snap();
    if(eq(a,b))return b;
  }throw Error("Actual renderer price-read ledger not quiet")};
  const delta=(after,before,g)=>Object.fromEntries(["identity","modelRates","globalRates"].map(k=>[k,after.counts[g][k]-before.counts[g][k]]));
  const zero=d=>Object.values(d).every(x=>x===0);
  const counterTotal=s=>s.counts.reduce((a,b)=>a+b.identity+b.modelRates+b.globalRates,0);
  const sourceRows=[
    {id:"A",tokens:[4_000_000,3_000_000,2_000_000,1_000_000],total:10_000_000,calls:[9,8,1],cache:"33.33%"},
    {id:"B",tokens:[3_000_000,2_000_000,1_000_000,0],total:6_000_000,calls:[5,4,1],cache:"25.00%"},
    {id:"C",tokens:[0,1_000_000,0,0],total:1_000_000,calls:[1,1,0],cache:null},
  ];
  // Explicit independent golden values, not read from observed getter-backed inputs.
  const costs=[
    [[8,9,8,5,30],[18,14,8,0,40],[0,2,0,0,2]],
    [[12,12,10,6,40],[21,16,9,0,46],[0,12,0,0,12]],
  ];
  const expected=(scene,metric,generation)=>sourceRows.map((row,i)=>{
    const l=scene.labels,f=n=>new Intl.NumberFormat(scene.locale).format(n),money=n=>"$"+n.toFixed(4);
    let values,heading=null;
    if(metric==="tokens"){values=row.tokens.map(f);heading=f(row.total)}
    else if(metric==="cost"){values=costs[generation][i].slice(0,4).map(money);heading=money(costs[generation][i][4])}
    else if(metric==="calls")values=row.calls.map(f);
    else values=[row.cache??l.noData,f(row.tokens[0]),f(row.tokens[2]),f(row.tokens[3])];
    const labels=metric==="calls"?[l.calls,l.success,l.failure]:metric==="cache"?[l.cache,l.input,l.read,l.write]:[l.input,l.output,l.read,l.write];
    return {id:"Fictional usage "+row.id,values,labels,heading}
  });
  const sample=dialog=>dialog.evaluate((el,labels)=>{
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
        headings=[...row.querySelectorAll("span[title]")].filter(s=>labels.includes(s.title));
      const r=row.getBoundingClientRect();
      return {id:strong?.textContent.trim(),aria:row.getAttribute("aria-label"),
        labels:pairs.map(p=>p.querySelector("dt")?.textContent.trim()),values:pairs.map(p=>p.querySelector("dd")?.textContent.trim()),
        heading:headings.length===1?headings[0].textContent.trim():null,headingCount:headings.length,
        visible:visible(row),textVisible:textVisible(strong,row)&&pairs.every(p=>textVisible(p.querySelector("dt"),row)&&textVisible(p.querySelector("dd"),row))&&
          headings.every(h=>textVisible(h,row)),height:r.height,width:r.width}
    })
  },["Token 消耗","价值估算","Token usage","Estimated value"]);
  const clean=()=>[rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,sockets].every(x=>x.length===0);
  const boundary=()=>page.evaluate(()=>{const a=window.usagePriceAudit;return {blocked:a.blocked,keys:a.keys,clicks:a.clicks,phase:a.phase,
    fetch:a.fetch,xhr:a.xhr,socket:a.socket,open:a.open,clipboard:a.clipboard,files:a.files,submits:a.submits}});
  const scenesRun=[];
  try{
    await page.setViewportSize({width:1100,height:1000});
    for(const scene of scenes){
      await page.emulateMedia({colorScheme:scene.theme==="default-light"?"light":"dark",reducedMotion:"reduce",forcedColors:"none"});
      const beforeScene=await boundary();
      check(await page.locator("[data-usage-price-host]").count()===0,"Fresh isolated scene");
      await page.evaluate(id=>{window.usagePriceFixture=window.__usagePriceLookupMount(id)},scene.id);
      await page.waitForFunction(id=>{const s=window.usagePriceFixture.snapshot();return s.scene===id&&s.active&&
        document.querySelector('[data-usage-price-scene="'+id+'"][data-active="true"]')},scene.id);
      const initial=await settle();
      check(initial.active&&initial.revision===0&&initial.metric===null&&initial.overrideCount===N&&initial.usageRows===3&&
        initial.commits>=1&&counterTotal(initial)===0&&initial.opens.length===0&&initial.closes===0&&
        await page.evaluate(s=>document.documentElement.lang===s.locale&&document.documentElement.dataset.theme===s.theme,scene),
        "Actual active owner, initial closed rendering has no pricing reads",initial);
      const records=[];
      const openClose=async(metric,generation)=>{
        const prior=await settle(),selector='[data-fixture-usage-open="'+metric+'"]',opener=page.locator(selector),
          dialog=page.getByRole("dialog",{name:scene.labels[metric]+" · "+scene.labels.by,exact:true});
        check(prior.metric===null&&prior.active&&prior.revision===generation&&await opener.count()===1&&await opener.isVisible()&&await opener.isEnabled(),
          "Exact fictional opener in current generation",prior);
        await opener.focus();check(await opener.evaluate(el=>el===document.activeElement&&document.hasFocus()),"Actual local opener focus");
        await page.evaluate(p=>{window.usagePriceAudit.phase=p},{scene:scene.id,kind:"open",metric,generation});
        await page.keyboard.press("Enter");await dialog.waitFor({state:"visible"});
        await page.waitForFunction(()=>{const a=[...document.querySelectorAll('[role="dialog"]')];return a.length===1&&a[0].contains(document.activeElement)&&document.hasFocus()&&
          a[0].querySelectorAll("article").length===3});
        await page.evaluate(()=>{window.usagePriceAudit.phase=null});
        const first=await settle(),raw1=await sample(dialog),second=await settle(),raw2=await sample(dialog),gold=expected(scene,metric,generation);
        check(eq(first,second)&&eq(raw1,raw2)&&second.metric===metric&&second.active&&second.revision===generation&&
          second.opens.length===prior.opens.length+1&&second.opens.at(-1)===metric&&second.closes===prior.closes&&raw2.length===3&&
          raw2.every((r,i)=>r.id===gold[i].id&&r.aria===gold[i].id&&eq(r.labels,gold[i].labels)&&eq(r.values,gold[i].values)&&
            r.heading===gold[i].heading&&r.headingCount===(gold[i].heading===null?0:1)&&r.visible&&r.textVisible),
          "Three actual fully visible rows, exact source-order labels/values/heading/range and settled ledger",{raw1,raw2,gold,first,second});
        const d=delta(second,prior,generation),other=delta(second,prior,1-generation);
        check(Object.values(d).every(v=>v>=0)&&zero(other),"Only current-generation immutable fictional getters read",{d,other});
        await page.evaluate(p=>{window.usagePriceAudit.phase=p},{scene:scene.id,kind:"close",metric,generation});
        await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});
        await page.waitForFunction(sel=>document.activeElement===document.querySelector(sel)&&document.hasFocus(),selector);
        await page.evaluate(()=>{window.usagePriceAudit.phase=null});
        const closed=await settle();
        check(closed.active&&closed.revision===generation&&closed.metric===null&&closed.closes===prior.closes+1&&
          eq(closed.opens,second.opens)&&eq(closed.counts,second.counts)&&await page.locator('[role="dialog"]').count()===0,
          "Actual Escape dismisses/transitions no extra pricing read; original opener restored",closed);
        return {metric,generation,prior,opened:second,closed,reads:d,other,rows:raw2,expected:gold,realReadOnly:true,focusRestored:true};
      };
      for(const metric of ["tokens","calls","cache","cost"])records.push(await openClose(metric,0));
      const beforeReplace=await settle();
      await page.evaluate(()=>window.usagePriceFixture.replace());
      const replaced=await settle();
      check(replaced.revision===1&&replaced.metric===null&&replaced.active&&replaced.commits>beforeReplace.commits&&
        eq(replaced.counts,beforeReplace.counts),"Fresh immutable fictional prices locally accepted while closed, no reads or service",replaced);
      for(const metric of ["tokens","cost"])records.push(await openClose(metric,1));
      const final=await settle(),afterScene=await boundary(),keys=afterScene.keys.slice(beforeScene.keys.length),clicks=afterScene.clicks.slice(beforeScene.clicks.length);
      const plan=[["tokens",0],["calls",0],["cache",0],["cost",0],["tokens",1],["cost",1]];
      check(final.metric===null&&final.revision===1&&final.active&&final.closes===6&&eq(final.opens,plan.map(x=>x[0]))&&
        keys.length===24&&clicks.length===6&&clicks.every((c,i)=>c.scene===scene.id&&c.metric===plan[i][0]&&c.generation===plan[i][1]&&c.trusted&&c.detail===0)&&
        keys.every((k,i)=>{const [metric,generation]=plan[Math.floor(i/4)],pos=i%4;return k.scene===scene.id&&k.metric===metric&&k.generation===generation&&
          k.key===(pos<2?"Enter":"Escape")&&k.kind===(pos<2?"open":"close")&&k.type===(pos%2===0?"keydown":"keyup")&&k.trusted&&k.focused&&
          (pos!==0||k.owner==="opener")&&(pos!==2||k.owner==="dialog")}),
        "Exactly six fixture open/Escape cycles, no selection or other trusted action",{final,keys,clicks});
      const tokens=records.filter(r=>r.metric==="tokens"),cost=records.filter(r=>r.metric==="cost"),
        ordinary=records.filter(r=>r.metric==="calls"||r.metric==="cache"),minimum=N+N-1+N;
      const controlsHealthy=ordinary.every(r=>zero(r.reads))&&cost.length===2&&cost.every(r=>r.reads.identity>=N&&r.reads.modelRates>=8&&r.reads.globalRates>=4)&&
        cost[0].rows.every((r,i)=>r.heading!==cost[1].rows[i].heading);
      const qualified=controlsHealthy&&tokens.length===2&&tokens.every(r=>r.reads.identity>=minimum&&r.reads.modelRates>=8&&r.reads.globalRates>=4);
      const correct=controlsHealthy&&tokens.length===2&&tokens.every(r=>zero(r.reads));
      scenesRun.push({scene,initial,records,beforeReplace,replaced,final,keys,clicks,controlsHealthy,qualified,correct,realOperations:0});
      await page.evaluate(()=>{window.usagePriceFixture.dispose();delete window.usagePriceFixture});
      await frames();
      check(await page.locator("[data-usage-price-host]").count()===0&&await page.locator('[role="dialog"]').count()===0,
        "Isolated scene fully disposed");
    }
  }finally{
    await page.evaluate(()=>{if(window.usagePriceFixture){window.usagePriceFixture.dispose();delete window.usagePriceFixture}}).catch(()=>{});
    await page.emulateMedia({colorScheme:null,reducedMotion:null,forcedColors:null});
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const end=await boundary(),complete=scenesRun.length===2,controlsHealthy=complete&&scenesRun.every(r=>r.controlsHealthy);
  const boundarySafe=clean()&&!end.phase&&!end.blocked.length&&[end.fetch,end.xhr,end.socket,end.open,end.clipboard,end.files,end.submits].every(x=>x===0);
  const qualifiedUnusedPriceLookup=controlsHealthy&&boundarySafe&&scenesRun.every(r=>r.qualified),
    passed=controlsHealthy&&boundarySafe&&scenesRun.every(r=>r.correct);
  return {passed,complete,controlsHealthy,boundarySafe,decisive:qualifiedUnusedPriceLookup||passed,qualifiedUnusedPriceLookup,
    scenes:scenesRun,boundary:end,rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,sockets,realOperations:0,
    scope:"Actual isolated production-built ModelUsageDialog inside active real KeepAlive; two locale/theme scenes, three fully visible fictional rows, 2048 legal read-only synthetic pricing overrides, initial/each display open/close/local prop replacement/whole-scene getter counts, exact Tokens/Calls/Cache/Cost values. No actual application/service/provider, account, credential, configuration or network operation; only local display open/Escape. Counts not latency/FPS."};
}