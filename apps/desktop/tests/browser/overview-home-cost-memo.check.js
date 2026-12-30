// Home accepted cost aggregation work across unapplied draft controls. Synthetic GET-only.
async (page,options={})=>{
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,entry="/__byok-api__/__fixture_bootstrap__";
  const marker="overview-home-cost-memo-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname===entry&&(!options.origin||options.origin===origin)&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m,marker),"Exact neutral synthetic loopback bootstrap");
  const modes=[{id:"stable-cost-draft",sameId:false}];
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
  const click=async(locator,action)=>{
    check(["open-custom","open-model","choose-A","choose-B","apply-filter","cancel-filter","clear-model"].includes(action),"Only authorized ordinary draft/read controls");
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
      domainCount:f.models.length,records:f.records.length,hashesUnique:new Set(f.models.map(m=>m.model_hash)).size===f.models.length,
      probes:f.probes.map(p=>({receipt:p.receipt,rows:p.rows,reads:p.reads,jsonCalls:p.jsonCalls})),
      receipts:f.receipts.map(r=>({number:r.number,path:r.path,kind:r.kind,tags:r.tags,start:r.start,end:r.end,
        status:r.response.status,consumed:r.response.bodyUsed,count:r.count,tokens:r.tokens,seriesTokens:r.seriesTokens,
        groupCount:r.groupCount,seriesLength:r.seriesLength,firstBucket:r.firstBucket,lastBucket:r.lastBucket,granularity:r.granularity}))};
  });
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
      denied:[],blocked:[],actions:[],fetchAssigned:0,armed:null,keyArmed:false,opens:0,clipboard:0,files:0,submits:0,probes:[],acceptedRefs:null};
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
      if(f.models.length!==5||f.records.length!==28||new Set(Object.values(f.ids)).size!==5||
        !Object.values(f.ids).every(s=>/^[0-9a-f]{16}$/.test(s)))throw Error("Synthetic canonical model roster invalid");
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
      const selected=f.records.filter(c=>(a===null||c.created_at_ms>=a)&&(b===null||c.created_at_ms<b)&&(!hashes.length||hashes.includes(c.model_hash)));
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
      "/settings/ports":{proxy_port:32000,service_port:32001},"/harness/cursor/status":{platform:"linux",ca:"ready",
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
      }else if(p==="/settings/token-pricing"&&!u.search)payload={global:{input_per_million:1000,output_per_million:2000,cache_read_per_million:0,cache_write_per_million:0},
        models:[{model_hash:f.ids.A,input_per_million:2000,output_per_million:4000,cache_read_per_million:0,cache_write_per_million:0}]};
      else if(p==="/models"&&!u.search)payload=f.models;
      else if(p==="/llm-calls"&&u.search==="?limit=200")payload=f.records;
      else if(!u.search&&Object.hasOwn(staticReads,p))payload=staticReads[p];
      else return deny(m,u,"unlisted read");
      const response=Response.json(payload),series=kind?payload.token_usage_series:null;
      f.receipts.push({number:f.receipts.length+1,path:p,kind,tags,start,end,response,count:kind?payload.metrics.llm_calls:null,
        tokens:kind?payload.metrics.token_usage:null,seriesTokens:kind?series.reduce((sum,b)=>sum+b.input_tokens+b.output_tokens+b.cache_read_tokens+b.cache_write_tokens,0):null,
        groupCount:kind?payload.model_usage.length:null,seriesLength:series?.length??null,firstBucket:series?.[0]?.bucket_start_ms??null,
        lastBucket:series?.at(-1)?.bucket_start_ms??null,granularity:kind?payload.token_usage_granularity:null});
      // Instrument only the in-memory filtered mock response: native json consumes body, then getters return exact original values.
      if(kind==="range"){
        const probe={receipt:f.receipts.length,rows:0,reads:0,jsonCalls:0};f.probes.push(probe);
        const consume=response.json.bind(response);
        Object.defineProperty(response,"json",{value:async()=>{
          const body=await consume();probe.jsonCalls++;probe.rows=body.model_usage.length;
          for(const row of body.model_usage){
            const value=row.metrics.input_tokens;
            Object.defineProperty(row.metrics,"input_tokens",{enumerable:true,configurable:false,get(){probe.reads++;return value}});
          }
          return body;
        }});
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
  const costButton=page.getByRole("region",{name:"调用统计",exact:true}).getByRole("button",{name:"按模型查看：价值估算",exact:true});
  const annual=page.getByRole("img",{name:"过去一年的 Token 用量日历",exact:true});
  const cost=async amount=>{
    const visible=costButton.getByText(amount,{exact:true});
    await visible.waitFor({state:"visible"});
    check(await visible.count()===1&&await visible.getAttribute("title")===amount,"Exact current accepted cost card "+amount);
    check(await page.getByRole("dialog",{name:/按模型统计/}).count()===0,"No model usage detail consumer mounted");
    return amount;
  };
  const snapshot=()=>page.evaluate(async()=>{
    const f=window.overviewModelFilterIdentity,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
    const tag=h=>Object.keys(f.ids).find(k=>f.ids[k]===h)??"unrecognized";
    const p=s.pricing,m=s.modelPricing,refs=f.acceptedRefs;
    return {
      acceptedRoster:s.models.length===5&&f.models.every(x=>s.models.some(y=>y.model_hash===x.model_hash&&y.model_id===x.model_id&&y.display_name===x.display_name&&y.group_name===x.group_name)),
      plugins:s.plugins.length,aliases:s.aliases.length,busy:s.busy,error:s.error,globalCount:s.overview?.metrics.llm_calls,globalTokens:s.overview?.metrics.token_usage,
      applied:s.overviewModels.applied.map(tag),draft:s.overviewModels.draft.map(tag),
      prices:{global:[p.input_per_million,p.output_per_million,p.cache_read_per_million,p.cache_write_per_million],
        overrides:m.map(r=>({tag:tag(r.model_hash),rates:[r.input_per_million,r.output_per_million,r.cache_read_per_million,r.cache_write_per_million]}))},
      samePrices:!!refs&&refs.pricing===p&&refs.modelPricing===m,sameGlobal:!!refs&&refs.overview===s.overview,
      sameApplied:!!refs&&refs.applied===s.overviewModels.applied,
    };
  });
  const priceExpected={global:[1000,2000,0,0],overrides:[{tag:"A",rates:[2000,4000,0,0]}]};
  const settled=async()=>{
    await frames();await page.waitForTimeout(250);const first=await getLedger();
    await frames();await page.waitForTimeout(200);const last=await getLedger();
    check(eq(first.receipts,last.receipts)&&eq(first.probes,last.probes),"No unrelated read or background cost work between settled samples");
    return last;
  };
  const probeOf=(ledger,receipt,rows)=>{
    const p=ledger.probes.find(p=>p.receipt===receipt);
    check(!!p&&p.jsonCalls===1&&p.rows===rows&&p.reads>=rows&&p.reads%rows===0,
      "Actual filtered Response.json consumed once and full-row per-cost input getters read for "+receipt);
    return p;
  };
  const route=origin+entry+"?scene="+modes[0].id;
  await page.goto(route,{waitUntil:"domcontentloaded"});
  check(await page.evaluate(({marker,id})=>document.documentElement.dataset.fixtureBootstrap===marker&&new URL(location.href).searchParams.get("scene")===id&&
    !document.getElementById("root")&&!window.overviewModelFilterIdentity&&!("__TAURI_INTERNALS__" in window),{marker,id:modes[0].id}),"Fresh neutral fixture");
  await page.goto(origin+"/__byok-api__/demo/index.html?locale=zh-CN&theme=default-dark&modelFilterMode="+modes[0].id+"#/",{waitUntil:"domcontentloaded"});
  await card(28).waitFor({state:"visible"});await waitSettled();await annual.waitFor({state:"visible"});await cost("$0.70");
  const initial=await settled(),initialSnap=await snapshot();
  check(initialSnap.acceptedRoster&&initialSnap.plugins===0&&initialSnap.aliases===0&&!initialSnap.busy&&initialSnap.error===null&&
    initialSnap.globalCount===28&&initialSnap.globalTokens===420&&eq(initialSnap.prices,priceExpected)&&eq(initialSnap.applied,[]),
    "Actual accepted synthetic ordinary roster, historical aggregate and price input");
  // Use a genuinely new applied A+B identity, so both the actual range and annual read are required even with a fixed clock.
  await open();await menu();await choose("A");await choose("B");check(eq(await selected(),["A","B"]),"Real initial A+B draft");await closeMenu();
  const fixed=await applyExpect(counts(initial),["A","B"],18);
  await annual.waitFor({state:"visible"});await cost("$0.50");
  await page.evaluate(async()=>{
    const f=window.overviewModelFilterIdentity,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
    if(f.acceptedRefs)throw Error("Capture exactly one accepted authority");
    f.acceptedRefs={pricing:s.pricing,modelPricing:s.modelPricing,overview:s.overview,applied:s.overviewModels.applied};
  });
  const fixedLedger=await settled(),fixedSnap=await snapshot(),fixedProbe=probeOf(fixedLedger,fixed.range.number,2);
  check(fixedSnap.samePrices&&fixedSnap.sameGlobal&&fixedSnap.sameApplied&&eq(fixedSnap.applied,["A","B"])&&eq(fixedSnap.draft,["A","B"])&&
    eq(fixedSnap.prices,priceExpected)&&fixedSnap.globalCount===28&&fixedSnap.globalTokens===420,
    "One exact accepted fixed-hour A+B usage and prices");
  const stages=[];
  let previous=fixedLedger;
  const stage=async(id,action,draft,filterOpen,menuOpen=false)=>{
    await action();
    check(await filter.isVisible()===filterOpen,"Expected actual range dialog state: "+id);
    if(menuOpen)check(await list.isVisible()&&eq(await selected(),draft),"Actual native option draft: "+id);
    await card(18).waitFor({state:"visible"});await annual.waitFor({state:"visible"});await cost("$0.50");
    const ledger=await settled(),state=await snapshot(),before=probeOf(previous,fixed.range.number,2),after=probeOf(ledger,fixed.range.number,2);
    const stable=eq(ledger.receipts,fixedLedger.receipts)&&eq(ledger.probes.filter(p=>p.receipt!==fixed.range.number),fixedLedger.probes.filter(p=>p.receipt!==fixed.range.number))&&
      state.samePrices&&state.sameGlobal&&state.sameApplied&&eq(state.prices,priceExpected)&&eq(state.applied,["A","B"])&&eq(state.draft,draft)&&
      !state.busy&&state.error===null&&state.globalCount===28&&state.globalTokens===420;
    check(stable,"Only draft changed, no accepted query/price/usage or other cost receipt: "+id);
    const delta=after.reads-before.reads;
    check(delta>=0&&delta%2===0,"Complete accepted cost passes only: "+id);
    stages.push({id,delta,before:before.reads,after:after.reads,stable,state,receipts:counts(ledger)});
    previous=ledger;
  };
  await stage("open",open,["A","B"],true);
  await stage("menu",menu,["A","B"],true,true);
  await stage("draft-remove-A",()=>choose("A"),["B"],true,true);
  await stage("draft-remove-B",()=>choose("B"),[],true,true);
  await stage("draft-add-A",()=>choose("A"),["A"],true,true);
  await stage("close-model",closeMenu,["A"],true);
  await stage("cancel",async()=>{await click(cancel,"cancel-filter");await filter.waitFor({state:"hidden"})},["A"],false);
  const canceled=previous;
  await stage("reopen",open,["A","B"],true);
  await stage("reopen-menu",menu,["A","B"],true,true);
  await stage("reopen-close-model",closeMenu,["A","B"],true);
  await stage("second-cancel",async()=>{await click(cancel,"cancel-filter");await filter.waitFor({state:"hidden"})},["A","B"],false);
  const unchanged=previous;
  // Positive controls: newly accepted usage must actually recompute using the
  // same confirmed global and model-specific price inputs, never reuse old cost.
  const acceptedStage=async(tags,n,amount,current)=>{
    const fresh=await applyExpect(counts(current),tags,n);
    await annual.waitFor({state:"visible"});await cost(amount);
    const ledger=await settled(),state=await snapshot(),probe=probeOf(ledger,fresh.range.number,tags.length||5);
    const same=state.samePrices&&state.sameGlobal&&eq(state.prices,priceExpected)&&eq(state.applied,tags)&&
      state.globalCount===28&&state.globalTokens===420&&!state.busy&&state.error===null;
    check(same&&ledger.receipts.length===current.receipts.length+2,"New accepted data retains exact prices and exactly two read receipts");
    return {tags,n,amount,fresh,probe,state,ledger};
  };
  await open();await menu();check(eq(await selected(),["A","B"]),"Cancel and reopen preserved A+B selection");
  await choose("B");check(eq(await selected(),["A"]),"Real explicit A draft");await closeMenu();
  const a=await acceptedStage(["A"],7,"$0.28",unchanged);
  await open();await menu();check(eq(await selected(),["A"]),"Real accepted A restored");
  await choose("A");await choose("B");check(eq(await selected(),["B"]),"Real explicit B draft");await closeMenu();
  const b=await acceptedStage(["B"],11,"$0.22",a.ledger);
  await open();await click(clear,"clear-model");await menu();check(eq(await selected(),[]),"Real clear model draft");await closeMenu();
  const all=await acceptedStage([],28,"$0.70",b.ledger);
  const final=all.ledger;
  const total=stages.reduce((sum,x)=>sum+x.delta,0),draftWork=stages.filter(x=>x.id.startsWith("draft-")&&x.delta>0).length;
  const measured=unchanged.probes.find(p=>p.receipt===fixed.range.number).reads-fixedProbe.reads;
  const boundary=clean()&&final.fetchAssigned===1&&final.domainCount===5&&final.records===28&&final.hashesUnique&&
    !final.denied.length&&!final.blocked.length&&!final.opens&&!final.clipboard&&!final.files&&!final.submits&&!final.armed&&!final.keyArmed&&
    final.receipts.every(r=>r.status===200&&r.consumed&&(!r.kind||r.tokens===r.seriesTokens))&&
    final.receipts.filter(r=>r.path==="/settings/token-pricing").length===1&&
    final.receipts.filter(r=>r.kind==="global").length===1&&final.probes.length===final.receipts.filter(r=>r.kind==="range").length&&
    // Startup may legitimately consume a superseded range response without rendering it; only explicit accepted receipts require positive reads.
    final.probes.every(p=>p.jsonCalls===1&&p.rows>0&&p.reads>=0&&p.reads%p.rows===0);
  const controlsHealthy=a.amount==="$0.28"&&b.amount==="$0.22"&&all.amount==="$0.70"&&
    a.probe.receipt!==fixed.range.number&&b.probe.receipt!==a.probe.receipt&&all.probe.receipt!==b.probe.receipt&&
    eq(a.state.prices,priceExpected)&&eq(b.state.prices,priceExpected)&&eq(all.state.prices,priceExpected)&&
    a.state.samePrices&&b.state.samePrices&&all.state.samePrices;
  const authority=boundary&&controlsHealthy&&stages.length===11&&stages.every(x=>x.stable)&&total===measured&&
    eq(canceled.receipts,unchanged.receipts)&&initialSnap.acceptedRoster;
  const qualified=authority&&total>0&&draftWork>=2;
  const correct=authority&&total===0&&draftWork===0;
  return {passed:correct,complete:authority,controlsHealthy,boundarySafe:boundary,qualifiedRepeatedCost:qualified,
    excluded:authority&&!qualified&&!correct,totalAdditionalRowReads:total,actualAdditionalFullAggregates:total/2,qualifyingDraftStages:draftWork,
    initial,fixed,fixedLedger,fixedSnap,stages,canceled,unchanged,a,b,all,final,
    outer:{raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"Actual Home accepted cost calculation only. Native mock JSON read getter returning exact values, unchanged confirmed usage/price/selection during real draft actions, actual new accepted A override and B global pricing controls. No chart redraw criterion, real data, provider, account, settings write, or API operation."};
}
