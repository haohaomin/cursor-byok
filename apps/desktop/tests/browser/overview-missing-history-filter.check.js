// Actual Home history filter after two independent stable legal catalogue transitions. GET-only; never clear/reset/delete or call provider.
async page => {
  const check=(ok,m)=>{if(!ok)throw Error("Fixture precondition: "+m)};
  const norm=v=>String(v??"").replace(/\s+/g," ").trim();
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&new URL(page.url()).pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="overview-missing-history-filter-v2"),"Exact neutral local source bootstrap before app");
  const root="/__byok-api__/api";
  const pluginId="dev.fixture-overview",providerId="models";
  const ids=["alpha","beta","gamma"].map(id=>"plugin:"+pluginId+"/"+providerId+"/"+id);
  const names=["Synthetic Alpha history","Synthetic Beta history","Synthetic Gamma history"];
  const history=[7,11,13];
  const modes=[{id:"configuration-cleared",runtimeState:"ready"},{id:"runtime-reset-release",runtimeState:"uninitialized"}];
  const fixtureIcon="data:image/svg+xml;base64,"+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><rect width="12" height="12" fill="#6080a0"/></svg>');
  const providerUrl="plugin://"+pluginId+"/"+providerId; // actual logical plugin call recording URL, never transported
  const raw=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[],requestFailures=[];
  const onPageError=e=>pageErrors.push(String(e));
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])};
  const onPopup=p=>{popups.push("unexpected popup");void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push("unexpected download");void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push("unexpected chooser");
  const onFailure=q=>requestFailures.push({method:q.method(),path:new URL(q.url()).pathname,error:q.failure()?.errorText??null});
  const guard=async route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(u.origin!==origin||!["GET","HEAD"].includes(m)||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){
      raw.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback(); // keep outer runner transport audit
  };
  page.on("pageerror",onPageError);page.on("console",onConsole);page.on("response",onResponse);page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);page.on("requestfailed",onFailure);
  await page.route("**/*",guard);
  // Install before every application document. All subsequent fetch
  // assignments remain wrapped; no in-page operation/startup write permitted.
  await page.addInitScript(()=>{
    localStorage.setItem("cursor-byok.locale","zh-CN");
    const b=window.missingHistoryBoundary={bootMode:new URL(location.href).searchParams.get("missingHistoryFilterV2"),bootTime:performance.timeOrigin,
      denied:[],openAttempts:0,clipboardAttempts:0,fileAttempts:0,fetchAssignments:0};
    const prefix="/__byok-api__/api",raw=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
    const known=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
      "/plugins","/plugins/runtime","/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status",
      "/settings/desktop","/settings/theme","/settings/commit"]);
    const denied=(m,u)=>{b.denied.push({method:m,path:u.pathname});return Promise.resolve(Response.json({message:"Synthetic missing history read-only boundary"},{status:403}))};
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||m!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))return denied(m,u);
      if(raw.test(u.pathname)){
        if(!u.pathname.startsWith(prefix+"/"))return denied(m,u);
        const suffix=u.pathname.slice(prefix.length);
        if(!known.has(suffix)||(suffix==="/llm-calls"?u.search!=="?limit=200":suffix!=="/overview"&&!!u.search))return denied(m,u);
        if(suffix==="/settings/commit")return Promise.resolve(Response.json({model_id:"",prompt:"FICTIONAL ONLY",prompt_locale:"zh-CN",default_prompt:"FICTIONAL ONLY"}));
      }
      return fn.call(window,input,init);
    };
    let current=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>current,set:fn=>{b.fetchAssignments++;current=wrap(fn)}});
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardAttempts++;throw Error("No clipboard")},async writeText(){b.clipboardAttempts++;throw Error("No clipboard")},
      async read(){b.clipboardAttempts++;throw Error("No clipboard")},async write(){b.clipboardAttempts++;throw Error("No clipboard")}}});
    for(const n of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,n,{configurable:true,value:async()=>{b.fileAttempts++;throw Error("No picker")}});
    const click=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.fileAttempts++;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;
    if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file"){b.fileAttempts++;return}return picker.apply(this,args)};
  });
  const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const read=()=>page.evaluate(()=>{
    const f=window.disabledHistoryFixture,b=window.missingHistoryBoundary,s=f.store.getSnapshot(),p=s.plugins.find(x=>x.id===f.pluginId);
    return {applied:s.overviewModels.applied.slice(),draft:s.overviewModels.draft.slice(),busy:s.busy,
      directoryReady:s.pluginListRead.status==="ready",catalogAbsent:s.plugins.length===0&&!p,runtime:s.pluginRuntime,
      globalHistory:{count:s.overview.metrics.llm_calls,rows:s.overview.model_usage.map(x=>({id:x.model_hash,name:x.display_name,providerType:x.provider_type,providerUrl:x.provider_url,count:x.metrics.llm_calls,tokens:x.metrics.token_usage}))},
      boot:{...b,denied:b.denied.slice()},
      catalog:p?.providers[0]&&{pluginId:p.id,resources:p.resources.length,providerId:p.providers[0].id,
        resourceType:p.providers[0].resourceType,hasModels:p.providers[0].hasModels,configured:p.providers[0].configured,
        models:p.providers[0].models.map(m=>({id:m.id,label:m.displayName,enabled:m.enabled,modelId:m.modelId,icon:m.icon,providerType:m.providerType})),icon:p.icon,providerType:p.providers[0].providerType},
      historicalCalls:s.calls.map(c=>({id:c.call_id,model:c.model_hash,providerType:c.provider_type,providerUrl:c.provider_url,time:c.created_at_ms,status:c.status,input:c.input_tokens,output:c.output_tokens,total:c.total_tokens})),
      recordWitness:f.records.map(c=>({id:c.call_id,model:c.model_hash,providerType:c.provider_type,providerUrl:c.provider_url,time:c.created_at_ms,status:c.status,input:c.input_tokens,output:c.output_tokens,total:c.total_tokens})),
      phase:f.phase,pluginReads:f.pluginReads.slice(),pluginReceipts:f.pluginReceipts.map(r=>({phase:r.phase,count:r.count,consumed:r.parsed===1&&r.response.bodyUsed})),
      runtimeReceipts:f.runtimeReceipts.map(r=>({phase:r.phase,state:r.state,consumed:r.parsed===1&&r.response.bodyUsed})),
      rangeReads:f.queries.filter(q=>q.kind==="range").map(q=>({...q,consumed:f.overviewReceipts.some(r=>r.serial===q.serial&&r.parsed===1&&r.response.bodyUsed)})),
      overviewReads:f.queries.map(q=>({...q,consumed:f.overviewReceipts.some(r=>r.serial===q.serial&&r.parsed===1&&r.response.bodyUsed)})),denied:f.denied.slice(),
      forbiddenClicks:f.forbiddenClicks.slice(),clicks:f.clicks.slice()};
  });
  const catalogExact=(s,alphaEnabled)=>s.catalog?.pluginId===pluginId&&s.catalog.resources===0&&s.catalog.providerId===providerId&&
    s.catalog.resourceType===null&&s.catalog.hasModels&&s.catalog.configured&&
     s.catalog.icon===fixtureIcon&&s.catalog.providerType==="openai"&&
    same(s.catalog.models,ids.map((id,i)=>({id,label:names[i],enabled:i===0?alphaEnabled:true,modelId:["alpha","beta","gamma"][i],icon:fixtureIcon,providerType:"openai"})));
  const historyExact=s=>s.recordWitness.length===31&&same(s.historicalCalls,s.recordWitness)&&
    s.recordWitness.every(c=>ids.includes(c.model)&&c.providerType==="plugin"&&c.providerUrl===providerUrl&&c.status==="completed"&&
      Number.isSafeInteger(c.time)&&c.input===2&&c.output===1&&c.total===3)&&
    same(ids.map(id=>s.recordWitness.filter(c=>c.model===id).length),history);
  const globalHistoryExact=s=>s.globalHistory.count===31&&s.globalHistory.rows.length===3&&ids.every((id,i)=>{
    const r=s.globalHistory.rows.find(x=>x.id===id);
    return r?.count===history[i]&&r.tokens===history[i]*3&&r.name===names[i]&&r.providerType==="plugin"&&r.providerUrl===providerUrl;
  });
  const runtimeExact=(s,state)=>s.runtime?.state===state&&s.runtime.version==="2.9.6"&&s.runtime.target==="x86_64-unknown-linux-gnu"&&
    s.runtime.phase===null&&s.runtime.downloaded_bytes===0&&s.runtime.total_bytes===null&&s.runtime.error===null;
  const stableMissing=(s,mode)=>s.directoryReady&&runtimeExact(s,mode.runtimeState)&&
    (mode.id==="runtime-reset-release"?s.catalogAbsent:s.catalog?.pluginId===pluginId&&s.catalog.resources===0&&
      s.catalog.providerId===providerId&&s.catalog.resourceType===null&&s.catalog.hasModels&&s.catalog.configured===false&&
      s.catalog.icon===fixtureIcon&&s.catalog.providerType==="openai"&&same(s.catalog.models,[]));
  const activeCount=()=>page.getByRole("button",{name:"按模型查看：LLM 调用",exact:true});
  const lastRange=s=>s.rangeReads.at(-1);
  let confirmedRange=null;
  async function waitApplied(expected,count,after=-1,checkRange=true){
    await page.waitForFunction(({expected,count,after})=>{
      const f=window.disabledHistoryFixture,s=f.store.getSnapshot(),q=f.queries.filter(q=>q.kind==="range").at(-1);
      return !s.busy&&JSON.stringify(s.overviewModels.applied)===JSON.stringify(expected)&&
        !!q&&q.serial>after&&q.count===count&&JSON.stringify(q.ids)===JSON.stringify(expected)&&f.overviewReceipts.some(r=>r.serial===q.serial&&r.parsed===1&&r.response.bodyUsed);
    },{expected,count,after},{timeout:30000});
    // The GET witness alone does not qualify: the actual Home metric must
    // render its deterministic historical count from this query.
    await activeCount().getByText(String(count),{exact:true}).waitFor({state:"visible",timeout:30000});
    await frame();
    const s=await read(),q=lastRange(s);
    check(same(s.applied,expected)&&q&&q.consumed&&same(q.ids,expected)&&q.count===count&&same(q.byModel,ids.map((id,i)=>(expected.length===0||expected.includes(id))?history[i]:0)),"Actual timed range receipt or applied filter changed");
    if(checkRange&&confirmedRange)check(q.start===confirmedRange.start&&q.end===confirmedRange.end,"No time edit: confirmed range should remain exact");
    return {applied:s.applied,draft:s.draft,query:q,visibleCount:await activeCount().getByText(String(count),{exact:true}).isVisible()};
  }
  const triggerCustom=()=>page.getByRole("button",{name:"自定义",exact:true});
  const dialog=()=>page.getByRole("dialog",{name:"自定义概览筛选",exact:true});
  const triggerModel=()=>dialog().getByRole("button",{name:/^筛选项：模型/});
  const menu=()=>page.getByRole("listbox",{name:"模型",exact:true,includeHidden:true});
  const option=i=>menu().getByRole("option",{name:new RegExp(names[i])});
  const apply=()=>dialog().getByRole("button",{name:"应用",exact:true});
  const cancel=()=>dialog().getByRole("button",{name:"取消",exact:true});
  const clear=()=>dialog().getByRole("button",{name:"清除模型筛选",exact:true});
  const summary=async n=>{
    const expected=n===0?"筛选项：模型，全部":"筛选项：模型，已选 "+n+" 项";
    await dialog().getByRole("button",{name:expected,exact:true}).waitFor();
    return triggerModel().getAttribute("aria-label");
  };
  const openCustom=async()=>{
    await triggerCustom().click();
    await dialog().waitFor();
  };
  const openModels=async()=>{
    await triggerModel().click();await menu().waitFor({state:"attached"});
    // Empty listbox can have a zero-height viewport. Require actual DOM
    // portal/expanded trigger; do not use visual timeout as absence proof.
    await frame();check(await triggerModel().getAttribute("aria-expanded")==="true"&&await menu().count()===1,"Actual expanded picker missing");
  };
  const closeModels=async()=>{
    check(await triggerModel().getAttribute("aria-expanded")==="true","Actual picker not open");
    await triggerModel().click();await menu().waitFor({state:"detached"});
    await dialog().waitFor();check(await triggerModel().getAttribute("aria-expanded")==="false","Actual picker did not close");
  };
  const currentOptions=async()=>{
    // There are at most THREE model records plus one provider header. The
    // actual picker uses overscan=4, so all three options must be mounted.
    // Check the rows' own real identity, selection and effective visibility.
    const rows=await menu().evaluate(el=>{
      const bounds=el.getBoundingClientRect();
      return [...el.querySelectorAll('[role="option"]')].map(row=>{
        const r=row.getBoundingClientRect(),input=row.querySelector('input[type="checkbox"]');
        const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
        return {id:row.getAttribute("data-model-select-value"),text:row.innerText.trim(),
          selected:row.getAttribute("aria-selected")==="true",checked:!!input?.checked,hasInput:!!input,
          canToggle:!!input&&!input.disabled&&row.getAttribute("aria-disabled")!=="true",
          visible:r.width>0&&r.height>0&&r.left>=Math.max(0,bounds.left)-2&&r.right<=Math.min(innerWidth,bounds.right)+2&&
            r.top>=Math.max(0,bounds.top)-2&&r.bottom<=Math.min(innerHeight,bounds.bottom)+2,
          centerHit:!!hit&&(hit===row||row.contains(hit))};
      });
    });
    check(rows.every(r=>ids.includes(r.id)&&r.hasInput&&r.selected===r.checked&&r.visible&&r.centerHit),
      "Expected actual mounted visible fixture options; do not treat a clipped/virtualized row as missing");
    check(new Set(rows.map(r=>r.id)).size===rows.length&&rows.length<=3,"Incorrect number or identity of actual menu rows");
    // Actual role/name lookup separately from the internal public synthetic
    // identity: an aria-only unrelated row must not stand in for this option.
    for(const row of rows){
      const i=ids.indexOf(row.id);
      check(await option(i).count()===1&&await option(i).isVisible()&&row.text.includes(names[i]),
        "Actual accessible, visible option name/identity mismatch");
    }
    return rows;
  };
  const rowOf=(rows,i)=>rows.find(row=>row.id===ids[i]);
  const chosen=rows=>rows.filter(r=>r.selected).map(r=>r.id);
  const clickOption=async i=>{
    const before=await currentOptions(),row=rowOf(before,i);
    check(row?.canToggle,"Attempted to activate an unavailable fixture option");
    await option(i).click();
    await frame();
  };
  const applyLocal=async(expected,count)=>{
    const before=await read(),serial=lastRange(before)?.serial??-1;
    await apply().click();await dialog().waitFor({state:"hidden"});
    return waitApplied(expected,count,serial);
  };
  const cancelLocal=async(expected,count,before)=>{
    await cancel().click();await dialog().waitFor({state:"hidden"});
    await frame();
    const s=await read();
    check(same(s.applied,expected)&&s.rangeReads.length===before,"Cancel changed applied query or sent a range request");
    check(await activeCount().getByText(String(count),{exact:true}).isVisible(),"Cancel changed visible historical metric");
    return {applied:s.applied,draft:s.draft,rangeReads:s.rangeReads.length,count};
  };
  const results=[];
  try{for(const mode of modes){
    confirmedRange=null;
    const witnesses={};
    await page.setViewportSize({width:1200,height:850});
    await page.goto(origin+"/__byok-api__/tests/browser/overview.html?locale=zh-CN&missingHistoryFilterV2="+mode.id+"#/",{waitUntil:"domcontentloaded"});
    await page.waitForFunction(()=>!!window.overviewFixture);
    // Standalone fixture startup is intentionally neutral: consume the old
    // demo GETs and prove actual old React rendering before installing the
    // synthetic catalog/history wrapper. Never let stale startup reads form RED.
    await activeCount().getByText("9",{exact:true}).waitFor({state:"visible",timeout:30000});
    await page.waitForFunction(async()=>{
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const s=appStore.getSnapshot();
      return !s.busy&&s.overview?.metrics.llm_calls===101;
    },null,{timeout:30000});
    await frame();
    await page.evaluate(async({ids,names,history,pluginId,providerId,root,fixtureIcon,providerUrl,mode})=>{
      const prior=window.fetch.bind(window);
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const modelIds=["alpha","beta","gamma"];
      // One fixed, coherent synthetic dataset. Every row occurred within the
      // previous 10 minutes, so the initial rolling month, explicitly applied
      // last hour and corresponding annual ranges all contain the same data.
      // This models real backend time/identity predicates, not an arbitrary
      // response returning 31 regardless of query.
      const anchor=Date.now()-10*60_000;
      let ordinal=0;
      const records=ids.flatMap((id,i)=>Array.from({length:history[i]},()=>{
        const n=++ordinal;
        return {alias:null,call_kind:"provider_llm",route:"local_byok",
          call_id:"fixture-history-call-"+n,run_id:"fixture-history-run-"+n,conversation_id:"fixture-history-conversation-"+n,
          provider_call_index:1,model_hash:id,provider_type:"plugin",provider_url:providerUrl,
          request_type:"plugin",request_url:providerUrl,model_id:modelIds[i],display_name:names[i],
          reasoning_effort:null,fast:false,status:"completed",finish_reason:"stop",
          created_at_ms:anchor+n*1000,ttfb_ms:30,ttft_ms:40,ttfr_ms:40,duration_ms:80,
          input_tokens:2,output_tokens:1,total_tokens:3,cache_read_tokens:0,cache_write_tokens:0,reasoning_tokens:0,
          message_count:1,tool_count:0,http_status:200,error_kind:null,error_message:null,detailed:false};
      })).sort((a,b)=>b.created_at_ms-a.created_at_ms);
      const boot=window.missingHistoryBoundary,u0=new URL(location.href);
      if(!boot||boot.denied.length||boot.openAttempts||boot.fileAttempts||boot.clipboardAttempts||boot.bootMode!==mode.id||boot.bootTime!==performance.timeOrigin||
        u0.pathname!=="/__byok-api__/tests/browser/overview.html"||u0.hash!=="#/"||u0.searchParams.get("locale")!=="zh-CN"||
        u0.searchParams.get("missingHistoryFilterV2")!==mode.id||[...u0.searchParams].length!==2||window.disabledHistoryFixture||"__TAURI_INTERNALS__" in window)
        throw Error("Fresh exact per-transition read-only boundary not clean");
      const f=window.disabledHistoryFixture={store:appStore,pluginId,mode:mode.id,phase:"initial",records,pluginReads:[],pluginReceipts:[],runtimeReceipts:[],overviewReceipts:[],queries:[],serial:0,denied:[],forbiddenClicks:[],clicks:[]};
      const directory=()=>f.phase==="absent"&&mode.id==="runtime-reset-release"?[]:[{
        id:pluginId,name:"Synthetic history adapter",version:"0.0.0",author:null,
        icon:fixtureIcon,resources:[],
        providers:[{id:providerId,pluginId,displayName:{"zh-CN":"合成历史提供方","en-US":"Synthetic history provider"},description:null,
          providerType:"openai",resourceType:null,hasModels:true,configured:f.phase!=="absent",
          models:f.phase==="absent"?[]:ids.map((id,i)=>({id,pluginId,pluginName:"Synthetic history adapter",providerId,modelId:modelIds[i],
            displayName:names[i],description:null,icon:fixtureIcon,providerType:"openai",maxOutputTokens:null,images:false,
            enabled:true}))}]
      }];
      const MINUTE=60_000,HOUR=60*MINUTE,DAY=24*HOUR;
      const met=count=>({llm_calls:count,successful_calls:count,failed_calls:0,
        token_usage:3*count,prompt_tokens:2*count,input_tokens:2*count,output_tokens:count,cache_read_tokens:0,cache_write_tokens:0});
      const fakeOverview=(u,serial)=>{
        let selected;
        try{selected=u.searchParams.has("model_hashes")?JSON.parse(u.searchParams.get("model_hashes")):[]}
        catch{f.denied.push(["invalid-model-filter",u.pathname]);return Response.json({message:"Invalid synthetic filter"},{status:400})}
        if(!Array.isArray(selected)||new Set(selected).size!==selected.length||selected.some(id=>!ids.includes(id))){
          f.denied.push(["unexpected-model-filter",u.pathname]);return Response.json({message:"Unknown synthetic model"},{status:400});
        }
        const start=u.searchParams.has("start_ms")?Number(u.searchParams.get("start_ms")):null;
        const end=u.searchParams.has("end_ms")?Number(u.searchParams.get("end_ms")):null;
        const explicit=u.searchParams.has("bucket_ms")?Number(u.searchParams.get("bucket_ms")):null;
        if((start===null)!==(end===null)||
          (start!==null&&(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end))||
          (explicit!==null&&(!Number.isSafeInteger(explicit)||explicit<MINUTE))||
          (start===null&&(selected.length||explicit!==null))){
          f.denied.push(["invalid-range",u.pathname]);return Response.json({message:"Invalid synthetic range"},{status:400});
        }
        const annual=explicit===DAY;
        const kind=start===null?"global":annual?"annual":"range";
        // Calendar request must obey actual backend/annualUsage contract.
        if(annual&&(start!==Math.floor((end-1)/DAY)*DAY-364*DAY)){
          f.denied.push(["invalid-annual-range",u.pathname]);return Response.json({message:"Invalid synthetic annual range"},{status:400});
        }
        // Concrete history rows remain queryable by stable model ID even
        // after the entire current plugin directory is absent. Apply time bounds first.
        const selectedSet=new Set(selected.length?selected:ids);
        const matching=f.records.filter(c=>selectedSet.has(c.model_hash)&&
          (start===null||c.created_at_ms>=start)&&(end===null||c.created_at_ms<end));
        const count=matching.length,byModel=ids.map(id=>matching.filter(c=>c.model_hash===id).length);
        f.queries.push({serial,kind,phase:f.phase,ids:selected.slice(),count,start,end,byModel});
        const model_usage=ids.flatMap((id,i)=>byModel[i]>0?[{model_hash:id,model_id:modelIds[i],
          display_name:names[i],provider_type:"plugin",provider_url:providerUrl,metrics:met(byModel[i])}]:[])
          .sort((a,b)=>b.metrics.token_usage-a.metrics.token_usage);
        // Same UTC bucket alignment/duration policy as store/overview.rs,
        // including retained zero buckets. These are real synthetic row sums.
        let bucket,seriesStart,bucketCount;
        if(start===null){bucket=DAY;seriesStart=Math.floor(Date.now()/DAY)*DAY-364*DAY;bucketCount=365}
        else{
          bucket=explicit??(end-start<=HOUR?MINUTE:end-start<=60*HOUR?HOUR:DAY);
          for(;;){
            const first=Math.floor(start/bucket),last=Math.floor((end-1)/bucket);
            bucketCount=Math.max(1,last-first+1);
            if(bucketCount<=1440){seriesStart=first*bucket;break}
            bucket*=2;
          }
        }
        const granularity=bucket<HOUR?"minute":bucket<DAY?"hour":"day";
        const token_usage_series=Array.from({length:bucketCount},(_,offset)=>{
          const bucket_start_ms=seriesStart+offset*bucket;
          const n=matching.filter(c=>c.created_at_ms>=bucket_start_ms&&c.created_at_ms<bucket_start_ms+bucket).length;
          return {bucket_start_ms,input_tokens:2*n,cache_read_tokens:0,cache_write_tokens:0,output_tokens:n};
        });
        const response=Response.json({metrics:met(count),model_usage,token_usage_granularity:granularity,token_usage_series});
        const receipt={serial,response,parsed:0};
        const json=response.json.bind(response);response.json=async(...args)=>{const data=await json(...args);receipt.parsed++;return data};
        f.overviewReceipts.push(receipt);return response;
      };
      // Capture gate only permits the actual local Home custom-filter trigger,
      // its draft model options and Apply/Cancel/Clear, and the read-only
      // toolbar Refresh. No unrelated button or business action is activated.
      document.addEventListener("click",e=>{
        const el=e.target instanceof Element?e.target:null;if(!el)return;
        const hitOption=el.closest('[role="option"][data-model-select-value]');
        const optionList=hitOption?.closest('[role="listbox"][aria-label="模型"]');
        if(hitOption&&optionList&&ids.includes(hitOption.getAttribute("data-model-select-value"))&&e.isTrusted){
          f.clicks.push({kind:"option",id:hitOption.getAttribute("data-model-select-value")});return;
        }
        const button=el.closest("button,a,[role=button],[role=switch]");
        if(!button)return;
        const label=(button.getAttribute("aria-label")||button.textContent||"").replace(/\s+/g," ").trim();
        const custom=button.closest('[role="dialog"][aria-label="自定义概览筛选"]');
        // An alternative explicit local remove-one chip for retained A/B
        // may be valid. Never activate unrelated action or actual operation.
        const individual=!!custom&&names.slice(0,2).some(name=>label.includes(name))&&/(?:移除|清除|取消选择)/.test(label);
        const local=!!custom&&(label==="应用"||label==="取消"||label==="清除模型筛选"||label.startsWith("筛选项：模型")||individual);
        const toolbar=!custom&&(label==="刷新"||(label==="自定义"&&button.getAttribute("aria-haspopup")==="dialog"));
        if(e.isTrusted&&(local||toolbar)){f.clicks.push({kind:individual?"individual-remove":label});return}
        f.forbiddenClicks.push({label,trusted:e.isTrusted});e.preventDefault();e.stopImmediatePropagation();
      },true);
      window.fetch=(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        const suffix=u.pathname.startsWith(root+"/")?u.pathname.slice(root.length):"";
        if(u.origin!==location.origin||method!=="GET"||!suffix||
          /\/(?:actions|resources|oauth|export|import|discover|test|open-external-url|copy)(?:\/|$)/i.test(suffix)||
          (suffix.startsWith("/plugins/")&&suffix!=="/plugins/runtime")){
          f.denied.push([method,u.pathname]);return Promise.resolve(Response.json({message:"Only synthetic history reads allowed"},{status:403}));
        }
        if(suffix==="/plugins"){
          const payload=directory(),response=Response.json(payload),receipt={phase:f.phase,count:payload.length,response,parsed:0};
          const json=response.json.bind(response);response.json=async(...args)=>{const data=await json(...args);receipt.parsed++;return data};
          f.pluginReads.push({phase:f.phase,count:payload.length,enabled:payload.flatMap(p=>p.providers.flatMap(v=>v.models.map(m=>({id:m.id,enabled:m.enabled}))))});
          f.pluginReceipts.push(receipt);return Promise.resolve(response);
        }
        if(suffix==="/plugins/runtime"){
          const state=f.phase==="absent"&&mode.id==="runtime-reset-release"?"uninitialized":"ready";
          const response=Response.json({state,version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null});
          const receipt={phase:f.phase,state,response,parsed:0};const json=response.json.bind(response);
          response.json=async(...args)=>{const data=await json(...args);receipt.parsed++;return data};
          f.runtimeReceipts.push(receipt);return Promise.resolve(response);
        }
        if(suffix==="/models"||suffix==="/aliases"||suffix==="/aliases/metrics")return Promise.resolve(Response.json([]));
        if(suffix==="/channels")return Promise.resolve(Response.json({channels:[],selection:{mode:"all"}}));
        if(suffix==="/overview")return Promise.resolve(fakeOverview(u,++f.serial));
        if(suffix==="/llm-calls"&&u.searchParams.get("limit")==="200"&&[...u.searchParams.keys()].length===1)
          return Promise.resolve(Response.json(f.records));
        // Only the known, non-domain synthetic setup reads can delegate to
        // the existing demo fixture. No unknown API, no hidden real transport.
        const neutral=new Set(["/aliases/settings","/settings/observability","/settings/ports",
          "/settings/token-pricing","/harness/cursor/status","/settings/desktop","/settings/theme"]);
        if(neutral.has(suffix)&&!u.search)return prior(input,init);
        f.denied.push([method,u.pathname]);return Promise.resolve(Response.json({message:"Unexpected synthetic setup read"},{status:403}));
      };
      await appStore.refresh();
    },{ids,names,history,pluginId,providerId,root,fixtureIcon,providerUrl,mode});
    await triggerCustom().waitFor();
    await page.waitForFunction(()=>{const f=window.disabledHistoryFixture,s=f.store.getSnapshot();return !s.busy&&f.queries.some(q=>q.kind==="range")});
    const start=await read();
    check(start.directoryReady&&catalogExact(start,true)&&runtimeExact(start,"ready")&&historyExact(start)&&globalHistoryExact(start)&&same(start.applied,[])&&
      start.pluginReceipts.some(r=>r.phase==="initial"&&r.count===1&&r.consumed)&&start.runtimeReceipts.some(r=>r.phase==="initial"&&r.state==="ready"&&r.consumed),"Initial legal enabled catalogue and exact historical records/global receipt missing");
    witnesses.initial=await waitApplied([],31,-1,false);

    // Actual pre-absence selection of A+B and exact historical range.
    await openCustom();await summary(0);await openModels();
    const allInitial=await currentOptions();
    check(same(allInitial.map(r=>r.id),ids)&&chosen(allInitial).length===0&&allInitial.every(r=>r.canToggle),"Three actual initial options reachable");
    await clickOption(0);await clickOption(1);await summary(2);await closeModels();
    witnesses.initialApplied=await applyLocal([ids[0],ids[1]],18);
    confirmedRange={start:witnesses.initialApplied.query.start,end:witnesses.initialApplied.query.end};
    // Positive capability control BEFORE publication: B can be individually
    // removed, with actual query A-only=7, and then reselected to restore18.
    await openCustom();await summary(2);await openModels();
    const preAction=await read();await clickOption(1);await summary(1);
    const preDraft=await read();
    check(same(preDraft.draft,[ids[0]])&&same(preDraft.applied,[ids[0],ids[1]])&&preDraft.rangeReads.length===preAction.rangeReads.length,
      "Pre-absence actual individual removal failed or auto-applied");
    await closeModels();witnesses.beforeAbsenceAOnly=await applyLocal([ids[0]],7);
    await openCustom();await summary(1);await openModels();await clickOption(1);await summary(2);await closeModels();
    witnesses.beforeAbsenceRestored=await applyLocal([ids[0],ids[1]],18);

    // Only future GET payloads change. Ordinary configuration cleanup:
    // same descriptor/provider configured=false/models=[], runtime ready.
    // Release installed-only registry after completed reset: [] AND runtime
    // uninitialized. Prove BOTH accepted reads repeatedly, not an intermediate
    // empty directory while an old runtime state was still visible. No actual
    // remove/clear/reset, provider call or direct store update.
    const beforeAbsent=await read();
    check(beforeAbsent.directoryReady&&catalogExact(beforeAbsent,true)&&runtimeExact(beforeAbsent,"ready")&&historyExact(beforeAbsent)&&globalHistoryExact(beforeAbsent)&&
      same(beforeAbsent.applied,[ids[0],ids[1]]),"Exact actual ready configured pre-transition state not established");
    await page.evaluate(()=>{window.disabledHistoryFixture.phase="absent"});
    const refresh=page.getByRole("button",{name:"刷新",exact:true}),stableSnapshots=[];
    for(let attempt=1;attempt<=2;attempt++){
      const prior=await read(),beforeSerial=lastRange(prior).serial;
      const minDir=prior.pluginReceipts.filter(r=>r.phase==="absent"&&r.consumed).length+1;
      const minRuntime=prior.runtimeReceipts.filter(r=>r.phase==="absent"&&r.consumed).length+1;
      await refresh.waitFor();check(await refresh.isEnabled(),"Actual Home refresh unavailable");await refresh.click();
      await page.waitForFunction(({mode,minDir,minRuntime})=>{
        const f=window.disabledHistoryFixture,s=f.store.getSnapshot(),p=s.plugins.find(p=>p.id===f.pluginId);
        const directory=mode.id==="runtime-reset-release"?s.plugins.length===0:
          s.plugins.length===1&&p?.providers.length===1&&p.providers[0].configured===false&&p.providers[0].models.length===0;
        const consumed=r=>r.phase==="absent"&&r.parsed===1&&r.response.bodyUsed;
        return s.pluginListRead.status==="ready"&&directory&&s.pluginRuntime?.state===mode.runtimeState&&!s.busy&&
          f.pluginReceipts.filter(consumed).length>=minDir&&f.runtimeReceipts.filter(r=>consumed(r)&&r.state===mode.runtimeState).length>=minRuntime;
      },{mode,minDir,minRuntime},{timeout:30000});
      const absent=await read();
      check(stableMissing(absent,mode)&&historyExact(absent)&&globalHistoryExact(absent)&&same(absent.recordWitness,start.recordWitness)&&
        same(absent.applied,[ids[0],ids[1]])&&absent.pluginReads.length>prior.pluginReads.length,
        "Both actual stable directory/runtime receipts and unchanged historical applied IDs not established");
      const query=await waitApplied([ids[0],ids[1]],18,beforeSerial);
      stableSnapshots.push({attempt,directory:absent.catalog??null,runtime:absent.runtime,
        pluginReceipts:absent.pluginReceipts,runtimeReceipts:absent.runtimeReceipts,globalHistory:absent.globalHistory,query});
    }
    check(stableSnapshots.length===2&&same(stableSnapshots[0].directory,stableSnapshots[1].directory)&&same(stableSnapshots[0].runtime,stableSnapshots[1].runtime),
      "Stable legal directory/runtime did not persist across two actual refreshes");
    witnesses.stableTransition={mode:mode.id,stableSnapshots,historyRetained:true,initialHadCatalogue:catalogExact(beforeAbsent,true)};

    // Alternative local removal controls are permitted as a design. An
    // inaccessible/disabled/duplicate alternative is INCONCLUSIVE, not a
    // qualified missing control. Establish actual DOM and trusted action.
    const alternate=i=>dialog().getByRole("button",{name:new RegExp("(?:移除|清除|取消选择).*"+names[i]+"|"+names[i]+".*(?:移除|清除|取消选择)"),includeHidden:true});
    const alternateState=async i=>{
      const button=alternate(i),count=await button.count();
      if(count!==1)return {count,visible:false,enabled:false,label:null,centerHit:false};
      const visible=await button.isVisible(),enabled=await button.isEnabled();
      let label=null,centerHit=false;
      if(visible){
        label=await button.getAttribute("aria-label")||await button.innerText();
        centerHit=await button.evaluate(el=>{const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y);return !!hit&&(hit===el||el.contains(hit))});
      }
      return {count,visible,enabled,label,centerHit};
    };
    const namedLocalControls=async()=>{
      const counts=[];
      for(const name of names){
        const byRole={};
        for(const role of ["button","checkbox","option","link","combobox","textbox"]){
          byRole[role]=await dialog().getByRole(role,{name:new RegExp(name),includeHidden:true}).count();
        }
        counts.push({name,byRole,total:Object.values(byRole).reduce((a,b)=>a+b,0)});
      }
      return counts;
    };
    const historicalContext=value=>/(?:历史|不可用|已移除|已卸载|停用|缺失|historical|unavailable|removed)/i.test(value??"");
    const menuOpen=async()=>await triggerModel().getAttribute("aria-expanded")==="true";
    const inspectSelections=async()=>{
      const rows=await currentOptions(),a=rowOf(rows,0),b=rowOf(rows,1),c=rowOf(rows,2);
      check(!c,"Unselected unavailable C must not be exposed as a new choice");
      return {rows,a:a??null,b:b??null,c:c??null,selected:chosen(rows),altA:await alternateState(0),altB:await alternateState(1),
        actualMountedOptions:await menu().locator('[role="option"][data-model-select-value]').count(),popupAttached:await menu().count()===1,
        namedLocal:await namedLocalControls()};
    };
    const removeB=async info=>{
      if(info.b&&info.b.selected&&info.b.canToggle){
        await clickOption(1);return {method:"visible-selected-option",context:historicalContext(info.b.text.replace(names[1],""))};
      }
      if(await menuOpen())await closeModels();
      const alt=await alternateState(1);
      if(alt.count===1&&alt.visible&&alt.enabled&&alt.centerHit){
        await alternate(1).click();await frame();return {method:"explicit-per-selection-remove",context:historicalContext(alt.label?.replace(names[1],""))};
      }
      return {method:null,context:false,alternate:alt};
    };
    await openCustom();await summary(2);await openModels();
    const missingMenu=await inspectSelections();
    const exactMissing=missingMenu.popupAttached&&missingMenu.actualMountedOptions===0&&missingMenu.rows.length===0&&
      !missingMenu.a&&!missingMenu.b&&missingMenu.altA.count===0&&missingMenu.altB.count===0&&missingMenu.namedLocal.every(c=>c.total===0);
    witnesses.afterAbsenceMenu={...missingMenu,appliedCount:2,summary:await summary(2),exactMissing};
    const beforeLocal=await read();
    const attempt=await removeB(missingMenu);
    let removed=null,clearCannotReconstruct=false,postApplyAIdentity=false,noNewUnavailableAfterApply=false,closedCapabilityAbsent=false;
    if(attempt.method){
      const draft=await read();
      check(same(draft.draft,[ids[0]])&&same(draft.applied,[ids[0],ids[1]])&&draft.rangeReads.length===beforeLocal.rangeReads.length,
        "Actual per-item historical B removal did not leave A-only draft without new query");
      await summary(1);if(await menuOpen())await closeModels();
      witnesses.absentCancelControl=await cancelLocal([ids[0],ids[1]],18,draft.rangeReads.length);
      // Reopen actual restored A+B, repeat actual one-item removal and Apply.
      await openCustom();await summary(2);await openModels();
      const secondMenu=await inspectSelections(),before=await read(),second=await removeB(secondMenu);
      check(second.method,"Actual selected B removal did not remain available after Cancel");
      const local=await read();
      check(second.context&&same(local.draft,[ids[0]])&&same(local.applied,[ids[0],ids[1]])&&local.rangeReads.length===before.rangeReads.length,
        "Second actual B remove changed wrong identity/auto-applied or hid historical context");
      await summary(1);if(await menuOpen())await closeModels();
      removed=await applyLocal([ids[0]],7);
      // After Apply only A is retained; B/C still absent must not become
      // new selectable historical catalogue options. A retains own identity.
      await openCustom();await summary(1);await openModels();
      const post=await inspectSelections();
      postApplyAIdentity=!!post.a&&post.a.selected&&post.a.canToggle&&historicalContext(post.a.text.replace(names[0],""))||
        post.altA.count===1&&post.altA.visible&&post.altA.enabled&&post.altA.centerHit&&historicalContext(post.altA.label?.replace(names[0],""));
      noNewUnavailableAfterApply=!post.b&&!post.c&&post.altB.count===0;
      witnesses.postIndividual={post,postApplyAIdentity,noNewUnavailableAfterApply};
      await closeModels();witnesses.afterIndividualCancel=await cancelLocal([ids[0]],7,(await read()).rangeReads.length);
    }else{
      if(await menuOpen())await closeModels();
      // A genuine ordinary Clear-all is still possible. Unlike disabled
      // #526's previously available B, these TWO absent choices cannot be
      // reconstructed by clear and reselect. Prove the actual capability
      // boundary without pretending to click a missing/disabled control.
      const closedControls=await namedLocalControls(),closedAltA=await alternateState(0),closedAltB=await alternateState(1);
      closedCapabilityAbsent=closedControls.every(c=>c.total===0)&&closedAltA.count===0&&closedAltB.count===0&&attempt.alternate?.count===0;
      witnesses.closedCapability={closedControls,closedAltA,closedAltB,closedCapabilityAbsent};
      witnesses.missingCancel=await cancelLocal([ids[0],ids[1]],18,(await read()).rangeReads.length);
      await openCustom();await summary(2);
      const prior=await read();check(await clear().isEnabled(),"Actual clear-all control unavailable");
      await clear().click();await summary(0);
      const clearedDraft=await read();
      check(same(clearedDraft.draft,[])&&same(clearedDraft.applied,[ids[0],ids[1]])&&clearedDraft.rangeReads.length===prior.rangeReads.length,
        "Actual Clear-all draft must preserve applied A+B until Apply");
      await openModels();const emptyAfterClear=await inspectSelections();
      clearCannotReconstruct=emptyAfterClear.popupAttached&&emptyAfterClear.actualMountedOptions===0&&emptyAfterClear.rows.length===0&&
        emptyAfterClear.altA.count===0&&emptyAfterClear.altB.count===0&&emptyAfterClear.namedLocal.every(c=>c.total===0);
      await closeModels();const closedAfterClear=await namedLocalControls();
      clearCannotReconstruct=clearCannotReconstruct&&closedAfterClear.every(c=>c.total===0);
      witnesses.clearDraftWithoutReselect={actualClear:true,applied:clearedDraft.applied,draft:clearedDraft.draft,emptyAfterClear,closedAfterClear,clearCannotReconstruct};
      witnesses.clearDraftCancel=await cancelLocal([ids[0],ids[1]],18,(await read()).rangeReads.length);
    }
    witnesses.individual={attempt,removed,closedCapabilityAbsent,clearCannotReconstruct,postApplyAIdentity,noNewUnavailableAfterApply};

    // Real local Clear-all and Apply still recover full historical metric,
    // with unselected absent models not invented in ordinary picker.
    const expectedBefore=attempt.method?[ids[0]]:[ids[0],ids[1]],countBefore=attempt.method?7:18;
    await openCustom();await summary(expectedBefore.length);
    const beforeClear=await read();check(await clear().isEnabled(),"Final actual clear-all unavailable");
    await clear().click();await summary(0);const draftClear=await read();
    check(same(draftClear.draft,[])&&same(draftClear.applied,expectedBefore)&&draftClear.rangeReads.length===beforeClear.rangeReads.length&&
      await activeCount().getByText(String(countBefore),{exact:true}).isVisible(),"Final local clear changed active query before Apply");
    witnesses.unfiltered=await applyLocal([],31);
    await openCustom();await summary(0);await openModels();const finalMenu=await inspectSelections();
    const noPhantomAfterClear=finalMenu.actualMountedOptions===0&&finalMenu.rows.length===0&&finalMenu.altA.count===0&&finalMenu.altB.count===0&&finalMenu.namedLocal.every(c=>c.total===0);
    await closeModels();witnesses.finalCancel=await cancelLocal([],31,(await read()).rangeReads.length);
    witnesses.finalMenu=finalMenu;
    const final=await read();
    const clean=raw.length===0&&pageErrors.length===0&&consoleErrors.length===0&&httpErrors.length===0&&requestFailures.length===0&&popups.length===0&&downloads.length===0&&pickers.length===0&&
      final.denied.length===0&&final.forbiddenClicks.length===0&&final.boot.denied.length===0&&!final.boot.openAttempts&&!final.boot.clipboardAttempts&&!final.boot.fileAttempts&&
      stableMissing(final,mode)&&historyExact(final)&&globalHistoryExact(final)&&same(final.recordWitness,start.recordWitness)&&same(final.applied,[])&&
      final.pluginReceipts.filter(r=>r.phase==="absent"&&r.count===(mode.id==="runtime-reset-release"?0:1)&&r.consumed).length>=2&&
      final.runtimeReceipts.filter(r=>r.phase==="absent"&&r.state===mode.runtimeState&&r.consumed).length>=2&&
      final.overviewReads.some(r=>r.phase==="absent"&&r.kind==="annual"&&r.consumed&&same(r.ids,[ids[0],ids[1]])&&r.count===18);
    check(clean,"Actual transport/errors, directory/global/history receipt, annual filter or unauthorized click invalidates qualification");
    const controlsHealthy=clean&&noPhantomAfterClear;
    const qualifiedBaseline=controlsHealthy&&exactMissing&&attempt.method===null&&closedCapabilityAbsent&&clearCannotReconstruct;
    const passed=controlsHealthy&&!!attempt.method&&attempt.context===true&&!!removed&&postApplyAIdentity&&noNewUnavailableAfterApply;
    results.push({mode:mode.id,runtimeState:mode.runtimeState,passed:Boolean(passed),qualifiedBaseline,controlsHealthy,exactMissing,closedCapabilityAbsent,
      clearCannotReconstruct,noPhantomAfterClear,actualIndividualRemoval:!!attempt.method,postApplyAIdentity,noNewUnavailableAfterApply,witnesses,final});
  }
    const complete=results.length===2&&results.every(r=>r.controlsHealthy);
    const qualifiedModes=complete?results.filter(r=>r.qualifiedBaseline).map(r=>r.mode):[];
    return {passed:complete&&results.every(r=>r.passed),complete,qualifiedBaseline:complete&&qualifiedModes.length===2,qualifiedModes,
      qualifiedConfigurationCleared:qualifiedModes.includes("configuration-cleared"),qualifiedStableRuntimeReset:qualifiedModes.includes("runtime-reset-release"),
      results,raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,realProviderCalls:0,realPluginOperations:0,
      scope:"Two independent stable legal GET-only catalogue/runtime transitions with unchanged historical records/range/global/annual, local filter Apply/Cancel/Clear. No actual reset/delete/config/provider/store write; transient incompatible empty+ready is not used; distinct from #526 existing disabled descriptor."};
  }finally{
    await page.unroute("**/*",guard);
    page.off("pageerror",onPageError);page.off("console",onConsole);page.off("response",onResponse);page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);page.off("requestfailed",onFailure);
  }
}