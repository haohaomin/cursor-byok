// Actual Home custom model filter; legal synthetic plugin directory and historical GETs.
// No real API/provider, enable/disable write, deletion, details action or business save.
async page => {
  const check=(ok,m)=>{if(!ok)throw Error("Fixture precondition: "+m)};
  const norm=v=>String(v??"").replace(/\s+/g," ").trim();
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Strict local source fixture only");
  const root="/__byok-api__/api";
  const pluginId="dev.fixture-overview",providerId="models";
  const ids=["alpha","beta","gamma"].map(id=>"plugin:"+pluginId+"/"+providerId+"/"+id);
  const names=["Synthetic Alpha history","Synthetic Beta history","Synthetic Gamma history"];
  const history=[7,11,13];
  const fixtureIcon="data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><rect width="12" height="12" fill="#6080a0"/></svg>');
  const providerUrl="https://overview-fixture.invalid/v1/responses";
  const raw=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[];
  const onPageError=e=>pageErrors.push(String(e));
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text())};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])};
  const onPopup=()=>popups.push("unexpected popup");
  const onDownload=()=>downloads.push("unexpected download");
  const guard=async route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(u.origin!==origin||!["GET","HEAD"].includes(m)||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)){
      raw.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback(); // keep outer runner transport audit
  };
  page.on("pageerror",onPageError);page.on("console",onConsole);page.on("response",onResponse);page.on("popup",onPopup);page.on("download",onDownload);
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
      phase:f.phase,pluginReads:f.pluginReads.slice(),rangeReads:f.queries.filter(q=>q.kind==="range"),denied:f.denied.slice(),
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
    check(new Set(rows.map(r=>r.id)).size===rows.length&&rows.length>=2&&rows.length<=3,"Incorrect number or identity of actual menu rows");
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
  const witnesses={};
  try{
    await page.setViewportSize({width:1200,height:850});
    await page.goto(origin+"/__byok-api__/tests/browser/overview.html?disabledHistoryFilter=1#/",{waitUntil:"domcontentloaded"});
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
      const f=window.disabledHistoryFixture={store:appStore,pluginId,phase:"initial",records,pluginReads:[],queries:[],serial:0,denied:[],forbiddenClicks:[],clicks:[]};
      const directory=()=>[{
        id:pluginId,name:"Synthetic history adapter",version:"0.0.0",author:null,
        icon:fixtureIcon,resources:[],
        providers:[{id:providerId,pluginId,displayName:{"zh-CN":"合成历史提供方","en-US":"Synthetic history provider"},description:null,
          providerType:"openai",resourceType:null,hasModels:true,configured:true,
          models:ids.map((id,i)=>({id,pluginId,pluginName:"Synthetic history adapter",providerId,modelId:modelIds[i],
            displayName:names[i],description:null,icon:fixtureIcon,providerType:"openai",maxOutputTokens:null,images:false,
            enabled:i!==0||f.phase!=="disabled"}))}]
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
        if(hitOption&&optionList&&ids.includes(hitOption.getAttribute("data-model-select-value"))&&e.isTrusted){
          f.clicks.push({kind:"option",id:hitOption.getAttribute("data-model-select-value")});return;
        }
        const button=el.closest("button,a,[role=button],[role=switch]");
        if(!button)return;
        const label=(button.getAttribute("aria-label")||button.textContent||"").replace(/\s+/g," ").trim();
        const custom=button.closest('[role="dialog"][aria-label="自定义概览筛选"]');
        // Also allow a potential explicit local remove-one control for A;
        // never activate any other action in the dialog.
        const individual=!!custom&&label.includes(names[0])&&/(?:移除|清除|取消选择)/.test(label);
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
    witnesses.initial=await waitApplied([],31,-1,false);

    // Actual local filter selection of two enabled models, no configuration write.
    await openCustom();await summary(0);await openModels();
    const allInitial=await currentOptions();
    check(same(allInitial.map(r=>r.id),ids)&&chosen(allInitial).length===0&&allInitial.every(r=>r.canToggle),"Three known initial options must be reachable and initially unselected");
    await clickOption(0);await clickOption(1);
    check(same((await read()).draft,[ids[0],ids[1]])&&same(chosen(await currentOptions()),[ids[0],ids[1]]),"Real initial two-model draft selection");
    await summary(2);await closeModels();
    witnesses.initialApplied=await applyLocal([ids[0],ids[1]],18);
    confirmedRange={start:witnesses.initialApplied.query.start,end:witnesses.initialApplied.query.end};

    // Another client could have disabled A; only alter the future synthetic
    // GET receipt, never call the provider model-enable endpoint.
    const beforeDisable=await read(),beforeSerial=lastRange(beforeDisable).serial;
    await page.evaluate(()=>{window.disabledHistoryFixture.phase="disabled"});
    const refresh=page.getByRole("button",{name:"刷新",exact:true});
    await refresh.waitFor();check(await refresh.isEnabled(),"Actual Home refresh unavailable");await refresh.click();
    await page.waitForFunction(({id})=>{
      const f=window.disabledHistoryFixture,s=f.store.getSnapshot(),p=s.plugins.find(p=>p.id===f.pluginId);
      return f.pluginReads.some(r=>r.phase==="disabled")&&p?.providers[0].models.find(m=>m.id===id)?.enabled===false&&!s.busy;
    },{id:ids[0]},{timeout:30000});
    const disabled=await read();
    check(catalogExact(disabled,false)&&historyExact(disabled)&&same(disabled.recordWitness,start.recordWitness)&&same(disabled.applied,[ids[0],ids[1]])&&disabled.pluginReads.length>beforeDisable.pluginReads.length,
      "Disabled A receipt must be actual accepted provider/model state while historical applied identities are retained");
    witnesses.afterDisable=await waitApplied([ids[0],ids[1]],18,beforeSerial);

    // First control: uncheck B then Cancel. A-only draft still represents
    // historical A. Check actual visible option set, not summary alone.
    await openCustom();const disabledSummary=await summary(2);await openModels();
    const disabledRows=await currentOptions(),aInitial=rowOf(disabledRows,0);
    check(rowOf(disabledRows,1)?.selected===true&&rowOf(disabledRows,2)?.selected===false&&(!aInitial||aInitial.selected),
      "Retained B/C choices, with A either correctly retained selected or missing");
    const alternateRemove=dialog().getByRole("button",{name:/(?:移除|清除|取消选择).*Synthetic Alpha history|Synthetic Alpha history.*(?:移除|清除|取消选择)/});
    const alternateCount=await alternateRemove.count();
    check(alternateCount<=1,"Fixture needs a unique per-selection remove control");
    const alternateAvailable=alternateCount===1&&await alternateRemove.isVisible()&&await alternateRemove.isEnabled();
    const alphaMissing=!aInitial&&(await option(0).count()===0);
    await clickOption(1);
    const aOnlyDraft=await read(),aOnlyRows=await currentOptions();
    check(same(aOnlyDraft.draft,[ids[0]])&&same(aOnlyDraft.applied,[ids[0],ids[1]])&&!rowOf(aOnlyRows,1)?.selected&&!rowOf(aOnlyRows,2)?.selected,
      "Deselecting B did not leave the genuine historical A-only draft");
    const aOnlySummary=await summary(1);
    const noVisibleSelection=chosen(aOnlyRows).length===0;
    await closeModels();
    const cancelBefore=(await read()).rangeReads.length;
    witnesses.cancelControl=await cancelLocal([ids[0],ids[1]],18,cancelBefore);
    witnesses.disabledMenu={disabledSummary,disabledRows,alphaMissing,alternateAvailable,aOnlyRows,aOnlySummary,noVisibleSelection};

    // Historical A-only remains a legitimate filter even after disabling A.
    // Prove actual GET query and metric, in both RED and GREEN. Do not call
    // that count itself wrong or automatically clear a previously applied ID.
    await openCustom();await summary(2);await openModels();await clickOption(1);await summary(1);await closeModels();
    witnesses.disabledHistory=await applyLocal([ids[0]],7);
    await openCustom();await summary(1);await openModels();await clickOption(1);await summary(2);await closeModels();
    witnesses.restoredBoth=await applyLocal([ids[0],ids[1]],18);

    // Actual independent per-selection removal test. If an unavailable A
    // cannot be reached individually, never manufacture a click or remove it
    // by direct store mutation. Record that absence, then Cancel and recover
    // with the explicitly available all-clear/reselect workflow.
    await openCustom();await summary(2);await openModels();
    const beforeIndividualRows=await currentOptions(),a=rowOf(beforeIndividualRows,0);
    let method=null,individualOutcome=null,individualContext=null;
    if(a&&a.selected&&a.canToggle){
      // Public display label identifies the accepted disabled model. A user
      // should be informed it is disabled/historical, not silently treat it
      // as a newly enabled provider model.
      individualContext=/(?:停用|禁用|不可用|历史|disabled|unavailable|historical)/i.test(a.text.replace(names[0],""));
      method="visible-selected-option";await clickOption(0);
    }else{
      await closeModels();
      const count=await alternateRemove.count();
      if(count===1&&await alternateRemove.isVisible()&&await alternateRemove.isEnabled()){
        const accessibleName=await alternateRemove.getAttribute("aria-label")||await alternateRemove.innerText();
        individualContext=/(?:停用|禁用|不可用|历史|disabled|unavailable|historical)/i.test(accessibleName.replace(names[0],""));
        method="explicit-per-selection-remove";await alternateRemove.click();await frame();
      }else check(count===0,"An inaccessible/ambiguous alternate remove control needs independent diagnosis");
    }
    if(method){
      const s=await read();
      check(same(s.draft,[ids[1]])&&same(s.applied,[ids[0],ids[1]]),"The real individual remove did not preserve exactly B");
      await summary(1);
      if(await menu().isVisible()){
        const afterRows=await currentOptions();
        check(rowOf(afterRows,1)?.selected===true&&rowOf(afterRows,2)?.selected===false&&(!rowOf(afterRows,0)||!rowOf(afterRows,0).selected),
          "Only the historical disabled selection should be removed");
        await closeModels();
      }
      individualOutcome=await applyLocal([ids[1]],11);
    }else{
      if(await menu().isVisible())await closeModels();
      const count=(await read()).rangeReads.length;
      witnesses.individualCancel=await cancelLocal([ids[0],ids[1]],18,count);
      // Existing recovery remains available but requires removing ALL then
      // selecting B again. This is not counted as one-item removal.
      await openCustom();await summary(2);await clear().click();await summary(0);
      check(same((await read()).draft,[]),"Explicit clear-all control did not empty the local draft");
      await openModels();await clickOption(1);await summary(1);await closeModels();
      witnesses.clearAndReselect=await applyLocal([ids[1]],11);
    }
    witnesses.individual={method,individualContext,individualOutcome,beforeIndividualRows,canRemoveIndividually:method!==null};

    // Final positive control: clear/filter Apply remains explicit and
    // returns all historical counts. Disabled unselected A must not become a
    // newly available configured-model choice just to show old selections.
    await openCustom();await summary(1);await clear().click();await summary(0);
    check(same((await read()).applied,[ids[1]])&&same((await read()).draft,[]),"Clearing local draft must not auto-apply");
    await openModels();
    const afterClearRows=await currentOptions(),unselectedA=rowOf(afterClearRows,0);
    check(!rowOf(afterClearRows,1)?.selected&&!rowOf(afterClearRows,2)?.selected,"All enabled options should be unchecked in cleared draft");
    const noNewDisabledSelection=!unselectedA||(!unselectedA.selected&&!unselectedA.canToggle);
    await closeModels();witnesses.unfiltered=await applyLocal([],31);
    const final=await read();
    const clean=raw.length===0&&pageErrors.length===0&&consoleErrors.length===0&&httpErrors.length===0&&popups.length===0&&downloads.length===0&&
      final.denied.length===0&&final.forbiddenClicks.length===0&&catalogExact(final,false)&&historyExact(final)&&same(final.recordWitness,start.recordWitness)&&same(final.applied,[]);
    check(clean,"Transport/errors or unauthorized click invalidates qualification");
    const actualMissingAndIndividuallyUnremovable=alphaMissing&&!alternateAvailable&&noVisibleSelection&&method===null;
    const qualifiedBaseline=clean&&actualMissingAndIndividuallyUnremovable&&noNewDisabledSelection;
    // An explicitly visible individually removable historical chip is also
    // a valid alternative; do not require a list-row design if that workflow exists.
    const identityExposed=(!!aInitial&&!noVisibleSelection)||alternateAvailable;
    const passed=clean&&method!==null&&individualContext===true&&noNewDisabledSelection&&identityExposed;
    return {passed:Boolean(passed),qualifiedBaseline,actualMissingAndIndividuallyUnremovable,
      noNewDisabledSelection,witnesses,final,raw,pageErrors,consoleErrors,httpErrors,popups,downloads,
      scope:"Actual local Home filter draft/Apply/Cancel and GET receipt only. Disabled A history remains selected/queryable until user explicitly removes it. No real provider, enable/disable, business writes or automatic dropping of historical IDs."};
  }finally{
    await page.unroute("**/*",guard);
    page.off("pageerror",onPageError);page.off("console",onConsole);page.off("response",onResponse);page.off("popup",onPopup);page.off("download",onDownload);
  }
}
