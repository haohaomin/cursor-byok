// One manual Home Refresh and optional Calls receipt. Synthetic local GET-only, no actual provider, data or settings writes.
async (page,options={})=>{
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,entry="/__byok-api__/__fixture_bootstrap__";
  const contracts={"overview-manual-refresh-optional-calls-main-v1":true,"overview-manual-refresh-optional-calls-joint495-v1":false};
  const marker=await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap);
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname===entry&&(!options.origin||options.origin===origin)&&
    Object.hasOwn(contracts,marker),"Exact neutral loopback and explicit main/joint contract marker");
  const successWaitsCalls=contracts[marker];
  const modes=[{id:"held-success",holdCalls:true,requiredFail:false,sameId:false},
    {id:"ordinary-success",holdCalls:false,requiredFail:false,sameId:false},
    {id:"required-sibling-failure",holdCalls:false,requiredFail:true,sameId:false}];
  const labels={shared:"Synthetic shared",unique:"Synthetic unique",group:"Synthetic route",other:"Synthetic other route"};
  const now=Date.UTC(2026,11,18,12,0,0);
  const raw=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET"||req.postData()!==null||(u.protocol!=="data:"&&u.protocol!=="blob:"&&
      (u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      raw.push({m,path:u.pathname,external:u.origin!==origin});return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  page.on("pageerror",e=>pageErrors.push(String(e)));
  page.on("console",m=>{if(m.type()==="error")consoleErrors.push(m.text())});
  page.on("response",r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})});
  page.on("requestfailed",r=>requestFailures.push({method:r.request().method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText??null}));
  page.on("popup",p=>{popups.push(true);void p.close().catch(()=>{})});
  page.on("download",d=>{downloads.push(true);void d.cancel().catch(()=>{})});
  page.on("filechooser",()=>pickers.push(true));
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  const clean=()=>[raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>x.length===0);
  await page.clock.setFixedTime(new Date(now));await page.setViewportSize({width:1440,height:980});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const filter=page.getByRole("dialog",{name:"自定义概览筛选",exact:true});
  const custom=page.getByRole("button",{name:"自定义",exact:true});
  const list=page.getByRole("listbox",{name:"模型",exact:true});
  const modelTrigger=()=>filter.getByRole("button",{name:/^筛选项：模型，/});
  const apply=filter.getByRole("button",{name:"应用",exact:true});
  const refresh=page.getByRole("button",{name:"刷新",exact:true});
  const annualChart=page.getByRole("img",{name:"过去一年的 Token 用量日历",exact:true});
  const rangeFailure=page.getByRole("alert").filter({hasText:"无法加载概览：Synthetic duplicate range refused"});
  const annualFailure=page.getByRole("alert").filter({hasText:"无法加载年度用量：Synthetic duplicate annual refused"});
  const card=n=>page.getByRole("region",{name:"调用统计",exact:true}).getByRole("button",{name:"按模型查看：LLM 调用",exact:true}).getByText(String(n),{exact:true});
  const appliedCount=n=>page.getByRole("status").filter({hasText:"筛选项：模型，已选 "+n+" 项"});
  const click=async(locator,action)=>{
    check(["open-custom","open-model","choose-A","apply-filter","manual-refresh"].includes(action),"Only authorized synthetic read controls");
    check(await locator.count()===1&&await locator.isVisible(),"One visible authorized control: "+action);
    const point=await locator.evaluate((el,action)=>{
      const f=window.overviewModelFilterIdentity,r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      if(f.armed||f.keyArmed||el.disabled||!el.isConnected||!el.contains(document.elementFromPoint(x,y)))
        throw Error("Current action is not center-hit-testable");
      f.armed={el,action,start:f.actions.length};return {x,y};
    },action);
    await page.mouse.click(point.x,point.y);await frames();
    const trace=await page.evaluate(()=>{
      const f=window.overviewModelFilterIdentity,a=f.armed;if(!a)throw Error("No armed actual input");
      const events=f.actions.slice(a.start);f.armed=null;return events;
    });
    check(trace.some(e=>e.action===action&&e.type==="pointerdown"&&e.trusted)&&
      trace.some(e=>e.action===action&&e.type==="pointerup"&&e.trusted)&&
      trace.some(e=>e.action===action&&e.type==="click"&&e.trusted&&e.detail>0),"Trusted actual mouse activation: "+action);
  };
  const closeMenu=async()=>{
    await page.evaluate(()=>{const f=window.overviewModelFilterIdentity;if(f.armed||f.keyArmed)throw Error("Input already armed");f.keyArmed=true});
    await page.keyboard.press("Escape");await list.waitFor({state:"hidden"});await filter.waitFor({state:"visible"});await frames();
    check(await page.evaluate(()=>!window.overviewModelFilterIdentity.keyArmed),"Actual trusted Escape closes only model popup");
  };
  const getLedger=()=>page.evaluate(()=>{
    const f=window.overviewModelFilterIdentity;
    return {fetchAssigned:f.fetchAssigned,mode:f.mode.id,denied:f.denied.slice(),blocked:f.blocked.slice(),actions:f.actions.slice(),
      opens:f.opens,clipboard:f.clipboard,files:f.files,submits:f.submits,armed:!!f.armed,keyArmed:f.keyArmed,
      domainCount:f.models.length,records:f.records.length,freshRecords:f.nextRecords.length,
      hashesUnique:new Set(f.models.map(m=>m.model_hash)).size===f.models.length,
      manual:f.manual,manualClicks:f.manualClicks,held:!!f.heldCalls,releases:f.releases,
      receipts:f.receipts.map(r=>({number:r.number,path:r.path,kind:r.kind,tags:r.tags,start:r.start,end:r.end,manual:r.manual,ordinal:r.ordinal,
        status:r.response.status,consumed:r.response.bodyUsed,released:r.released,count:r.count,tokens:r.tokens,seriesTokens:r.seriesTokens,
        groupCount:r.groupCount,seriesLength:r.seriesLength,firstBucket:r.firstBucket,lastBucket:r.lastBucket,granularity:r.granularity}))};
  });
  const snap=()=>page.evaluate(async()=>{
    const f=window.overviewModelFilterIdentity,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
    return {busy:s.busy,globalCount:s.overview?.metrics.llm_calls??null,globalTokens:s.overview?.metrics.token_usage??null,
      globalSeriesTokens:s.overview?.token_usage_series.reduce((sum,b)=>sum+b.input_tokens+b.output_tokens+b.cache_read_tokens+b.cache_write_tokens,0)??null,
      applied:s.overviewModels.applied.map(hash=>Object.keys(f.ids).find(tag=>f.ids[tag]===hash)??"unrecognized"),
      draft:s.overviewModels.draft.map(hash=>Object.keys(f.ids).find(tag=>f.ids[tag]===hash)??"unrecognized"),
      models:s.models.length,calls:s.calls.length,error:s.error,held:!!f.heldCalls,releases:f.releases};
  });
  const visibleState=async()=>({rangeOld:await card(7).isVisible(),rangeFresh:await card(8).isVisible(),
    annual:await annualChart.isVisible(),rangeRefused:await rangeFailure.isVisible(),annualRefused:await annualFailure.isVisible(),
    refreshEnabled:await refresh.isEnabled(),snap:await snap()});
  const counts=ledger=>({range:ledger.receipts.filter(r=>r.kind==="range").length,annual:ledger.receipts.filter(r=>r.kind==="annual").length,total:ledger.receipts.length});
  const waitSettled=()=>page.waitForFunction(async()=>{
    const f=window.overviewModelFilterIdentity;
    const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
    return f?.models.length===5&&!appStore.getSnapshot().busy&&f.receipts.every(r=>r.response.bodyUsed);
  },null,{timeout:20000});
  const open=async()=>{await click(custom,"open-custom");await filter.waitFor({state:"visible"});await frames()};
  const menu=async()=>{await click(modelTrigger(),"open-model");await list.waitFor({state:"visible"});await frames();
    check(await list.getByRole("option").count()===5,"Exactly five actual ordinary model options")};
  const option=async tag=>{
    const value=await page.evaluate(tag=>window.overviewModelFilterIdentity.ids[tag],tag);
    check(/^[0-9a-f]{16}$/.test(value),"Canonical synthetic ordinary identity");
    return list.locator('[role="option"][data-model-select-value="'+value+'"]');
  };
  const selected=()=>page.evaluate(()=>{
    const f=window.overviewModelFilterIdentity,l=document.querySelector('[role="listbox"][aria-label="模型"]');
    return Object.keys(f.ids).filter(tag=>[...l.querySelectorAll('[role="option"][aria-selected="true"]')].some(el=>el.getAttribute("data-model-select-value")===f.ids[tag]));
  });
  const choose=async tag=>{await click(await option(tag),"choose-"+tag);await page.waitForFunction(tag=>{
    const f=window.overviewModelFilterIdentity;return f.actions.some(e=>e.action==="choose-"+tag&&e.type==="click"&&e.trusted)
  },tag);await frames()};
  const applyExpect=async(before,tags,n)=>{
    await click(apply,"apply-filter");await filter.waitFor({state:"hidden"});
    await page.waitForFunction(({before,tags,n})=>{
      const f=window.overviewModelFilterIdentity;
      const a=f.receipts.filter(r=>r.kind==="range"),b=f.receipts.filter(r=>r.kind==="annual");
      return a.length>=before.range+1&&b.length>=before.annual+1&&
        a.at(-1)?.count===n&&b.at(-1)?.count===n&&a.at(-1)?.response.bodyUsed&&b.at(-1)?.response.bodyUsed;
    },{before,tags,n},{timeout:20000});
    await card(n).waitFor({state:"visible"});await frames();await page.waitForTimeout(250);
    const after=await getLedger(),a=after.receipts.filter(r=>r.kind==="range"),b=after.receipts.filter(r=>r.kind==="annual");
    check(a.length===before.range+1&&b.length===before.annual+1,"Exactly one accepted real range and annual GET for explicit Apply");
    const range=a.at(-1),annual=b.at(-1);
    check(eq(range.tags,tags)&&eq(annual.tags,tags)&&range.start===now-3600000&&range.end===now&&
      annual.end===now&&range.count===n&&annual.count===n&&range.tokens===n*15&&annual.tokens===n*15&&
      range.seriesTokens===n*15&&annual.seriesTokens===n*15&&range.seriesLength===60&&range.granularity==="minute"&&
      annual.seriesLength===365&&annual.granularity==="day"&&range.groupCount===(tags.length||5)&&annual.groupCount===(tags.length||5),
      "Fresh real query chose exact intended model identity and coherent range/annual data");
    if(tags.length)check(await appliedCount(tags.length).isVisible(),"Current applied filter count matches choice");
    return {range,annual,receipts:counts(after)};
  };
  await page.addInitScript(({origin,marker,modes,labels,now})=>{
    const url=new URL(location.href),mode=modes.find(v=>v.id===url.searchParams.get("modelFilterMode"));
    if(url.origin!==origin||url.pathname!=="/__byok-api__/demo/index.html"||!mode)return;
    if(url.hash!=="#/"||url.searchParams.get("locale")!=="zh-CN"||url.searchParams.get("theme")!=="default-dark"||
      [...url.searchParams].length!==3||window.overviewModelFilterIdentity||"__TAURI_INTERNALS__" in window)throw Error("Unsafe non-fresh synthetic route");
    localStorage.setItem("cursor-byok.locale","zh-CN");
    const f=window.overviewModelFilterIdentity={mode,models:[],ids:{},records:[],forbidden:[],receipts:[],
      denied:[],blocked:[],actions:[],fetchAssigned:0,armed:null,keyArmed:false,opens:0,clipboard:0,files:0,submits:0,
      nextRecords:[],manual:false,manualClicks:0,heldCalls:null,releases:0,manualCounts:{range:0,annual:0},expected:null};
    const tags=["A","B","C","D","E"],modelCounts={A:7,B:11,C:3,D:5,E:2};
    const minute=60000,hour=60*minute,day=24*hour;
    const ready=(async()=>{
      for(const [i,tag] of tags.entries()){
        const lower=tag.toLowerCase(),publicId=tag==="A"?(mode.sameId?"same":"alpha"):tag==="B"?(mode.sameId?"same":"beta"):"control-"+lower;
        const display=tag==="D"?labels.unique:tag==="E"?(mode.sameId?"#1 · "+labels.shared:"alpha · "+labels.shared):labels.shared;
        const m={sort_order:i+1,display_name:display,group_name:tag==="C"?labels.other:labels.group,type:"openai",
          base_url:"https://home-filter-"+lower+".invalid/v1/responses",use_full_url:true,
          api_key:"never-call-synthetic-home-filter-"+lower,tooltip_data:"Fictional overview model",
          model_id:publicId,reasoning_effort:null,openai_endpoint:"/v1/responses",openai_extra_params_enabled:false,openai_extra_params:{},
          custom_headers_enabled:false,strip_images:false,custom_headers:{},anthropic_extra_params_enabled:false,anthropic_extra_params:{},
          context_window_tokens:null,max_completion_tokens:null,anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,
          system_prompt_enabled:false,system_prompt:"",system_prompt_position:"before",created_at_ms:now-2*day+i,updated_at_ms:now-2*day+i};
        // Exactly backend model_hash: normalized full HTTPS URL, model_id, key,
        // display_name, OpenAI endpoint, SHA256 first 8 bytes -> 16 lowercase hex.
        const raw=new TextEncoder().encode([new URL(m.base_url).href,m.model_id,m.api_key,m.display_name,m.openai_endpoint].join("\n"));
        const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",raw));
        m.model_hash=Array.from(bytes.slice(0,8),x=>x.toString(16).padStart(2,"0")).join("");
        f.models.push(m);f.ids[tag]=m.model_hash;
        f.forbidden.push(m.api_key,m.base_url,new URL(m.base_url).hostname,m.model_hash,m.model_hash.slice(0,8));
        for(let j=0;j<modelCounts[tag];j++){
          const index=f.records.length+1,created=now-index*minute;
          const id=prefix=>prefix+"-0000-4000-8000-"+String(index).padStart(12,"0");
          // Full flattened LlmCallSummary from the provider-history store (not
          // official Cursor trace). Actual provider fast is Some(row.fast);
          // legacy historical usage_json may be null with aggregate columns set.
          f.records.push({alias:null,call_kind:"provider_llm",route:"local_byok",call_id:id("10000000"),
            run_id:id("20000000"),conversation_id:id("30000000"),provider_call_index:0,
            model_hash:m.model_hash,provider_type:"openai-responses",provider_url:m.base_url,request_type:"openai-responses",
            request_url:m.base_url,model_id:m.model_id,display_name:m.display_name,reasoning_effort:null,fast:false,status:"completed",
            finish_reason:"stop",created_at_ms:created,request_started_at_ms:created,response_headers_at_ms:created+100,
            first_event_at_ms:created+140,first_text_at_ms:created+140,first_valid_response_at_ms:created+140,
            finished_at_ms:created+200,queue_ms:0,ttfb_ms:100,ttft_ms:140,ttfr_ms:140,duration_ms:200,input_tokens:10,
            output_tokens:5,total_tokens:15,cache_read_tokens:0,cache_write_tokens:0,reasoning_tokens:null,usage:null,
            message_count:1,tool_count:0,request_bytes:128,response_bytes:256,stream_event_count:3,
            http_status:200,error_kind:null,error_message:null,detailed:true});
        }
      }
      // One newly visible, fully completed fictional A record. Its request
      // started 500 ms before the fixed UI query upper bound, completed 200 ms
      // later, and the same fixed half-open range includes it. Old read sees
      // the earlier accepted 28-record snapshot; the manual round sees 29.
      const index=f.records.length+1,created=now-500;
      const id=prefix=>prefix+"-0000-4000-8000-"+String(index).padStart(12,"0");
      f.nextRecords=[{...f.records[0],call_id:id("10000000"),run_id:id("20000000"),conversation_id:id("30000000"),
        created_at_ms:created,request_started_at_ms:created,response_headers_at_ms:created+100,first_event_at_ms:created+140,
        first_text_at_ms:created+140,first_valid_response_at_ms:created+140,finished_at_ms:created+200},...f.records];
      if(f.models.length!==5||f.records.length!==28||f.nextRecords.length!==29||f.nextRecords[0].model_hash!==f.ids.A||
        new Set(f.nextRecords.map(r=>r.call_id)).size!==29||f.nextRecords[0].finished_at_ms>=now||
        !f.nextRecords.every((r,i,all)=>i===0||all[i-1].created_at_ms>r.created_at_ms)||
        new Set(Object.values(f.ids)).size!==5||!Object.values(f.ids).every(s=>/^[0-9a-f]{16}$/.test(s)))
        throw Error("Synthetic canonical model roster or completed round-two record invalid");
    })();
    const metrics=rows=>({llm_calls:rows.length,successful_calls:rows.length,failed_calls:0,token_usage:rows.length*15,
      prompt_tokens:rows.length*10,input_tokens:rows.length*10,cache_read_tokens:0,cache_write_tokens:0,output_tokens:rows.length*5});
    const overview=q=>{
      const keys=[...q.keys()],filtered=q.has("start_ms")||q.has("end_ms");
      if(keys.some(k=>!["start_ms","end_ms","model_hashes","bucket_ms"].includes(k))||new Set(keys).size!==keys.length)
        throw Error("Invalid keys");
      let hashes=[],a=null,b=null,bucket=day,start=Math.floor(now/day)*day-364*day,n=365,kind="global";
      if(filtered){
        a=Number(q.get("start_ms"));b=Number(q.get("end_ms"));
        if(!q.has("start_ms")||!q.has("end_ms")||!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a>=b)throw Error("Invalid range");
        if(q.has("model_hashes")){
          hashes=JSON.parse(q.get("model_hashes"));
          if(!Array.isArray(hashes)||!hashes.length||!hashes.every(v=>Object.values(f.ids).includes(v))||new Set(hashes).size!==hashes.length)
            throw Error("Unexpected filter ID");
        }
        kind=q.has("bucket_ms")?"annual":"range";
        bucket=kind==="annual"?Number(q.get("bucket_ms")):b-a<=hour?minute:b-a<=60*hour?hour:day;
        if(bucket<minute||!Number.isSafeInteger(bucket)||kind==="annual"&&bucket!==day)throw Error("Invalid granularity");
        for(;;){start=Math.floor(a/bucket)*bucket;n=Math.floor((b-1)/bucket)-Math.floor(a/bucket)+1;if(n<=1440)break;bucket*=2}
      }else if(keys.length)throw Error("Unexpected aggregate query");
      const selected=(f.manual?f.nextRecords:f.records).filter(c=>(a===null||c.created_at_ms>=a)&&(b===null||c.created_at_ms<b)&&(!hashes.length||hashes.includes(c.model_hash)));
      const model_usage=f.models.flatMap(model=>{
        const rows=selected.filter(c=>c.model_hash===model.model_hash);
        return rows.length?[{model_hash:model.model_hash,model_id:model.model_id,display_name:model.display_name,
          provider_type:"openai-responses",provider_url:model.base_url,metrics:metrics(rows)}]:[];
      }).sort((x,y)=>y.metrics.token_usage-x.metrics.token_usage);
      const token_usage_series=Array.from({length:n},(_,i)=>({bucket_start_ms:start+i*bucket,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}));
      for(const c of selected){const i=Math.floor((c.created_at_ms-start)/bucket);if(i>=0&&i<n){token_usage_series[i].input_tokens+=10;token_usage_series[i].output_tokens+=5}}
      const payload={metrics:metrics(selected),model_usage,token_usage_granularity:bucket<hour?"minute":bucket<day?"hour":"day",token_usage_series};
      return {payload,kind,tags:hashes.map(hash=>tags.find(tag=>f.ids[tag]===hash)),start:a,end:b};
    };
    const staticReads={"/aliases/metrics":[],"/aliases":[],"/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,
      connect_timeout_seconds:30,first_token_timeout_seconds:60},"/settings/observability":{detailed:false},
      "/settings/ports":{proxy_port:32000,service_port:32001},"/settings/token-pricing":{global:{input_per_million:5,output_per_million:25,
        cache_read_per_million:0.5,cache_write_per_million:6.25},models:[]},"/harness/cursor/status":{platform:"linux",ca:"ready",
        configured_models:5,enabled_models:5,integration:"disabled",settings_applied:false,proxy_url:null,ca_install_command:"[Inert fixture only]"},
      "/plugins/runtime":{state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null},
      "/channels":{channels:[],selection:{mode:"all"}},"/plugins":[]};
    const prefix="/__byok-api__/api",deny=(m,u,why)=>{
      f.denied.push({m,path:u.pathname,why});return Promise.resolve(Response.json({message:"Unexpected operation denied in fixture"},{status:403}));
    };
    f.fetch=async(input,init)=>{
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(m!=="GET"||u.origin!==origin||init?.body!=null||(input instanceof Request&&input.body!==null)||
        !u.pathname.startsWith(prefix+"/")||f.fetchAssigned!==1)return deny(m,u,"nonfixture transport");
      await ready;const p=u.pathname.slice(prefix.length),manual=f.manual;
      let payload,kind=null,tags=[],start=null,end=null,ordinal=null,refusal=null;
      if(p==="/overview"){
        let data;try{data=overview(u.searchParams)}catch(e){return deny(m,u,String(e))}
        ({payload,kind,tags,start,end}=data);
        if(manual&&(kind==="range"||kind==="annual")){
          const e=f.expected?.[kind];
          if(!e||start!==e.start||end!==e.end||JSON.stringify(tags)!==JSON.stringify(e.tags))
            return deny(m,u,"manual range/annual must be the identical accepted custom query");
          ordinal=++f.manualCounts[kind];
          if(!mode.requiredFail&&ordinal>1)refusal="Synthetic duplicate "+kind+" refused";
        }
      }else if(p==="/models"&&!u.search){
        payload=f.models;
        if(manual&&mode.requiredFail)refusal="Synthetic required models refused";
      }else if(p==="/llm-calls"&&u.search==="?limit=200")payload=manual?f.nextRecords:f.records;
      else if(!u.search&&Object.hasOwn(staticReads,p))payload=staticReads[p];
      else return deny(m,u,"unlisted read");
      const response=refusal?Response.json({message:refusal},{status:503}):Response.json(payload),series=kind&&!refusal?payload.token_usage_series:null;
      const receipt={number:f.receipts.length+1,path:p,kind,tags,start,end,response,manual,ordinal,released:true,
        count:series?payload.metrics.llm_calls:null,tokens:series?payload.metrics.token_usage:null,
        seriesTokens:series?series.reduce((sum,b)=>sum+b.input_tokens+b.output_tokens+b.cache_read_tokens+b.cache_write_tokens,0):null,
        groupCount:series?payload.model_usage.length:null,seriesLength:series?.length??null,firstBucket:series?.[0]?.bucket_start_ms??null,
        lastBucket:series?.at(-1)?.bucket_start_ms??null,granularity:series?payload.token_usage_granularity:null};
      f.receipts.push(receipt);
      if(manual&&mode.holdCalls&&p==="/llm-calls"){
        if(f.heldCalls||f.releases||f.receipts.filter(r=>r.manual&&r.path===p).length!==1)return deny(m,u,"exactly one held manual Calls receipt");
        receipt.released=false;
        return new Promise(resolve=>{
          f.heldCalls=()=>{
            if(!f.heldCalls||receipt.released)throw Error("Calls receipt already released");
            f.heldCalls=null;receipt.released=true;f.releases++;resolve(response);
          };
        });
      }
      return response;
    };
    Object.defineProperty(window,"fetch",{configurable:false,get:()=>f.fetch,set:next=>{
      f.fetchAssigned++;if(typeof next!=="function"||f.fetchAssigned!==1||f.receipts.length)f.blocked.push("unexpected demo assignment");
    }});
    const stop=(e,why)=>{f.blocked.push({type:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    const authorized=e=>f.armed?.el?.isConnected&&f.armed.el.contains(e.target);
    for(const type of ["pointerdown","pointerup"])document.addEventListener(type,e=>{
      if(!authorized(e)||!e.isTrusted||e.button!==0||e.pointerType!=="mouse")return stop(e,"Not authorized exact native action");
      f.actions.push({action:f.armed.action,type,trusted:e.isTrusted,detail:e.detail});
    },true);
    document.addEventListener("click",e=>{
      if(!authorized(e))return stop(e,"No other click");
      // A label option may forward its trusted click to its own hidden checkbox.
      // Allow that exact local default action only after the real pointer down/up/click.
      const a=f.armed,previous=f.actions.slice(a.start);
      const forwarded=a.action.startsWith("choose-")&&e.target===a.el.querySelector('input[type="checkbox"]')&&
        previous.some(v=>v.type==="click"&&v.trusted&&v.detail>0);
      if(!e.isTrusted&&!forwarded)return stop(e,"Untrusted activation denied");
      if(a.action==="manual-refresh"){
        if(!e.isTrusted||forwarded||f.manual||f.manualClicks||!f.expected||e.detail<=0||
          !previous.some(v=>v.type==="pointerdown"&&v.trusted)||!previous.some(v=>v.type==="pointerup"&&v.trusted))
          return stop(e,"Only one real toolbar Refresh after fixed query");
        f.manual=true;f.manualClicks++;
      }
      f.actions.push({action:a.action,type:"click",trusted:e.isTrusted,detail:e.detail,forwarded});
    },true);
    document.addEventListener("keydown",e=>{
      if(!f.keyArmed||!e.isTrusted||e.key!=="Escape"||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return stop(e,"Only armed real Escape");
      f.keyArmed=false;f.actions.push({action:"close-model",type:"keydown",trusted:true,key:e.key});
    },true);
    document.addEventListener("submit",e=>{f.submits++;stop(e,"submit")},true);
    for(const type of ["wheel","beforeinput","copy","cut","paste"])document.addEventListener(type,e=>stop(e,"No other operation"),{capture:true,passive:false});
    window.open=()=>{f.opens++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{f.clipboard++;throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])Object.defineProperty(window,k,{configurable:true,value:async()=>{f.files++;throw Error("No picker")}});
    const click=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){f.files++;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){f.files++;return}return picker.apply(this,args)};
  },{origin,marker,modes,labels,now});
  const requiredPaths=["/aliases/metrics","/aliases","/aliases/settings","/models","/overview","/settings/observability",
    "/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins/runtime","/channels","/plugins"];
  const results=[];
  const manualReads=(ledger,kind)=>ledger.receipts.filter(r=>r.manual&&r.kind===kind);
  const successful=(r,kind)=>!!r&&r.status===200&&r.consumed&&r.count===8&&r.tokens===120&&r.seriesTokens===120&&
    r.groupCount===1&&eq(r.tags,["A"])&&r.end===now&&
    (kind==="range"?r.start===now-3600000&&r.seriesLength===60&&r.granularity==="minute":
      r.seriesLength===365&&r.granularity==="day");
  const sameQuery=(a,b)=>a?.path===b?.path&&a?.kind===b?.kind&&a?.start===b?.start&&a?.end===b?.end&&eq(a?.tags,b?.tags);
  for(const mode of modes){
    await page.goto(origin+entry+"?scene="+mode.id,{waitUntil:"domcontentloaded"});
    check(await page.evaluate(({marker,id})=>document.documentElement.dataset.fixtureBootstrap===marker&&new URL(location.href).searchParams.get("scene")===id&&
      !document.getElementById("root")&&!window.overviewModelFilterIdentity&&!("__TAURI_INTERNALS__" in window),{marker,id:mode.id}),"Fresh neutral fixture");
    await page.goto(origin+"/__byok-api__/demo/index.html?locale=zh-CN&theme=default-dark&modelFilterMode="+mode.id+"#/",{waitUntil:"domcontentloaded"});
    await card(28).waitFor({state:"visible"});await waitSettled();await frames();await page.waitForTimeout(250);
    const initial=await getLedger();
    const accepted=await page.evaluate(async()=>{
      const f=window.overviewModelFilterIdentity,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
      return s.models.length===5&&f.models.every(m=>s.models.some(x=>x.model_hash===m.model_hash&&x.model_id===m.model_id&&x.display_name===m.display_name&&x.group_name===m.group_name))&&
        s.plugins.length===0&&s.aliases.length===0&&s.overview.metrics.llm_calls===28&&f.nextRecords.length===29;
    });
    check(accepted,"Accepted ordinary roster and old global 28");
    await open();await menu();await choose("A");check(eq(await selected(),["A"]),"Trusted actual A only");
    await closeMenu();const baseline=await applyExpect(counts(initial),["A"],7);
    await annualChart.waitFor({state:"visible"});await refresh.waitFor({state:"visible"});
    check(await refresh.isEnabled(),"Ready initial actual toolbar");
    const fixed=await getLedger(),fixedState=await visibleState();
    check(fixedState.rangeOld&&fixedState.annual&&fixedState.snap.globalCount===28&&fixedState.snap.globalTokens===420&&
      eq(fixedState.snap.applied,["A"])&&eq(fixedState.snap.draft,["A"])&&!fixedState.snap.busy,
      "Actual completed old fixed custom range, annual and selected A");
    await page.evaluate(({range,annual})=>{
      const f=window.overviewModelFilterIdentity;
      if(f.manual||f.expected||f.heldCalls)throw Error("Fresh manual control required");
      f.expected={range:{start:range.start,end:range.end,tags:range.tags},annual:{start:annual.start,end:annual.end,tags:annual.tags}};
    },baseline);
    await click(refresh,"manual-refresh");
    // All required mock responses must be genuinely consumed, not just sent.
    // The old contract is explicit in the bootstrap marker, never guessed from
    // whether a request happens to complete early.
    await page.waitForFunction(paths=>{
      const f=window.overviewModelFilterIdentity;
      return f.manualClicks===1&&paths.every(path=>f.receipts.some(r=>r.manual&&r.path===path&&(path!=="/overview"||r.kind==="global")&&r.response.bodyUsed))&&
        f.receipts.some(r=>r.manual&&r.path==="/llm-calls");
    },requiredPaths,{timeout:20000});
    let beforeRelease=null,contractHealthy=true;
    if(mode.holdCalls){
      if(successWaitsCalls){
        await frames();await page.waitForTimeout(500);
      }else{
        await page.waitForFunction(()=>{
          const f=window.overviewModelFilterIdentity;
          return f.heldCalls&&["range","annual"].every(k=>f.receipts.some(r=>r.manual&&r.kind===k&&r.ordinal===1&&r.response.bodyUsed));
        },null,{timeout:20000});
        await card(8).waitFor({state:"visible"});await annualChart.waitFor({state:"visible"});await frames();await page.waitForTimeout(350);
      }
      const ledger=await getLedger(),state=await visibleState(),call=ledger.receipts.filter(r=>r.manual&&r.path==="/llm-calls"),
        range=manualReads(ledger,"range"),annual=manualReads(ledger,"annual");
      const held=ledger.held&&ledger.releases===0&&call.length===1&&!call[0].consumed&&!call[0].released;
      contractHealthy=held&&eq(state.snap.applied,["A"])&&(successWaitsCalls?
        state.snap.globalCount===28&&state.snap.busy&&state.rangeOld&&state.annual&&!state.refreshEnabled&&range.length===0&&annual.length===0:
        state.snap.globalCount===29&&state.snap.globalTokens===435&&!state.snap.busy&&state.rangeFresh&&state.annual&&state.refreshEnabled&&
          range.length===1&&annual.length===1&&successful(range[0],"range")&&successful(annual[0],"annual"));
      beforeRelease={ledger,state,held,contractHealthy};
      check(contractHealthy,"Actual explicit main-await vs #495 early-accept contract while Calls receipt held");
      await page.evaluate(()=>{
        const f=window.overviewModelFilterIdentity;
        if(typeof f.heldCalls!=="function"||f.releases)throw Error("Release only one actually held mock Calls receipt");
        f.heldCalls();
      });
    }
    await page.waitForFunction(()=>{
      const f=window.overviewModelFilterIdentity;
      return !f.heldCalls&&["range","annual"].every(k=>f.receipts.some(r=>r.manual&&r.kind===k&&r.response.bodyUsed))&&
        f.receipts.filter(r=>r.manual).every(r=>r.response.bodyUsed);
    },null,{timeout:20000});
    const samples=[];
    for(const wait of [100,350,700]){
      await page.waitForTimeout(wait);await frames();
      samples.push({wait,state:await visibleState(),counts:counts(await getLedger())});
    }
    const final=await getLedger(),state=await visibleState(),range=manualReads(final,"range"),annual=manualReads(final,"annual");
    const global=manualReads(final,"global");
    const aggregatePaths=final.receipts.filter(r=>r.manual&&(r.kind===null||r.kind==="global"));
    const aggregateShape=aggregatePaths.length===requiredPaths.length+1&&
      [...requiredPaths,"/llm-calls"].every(path=>aggregatePaths.filter(r=>r.path===path).length===1)&&
      global.length===1&&global[0].status===200&&global[0].count===29&&global[0].tokens===435&&global[0].seriesTokens===435&&
      aggregatePaths.every(r=>r.consumed&&r.released&&(r.path==="/models"&&mode.requiredFail?r.status===503:r.status===200));
    const exactRead=(rs,k)=>rs.length>=1&&rs.length<=2&&successful(rs[0],k)&&rs[0].ordinal===1&&
      sameQuery(rs[0],baseline[k])&&rs.every((r,i)=>sameQuery(r,baseline[k])&&r.ordinal===i+1&&r.consumed&&r.released)&&
      (rs.length===1||rs[1].status===(mode.requiredFail?200:503));
    const shape=exactRead(range,"range")&&exactRead(annual,"annual");
    const boundary=clean()&&final.fetchAssigned===1&&final.domainCount===5&&final.records===28&&final.freshRecords===29&&final.hashesUnique&&
      !final.denied.length&&!final.blocked.length&&!final.opens&&!final.clipboard&&!final.files&&!final.submits&&!final.armed&&!final.keyArmed&&
      final.manual&&final.manualClicks===1&&final.releases===(mode.holdCalls?1:0)&&!final.held&&
      final.receipts.every(r=>r.consumed&&r.released&&(r.status===200||r.manual&&r.status===503)&&(!r.kind||r.status===503||r.tokens===r.seriesTokens))&&
      eq(final.receipts.filter(r=>!r.manual),fixed.receipts)&&
      final.actions.filter(e=>e.action==="manual-refresh"&&e.type==="click"&&e.trusted&&e.detail>0).length===1;
    const stable=samples.every(x=>eq(x.counts,counts(final))&&eq(x.state,state));
    const expectedGlobal=mode.requiredFail?state.snap.globalCount===28&&state.snap.globalTokens===420&&state.snap.globalSeriesTokens===420&&state.snap.error==="Synthetic required models refused":
      state.snap.globalCount===29&&state.snap.globalTokens===435&&state.snap.globalSeriesTokens===435&&state.snap.error===null;
    const authority=accepted&&contractHealthy&&aggregateShape&&shape&&boundary&&stable&&expectedGlobal&&
      !state.snap.busy&&eq(state.snap.applied,["A"])&&eq(state.snap.draft,["A"]);
    // Exactly one manual click, same immutable fixed query parameters, first
    // successful fresh body actually consumed, redundant second refusal
    // actually consumed and visible as the final error. No qualification from
    // request count alone. With held optional Calls and #495 early success the
    // old confirmed successful card was also witnessed before release.
    const rangeHarm=range.length===2&&successful(range[0],"range")&&range[1].status===503&&state.rangeRefused&&!state.rangeFresh;
    const annualHarm=annual.length===2&&successful(annual[0],"annual")&&annual[1].status===503&&state.annualRefused&&state.rangeFresh;
    const qualified=authority&&!mode.requiredFail&&(rangeHarm||annualHarm)&&
      (!mode.holdCalls||successWaitsCalls||beforeRelease.state.rangeFresh&&beforeRelease.state.annual);
    const correct=authority&&range.length===1&&annual.length===1&&state.rangeFresh&&state.annual&&!state.rangeRefused&&!state.annualRefused;
    results.push({mode:mode.id,authority,correct,qualified,rangeHarm,annualHarm,contractHealthy,aggregateShape,shape,boundary,stable,
      expectedGlobal,beforeRelease,initial,fixed,baseline,range,annual,samples,state,final});
  }
  const complete=results.length===3&&results.every(x=>x.authority);
  const controlsHealthy=results.length===3&&results.find(x=>x.mode==="required-sibling-failure")?.correct===true;
  const boundarySafe=clean()&&results.every(x=>x.boundary);
  return {passed:complete&&controlsHealthy&&boundarySafe&&results.every(x=>x.correct),complete,controlsHealthy,boundarySafe,successWaitsCalls,
    qualifiedDuplicate:complete&&controlsHealthy&&boundarySafe?results.filter(x=>x.qualified).map(x=>x.mode):[],
    excluded:results.filter(x=>!x.qualified&&!x.correct).map(x=>x.mode),results,
    outer:{raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"One real Home Refresh on fixed custom selected synthetic A. Explicit old main versus #495 held Calls contract, exact consumed global/range/annual reads and visible redundant refusal only. No real service, provider, account, setting or data write."};
}