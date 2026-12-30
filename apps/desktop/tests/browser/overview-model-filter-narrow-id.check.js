// Narrow ordinary Home model filter identity after #555. Strictly local synthetic GET-only; no selection changes or Apply.
async (page,options={})=>{
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,entry="/__byok-api__/__fixture_bootstrap__";
  const marker="overview-model-filter-narrow-id-v1-1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname===entry&&(!options.origin||options.origin===origin)&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m,marker),"Exact neutral synthetic loopback bootstrap");
  const modes=[
    {id:"long-latin",publicA:"enterprise-large.v2-fast",publicB:"enterprise-large.v2-slow"},
    {id:"long-wide",publicA:"企业级高性能文本分析与多模态推理模型.V1A",publicB:"企业级高性能文本分析与多模态推理模型.V1B"},
  ];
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

  const cancel=filter.getByRole("button",{name:"取消",exact:true});

  const card=n=>page.getByRole("region",{name:"调用统计",exact:true}).getByRole("button",{name:"按模型查看：LLM 调用",exact:true}).getByText(String(n),{exact:true});

  const ax=await page.context().newCDPSession(page);
  const click=async(locator,action)=>{
    check(["open-custom","open-model","cancel-filter"].includes(action),"Only open/cancel ordinary display");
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
  const auditOptions=async()=>{
    const view=await list.evaluate(el=>{
      const f=window.overviewModelFilterIdentity;
      const visible=e=>!!e&&e.isConnected&&e.getClientRects().length>0&&
        getComputedStyle(e).visibility==="visible"&&getComputedStyle(e).display!=="none"&&!e.closest('[hidden],[inert],[aria-hidden="true"]');
      const hit=(e,r)=>{const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        return r.right>r.left&&r.bottom>r.top&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&e.contains(document.elementFromPoint(x,y))};
      const rect=r=>({left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height});
      const rows=[...el.querySelectorAll('[role="option"]')].filter(visible);
      const groups=[...el.querySelectorAll('label[class*="_group_"]')].filter(visible);
      f.optionNodes={};
      const views={},texts={},nodes={};
      for(const tag of Object.keys(f.ids)){
        const node=rows.find(r=>r.getAttribute("data-model-select-value")===f.ids[tag]);
        if(!node)throw Error("All five accepted options must be mounted");
        f.optionNodes[tag]=node;
        const content=node.querySelector('span[class*="_option_"] > span:last-child');
        if(!content||content.childNodes.length!==1||content.firstChild.nodeType!==Node.TEXT_NODE)throw Error("Actual plain model label missing");
        const text=content.firstChild.textContent,style=getComputedStyle(content),range=document.createRange();
        range.selectNodeContents(content);const textRect=rect(range.getBoundingClientRect()),row=rect(node.getBoundingClientRect());
        let left=0,right=innerWidth,top=0,bottom=innerHeight;const titles=[];
        // Intersect the text box with every real overflow-clipping ancestor and
        // viewport. No scroll/restyle, no guessed label width.
        for(let e=content;e instanceof HTMLElement;e=e.parentElement){
          const s=getComputedStyle(e),r=e.getBoundingClientRect(),x=r.left+e.clientLeft,y=r.top+e.clientTop;
          if(e===content||s.overflowX!=="visible"){left=Math.max(left,x);right=Math.min(right,x+e.clientWidth)}
          if(e===content||s.overflowY!=="visible"){top=Math.max(top,y);bottom=Math.min(bottom,y+e.clientHeight)}
          if(e.title)titles.push(e.title);
          if(e===el.parentElement)break;
        }
        const clip={left,right,top,bottom};
        const point={x:Math.min(right-2,Math.max(left+2,(left+right)/2)),y:(row.top+row.bottom)/2};
        const labelHit=right-left>6&&top<point.y&&point.y<bottom&&content.contains(document.elementFromPoint(point.x,point.y));
        // Canvas text measurement only bounds ellipsis reservation; actual
        // glyph rectangles below are from a DOM Range in the existing row.
        const ctx=document.createElement("canvas").getContext("2d");
        if(!ctx)throw Error("Canvas text measurement unavailable");
        ctx.font=style.font;
        const ellipsis=Math.max(ctx.measureText("…").width,parseFloat(style.fontSize)*1.5);
        const clipped=textRect.right>right+1;
        views[tag]={text,rowHit:hit(node,row),labelHit,selected:node.getAttribute("aria-selected"),
          titles,describedBy:node.getAttribute("aria-describedby")||content.getAttribute("aria-describedby")||"",
          row,textRect,clip,point,clipped,ellipsis,scrollWidth:content.scrollWidth,clientWidth:content.clientWidth,
          font:[style.font,style.letterSpacing,style.textTransform,style.direction,style.textOverflow,style.whiteSpace].join("|"),
          ellipsizes:style.textOverflow==="ellipsis"&&style.whiteSpace==="nowrap"&&style.direction==="ltr"};
        texts[tag]=text;nodes[tag]=content.firstChild;
      }
      const pair=(a,b)=>{
        let k=0;while(k<Math.min(texts[a].length,texts[b].length)&&texts[a][k]===texts[b][k])k++;
        if(k>=texts[a].length||k>=texts[b].length)return {prefix: texts[a].slice(0,k),firstDifference:k,valid:false};
        const glyph=(tag)=>{const r=document.createRange();r.setStart(nodes[tag],k);r.setEnd(nodes[tag],k+1);return rect(r.getBoundingClientRect())};
        const ga=glyph(a),gb=glyph(b),va=views[a],vb=views[b];
        const comparable=va.font===vb.font&&Math.abs(va.textRect.left-vb.textRect.left)<=1&&
          Math.abs(va.clip.left-vb.clip.left)<=1&&Math.abs(va.clip.right-vb.clip.right)<=1&&
          Math.abs(ga.left-gb.left)<=1;
        const fits=(g,v)=>g.width>0&&g.left>=v.clip.left-1&&g.right<=v.clip.right-(v.clipped?v.ellipsis:0)+1&&
          g.top>=v.clip.top-1&&g.bottom<=v.clip.bottom+1;
        const hidden=(g,v)=>g.width>0&&g.left>v.clip.right+1;
        return {prefix:texts[a].slice(0,k),firstDifference:k,valid:true,ga,gb,comparable,
          visibleDistinct:fits(ga,va)&&fits(gb,vb),
          sameClippedPrefix:k>0&&comparable&&va.clipped&&vb.clipped&&va.ellipsizes&&vb.ellipsizes&&hidden(ga,va)&&hidden(gb,vb)};
      };
      return {rows:views,count:rows.length,viewport:{width:innerWidth,height:innerHeight},
        groupWitness:groups.map(g=>{const r=rect(g.getBoundingClientRect());return {label:g.textContent.trim(),top:r.top,bottom:r.bottom,hit:hit(g,r)}}),
        longPair:pair("A","B"),shortPair:pair("D","E"),forbidden:f.forbidden.slice()};
    });
    const axRows={};for(const tag of ["A","B","C","D","E"])axRows[tag]=await axOption(tag);
    const visibleNames=[...Object.values(view.rows).flatMap(r=>[r.text,...r.titles]),
      ...Object.values(axRows).flatMap(r=>[r?.name??"",r?.description??""])];
    return {...view,axRows,privateSafe:view.forbidden.every(v=>visibleNames.every(s=>!s.includes(v)))};
  };
  const hoverWitness=async (tag,geometry)=>{
    const row=await option(tag),point=geometry.rows[tag].point;
    await page.mouse.move(point.x,point.y);await page.waitForTimeout(1200);await frames();
    return row.evaluate((node,point)=>{
      const content=node.querySelector('span[class*="_option_"] > span:last-child');
      const actual=document.elementFromPoint(point.x,point.y),titles=[];
      for(let e=content;e instanceof HTMLElement;e=e.parentElement){if(e.title)titles.push(e.title);if(e===node)break}
      const popups=[...document.querySelectorAll('[role="tooltip"]')].flatMap(e=>{
        const r=e.getBoundingClientRect(),s=getComputedStyle(e);
        return s.display!=="none"&&s.visibility==="visible"&&Number(s.opacity)>0&&r.width>0&&r.height>0&&
          r.left<innerWidth&&r.right>0&&r.top<innerHeight&&r.bottom>0?[e.textContent.trim()]:[];
      });
      return {sameOwner:node.isConnected&&!!content&&content.contains(actual)&&content.matches(":hover"),titles,popups};
    },point);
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
        const lower=tag.toLowerCase(),publicId=tag==="A"?mode.publicA:tag==="B"?mode.publicB:tag==="D"?"alpha":tag==="E"?"beta":"control-"+lower;
        const display=tag==="D"||tag==="E"?labels.unique:labels.shared;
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
      await page.setViewportSize({width:1440,height:980});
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
          a.type===b.type&&a.model_id===mode.publicA&&b.model_id===mode.publicB&&a.model_id!==b.model_id&&s.overview.metrics.llm_calls===28;
      },mode);
      check(accepted,"Actual accepted five legal canonical configured ordinary records and coherent global count");
      const initial=await getLedger();
      // Open the actual wide range UI, then resize the live filter to a genuine
      // narrow window before opening its actual model menu. This is reachable
      // by normal window resize and does not synthesize a native select change.
      await open();
      await page.setViewportSize({width:390,height:980});await frames();await page.waitForTimeout(350);
      await filter.waitFor({state:"visible"});await menu();await page.waitForTimeout(350);
      const identity=await auditOptions();
      const hoverA=await hoverWitness("A",identity),hoverB=await hoverWitness("B",identity);
      const afterHover=await auditOptions();
      const rows=identity.rows,axRows=identity.axRows;
      const route=identity.groupWitness.find(g=>g.label===labels.group),other=identity.groupWitness.find(g=>g.label===labels.other);
      const geometryStable=["A","B","C","D","E"].every(tag=>{
        const x=rows[tag],y=afterHover.rows[tag];
        return x.text===y.text&&x.selected===y.selected&&axRows[tag]?.backendId===afterHover.axRows[tag]?.backendId&&
          axRows[tag]?.name===afterHover.axRows[tag]?.name&&["left","right","top","bottom"].every(k=>Math.abs(x.clip[k]-y.clip[k])<=1);
      });
      const groupProof=!!route&&!!other&&route.hit&&other.hit&&route.top<rows.A.row.top&&route.top<rows.B.row.top&&
        rows.A.row.bottom<=other.top+1&&rows.B.row.bottom<=other.top+1&&other.bottom<=rows.C.row.top+1;
      const axMatches=Object.keys(rows).every(tag=>axRows[tag]?.role==="option"&&axRows[tag]?.name===rows[tag].text);
      const visible=identity.viewport.width===390&&identity.viewport.height===980&&identity.count===5&&
        Object.values(rows).every(r=>r.rowHit&&r.labelHit&&r.selected==="false");
      const shortControl=rows.C.text===labels.shared&&rows.D.text==="alpha · "+labels.unique&&rows.E.text==="beta · "+labels.unique&&
        axRows.D?.name!==axRows.E?.name&&identity.shortPair.valid&&identity.shortPair.visibleDistinct;
      const actualDistinct=axRows.A?.name!==axRows.B?.name&&rows.A.text!==rows.B.text;
      const actualPublicLabels=rows.A.text.includes(mode.publicA)&&rows.B.text.includes(mode.publicB);
      const alternatives=(tag,hover,id)=>[...rows[tag].titles,...hover.titles,...hover.popups].some(x=>x.includes(id));
      const aAlternative=alternatives("A",hoverA,mode.publicA),bAlternative=alternatives("B",hoverB,mode.publicB);
      const hoverSafe=hoverA.sameOwner&&hoverB.sameOwner&&identity.forbidden.every(v=>
        [...hoverA.titles,...hoverA.popups,...hoverB.titles,...hoverB.popups].every(s=>!s.includes(v)));
      await closeMenu();await click(cancel,"cancel-filter");await filter.waitFor({state:"hidden"});await frames();await page.waitForTimeout(250);
      await card(28).waitFor({state:"visible"});
      const final=await getLedger();
      const noQueryChange=eq(initial.receipts,final.receipts);
      const boundary=clean()&&final.fetchAssigned===1&&final.domainCount===5&&final.records===28&&final.hashesUnique&&
        !final.denied.length&&!final.blocked.length&&!final.opens&&!final.clipboard&&!final.files&&!final.submits&&!final.armed&&!final.keyArmed&&
        final.receipts.every(r=>r.status===200&&r.consumed&&(!r.kind||r.tokens===r.seriesTokens))&&noQueryChange&&
        !final.actions.some(e=>!["open-custom","open-model","close-model","cancel-filter"].includes(e.action));
      check(boundary,"No data/selection/query change or actual operation");
      const authority=accepted&&visible&&groupProof&&shortControl&&axMatches&&actualDistinct&&geometryStable&&
        identity.privateSafe&&afterHover.privateSafe&&hoverSafe&&boundary;
      // #555 must already have distinct computed AX names. Only if the first
      // differing live glyph is entirely outside BOTH identical clip boxes,
      // neither actual hover nor native title exposes either real public ID,
      // and all positive witnesses are healthy, is a residual sighted problem.
      // This intentionally does not re-qualify the original same-name bug.
      const qualified=authority&&actualPublicLabels&&identity.longPair.valid&&identity.longPair.sameClippedPrefix&&
        !aAlternative&&!bAlternative&&rows.A.titles.length===0&&rows.B.titles.length===0&&
        hoverA.titles.length===0&&hoverB.titles.length===0&&hoverA.popups.length===0&&hoverB.popups.length===0;
      const correct=authority&&identity.longPair.valid&&(identity.longPair.visibleDistinct||aAlternative&&bAlternative);
      results.push({mode:mode.id,authority,qualified,correct,visible,groupProof,shortControl,axMatches,geometryStable,
        actualDistinct,actualPublicLabels,aAlternative,bAlternative,hoverSafe,noQueryChange,boundary,
        identity:{...identity,forbidden:undefined},hoverA,hoverB,initial,final});
    }
  }finally{await ax.detach()}
  const complete=results.length===2&&results.every(x=>x.authority&&x.boundary);
  const boundarySafe=clean();
  return {passed:complete&&boundarySafe&&results.every(x=>x.correct),complete,boundarySafe,
    qualifiedVisualCollision:complete&&boundarySafe?results.filter(x=>x.qualified).map(x=>x.mode):[],
    excluded:results.filter(x=>!x.qualified&&!x.correct).map(x=>x.mode),results,
    outer:{raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"#555 already-distinct ordinary Home model filter labels: actual 390px viewport, first differing glyph range and clip geometry, visible hover/title fallback, exact same accepted synthetic read ledger. No actual service, selection, Apply, account, credential or write."};
}
