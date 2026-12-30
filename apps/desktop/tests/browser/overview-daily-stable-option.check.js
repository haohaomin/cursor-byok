async function(page){
  const check=(v,m,d)=>{if(!v)throw Error("Fixture precondition: "+m+(d===undefined?"":": "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,marker="overview-daily-stable-option-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&!window.dailyOptionAudit&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral loopback bootstrap");
  const labels={"zh-CN":{custom:"自定义",month:"近一个月",hour:"近1小时",dialog:"自定义概览筛选"},
    "en-US":{custom:"Custom",month:"Last month",hour:"Last hour",dialog:"Custom overview filters"}};
  const modes=[];
  for(const locale of Object.keys(labels))for(const theme of ["default-light","default-dark"])modes.push({id:locale+"-"+theme,locale,theme});
  const rawDenied=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET"||req.postData()!==null||(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      rawDenied.push({method:m,path:u.pathname,external:u.origin!==origin});return route.abort("blockedbyclient")
    }
    return route.fallback();
  };
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    requestfailed:r=>requestFailures.push([r.method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  const outerClean=()=>[rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>x.length===0);
  const frames=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))});
  const wait=async(ms=140)=>{await page.waitForTimeout(ms);await frames()};
  const records=[];
  try{
    await page.addInitScript(({modes})=>{
      if(window!==window.top)return;
      const u=new URL(location.href),mode=modes.find(m=>m.id===u.searchParams.get("dailyOptionCase"));
      if(u.pathname!=="/__byok-api__/demo/index.html"||u.hash!=="#/"||!mode||
        u.searchParams.get("locale")!==mode.locale||u.searchParams.get("theme")!==mode.theme||
        [...u.searchParams].length!==3||!/^http:\/\/127\.0\.0\.1:\d+$/.test(u.origin)||("__TAURI_INTERNALS__" in window))
        throw Error("Unexpected synthetic app document");
      const root="/__byok-api__/api",apiPath=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
        "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
        "/settings/theme","/settings/desktop","/settings/commit"]);
      const a=window.dailyOptionAudit={mode,boot:performance.timeOrigin,denied:[],blocked:[],receipts:[],assignments:0,
        privileged:0,events:[],keys:[],keyups:[],opens:[],hourClicks:[],hourApplied:false,phase:null,custom:null,hour:null,month:null,dialog:null};
      const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,
        cache_read_tokens:0,cache_write_tokens:0,output_tokens:0},day=86400000,hour=3600000,minute=60000,today=Math.floor(Date.now()/day)*day;
      const overview=q=>{
        const keys=[...q.keys()];let kind="global",start=today-364*day,n=365,from=null,to=null,bucket=day;
        if(keys.length){
          if(keys.some(k=>!["start_ms","end_ms","bucket_ms"].includes(k))||new Set(keys).size!==keys.length||
            !q.has("start_ms")||!q.has("end_ms"))throw Error("Only legal synthetic overview reads");
          from=Number(q.get("start_ms"));to=Number(q.get("end_ms"));
          if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>=to)throw Error("Invalid range");
          if(q.has("bucket_ms")){
            kind="annual";
            if(Number(q.get("bucket_ms"))!==day||from%day!==0||to-from<=364*day||to-from>365*day)throw Error("Invalid annual query");
          }else if(to-from===hour){
            if(!a.hourApplied)throw Error("Hour GET before authorized synthetic positive control");
            kind="hour";bucket=minute;
          }else{
            kind="month";
            if(a.hourApplied||to-from<27*day||to-from>32*day)throw Error("Unexpected month query");
          }
          start=Math.floor(from/bucket)*bucket;n=Math.floor((to-1)/bucket)-Math.floor(from/bucket)+1;
          if(kind==="annual"&&n!==365||kind==="hour"&&(n!==60&&n!==61)||n<1||n>365)throw Error("Invalid bucket count");
        }
        const series=Array.from({length:n},(_,i)=>({bucket_start_ms:start+i*bucket,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}));
        return {kind,from,to,start,n,bucket,payload:{metrics,model_usage:[],token_usage_granularity:kind==="hour"?"minute":"day",token_usage_series:series}};
      };
      const runtime={state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null};
      const harness={platform:"linux",ca:"ready",configured_models:0,enabled_models:0,integration:"disabled",
        settings_applied:false,proxy_url:null,ca_install_command:"Fictional CA instruction (not executable)"};
      const replies={
        "/models":[],"/channels":{selection:{mode:"all"},channels:[]},"/aliases":[],"/aliases/metrics":[],
        "/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,connect_timeout_seconds:10,first_token_timeout_seconds:60},
        "/llm-calls":[],"/settings/observability":{detailed:false},"/settings/ports":{proxy_port:32000,service_port:32001},
        "/settings/token-pricing":{global:{input_per_million:1,output_per_million:2,cache_read_per_million:0,cache_write_per_million:0},models:[]},
        "/harness/cursor/status":harness,"/plugins":[],"/plugins/runtime":runtime,"/settings/theme":mode.theme,
        "/settings/desktop":{silent_start:false,show_dock_icon:true},"/settings/commit":{model_id:"",prompt:"",prompt_locale:mode.locale,default_prompt:"Fictional default"}};
      const deny=(method,url,why)=>{a.denied.push([method,url.pathname,why]);return Promise.resolve(Response.json({message:"Fictional GET-only boundary"},{status:403}))};
      const wrap=fn=>async function(input,init){
        const url=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
        const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(url.origin!==location.origin||method!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))return deny(method,url,"method/origin/body");
        if(apiPath.test(url.pathname)){
          if(!url.pathname.startsWith(root+"/"))return deny(method,url,"raw API");
          const path=url.pathname.slice(root.length);
          if(!allowed.has(path))return deny(method,url,"unknown GET");
          let data,kind=null,from=null,to=null,start=null,n=null,bucket=null;
          if(path==="/overview"){
            try{const item=overview(url.searchParams);({kind,from,to,start,n,bucket,payload:data}=item)}catch(e){return deny(method,url,String(e))}
          }else{
            if(path==="/llm-calls"?url.search!=="?limit=200":!!url.search)return deny(method,url,"unknown query");data=replies[path];
          }
          const res=Response.json(data),rec={path,kind,from,to,start,n,bucket,status:200,parseCount:0,consumed:false};
          a.receipts.push(rec);
          for(const k of ["json","text"]){const original=res[k].bind(res);res[k]=async(...args)=>{
            rec.parseCount++;const value=await original(...args);rec.parsed=k;rec.consumed=res.bodyUsed;return value
          }}
          return res;
        }
        return fn.call(window,input,init);
      };
      let wrapped=wrap(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:fn=>{a.assignments++;wrapped=wrap(fn)}});
      const forbidden=()=>{a.privileged++;throw Error("No privileged action")};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:forbidden,readText:forbidden,write:forbidden,writeText:forbidden}});
      window.open=forbidden;
      for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])if(typeof window[k]==="function")window[k]=forbidden;
      const ic=HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click=function(...args){if(this.type==="file")return forbidden();return ic.apply(this,args)};
      const sp=HTMLInputElement.prototype.showPicker;
      if(typeof sp==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file")return forbidden();return sp.apply(this,args)};
      const stop=(e,why)=>{a.events.push([e.type,e.isTrusted]);a.blocked.push([e.type,why]);e.preventDefault();e.stopImmediatePropagation()};
      for(const k of ["pointerdown","pointerup","dblclick","auxclick","contextmenu","copy","cut","paste","wheel","beforeinput","input","change","submit"])
        document.addEventListener(k,e=>stop(e,"No pointer action or input"),true);
      document.addEventListener("click",e=>{
        if(e.isTrusted&&e.detail===0&&a.phase==="open"&&a.custom?.isConnected&&a.custom.contains(e.target)&&a.opens.length<5){
          a.opens.push({trusted:true,detail:e.detail});return;
        }
        if(e.isTrusted&&e.detail===0&&a.phase==="hour"&&a.hour?.isConnected&&a.hour.contains(e.target)&&!a.hourApplied){
          a.hourClicks.push({trusted:true,detail:e.detail});a.hourApplied=true;return;
        }
        stop(e,"Only local draft opener and one authorized synthetic hour read");
      },true);
      const owner=()=>{const n=document.activeElement;return {custom:n===a.custom,hour:n===a.hour,dialog:n===a.dialog,
        dialogOwned:!!a.dialog?.contains(n),focused:document.hasFocus()}};
      for(const type of ["keydown","keyup"])document.addEventListener(type,e=>{
        const current=owner(),down=type==="keydown",rec={phase:a.phase,key:e.key,trusted:e.isTrusted,...current};
        (down?a.keys:a.keyups).push(rec);
        const ok=a.phase==="open"&&e.key==="Enter"&&(down?current.custom:current.custom||current.dialogOwned||a.opens.length>0)||
          a.phase==="escape"&&e.key==="Escape"&&(down?current.dialogOwned:current.custom||current.dialogOwned)||
          a.phase==="hour"&&e.key==="Enter"&&(down?current.hour:current.hour||a.hourApplied);
        if(!ok||!e.isTrusted||!current.focused||e.ctrlKey||e.shiftKey||e.altKey||e.metaKey)stop(e,"Only exact trusted draft/open/Escape/synthetic hour");
      },true);
    },{modes});
    const audit=()=>page.evaluate(async()=>{
      const a=window.dailyOptionAudit,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
      return {mode:a.mode.id,assignments:a.assignments,denied:a.denied,blocked:a.blocked,events:a.events,privileged:a.privileged,
        keys:a.keys,keyups:a.keyups,opens:a.opens,hourClicks:a.hourClicks,hourApplied:a.hourApplied,receipts:a.receipts.map(x=>({...x})),
        authority:{busy:s.busy,error:s.error,models:s.models.length,channels:s.modelChannels.channels.length,plugins:s.plugins.length,
          applied:s.overviewModels.applied,draft:s.overviewModels.draft,overviewCalls:s.overview.metrics.llm_calls},
        locale:document.documentElement.lang,theme:document.documentElement.dataset.theme,reduced:matchMedia("(prefers-reduced-motion: reduce)").matches};
    });
    const clean=s=>outerClean()&&s.assignments>=1&&!s.denied.length&&!s.blocked.length&&!s.events.length&&!s.privileged&&
      s.keys.every(k=>k.trusted&&k.focused)&&s.keyups.every(k=>k.trusted&&k.focused);
    const authority=s=>!s.authority.busy&&s.authority.error===null&&s.authority.models===0&&s.authority.channels===0&&s.authority.plugins===0&&
      s.authority.overviewCalls===0&&!s.authority.applied.length&&!s.authority.draft.length&&
      ["global","month","annual"].every(kind=>s.receipts.some(r=>r.kind===kind&&r.consumed&&r.parseCount===1))&&
      s.receipts.every(r=>r.status===200&&r.parseCount===1&&r.consumed&&r.parsed==="json");
    const expected=(receipt)=>Array.from({length:receipt.n},(_,i)=>receipt.start+i*receipt.bucket);
    const chartMatches=(actual,receipt)=>actual.visible&&actual.connected&&eq(actual.buckets,expected(receipt))&&
      actual.output.length===receipt.n&&actual.output.every(v=>v===0);
    const fulls=s=>s.calls.filter(x=>x.full);
    const chartSnap=()=>page.evaluate(()=>window.dailyOptionProbe.snapshot());
    const phase=p=>page.evaluate(p=>{window.dailyOptionAudit.phase=p},p);
    const unchangedChart=(s,start)=>s.same&&eq(s.actual,start.actual)&&s.calls.every(x=>x.thisOkay);
    for(const mode of modes){
      await page.emulateMedia({colorScheme:mode.theme==="default-light"?"light":"dark",reducedMotion:"no-preference",forcedColors:"none"});
      await page.setViewportSize({width:1100,height:820});
      const url=new URL("/__byok-api__/demo/index.html",origin);url.searchParams.set("locale",mode.locale);url.searchParams.set("theme",mode.theme);
      url.searchParams.set("dailyOptionCase",mode.id);url.hash="/";
      await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(async()=>{
        const a=window.dailyOptionAudit;if(!a||a.boot!==performance.timeOrigin||a.assignments<1||
          !["global","month","annual"].every(k=>a.receipts.some(r=>r.kind===k&&r.consumed)))return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&!s.models.length&&!s.plugins.length&&!s.overview.metrics.llm_calls;
      },null,{timeout:30000});
      await page.waitForFunction(m=>document.documentElement.dataset.theme===m.theme&&document.documentElement.lang===m.locale&&
        !matchMedia("(prefers-reduced-motion: reduce)").matches,mode);
      const wording=labels[mode.locale],toolbar=page.locator("main > div:first-child"),custom=toolbar.getByRole("button",{name:wording.custom,exact:true}),
        month=toolbar.getByRole("button",{name:wording.month,exact:true}),hour=toolbar.getByRole("button",{name:wording.hour,exact:true});
      for(const [key,loc] of [["custom",custom],["month",month],["hour",hour]]){
        await loc.waitFor({state:"visible"});check(await loc.count()===1&&await loc.isEnabled(),"Exact actual toolbar control");
        await loc.evaluate((el,key)=>{window.dailyOptionAudit[key]=el},key);
      }
      check(await month.getAttribute("aria-pressed")==="true"&&await hour.getAttribute("aria-pressed")==="false"&&
        await custom.getAttribute("aria-expanded")==="false","Actual default month");
      await page.mouse.move(1,1);await wait(550);
      await page.evaluate(async()=>{
        window.dailyOptionModule=await import("/__byok-api__/tests/browser/overview-daily-option-instrument.ts");
        window.dailyOptionProbe=window.dailyOptionModule.attach();
      });
      await wait(250);
      const initial=await audit(),start=await chartSnap(),monthReceipt=initial.receipts.filter(r=>r.kind==="month").at(-1);
      check(clean(initial)&&authority(initial)&&!initial.hourApplied&&initial.receipts.every(r=>r.kind!=="hour")&&
        start.same&&start.calls.length===0&&monthReceipt&&chartMatches(start.actual,monthReceipt)&&start.actual.animation!==false,
        "Stable actual chart with exact latest accepted month data and idle baseline", {initial,start});
      await custom.focus();check(await custom.evaluate(el=>el===document.activeElement&&document.hasFocus()),"Actual safe local draft opener focus");
      const gestures=[];
      for(let cycle=0;cycle<5;cycle++){
        for(const op of ["open","escape"]){
          const before=await chartSnap(),dialog=page.getByRole("dialog",{name:wording.dialog,exact:true});
          await phase(op);
          if(op==="open"){
            await page.keyboard.press("Enter");await dialog.waitFor({state:"visible"});
            await dialog.evaluate(el=>{window.dailyOptionAudit.dialog=el});
            check(await dialog.count()===1&&await dialog.evaluate(el=>document.activeElement===el&&document.hasFocus())&&
              await custom.getAttribute("aria-expanded")==="true","Real local draft opened, no filter application");
          }else{
            await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});
            await page.evaluate(()=>{window.dailyOptionAudit.dialog=null});
            check(await custom.evaluate(el=>document.activeElement===el&&document.hasFocus())&&
              await custom.getAttribute("aria-expanded")==="false","Actual same Custom focus restored");
          }
          await phase(null);await wait();
          const first=await chartSnap();await wait();const second=await chartSnap(),now=await audit();
          check(clean(now)&&authority(now)&&eq(initial.receipts,now.receipts)&&now.locale===mode.locale&&now.theme===mode.theme&&!now.reduced&&
            await month.getAttribute("aria-pressed")==="true"&&await hour.getAttribute("aria-pressed")==="false"&&
            unchangedChart(first,start)&&unchangedChart(second,start)&&eq(first,second)&&second.calls.length>=before.calls.length,
            "Actual same mounted chart/data and stable call ledger; no range/read/media change",{cycle,op,first,second,now});
          const newCalls=second.calls.slice(before.calls.length),newFull=newCalls.filter(c=>c.full);
          check(newCalls.every(c=>c.thisOkay)&&newFull.every(c=>c.series&&eq(c.series.buckets,start.actual.buckets)&&
            eq(c.series.output,start.actual.output)&&c.series.animation!==false),"Every observed full update repeats exact accepted month series",newCalls);
          gestures.push({cycle,op,deltaFull:newFull.length,deltaTotal:newCalls.length,calls:newCalls,actual:second.actual,same:second.same});
        }
      }
      const afterDrafts=await chartSnap(),draftAudit=await audit();
      check(clean(draftAudit)&&eq(initial.receipts,draftAudit.receipts)&&draftAudit.opens.length===5&&!draftAudit.hourApplied&&
        eq(draftAudit.keys.map(k=>k.key),Array.from({length:5},()=>["Enter","Escape"]).flat())&&
        eq(draftAudit.keyups.map(k=>k.key),draftAudit.keys.map(k=>k.key)),"Exactly five trusted draft cycles without new range GET",draftAudit);
      const media=[];
      for(const value of ["reduce","no-preference"]){
        const before=await chartSnap();
        await page.emulateMedia({reducedMotion:value});await wait(220);
        const after=await chartSnap();await wait();const settled=await chartSnap();
        const calls=settled.calls.slice(before.calls.length).filter(c=>c.full),now=await audit();
        check(after.same&&settled.same&&eq(after,settled)&&calls.length>0&&calls.every(c=>c.thisOkay&&c.series&&
          eq(c.series.buckets,start.actual.buckets)&&eq(c.series.output,start.actual.output))&&eq(initial.receipts,now.receipts)&&
          clean(now)&&authority(now)&&now.reduced===(value==="reduce")&&
          (value==="reduce"?settled.actual.animation===false:settled.actual.animation!==false),
          "Real live reduced-motion change still legitimately reconfigures exact same chart data",{value,after,settled,now});
        media.push({value,deltaFull:calls.length,actual:settled.actual,calls});
      }
      // Uninstrument the exact old instance before the independent accepted
      // hour transition: range loading may legitimately dispose/remount it.
      await page.evaluate(()=>{window.dailyOptionProbe.restore();window.dailyOptionProbe=null});
      await hour.focus();check(await hour.evaluate(el=>el===document.activeElement&&document.hasFocus()),"Actual safe synthetic hour positive control source");
      await phase("hour");await page.keyboard.press("Enter");await frames();await phase(null);
      await page.waitForFunction(()=>{
        const a=window.dailyOptionAudit;
        if(!a.hourApplied||!a.receipts.some(r=>r.kind==="hour"&&r.consumed))return false;
        const last=a.receipts.filter(r=>r.kind==="hour"&&r.consumed).at(-1);
        try{
          const chart=window.dailyOptionModule.current();
          return chart.visible&&chart.buckets.length===last.n&&chart.buckets[0]===last.start&&chart.buckets.at(-1)===last.start+(last.n-1)*last.bucket;
        }catch{return false;}
      },null,{timeout:30000});
      await wait(550);
      const final=await audit(),newChart=await page.evaluate(()=>window.dailyOptionModule.current()),hourReceipt=final.receipts.filter(r=>r.kind==="hour").at(-1),
        extra=final.receipts.slice(initial.receipts.length);
      check(clean(final)&&authority(final)&&final.hourApplied&&final.hourClicks.length===1&&final.opens.length===5&&
        eq(final.receipts.slice(0,initial.receipts.length),initial.receipts)&&extra.some(r=>r.kind==="hour")&&extra.every(r=>r.kind==="hour"||r.kind==="annual")&&
        final.keys.length===11&&final.keyups.length===11&&final.keys.at(-1).key==="Enter"&&
        await hour.getAttribute("aria-pressed")==="true"&&await month.getAttribute("aria-pressed")==="false"&&
        hourReceipt&&chartMatches(newChart,hourReceipt)&&!eq(newChart.buckets,start.actual.buckets)&&newChart.animation!==false,
        "Legitimate accepted synthetic hour range still updates actual chart axis/series; no other operations",{final,newChart});
      const qualified=gestures.length===10&&gestures.every(g=>g.deltaFull>=1&&g.same);
      const correct=gestures.length===10&&gestures.every(g=>g.deltaFull===0&&g.same);
      records.push({mode,qualified,correct,initial,start,gestures,afterDrafts,draftAudit,media,final,newChart,realOperations:0});
    }
  }finally{
    await page.evaluate(()=>{window.dailyOptionProbe?.restore();window.dailyOptionProbe=null}).catch(()=>{});
    await page.emulateMedia({colorScheme:null,reducedMotion:null,forcedColors:null});
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const complete=records.length===4,controlsHealthy=complete&&records.every(r=>r.gestures.length===10&&r.media.length===2&&r.media.every(m=>m.deltaFull>0)&&r.final.hourApplied);
  const boundarySafe=complete&&outerClean(),decisive=complete&&controlsHealthy&&boundarySafe&&(records.every(r=>r.qualified)||records.every(r=>r.correct));
  return {passed:decisive&&records.every(r=>r.correct),complete,controlsHealthy,boundarySafe,decisive,
    qualifiedRedundantDailyOption:decisive&&records.every(r=>r.qualified),records,rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,
    realOperations:0,scope:"Actual synthetic Home daily usage ECharts instance with accepted immutable month series. Transparent test-only instrument on exact live instance setOption, five trusted local Cancelled Custom draft cycles, no range/data change there, and legitimate reduced-motion and synthetic Hour GET chart-update positive controls. Counts of full notMerge calls only, no FPS/latency/animation-loss claim. No real provider, service, credential, setting or write."};
}
