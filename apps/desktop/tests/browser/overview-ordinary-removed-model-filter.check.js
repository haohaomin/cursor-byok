// Accepted ordinary model roster removal: hidden filter selection. Strict synthetic GET-only, never delete or edit real configuration.
async (page,options={})=>{
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,entry="/__byok-api__/__fixture_bootstrap__";
  const marker="overview-ordinary-removed-model-filter-v2";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname===entry&&(!options.origin||options.origin===origin)&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m,marker),"Exact neutral synthetic loopback bootstrap");
  const modes=[{id:"removed-selected-A",removed:"A"},{id:"retained-A-metadata-control",removed:null},{id:"removed-unselected-C-control",removed:"C"}];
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
  const cancel=filter.getByRole("button",{name:"取消",exact:true});
  const clear=filter.getByRole("button",{name:"清除模型筛选",exact:true});
  const card=n=>page.getByRole("region",{name:"调用统计",exact:true}).getByRole("button",{name:"按模型查看：LLM 调用",exact:true}).getByText(String(n),{exact:true});
  const appliedCount=n=>page.getByRole("status").filter({hasText:"筛选项：模型，已选 "+n+" 项"});
  const aliasLink=page.getByRole("link",{name:"模型组",exact:true});
  const homeLink=page.getByRole("link",{name:"数据概览",exact:true});
  const globalRefresh=page.getByRole("button",{name:"刷新",exact:true});
  const click=async(locator,action)=>{
    check(["open-custom","open-model","choose-A","choose-B","apply-filter","cancel-filter","clear-model","nav-alias","global-refresh","nav-home"].includes(action),"Only authorized local filter or benign global read/navigation");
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
    return {fetchAssigned:f.fetchAssigned,mode:f.mode.id,phase:f.phase,refreshes:f.refreshes,
      denied:f.denied.slice(),blocked:f.blocked.slice(),actions:f.actions.slice(),opens:f.opens,clipboard:f.clipboard,files:f.files,submits:f.submits,
      armed:!!f.armed,keyArmed:f.keyArmed,domainCount:f.models.length,acceptedDomainCount:f.nextModels.length,records:f.records.length,
      orphaned:f.nextRecords.filter(r=>r.model_hash===null).length,hashesUnique:new Set(f.models.map(m=>m.model_hash)).size===f.models.length,
      receipts:f.receipts.map(r=>({number:r.number,phase:r.phase,path:r.path,kind:r.kind,tags:r.tags,start:r.start,end:r.end,
        status:r.response.status,consumed:r.response.bodyUsed,count:r.count,tokens:r.tokens,seriesTokens:r.seriesTokens,
        groupCount:r.groupCount,seriesLength:r.seriesLength,firstBucket:r.firstBucket,lastBucket:r.lastBucket,granularity:r.granularity}))};
  });
  const snapshot=()=>page.evaluate(async()=>{
    const f=window.overviewModelFilterIdentity,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
    const tags=ids=>ids.map(id=>Object.keys(f.ids).find(tag=>f.ids[tag]===id)??"unrecognized");
    const affected=f.mode.removed??"A",prior=f.models.find(m=>m.model_hash===f.ids[affected]);
    const actual=s.models.find(m=>m.model_hash===f.ids[affected]);
    const history=s.calls.filter(r=>r.model_id===prior.model_id&&r.provider_url===prior.base_url);
    const usage=s.overview.model_usage.filter(r=>r.model_id===prior.model_id&&r.provider_url===prior.base_url);
    return {busy:s.busy,applied:tags(s.overviewModels.applied),draft:tags(s.overviewModels.draft),
      models:tags(s.models.map(m=>m.model_hash)),metadataChanged:actual?.tooltip_data==="Fictional accepted annotation update",
      affected,historyCount:history.length,historyOrphaned:history.filter(r=>r.model_hash===null).length,
      usageCount:usage.reduce((sum,r)=>sum+r.metrics.llm_calls,0),usageOrphaned:usage.filter(r=>r.model_hash===null).reduce((sum,r)=>sum+r.metrics.llm_calls,0),
      globalCount:s.overview.metrics.llm_calls,globalTokens:s.overview.metrics.token_usage,
      modelCount:s.models.length,callCount:s.calls.length,aliasCount:s.aliases.length,pluginCount:s.plugins.length,error:s.error};
  });
  const counts=ledger=>({range:ledger.receipts.filter(r=>r.kind==="range").length,annual:ledger.receipts.filter(r=>r.kind==="annual").length,total:ledger.receipts.length});
  const waitSettled=()=>page.waitForFunction(async()=>{
    const f=window.overviewModelFilterIdentity;
    const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
    return f?.models.length===5&&!appStore.getSnapshot().busy&&f.receipts.every(r=>r.response.bodyUsed);
  },null,{timeout:20000});
  const open=async()=>{await click(custom,"open-custom");await filter.waitFor({state:"visible"});await frames()};
  const menu=async()=>{await click(modelTrigger(),"open-model");await list.waitFor({state:"visible"});await frames()};
  const option=async tag=>{
    const value=await page.evaluate(tag=>window.overviewModelFilterIdentity.ids[tag],tag);
    check(/^[0-9a-f]{16}$/.test(value),"Canonical synthetic ordinary identity");
    return list.locator('[role="option"][data-model-select-value="'+value+'"]');
  };
  const auditOptions=async()=>{
    const trigger=await modelTrigger().getAttribute("aria-label");
    const view=await list.evaluate(el=>{
      const f=window.overviewModelFilterIdentity;
      const rows=[...el.querySelectorAll('[role="option"]')].filter(node=>node.isConnected&&node.getClientRects().length>0&&
        getComputedStyle(node).visibility==="visible"&&!node.closest('[hidden],[inert],[aria-hidden="true"]'));
      const entries=rows.map(node=>{
        const tag=Object.keys(f.ids).find(k=>f.ids[k]===node.getAttribute("data-model-select-value"))??"unrecognized";
        const r=node.getBoundingClientRect(),center={x:(r.left+r.right)/2,y:(r.top+r.bottom)/2};
        const label=node.querySelector('span[class*="_option_"] > span:last-child');
        return {tag,text:label?.textContent.trim()??node.textContent.trim(),checked:node.getAttribute("aria-selected")==="true",
          nativeChecked:!!node.querySelector('input[type="checkbox"]')?.checked,
          rowHit:center.x>=0&&center.x<innerWidth&&center.y>=0&&center.y<innerHeight&&node.contains(document.elementFromPoint(center.x,center.y)),
          title:label?.title??node.title??""};
      });
      const privateSafe=f.forbidden.every(v=>entries.every(r=>!r.text.includes(v)&&!r.title.includes(v)));
      return {entries,privateSafe};
    });
    const snap=await snapshot();
    return {...view,trigger,snap,tags:view.entries.map(r=>r.tag),
      checked:view.entries.filter(r=>r.checked).map(r=>r.tag),
      rowControls:view.entries.every(r=>r.tag!=="unrecognized"&&r.rowHit&&r.checked===r.nativeChecked)};
  };
  const selected=()=>page.evaluate(()=>{
    const f=window.overviewModelFilterIdentity,l=document.querySelector('[role="listbox"][aria-label="模型"]');
    return Object.keys(f.ids).filter(tag=>[...l.querySelectorAll('[role="option"][aria-selected="true"]')].some(el=>el.getAttribute("data-model-select-value")===f.ids[tag]));
  });
  const choose=async tag=>{await click(await option(tag),"choose-"+tag);await page.waitForFunction(tag=>{
    const f=window.overviewModelFilterIdentity;return f.actions.some(e=>e.action==="choose-"+tag&&e.type==="click"&&e.trusted)
  },tag);await frames()};
  const applyExpect=async(before,tags,n,groups)=>{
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
      annual.seriesLength===365&&annual.granularity==="day"&&range.groupCount===groups&&annual.groupCount===groups,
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
      phase:0,refreshes:0,nextModels:[],nextRecords:[]};
    const tags=["A","B","C","D","E"],modelCounts={A:7,B:11,C:3,D:5,E:2};
    const minute=60000,hour=60*minute,day=24*hour;
    const ready=(async()=>{
      for(const [i,tag] of tags.entries()){
        const lower=tag.toLowerCase(),publicId="public-"+lower;
        const display="Fictional "+tag+" model";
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
      // The real ordinary delete_model transaction would make the history's
      // hash NULL but keep public metadata and usage. This is a fictional
      // authoritative *already accepted* next GET snapshot; no delete command
      // exists anywhere in the fixture. The control edits only tooltip metadata,
      // which is not part of canonical model_hash.
      const removed=mode.removed?f.ids[mode.removed]:null;
      f.nextModels=f.models.filter(m=>m.model_hash!==removed).map(m=>!removed&&m.model_hash===f.ids.A?
        {...m,tooltip_data:"Fictional accepted annotation update",updated_at_ms:now-100}:m);
      f.nextRecords=f.records.map(r=>removed&&r.model_hash===removed?{...r,model_hash:null}:r);
      if(f.models.length!==5||f.records.length!==28||f.nextRecords.length!==28||
        f.nextModels.length!==(removed?4:5)||f.nextRecords.filter(r=>r.model_hash===null).length!==(mode.removed==="A"?7:mode.removed==="C"?3:0)||
        new Set(Object.values(f.ids)).size!==5||!Object.values(f.ids).every(s=>/^[0-9a-f]{16}$/.test(s)))throw Error("Synthetic canonical model roster/history invalid");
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
      const selected=(f.phase?f.nextRecords:f.records).filter(c=>(a===null||c.created_at_ms>=a)&&(b===null||c.created_at_ms<b)&&
        (!hashes.length||c.model_hash!==null&&hashes.includes(c.model_hash)));
      // Actual store overview groups by nullable model_hash, model_id,
      // provider_type, provider_url and chooses latest display name. The
      // old deleted ordinary model history still contributes to unfiltered
      // usage, but the NULL hash no longer matches its old filter identity.
      const grouped=new Map();
      for(const row of selected){
        const key=JSON.stringify([row.model_hash,row.model_id,row.provider_type,row.provider_url]);
        const peers=grouped.get(key)??[];peers.push(row);grouped.set(key,peers);
      }
      const model_usage=[...grouped.values()].map(rows=>{
        const row=rows[0];return {model_hash:row.model_hash,model_id:row.model_id,display_name:row.display_name,
          provider_type:row.provider_type,provider_url:row.provider_url,metrics:metrics(rows)};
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
      await ready;const p=u.pathname.slice(prefix.length);let payload,kind=null,tags=[],start=null,end=null;
      if(p==="/overview"){
        let data;try{data=overview(u.searchParams)}catch(e){return deny(m,u,String(e))}
        ({payload,kind,tags,start,end}=data);
      }else if(p==="/models"&&!u.search)payload=f.phase?f.nextModels:f.models;
      else if(p==="/llm-calls"&&u.search==="?limit=200")payload=f.phase?f.nextRecords:f.records;
      else if(!u.search&&Object.hasOwn(staticReads,p))payload=p==="/harness/cursor/status"&&f.phase?
        {...staticReads[p],configured_models:f.nextModels.length,enabled_models:f.nextModels.length}:staticReads[p];
      else return deny(m,u,"unlisted read");
      const response=Response.json(payload),series=kind?payload.token_usage_series:null;
      f.receipts.push({number:f.receipts.length+1,phase:f.phase,path:p,kind,tags,start,end,response,count:kind?payload.metrics.llm_calls:null,
        tokens:kind?payload.metrics.token_usage:null,seriesTokens:kind?series.reduce((sum,b)=>sum+b.input_tokens+b.output_tokens+b.cache_read_tokens+b.cache_write_tokens,0):null,
        groupCount:kind?payload.model_usage.length:null,seriesLength:series?.length??null,firstBucket:series?.[0]?.bucket_start_ms??null,
        lastBucket:series?.at(-1)?.bucket_start_ms??null,granularity:kind?payload.token_usage_granularity:null});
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
      if(a.action==="global-refresh"){
        if(!e.isTrusted||forwarded||f.phase||f.refreshes||location.hash!=="#/model-groups"||
          !previous.some(v=>v.type==="pointerdown"&&v.trusted)||!previous.some(v=>v.type==="pointerup"&&v.trusted))
          return stop(e,"Only one real non-Home global Refresh");
        f.phase=1;f.refreshes++;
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
  const results=[];
  const summary=n=>n===0?"筛选项：模型，全部":"筛选项：模型，已选 "+n+" 项";
  const equalTags=(a,b)=>eq([...a].sort(),[...b].sort());
  for(const mode of modes){
    await page.goto(origin+entry+"?scene="+mode.id,{waitUntil:"domcontentloaded"});
    check(await page.evaluate(({marker,id})=>document.documentElement.dataset.fixtureBootstrap===marker&&new URL(location.href).searchParams.get("scene")===id&&
      !document.getElementById("root")&&!window.overviewModelFilterIdentity&&!("__TAURI_INTERNALS__" in window),{marker,id:mode.id}),"Fresh neutral fixture");
    await page.goto(origin+"/__byok-api__/demo/index.html?locale=zh-CN&theme=default-dark&modelFilterMode="+mode.id+"#/",{waitUntil:"domcontentloaded"});
    await card(28).waitFor({state:"visible"});await waitSettled();await frames();
    const initial=await getLedger(),initialState=await snapshot();
    check(initialState.models.length===5&&initialState.callCount===28&&initialState.globalCount===28&&initialState.globalTokens===420&&
      initialState.aliasCount===0&&initialState.pluginCount===0&&initialState.historyOrphaned===0&&initialState.usageOrphaned===0,
      "Actual ordinary catalogue and attached legal global history accepted");
    await open();await menu();
    const initialAudit=await auditOptions();
    check(initialAudit.tags.length===5&&initialAudit.checked.length===0&&initialAudit.rowControls&&initialAudit.privateSafe&&initialAudit.trigger===summary(0),
      "Initial actual five unfiltered visible choices");
    await choose("A");await choose("B");check(equalTags(await selected(),["A","B"]),"Trusted real A+B selection");await closeMenu();
    const fixed=await applyExpect(counts(initial),["A","B"],18,2);
    check(await appliedCount(2).isVisible(),"Confirmed actual two-filter summary");

    // Do not use Home's own Refresh handler, and do not delete anything.
    // Visit the real read-only ordinary model-groups page, whose toolbar
    // invokes appStore.refresh() directly, and accept the next fixture roster.
    const beforeAlias=await getLedger();
    await click(aliasLink,"nav-alias");await page.waitForURL(u=>u.hash==="#/model-groups");
    await page.getByRole("heading",{name:"模型组",exact:true}).waitFor({state:"visible"});
    const newGroup=page.getByRole("button",{name:"新建模型组",exact:true});
    await newGroup.waitFor({state:"visible"});
    // The empty copy is a raw conditional text node among siblings in the
    // help div, not an independent status control. Verify the actual route,
    // alias-page load completion and its own accepted GETs instead of waiting
    // for a fragile exact text selector.
    await page.waitForFunction(async since=>{
      const f=window.overviewModelFilterIdentity,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),a=appStore.getSnapshot();
      const routeReceipts=f.receipts.slice(since);
      const button=[...document.querySelectorAll("button")].find(e=>e.textContent.trim()==="新建模型组"&&e.getClientRects().length>0&&
        !e.closest('[hidden],[inert],[aria-hidden="true"]'));
      return location.hash==="#/model-groups"&&f.phase===0&&f.refreshes===0&&f.denied.length===0&&f.blocked.length===0&&
        !a.busy&&a.aliasConfigStatus==="ready"&&a.aliasMetricsStatus==="ready"&&a.aliases.length===0&&
        a.aliasSettings?.rate_limit_seconds===60&&a.aliasSettings?.transient_seconds===30&&a.aliasSettings?.authorization_seconds===600&&
        a.aliasSettings?.connect_timeout_seconds===30&&a.aliasSettings?.first_token_timeout_seconds===60&&
        ["/aliases","/aliases/settings","/aliases/metrics"].every(path=>routeReceipts.some(x=>x.path===path&&x.response.status===200&&x.response.bodyUsed))&&
        routeReceipts.every(x=>x.response.bodyUsed)&&!!button&&!button.disabled;
    },beforeAlias.receipts.length,{timeout:20000});
    check(await newGroup.isEnabled(),"Actual model-group route loading completed");
    await waitSettled();await frames();
    const beforeRefresh=await getLedger(),aliasRouteReceipts=beforeRefresh.receipts.slice(beforeAlias.receipts.length);
    check(beforeRefresh.phase===0&&beforeRefresh.refreshes===0&&
      ["/aliases","/aliases/settings","/aliases/metrics"].every(path=>aliasRouteReceipts.some(x=>x.path===path&&x.consumed)),
      "Actual benign alias-route receipts accepted before global replacement read");
    await click(globalRefresh,"global-refresh");
    await page.waitForFunction(async mode=>{
      const f=window.overviewModelFilterIdentity,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
      const affected=mode.removed??"A",prior=f.models.find(m=>m.model_hash===f.ids[affected]),actual=s.models.find(m=>m.model_hash===f.ids[affected]);
      const history=s.calls.filter(r=>r.model_id===prior.model_id&&r.provider_url===prior.base_url);
      const usage=s.overview.model_usage.filter(r=>r.model_id===prior.model_id&&r.provider_url===prior.base_url);
      const expected=affected==="C"?3:7;
      const published=history.length===expected&&usage.reduce((sum,r)=>sum+r.metrics.llm_calls,0)===expected&&
        (mode.removed?!actual&&history.every(r=>r.model_hash===null)&&usage.every(r=>r.model_hash===null):
          actual?.tooltip_data==="Fictional accepted annotation update"&&history.every(r=>r.model_hash===f.ids.A)&&usage.every(r=>r.model_hash===f.ids.A));
      return f.phase===1&&f.refreshes===1&&!s.busy&&s.models.length===(mode.removed?4:5)&&published&&
        f.receipts.some(r=>r.phase===1&&r.path==="/models"&&r.response.bodyUsed)&&
        f.receipts.some(r=>r.phase===1&&r.kind==="global"&&r.response.bodyUsed)&&
        f.receipts.some(r=>r.phase===1&&r.path==="/llm-calls"&&r.response.bodyUsed)&&
        f.receipts.every(r=>r.response.bodyUsed);
    },mode,{timeout:20000});
    const accepted=await snapshot(),acceptedLedger=await getLedger(),orphaned=mode.removed==="A"?7:mode.removed==="C"?3:0;
    const acceptedRoster=accepted.models.length===(mode.removed?4:5)&&
      (mode.removed?!accepted.models.includes(mode.removed):accepted.models.includes("A")&&accepted.metadataChanged)&&
      accepted.historyCount===(mode.removed==="C"?3:7)&&accepted.historyOrphaned===orphaned&&
      accepted.usageCount===accepted.historyCount&&accepted.usageOrphaned===orphaned&&accepted.callCount===28&&
      accepted.globalCount===28&&accepted.globalTokens===420&&accepted.aliasCount===0&&accepted.pluginCount===0&&accepted.error===null;
    check(acceptedRoster,"Actual accepted replacement roster plus still-present nullable aggregate history");
    check(equalTags(accepted.applied,["A","B"]),"Original confirmed filter must not silently widen/change");
    await click(homeLink,"nav-home");await page.waitForURL(u=>u.hash==="#/");
    const afterReturnCount=mode.removed==="A"?11:18;
    await card(afterReturnCount).waitFor({state:"visible"});await waitSettled();await frames();await page.waitForTimeout(250);
    const returned=await getLedger(),returnedState=await snapshot();
    const lastRange=returned.receipts.filter(r=>r.kind==="range").at(-1),lastAnnual=returned.receipts.filter(r=>r.kind==="annual").at(-1);
    const returnedQuery=lastRange.phase===1&&lastAnnual.phase===1&&eq(lastRange.tags,["A","B"])&&eq(lastAnnual.tags,["A","B"])&&
      lastRange.start===fixed.range.start&&lastRange.end===fixed.range.end&&lastAnnual.start===fixed.annual.start&&lastAnnual.end===fixed.annual.end&&
      lastRange.count===afterReturnCount&&lastAnnual.count===afterReturnCount&&lastRange.tokens===afterReturnCount*15&&lastAnnual.tokens===afterReturnCount*15&&
      lastRange.consumed&&lastAnnual.consumed&&eq(returnedState.applied,["A","B"]);
    check(returnedQuery&&await appliedCount(2).isVisible(),"Retained confirmed A+B exact post-accept read");

    await open();await menu();const first=await auditOptions();
    const expectedTags=mode.removed?[...initialAudit.tags].filter(x=>x!==mode.removed):initialAudit.tags;
    const allowedVisible=equalTags(first.tags,expectedTags)||mode.removed==="A"&&equalTags(first.tags,initialAudit.tags);
    const controls=allowedVisible&&first.rowControls&&first.privateSafe&&first.trigger===summary(2)&&equalTags(first.snap.draft,["A","B"])&&first.checked.includes("B");
    check(controls,"Actual current menu and B retained, no private text");
    const hiddenBefore=mode.removed==="A"&&!first.tags.includes("A")&&equalTags(first.checked,["B"]);
    const ordinaryBefore=first.tags.includes("A")&&equalTags(first.checked,["A","B"]);
    await choose("B");const afterB=await auditOptions();
    const hiddenAfter=afterB.tags.every(x=>x!=="A")&&afterB.checked.length===0&&eq(afterB.snap.draft,["A"])&&afterB.trigger===summary(1);
    const ordinaryAfter=afterB.tags.includes("A")&&eq(afterB.checked,["A"])&&eq(afterB.snap.draft,["A"])&&afterB.trigger===summary(1);
    check(afterB.rowControls&&afterB.privateSafe,"Actual remaining per-option controls");
    await closeMenu();const beforeCancel=await getLedger();await click(cancel,"cancel-filter");await filter.waitFor({state:"hidden"});
    await frames();await page.waitForTimeout(250);const afterCancel=await getLedger();
    const cancelSafe=eq(counts(beforeCancel),counts(afterCancel))&&await card(afterReturnCount).isVisible()&&await appliedCount(2).isVisible();
    check(cancelSafe,"Cancel makes no query and retains confirmed A+B");

    await open();await menu();const reopened=await auditOptions();
    const reopenStable=reopened.trigger===first.trigger&&equalTags(reopened.tags,first.tags)&&equalTags(reopened.checked,first.checked)&&
      eq(reopened.snap.draft,["A","B"])&&reopened.rowControls&&reopened.privateSafe;
    check(reopenStable,"Actual reopen preserves confirmed selection semantics");
    await choose("B");const repeated=await auditOptions();
    const repeatStable=equalTags(repeated.tags,afterB.tags)&&equalTags(repeated.checked,afterB.checked)&&eq(repeated.snap.draft,afterB.snap.draft)&&
      repeated.trigger===afterB.trigger&&repeated.rowControls&&repeated.privateSafe;
    check(repeatStable,"The same per-item action must preserve its exact observed semantics");

    let appliedAfter,explicitRemoved=null;
    if(mode.removed==="A"&&hiddenBefore&&hiddenAfter){
      await closeMenu();appliedAfter=await applyExpect(counts(afterCancel),["A"],0,0);
      check(await appliedCount(1).isVisible(),"Phantom-only old filter visibly persists and returns zero");
    }else if(mode.removed==="A"&&ordinaryBefore&&ordinaryAfter){
      // A retained unavailable ordinary option is allowed only if it remains
      // visibly checked and the old confirmed filter has not silently widened.
      // Explicitly deselect that visible option as well to intentionally clear.
      await choose("A");explicitRemoved=await auditOptions();
      check(explicitRemoved.checked.length===0&&explicitRemoved.snap.draft.length===0&&explicitRemoved.trigger===summary(0)&&
        explicitRemoved.privateSafe&&explicitRemoved.rowControls,"Explicitly remove the remaining visible unavailable A");
      await closeMenu();appliedAfter=await applyExpect(counts(afterCancel),[],28,5);
    }else if(mode.removed!=="A"&&ordinaryBefore&&ordinaryAfter){
      await closeMenu();appliedAfter=await applyExpect(counts(afterCancel),["A"],7,1);
      check(await appliedCount(1).isVisible(),"Healthy available A retained alone");
    }else{
      // A different implementation/contract or failed prerequisite is not an
      // independently qualified RED; report it without issuing a guessed query.
      await closeMenu();await click(cancel,"cancel-filter");await filter.waitFor({state:"hidden"});
      results.push({mode:mode.id,authority:false,qualified:false,correct:false,accepted,returnedState,returnedQuery,first,afterB,reopened,repeated,cancelSafe,reopenStable,repeatStable,
        excludedReason:"Neither exact hidden old nor explicit visible retained control established",final:await getLedger()});
      continue;
    }

    // Explicit Clear is still a supported recovery in the old implementation.
    // Do not claim the user has no recovery; the defect is per-option mismatch.
    await open();
    const currentDraft=await snapshot(),needsClear=currentDraft.draft.length>0;
    if(needsClear)await click(clear,"clear-model");
    await menu();const cleared=await auditOptions();
    check(cleared.checked.length===0&&cleared.snap.draft.length===0&&cleared.trigger===summary(0)&&cleared.rowControls&&cleared.privateSafe,
      "Explicit Clear/all-empty real controls");
    await closeMenu();let all,clearSafe=true;
    if(needsClear)all=await applyExpect(appliedAfter.receipts,[],28,5);
    else{
      // The explicit visible unavailable-option recovery already applied All.
      // Do not force an unnecessary repeated identical Apply merely for tests.
      const before=await getLedger();await click(cancel,"cancel-filter");await filter.waitFor({state:"hidden"});
      await frames();await page.waitForTimeout(250);
      clearSafe=eq(counts(before),counts(await getLedger()))&&await card(28).isVisible();
      all=appliedAfter;
    }
    await frames();const final=await getLedger();
    const boundary=clean()&&final.fetchAssigned===1&&final.phase===1&&final.refreshes===1&&final.domainCount===5&&final.records===28&&
      final.acceptedDomainCount===(mode.removed?4:5)&&final.orphaned===orphaned&&final.hashesUnique&&
      !final.denied.length&&!final.blocked.length&&!final.opens&&!final.clipboard&&!final.files&&!final.submits&&!final.armed&&!final.keyArmed&&
      final.receipts.every(r=>r.status===200&&r.consumed&&(!r.kind||r.tokens===r.seriesTokens))&&
      final.actions.filter(e=>e.action==="global-refresh"&&e.type==="click"&&e.trusted&&e.detail>0).length===1;
    const authority=acceptedRoster&&returnedQuery&&controls&&cancelSafe&&reopenStable&&repeatStable&&
      first.privateSafe&&afterB.privateSafe&&cleared.privateSafe&&clearSafe&&boundary;
    const qualified=authority&&mode.removed==="A"&&hiddenBefore&&hiddenAfter&&eq(appliedAfter.range.tags,["A"])&&appliedAfter.range.count===0&&all.range.count===28;
    const correct=authority&&(mode.removed==="A"?ordinaryBefore&&ordinaryAfter&&!!explicitRemoved&&appliedAfter.range.count===28:
      ordinaryBefore&&ordinaryAfter&&appliedAfter.range.count===7)&&all.range.count===28;
    results.push({mode:mode.id,authority,qualified,correct,acceptedRoster,returnedQuery,controls,hiddenBefore,hiddenAfter,ordinaryBefore,ordinaryAfter,
      cancelSafe,reopenStable,repeatStable,clearSafe,boundary,initialState,initialAudit,aliasRouteReceipts,accepted,acceptedLedger,returnedState,first,afterB,reopened,repeated,explicitRemoved,appliedAfter,cleared,all,final});
  }
  const complete=results.length===3&&results.every(x=>x.authority);
  const controlsHealthy=results.length===3&&results.filter(x=>x.mode!=="removed-selected-A").every(x=>x.correct);
  const boundarySafe=clean()&&results.every(x=>x.boundary===true);
  return {passed:complete&&controlsHealthy&&boundarySafe&&results.every(x=>x.correct),complete,controlsHealthy,boundarySafe,
    qualifiedPhantom:complete&&controlsHealthy&&boundarySafe?results.filter(x=>x.qualified).map(x=>x.mode):[],
    excluded:results.filter(x=>!x.qualified&&!x.correct).map(x=>x.mode),results,
    outer:{raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"Actual ordinary historical model filter after an accepted external synthetic ordinary removal with retained NULL-hash history, real non-Home GET refresh, exact visible selection and local filter query. Never delete, write, invoke a provider or touch an actual account."};
}
