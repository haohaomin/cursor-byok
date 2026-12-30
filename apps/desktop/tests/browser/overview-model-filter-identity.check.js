// Same-named ordinary Home model filters. All data and actions are strictly synthetic GET-only.
async (page,options={})=>{
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,entry="/__byok-api__/__fixture_bootstrap__";
  const marker="overview-model-filter-identity-v3";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname===entry&&(!options.origin||options.origin===origin)&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m,marker),"Exact neutral synthetic loopback bootstrap");
  const modes=[{id:"distinct-public-id",sameId:false},{id:"same-public-id",sameId:true}];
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
  const ax=await page.context().newCDPSession(page);
  const click=async(locator,action)=>{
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
  const axOption=async tag=>{
    const {result}=await ax.send("Runtime.evaluate",{expression:"window.overviewModelFilterIdentity.optionNodes."+tag,returnByValue:false});
    if(!result.objectId)return null;
    try{
      const {node}=await ax.send("DOM.describeNode",{objectId:result.objectId});
      const {nodes}=await ax.send("Accessibility.getPartialAXTree",{backendNodeId:node.backendNodeId,fetchRelatives:false});
      const x=nodes.find(n=>n.backendDOMNodeId===node.backendNodeId&&n.role?.value==="option");
      return x?{backendId:node.backendNodeId,role:x.role.value,name:x.name?.value??"",description:x.description?.value??""}:null;
    }finally{await ax.send("Runtime.releaseObject",{objectId:result.objectId})}
  };
  const auditOptions=async mode=>{
    const view=await list.evaluate(el=>{
      const f=window.overviewModelFilterIdentity,visible=e=>!!e&&e.isConnected&&e.getClientRects().length>0&&
        getComputedStyle(e).visibility==="visible"&&getComputedStyle(e).display!=="none"&&!e.closest('[hidden],[inert],[aria-hidden="true"]');
      const hit=(e,r)=>{const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        return r.width>0&&r.height>0&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&e.contains(document.elementFromPoint(x,y))};
      const rows=[...el.querySelectorAll('[role="option"]')].filter(visible),groups=[...el.querySelectorAll('label[class*="_group_"]')].filter(visible);
      f.optionNodes={};
      const out=Object.fromEntries(Object.keys(f.ids).map(tag=>{
        const node=rows.find(r=>r.getAttribute("data-model-select-value")===f.ids[tag]);
        if(!node)throw Error("Expected all five actual canonical options mounted");
        f.optionNodes[tag]=node;
        const content=node.querySelector('span[class*="_option_"] > span:last-child');
        if(!content)throw Error("Actual model label missing");
        const range=document.createRange();range.selectNodeContents(content);
        const textRect=range.getBoundingClientRect(),clip=content.getBoundingClientRect(),row=node.getBoundingClientRect(),lb=el.getBoundingClientRect();
        const full=textRect.width>0&&textRect.left>=clip.left-1&&textRect.right<=clip.right+1&&textRect.top>=clip.top-1&&textRect.bottom<=clip.bottom+1&&
          textRect.left>=lb.left-1&&textRect.right<=lb.right+1&&textRect.top>=lb.top-1&&textRect.bottom<=lb.bottom+1&&hit(node,textRect);
        return [tag,{text:content.textContent?.trim()??"",rowHit:hit(node,row),fullTextVisible:full,selected:node.getAttribute("aria-selected"),
          title:content.title||node.title||"",describedBy:node.getAttribute("aria-describedby")||"",top:row.top,bottom:row.bottom}];
      }));
      const groupWitness=groups.map(g=>{const r=g.getBoundingClientRect();return {label:g.textContent.trim(),top:r.top,bottom:r.bottom,hit:hit(g,r)}});
      return {rows:out,groupWitness,count:rows.length,forbidden:f.forbidden.slice()};
    });
    const axRows={};for(const tag of ["A","B","C","D","E"])axRows[tag]=await axOption(tag);
    const allText=[...Object.values(view.rows).flatMap(r=>[r.text,r.title]),...Object.values(axRows).flatMap(r=>[r?.name??"",r?.description??""])];
    // All forbidden strings are fictional fixture values, held only in memory.
    const privateSafe=view.forbidden.every(v=>allText.every(s=>!s.includes(v)));
    const rows=view.rows;
    const mounted=view.count===5&&Object.values(rows).every(r=>r.rowHit&&r.fullTextVisible)&&Object.values(axRows).every(r=>r?.role==="option"&&r.name);
    const groupA=view.groupWitness.find(g=>g.label===labels.group),groupC=view.groupWitness.find(g=>g.label===labels.other);
    const groupProof=!!groupA&&!!groupC&&groupA.hit&&groupC.hit&&groupA.top<rows.A.top&&groupA.top<rows.B.top&&
      rows.A.top<groupC.top&&rows.B.top<groupC.top&&groupC.top<rows.C.top&&rows.C.top>=groupC.bottom-1;
    const literal=mode.sameId?"#1 · "+labels.shared:"alpha · "+labels.shared;
    const controlsHealthy=rows.C.text===labels.shared&&rows.D.text===labels.unique&&rows.E.text===literal&&
      axRows.C?.name===labels.shared&&axRows.D?.name===labels.unique&&axRows.E?.name===literal;
    const initialUnselected=Object.values(rows).every(r=>r.selected==="false");
    const sameVisible=rows.A.text===labels.shared&&rows.B.text===labels.shared;
    const sameAX=axRows.A?.name===labels.shared&&axRows.B?.name===labels.shared&&
      axRows.A?.description===axRows.B?.description;
    const distinct=rows.A.text!==rows.B.text&&axRows.A?.name!==axRows.B?.name&&
      ![rows.C.text,rows.D.text,rows.E.text].includes(rows.A.text)&&![rows.C.text,rows.D.text,rows.E.text].includes(rows.B.text)&&
      ![axRows.C?.name,axRows.D?.name,axRows.E?.name].includes(axRows.A?.name)&&![axRows.C?.name,axRows.D?.name,axRows.E?.name].includes(axRows.B?.name);
    // Different public IDs should be legible for a unique-ID case; if both
    // IDs are inherently identical, an actual distinct presentation label
    // (e.g. visible catalogue position) is enough. Never expose hash/key/URL.
    const identifiable=mode.sameId?distinct:distinct&&rows.A.text.includes("alpha")&&rows.B.text.includes("beta")&&
      axRows.A?.name.includes("alpha")&&axRows.B?.name.includes("beta");
    return {rows,axRows,groupWitness:view.groupWitness,mounted,groupProof,controlsHealthy,initialUnselected,privateSafe,sameVisible,sameAX,distinct,identifiable};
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
      denied:[],blocked:[],actions:[],fetchAssigned:0,armed:null,keyArmed:false,opens:0,clipboard:0,files:0,submits:0,optionNodes:{}};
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
      }else if(p==="/models"&&!u.search)payload=f.models;
      else if(p==="/llm-calls"&&u.search==="?limit=200")payload=f.records;
      else if(!u.search&&Object.hasOwn(staticReads,p))payload=staticReads[p];
      else return deny(m,u,"unlisted read");
      const response=Response.json(payload),series=kind?payload.token_usage_series:null;
      f.receipts.push({number:f.receipts.length+1,path:p,kind,tags,start,end,response,count:kind?payload.metrics.llm_calls:null,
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
  try{
    for(const mode of modes){
      await page.goto(origin+entry+"?scene="+mode.id,{waitUntil:"domcontentloaded"});
      check(await page.evaluate(({marker,id})=>document.documentElement.dataset.fixtureBootstrap===marker&&new URL(location.href).searchParams.get("scene")===id&&
        !document.getElementById("root")&&!window.overviewModelFilterIdentity&&!("__TAURI_INTERNALS__" in window),{marker,id:mode.id}),"Fresh neutral fixture");
      await page.goto(origin+"/__byok-api__/demo/index.html?locale=zh-CN&theme=default-dark&modelFilterMode="+mode.id+"#/",{waitUntil:"domcontentloaded"});
      await card(28).waitFor({state:"visible"});await waitSettled();await frames();await page.waitForTimeout(350);
      const accepted=await page.evaluate(async mode=>{
        const f=window.overviewModelFilterIdentity,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        const a=f.models.find(m=>m.model_hash===f.ids.A),b=f.models.find(m=>m.model_hash===f.ids.B);
        return s.models.length===5&&f.models.every(m=>s.models.some(x=>x.model_hash===m.model_hash&&x.model_id===m.model_id&&x.display_name===m.display_name&&x.group_name===m.group_name))&&
          s.plugins.length===0&&s.aliases.length===0&&a.model_hash!==b.model_hash&&a.display_name===b.display_name&&a.group_name===b.group_name&&
          a.type===b.type&&(mode.sameId?a.model_id===b.model_id:a.model_id!==b.model_id)&&s.overview.metrics.llm_calls===28;
      },mode);
      check(accepted,"Actual accepted five legal canonical configured ordinary records and coherent global count");
      const initial=await getLedger();await open();await menu();
      const identity=await auditOptions(mode);
      check(identity.mounted&&identity.groupProof&&identity.controlsHealthy&&identity.initialUnselected&&identity.privateSafe,
        "All five fully visible current native AX options and same-group/cross-group controls");
      const stableIdentities=[];
      const stableIdentity=async stage=>{
        const current=await auditOptions(mode);
        const stable=current.mounted&&current.groupProof&&current.controlsHealthy&&current.privateSafe&&
          ["A","B","C","D","E"].every(tag=>current.rows[tag].text===identity.rows[tag].text&&
            current.axRows[tag]?.name===identity.axRows[tag]?.name&&current.axRows[tag]?.description===identity.axRows[tag]?.description);
        check(stable,"Ordinary option identities changed merely because the selected state/menu visit changed: "+stage);
        stableIdentities.push({stage,stable,selected:await selected()});
      };
      await choose("A");check(eq(await selected(),["A"]),"First physical option chose exactly A");await closeMenu();
      const a=await applyExpect(counts(initial),["A"],7);
      await open();await menu();check(eq(await selected(),["A"]),"A is the real currently applied choice");await stableIdentity("accepted-A");
      await choose("A");await choose("B");check(eq(await selected(),["B"]),"Second physical option independently chose B draft");
      await closeMenu();const beforeCancel=await getLedger();await click(cancel,"cancel-filter");await filter.waitFor({state:"hidden"});
      await frames();await page.waitForTimeout(250);const afterCancel=await getLedger();await card(7).waitFor({state:"visible"});
      const cancelSafe=eq(counts(beforeCancel),counts(afterCancel))&&await appliedCount(1).isVisible();
      check(cancelSafe,"Cancel must retain confirmed A without new query");
      await open();await menu();check(eq(await selected(),["A"]),"Canceled B draft did not replace A");await stableIdentity("after-Cancel-B");
      await choose("A");await choose("B");check(eq(await selected(),["B"]),"Actual explicit B selection");
      await closeMenu();const b=await applyExpect(counts(afterCancel),["B"],11);
      await open();await menu();check(eq(await selected(),["B"]),"Real accepted B restored on reopen");await stableIdentity("accepted-B");
      await choose("B");await choose("C");check(eq(await selected(),["C"]),"Different provider-group C still independently selectable");
      await closeMenu();const c=await applyExpect(b.receipts,["C"],3);
      await open();await click(clear,"clear-model");await menu();check(eq(await selected(),[]),"Clear removed every applied model");await stableIdentity("cleared-draft");
      await closeMenu();const all=await applyExpect(c.receipts,[],28);
      await frames();const final=await getLedger();
      const boundary=clean()&&final.fetchAssigned===1&&final.domainCount===5&&final.records===28&&final.hashesUnique&&
        !final.denied.length&&!final.blocked.length&&!final.opens&&!final.clipboard&&!final.files&&!final.submits&&!final.armed&&!final.keyArmed&&
        final.receipts.every(r=>r.status===200&&r.consumed&&(!r.kind||r.tokens===r.seriesTokens));
      check(boundary,"No real operation or inconsistent synthetic read");
      const functional=cancelSafe&&a.range.count===7&&b.range.count===11&&c.range.count===3&&all.range.count===28;
      const authority=accepted&&identity.mounted&&identity.groupProof&&identity.controlsHealthy&&identity.initialUnselected&&identity.privateSafe&&functional&&boundary&&
        stableIdentities.length===4&&stableIdentities.every(x=>x.stable);
      // Only exact visible and native AX collisions inside the same group,
      // with independently proved real distinct query results, qualify as RED.
      const qualified=authority&&identity.sameVisible&&identity.sameAX;
      const correct=authority&&identity.identifiable;
      results.push({mode:mode.id,authority,functional,boundary,qualified,correct,identity,stableIdentities,initial,a,b,c,all,cancelSafe,final});
    }
  }finally{await ax.detach()}
  const complete=results.length===2&&results.every(x=>x.authority&&x.functional&&x.boundary);
  const boundarySafe=clean();
  return {passed:complete&&boundarySafe&&results.every(x=>x.correct),complete,controlsHealthy:complete&&results.every(x=>x.identity.controlsHealthy),
    boundarySafe,qualifiedIdentityLoss:complete&&boundarySafe?results.filter(x=>x.qualified).map(x=>x.mode):[],
    excluded:results.filter(x=>!x.qualified&&!x.correct).map(x=>x.mode),results,
    outer:{raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"Actual ordinary model choices in Home custom historical filter only. Canonical in-memory fake roster, exact legal aggregate/range/annual GETs and independently distinct real query selections. No real provider, account, configuration, settings, service, credential, network API or business write."};
}
