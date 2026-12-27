// Actual Home custom model filter; legal synthetic plugin directory and historical GETs.
// No real API/provider, enable/disable write, deletion, details action or business save.
async page => {
  const check=(ok,m)=>{if(!ok)throw Error("Fixture precondition: "+m)};
  const norm=v=>String(v??"").replace(/\s+/g," ").trim();
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const u0=new URL(page.url()),origin=u0.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Strict local source fixture only");
  check(u0.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="home-disabled-history-extra-v1"),
    "Use exact neutral bootstrap for independent retained-history control");
  const root="/__byok-api__/api";
  const pluginId="dev.fixture-overview",providerId="models";
  const ids=["alpha","beta","gamma","delta"].map(id=>"plugin:"+pluginId+"/"+providerId+"/"+id);
  const names=["Synthetic Alpha history","Synthetic Beta history","Synthetic Gamma history","Synthetic Delta history"];
  const history=[7,11,13,5];
  const fixtureIcon="data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><rect width="12" height="12" fill="#6080a0"/></svg>');
  const providerUrl="https://overview-fixture.invalid/v1/responses";
  const raw=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[];
  const onPageError=e=>pageErrors.push(String(e));
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])};
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>undefined)};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>undefined)};
  const onPicker=()=>pickers.push(true);
  const guard=async route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(u.origin!==origin||!["GET","HEAD"].includes(m)||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){
      raw.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback(); // keep outer runner transport audit
  };
  page.on("pageerror",onPageError);page.on("console",onConsole);page.on("response",onResponse);page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  await page.route("**/*",guard);
  const frame=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const read=()=>page.evaluate(()=>{
    const f=window.disabledHistoryFixture,s=f.store.getSnapshot(),p=s.plugins.find(x=>x.id===f.pluginId);
    return {applied:s.overviewModels.applied.slice(),draft:s.overviewModels.draft.slice(),busy:s.busy,
      catalog:p?.providers[0]&&{pluginId:p.id,resources:p.resources.length,providerId:p.providers[0].id,
        resourceType:p.providers[0].resourceType,hasModels:p.providers[0].hasModels,configured:p.providers[0].configured,
        models:p.providers[0].models.map(m=>({id:m.id,label:m.displayName,enabled:m.enabled,modelId:m.modelId,icon:m.icon,providerType:m.providerType})),icon:p.icon,providerType:p.providers[0].providerType},
      historicalCalls:s.calls.map(c=>({id:c.call_id,model:c.model_hash,providerType:c.provider_type,providerUrl:c.provider_url,time:c.created_at_ms,status:c.status,input:c.input_tokens,output:c.output_tokens,total:c.total_tokens})),
      recordWitness:f.records.map(c=>({id:c.call_id,model:c.model_hash,providerType:c.provider_type,providerUrl:c.provider_url,time:c.created_at_ms,status:c.status,input:c.input_tokens,output:c.output_tokens,total:c.total_tokens})),
      phase:f.phase,pluginReads:f.pluginReads.slice(),rangeReads:f.queries.filter(q=>q.kind==="range"),historyReads:f.queries.slice(),denied:f.denied.slice(),
      forbiddenClicks:f.forbiddenClicks.slice(),clicks:f.clicks.slice()};
  });
  const catalogExact=(s,alphaEnabled)=>s.catalog?.pluginId===pluginId&&s.catalog.resources===0&&s.catalog.providerId===providerId&&
    s.catalog.resourceType===null&&s.catalog.hasModels&&s.catalog.configured&&
     s.catalog.icon===fixtureIcon&&s.catalog.providerType==="openai"&&
    same(s.catalog.models,ids.map((id,i)=>({id,label:names[i],enabled:i===0?alphaEnabled:i!==3,modelId:["alpha","beta","gamma","delta"][i],icon:fixtureIcon,providerType:"openai"})));
  const historyExact=s=>s.recordWitness.length===36&&same(s.historicalCalls,s.recordWitness)&&
    s.recordWitness.every(c=>ids.includes(c.model)&&c.providerType==="plugin"&&c.providerUrl===providerUrl&&c.status==="completed"&&
      Number.isSafeInteger(c.time)&&c.input===2&&c.output===1&&c.total===3)&&
    same(ids.map(id=>s.recordWitness.filter(c=>c.model===id).length),history);
  const activeCount=()=>page.getByRole("button",{name:"按模型查看：LLM 调用",exact:true});
  const lastRange=s=>s.rangeReads.at(-1);
  let confirmedRange=null;
  async function waitApplied(expected,count,after=-1,checkRange=true){
    await page.waitForFunction(({expected,count,after})=>{
      const f=window.disabledHistoryFixture,s=f.store.getSnapshot(),q=f.queries.filter(q=>q.kind==="range").at(-1);
      return !s.busy&&JSON.stringify(s.overviewModels.applied)===JSON.stringify(expected)&&
        !!q&&q.serial>after&&q.count===count&&JSON.stringify(q.ids)===JSON.stringify(expected);
    },{expected,count,after},{timeout:30000});
    // The GET witness alone does not qualify: the actual Home metric must
    // render its deterministic historical count from this query.
    await activeCount().getByText(String(count),{exact:true}).waitFor({state:"visible",timeout:30000});
    await frame();
    const s=await read(),q=lastRange(s);
    check(same(s.applied,expected)&&q&&same(q.ids,expected)&&q.count===count&&same(q.byModel,ids.map((id,i)=>(expected.length===0||expected.includes(id))?history[i]:0)),"Actual timed range receipt or applied filter changed");
    if(checkRange&&confirmedRange)check(q.start===confirmedRange.start&&q.end===confirmedRange.end,"No time edit: confirmed range should remain exact");
    return {applied:s.applied,draft:s.draft,query:q,visibleCount:await activeCount().getByText(String(count),{exact:true}).isVisible()};
  }
  const triggerCustom=()=>page.getByRole("button",{name:"自定义",exact:true});
  const dialog=()=>page.getByRole("dialog",{name:"自定义概览筛选",exact:true});
  const triggerModel=()=>dialog().getByRole("button",{name:/^筛选项：模型/});
  const menu=()=>page.getByRole("listbox",{name:"模型",exact:true});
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
    await triggerModel().click();await menu().waitFor();
    // Give floating positioning and virtual list geometry time to settle.
    await frame();
  };
  const closeModels=async()=>{
    await page.keyboard.press("Escape");
    await menu().waitFor({state:"hidden"});
    await dialog().waitFor();
  };
  const currentOptions=async()=>{
    // Four known descriptor records plus one header fit this viewport.
    // Permit all four observed rows so an incorrectly exposed Delta is a measured control failure, not a geometry/harness error.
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
    check(new Set(rows.map(r=>r.id)).size===rows.length&&rows.length>=2&&rows.length<=4,"Incorrect number or identity of actual menu rows");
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
    check(i!==3&&row?.canToggle,"Never activate the intentionally unselected disabled Delta or an unavailable option");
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
  const witnesses={};
  try{
    await page.setViewportSize({width:1200,height:850});
    await page.goto(origin+"/__byok-api__/tests/browser/overview.html?disabledHistoryExtra=1#/",{waitUntil:"domcontentloaded"});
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
    await page.evaluate(async({ids,names,history,pluginId,providerId,root,fixtureIcon,providerUrl})=>{
      const prior=window.fetch.bind(window);
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      const modelIds=["alpha","beta","gamma","delta"];
      // One fixed 36-row synthetic dataset; all completed in previous 10 min.
      // Delta was previously disabled and is never selected locally, but its
      // five legitimate historical rows still contribute to unfiltered totals.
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
      const f=window.disabledHistoryFixture={store:appStore,pluginId,phase:"initial",records,pluginReads:[],queries:[],serial:0,denied:[],forbiddenClicks:[],clicks:[]};
      const directory=()=>[{
        id:pluginId,name:"Synthetic history adapter",version:"0.0.0",author:null,
        icon:fixtureIcon,resources:[],
        providers:[{id:providerId,pluginId,displayName:{"zh-CN":"合成历史提供方","en-US":"Synthetic history provider"},description:null,
          providerType:"openai",resourceType:null,hasModels:true,configured:true,
          models:ids.map((id,i)=>({id,pluginId,pluginName:"Synthetic history adapter",providerId,modelId:modelIds[i],
            displayName:names[i],description:null,icon:fixtureIcon,providerType:"openai",maxOutputTokens:null,images:false,
            enabled:i===3?false:(i!==0||f.phase==="initial"||f.phase==="reenabled")}))}]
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
        // when the current catalog model is disabled. Apply time bounds first.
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
        return Response.json({metrics:met(count),model_usage,token_usage_granularity:granularity,token_usage_series});
      };
      // Capture gate only permits the actual local Home custom-filter trigger,
      // its draft model options and Apply/Cancel/Clear, and the read-only
      // toolbar Refresh. No unrelated button or business action is activated.
      document.addEventListener("click",e=>{
        const el=e.target instanceof Element?e.target:null;if(!el)return;
        const hitOption=el.closest('[role="option"][data-model-select-value]');
        const optionList=hitOption?.closest('[role="listbox"][aria-label="模型"]');
        if(hitOption&&optionList){
          const id=hitOption.getAttribute("data-model-select-value");
          if(ids.slice(0,3).includes(id)&&e.isTrusted){f.clicks.push({kind:"option",id});return}
          f.forbiddenClicks.push({label:"unexpected/Delta option",trusted:e.isTrusted});e.preventDefault();e.stopImmediatePropagation();return;
        }
        const button=el.closest("button,a,[role=button],[role=switch]");
        if(!button)return;
        const label=(button.getAttribute("aria-label")||button.textContent||"").replace(/\s+/g," ").trim();
        const custom=button.closest('[role="dialog"][aria-label="自定义概览筛选"]');
        // This supplement only needs the exact known local filter controls.
        // Delta must never be clicked, even if accidentally exposed.
        const local=!!custom&&(label==="应用"||label==="取消"||label==="清除模型筛选"||label.startsWith("筛选项：模型"));
        const toolbar=!custom&&(label==="刷新"||(label==="自定义"&&button.getAttribute("aria-haspopup")==="dialog"));
        if(e.isTrusted&&(local||toolbar)){f.clicks.push({kind:label});return}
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
          const payload=directory();f.pluginReads.push({phase:f.phase,enabled:payload[0].providers[0].models.map(m=>({id:m.id,enabled:m.enabled}))});
          return Promise.resolve(Response.json(payload));
        }
        if(suffix==="/plugins/runtime")return Promise.resolve(Response.json({state:"ready",version:"fixture",target:"fixture",phase:null,downloaded_bytes:0,total_bytes:null,error:null}));
        if(suffix==="/models"||suffix==="/aliases"||suffix==="/aliases/metrics")return Promise.resolve(Response.json([]));
        if(suffix==="/channels")return Promise.resolve(Response.json({channels:[],selection:{mode:"all"}}));
        if(suffix==="/overview")return Promise.resolve(fakeOverview(u,++f.serial));
        if(suffix==="/llm-calls"&&u.searchParams.get("limit")==="200"&&[...u.searchParams.keys()].length===1)
          return Promise.resolve(Response.json(f.records));
        // Only the known, non-domain synthetic setup reads can delegate to
        // the existing demo fixture. No unknown API, no hidden real transport.
        const neutral=new Set(["/aliases/settings","/settings/observability","/settings/ports",
          "/settings/token-pricing","/harness/cursor/status","/settings/desktop"]);
        if(neutral.has(suffix)&&!u.search)return prior(input,init);
        f.denied.push([method,u.pathname]);return Promise.resolve(Response.json({message:"Unexpected synthetic setup read"},{status:403}));
      };
      await appStore.refresh();
    },{ids,names,history,pluginId,providerId,root,fixtureIcon,providerUrl});
    await triggerCustom().waitFor();
    await page.waitForFunction(()=>{const f=window.disabledHistoryFixture,s=f.store.getSnapshot();return !s.busy&&f.queries.some(q=>q.kind==="range")});
    const start=await read();
    check(catalogExact(start,true)&&historyExact(start)&&same(start.applied,[])&&start.pluginReads.some(r=>r.phase==="initial"),"Initial legal enabled plugin directory and coherent accepted history not actually accepted");
    witnesses.initial=await waitApplied([],36,-1,false);
    const optionStages=[];
    const statusWord=/(?:停用|禁用|不可用|历史|disabled|unavailable|historical)/i;
    const alphaHistorical=rows=>{const r=rowOf(rows,0);return !!r&&r.canToggle&&statusWord.test(r.text.replace(names[0],""))};
    const observeOptions=async stage=>{
      const rows=await currentOptions();
      optionStages.push({stage,rows,deltaAbsent:!rowOf(rows,3)&&(await option(3).count()===0)});
      return rows;
    };
    const hasEnabled=(rows,enabledIndices)=>enabledIndices.every(i=>rowOf(rows,i)?.canToggle);
    const settledHistory=async()=>{
      // A prior global refresh may briefly schedule multiple range/annual
      // effects. Establish quiet actual history receipts before testing the
      // local draft. Never miscount an old refresh as Cancel-induced query.
      let prior=await read();
      for(let i=0;i<10;i++){
        await page.waitForTimeout(100);await frame();const now=await read();
        if(!now.busy&&same(now.historyReads,prior.historyReads))return now;
        prior=now;
      }
      throw Error("Prior global history refresh did not settle");
    };
    const unchanged=async(before,expectedApplied,count,stage)=>{
      await frame();await page.waitForTimeout(150);await frame();const s=await read();
      check(same(s.applied,expectedApplied)&&same(s.historyReads,before.historyReads)&&
        await activeCount().getByText(String(count),{exact:true}).isVisible(),
        stage+": draft/Cancel changed actual history GETs, applied IDs or visible count");
      return {applied:s.applied,draft:s.draft,historyReads:s.historyReads.length,count};
    };
    const refreshCatalog=async(phase,alphaEnabled,viaToolbar)=>{
      const before=await read();
      await page.evaluate(phase=>{window.disabledHistoryFixture.phase=phase},phase);
      if(viaToolbar){
        const refresh=page.getByRole("button",{name:"刷新",exact:true});await refresh.waitFor();
        check(await refresh.isEnabled(),"Actual Home refresh unavailable");await refresh.click();
      }else{
        // Accepted directory-only background read while the real custom
        // filter is open. Never write store fields or activate model enable.
        await page.evaluate(async()=>{
          const f=window.disabledHistoryFixture;
          await f.store.refreshPlugins();
        });
      }
      await page.waitForFunction(({phase,id,alphaEnabled,beforeReads})=>{
        const f=window.disabledHistoryFixture,s=f.store.getSnapshot(),provider=s.plugins.find(p=>p.id===f.pluginId)?.providers[0];
        return f.pluginReads.length>beforeReads&&f.pluginReads.some(r=>r.phase===phase)&&
          provider?.models.find(m=>m.id===id)?.enabled===alphaEnabled&&s.pluginListRead.status==="ready"&&!s.busy;
      },{phase,id:ids[0],alphaEnabled,beforeReads:before.pluginReads.length},{timeout:30000});
      await frame();
      const after=await read();
      check(catalogExact(after,alphaEnabled)&&historyExact(after)&&same(after.recordWitness,start.recordWitness),
        "Actual accepted synthetic catalog/history not coherent");
      return {before,after};
    };

    // Delta is initially (and always) disabled, never locally selected.
    // Its five historical records still contribute to all 36 history rows.
    await openCustom();await summary(0);await openModels();
    const initialRows=await observeOptions("initial");
    check(hasEnabled(initialRows,[0,1,2]),"Initial A/B/C options must really exist");
    await clickOption(0);await clickOption(1);await summary(2);await closeModels();
    witnesses.initialApplied=await applyLocal([ids[0],ids[1]],18);
    confirmedRange={start:witnesses.initialApplied.query.start,end:witnesses.initialApplied.query.end};

    const disable=await refreshCatalog("applied-disabled",false,true);
    check(same(disable.after.applied,[ids[0],ids[1]]),"Accepted disabled catalog must retain applied A+B");
    witnesses.afterDisable=await waitApplied([ids[0],ids[1]],18,lastRange(disable.before).serial);
    await openCustom();await summary(2);await openModels();
    const appliedRows=await observeOptions("applied-disabled");
    check(hasEnabled(appliedRows,[1,2])&&rowOf(appliedRows,1)?.selected===true,"Enabled B/C and applied B remain present");
    const appliedHistorical=alphaHistorical(appliedRows)&&rowOf(appliedRows,0)?.selected===true;
    await closeModels();

    // Clear only LOCAL draft. It must not query history or change applied
    // A+B until actual Apply. A remains available as an undoable historical
    // row because it is still applied; Delta must not become a new choice.
    const beforeClear=await settledHistory();await clear().click();await summary(0);
    check(same((await read()).draft,[]),"Actual clear control did not clear draft");
    await openModels();const clearedDraftRows=await observeOptions("clear-draft-still-applied");
    const appliedUndo=alphaHistorical(clearedDraftRows)&&!rowOf(clearedDraftRows,0)?.selected;
    check(chosen(clearedDraftRows).length===0,"No row should remain checked after explicit draft clear");
    await closeModels();
    witnesses.clearDraft=await unchanged(beforeClear,[ids[0],ids[1]],18,"Clear draft");
    witnesses.clearedApplied=await applyLocal([],36);

    // Reopening after explicit apply clear must no longer expose unselected
    // disabled Alpha or Delta; B/C stay available.
    await openCustom();await summary(0);await openModels();
    const afterClearRows=await observeOptions("reopen-after-clear-applied");
    const clearReopenOK=!rowOf(afterClearRows,0)&&!rowOf(afterClearRows,3)&&
      hasEnabled(afterClearRows,[1,2])&&chosen(afterClearRows).length===0;
    await closeModels();const beforeReopenCancel=await settledHistory();
    await cancel().click();await dialog().waitFor({state:"hidden"});
    witnesses.reopenCancel=await unchanged(beforeReopenCancel,[],36,"Cancel reopened clear filter");

    // Reenable A only in the accepted future synthetic GET; all history
    // remains exactly the same (no actual provider operation).
    const reenabled=await refreshCatalog("reenabled",true,true);
    witnesses.reenabledHistory=await waitApplied([],36,lastRange(reenabled.before).serial);
    await openCustom();await summary(0);await openModels();
    const beforeTemp=await settledHistory(),reenabledRows=await observeOptions("reenabled-before-temp-draft");
    check(hasEnabled(reenabledRows,[0,1,2])&&chosen(reenabledRows).length===0,"Reenabled ordinary A must be selectable");
    await clickOption(0);await summary(1);
    check(same((await read()).draft,[ids[0]])&&same((await read()).applied,[]),"A is draft-only, never applied");
    const draftDisable=await refreshCatalog("draft-disabled",false,false);
    check(await dialog().isVisible()&&await menu().isVisible()&&same(draftDisable.after.draft,[ids[0]])&&same(draftDisable.after.applied,[]),
      "Actual background GET must not close the active draft or change its IDs");
    const draftRows=await observeOptions("active-temp-draft-disabled");
    const draftHistorical=alphaHistorical(draftRows)&&rowOf(draftRows,0)?.selected===true;
    witnesses.draftBeforeCancel=await unchanged(beforeTemp,[],36,"Draft-only selection plus accepted catalog update");
    await closeModels();await cancel().click();await dialog().waitFor({state:"hidden"});
    witnesses.tempCancel=await unchanged(beforeTemp,[],36,"Cancel temp disabled draft");

    // The discarded draft may remain stored internally until next open;
    // only the actual applied filter is authoritative. Reopening resets
    // the draft and no longer grants eligibility to disabled A or D.
    await openCustom();await summary(0);await openModels();
    const finalRows=await observeOptions("reopen-after-cancel-temp");
    const canceledDraftNotEligible=!rowOf(finalRows,0)&&!rowOf(finalRows,3)&&
      hasEnabled(finalRows,[1,2])&&chosen(finalRows).length===0&&same((await read()).draft,[]);
    await closeModels();await cancel().click();await dialog().waitFor({state:"hidden"});
    witnesses.finalCancel=await unchanged(beforeTemp,[],36,"Reopen/cancel without Apply");
    const final=await read();

    const deltaNeverExposed=optionStages.every(s=>s.deltaAbsent);
    const clean=raw.length===0&&pageErrors.length===0&&consoleErrors.length===0&&httpErrors.length===0&&popups.length===0&&downloads.length===0&&pickers.length===0&&
      final.denied.length===0&&final.forbiddenClicks.length===0&&historyExact(final)&&catalogExact(final,false)&&
      same(final.recordWitness,start.recordWitness)&&same(final.applied,[])&&
      final.clicks.every(c=>c.kind!=="option"||c.id!==ids[3]);
    check(clean,"Transport/error/data/unauthorized click invalidates supplemental control");
    const checks={appliedHistorical,appliedUndo,clearReopenOK,deltaNeverExposed,draftHistorical,canceledDraftNotEligible};
    return {passed:Object.values(checks).every(Boolean),checks,qualification:"additional compatibility controls for known V2 defect; not an independent new RED",
      optionStages,witnesses,final,raw,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,
      scope:"Actual Apply/Clear/Cancel and read-only synthetic directory/overview receipts. A applied/draft historical retention, always unselected disabled D excluded, no draft-only query, no real model/provider/backend write."};
  }finally{
    await page.unroute("**/*",guard);
    page.off("pageerror",onPageError);page.off("console",onConsole);page.off("response",onResponse);page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
  }
}
