// Real Home rich metric explanation across accepted same-query reentry; strictly synthetic GET-only.
async (page, options={}) => {
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,entry="/__byok-api__/__fixture_bootstrap__";
  const marker="overview-metric-live-explanation-v3";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname===entry&&(!options.origin||options.origin===origin)&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m,marker),"Neutral exact loopback bootstrap");
  const modes=[{id:"pointer-change",owner:"pointer",next:8,target:true,dismiss:false},
    {id:"keyboard-change",owner:"keyboard",next:8,target:true,dismiss:false},
    {id:"pointer-unchanged",owner:"pointer",next:7,target:false,dismiss:false},
    {id:"keyboard-dismissed",owner:"keyboard",next:8,target:false,dismiss:true}];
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
  const now=Date.UTC(2026,11,18,12,0,0);
  await page.clock.setFixedTime(new Date(now));await page.setViewportSize({width:1440,height:900});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const region=page.getByRole("region",{name:"调用统计",exact:true});
  const detail=region.getByRole("button",{name:"按模型查看：LLM 调用",exact:true});
  const article=detail.locator("xpath=ancestor::article");
  const help=article.getByRole("button",{name:"查看说明",exact:true});
  const card=n=>detail.getByText(String(n),{exact:true});
  const tooltip=page.getByRole("tooltip");
  const ax=await page.context().newCDPSession(page);
  const readAX=async()=>{
    const remote=await ax.send("Runtime.evaluate",{expression:"window.overviewMetricTooltipFixture.targetNode",returnByValue:false});
    if(!remote.result.objectId)return null;
    const objectId=remote.result.objectId;
    try{
      const {node}=await ax.send("DOM.describeNode",{objectId});
      const {nodes}=await ax.send("Accessibility.getPartialAXTree",{backendNodeId:node.backendNodeId,fetchRelatives:false});
      const found=nodes.find(n=>n.backendDOMNodeId===node.backendNodeId&&n.role?.value==="button");
      return found?{backendId:node.backendNodeId,role:found.role.value,name:found.name?.value??"",description:found.description?.value??""}:null;
    }finally{await ax.send("Runtime.releaseObject",{objectId})}
  };
  const activate=async(locator,from,to)=>{
    check(await locator.count()===1&&await locator.isVisible(),"Unique visible authorized navigation or hourly preset");
    const point=await locator.evaluate((el,{from,to})=>{
      const f=window.overviewMetricTooltipFixture,r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      if(f.stage!==from||f.allowed!==null||el.disabled||!el.isConnected||!el.contains(document.elementFromPoint(x,y)))
        throw Error("Cannot arm exact current navigation/preset node");
      f.allowed={el,from,to};return {x,y};
    },{from,to});
    await page.mouse.click(point.x,point.y);await frames();
    check(await page.evaluate(to=>window.overviewMetricTooltipFixture.stage===to&&window.overviewMetricTooltipFixture.allowed===null,to),
      "Exact trusted click reached current expected node");
  };
  const ledgers=()=>page.evaluate(()=>{
    const f=window.overviewMetricTooltipFixture;
    return {stage:f.stage,mode:f.mode.id,hourQuery:f.hourQuery,denied:f.denied.slice(),blocked:f.blocked.slice(),
      fetchAssigned:f.fetchAssigned,openCalls:f.openCalls,clipboardCalls:f.clipboardCalls,fileCalls:f.fileCalls,submits:f.submits,
      clicks:f.clicks.slice(),keys:f.keys.slice(),events:f.events.slice(),held:Boolean(f.held),heldNumber:f.heldNumber,
      receipts:f.receipts.map(r=>({number:r.number,path:r.path,query:r.query,stage:r.stage,status:r.response.status,held:r.held,
        released:r.released,consumed:r.response.bodyUsed,count:r.count,seriesLength:r.seriesLength,granularity:r.granularity,groupCount:r.groupCount,
        tokens:r.tokens,seriesTokens:r.seriesTokens,firstBucket:r.firstBucket,lastBucket:r.lastBucket}))};
  });
  const sample=async(label)=>{
    const ui=await page.evaluate(label=>{
      const f=window.overviewMetricTooltipFixture,t=f.targetNode,d=f.detailNode;
      const visible=e=>!!e&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&
        getComputedStyle(e).display!=="none"&&!e.closest('[hidden],[inert],[aria-hidden="true"]');
      const rect=e=>{if(!e)return null;const r=e.getBoundingClientRect();return [r.left,r.top,r.right,r.bottom]};
      const containedHit=(host,r)=>{if(!host||!r)return false;const x=(r[0]+r[2])/2,y=(r[1]+r[3])/2;
        return r[2]>r[0]&&r[3]>r[1]&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&host.contains(document.elementFromPoint(x,y))};
      const tipNodes=[...document.querySelectorAll('body > [role="tooltip"]')].filter(visible);
      const id=t?.getAttribute("aria-describedby"),desc=id&&document.getElementById(id);
      const popup=id&&document.getElementById(id+"-popup"),value=d?.querySelector('[class*="_value_"]');
      const totalLine=e=>{
        if(!visible(e))return null;
        const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);
        for(let node=walker.nextNode();node;node=walker.nextNode()){
          const match=/总调用：([78])(?:\n|$)/.exec(node.textContent);
          if(!match)continue;
          const range=document.createRange();range.setStart(node,match.index);range.setEnd(node,match.index+match[0].trimEnd().length);
          const r=range.getBoundingClientRect(),p=e.getBoundingClientRect();
          return {value:Number(match[1]),visible:containedHit(e,[r.left,r.top,r.right,r.bottom])&&
            r.top>=p.top-1&&r.bottom<=p.bottom+1&&r.left>=p.left-1&&r.right<=p.right+1,rect:[r.left,r.top,r.right,r.bottom]};
        }
        return null;
      };
      return {label,route:location.hash,stage:f.stage,documentVisible:document.visibilityState,
        targetConnected:!!t?.isConnected&&t===d?.closest("article")?.querySelector('button[aria-describedby]'),
        detailConnected:!!d?.isConnected,descId:id,descText:desc?.textContent??null,descHidden:!!desc?.hidden,
        targetVisible:visible(t),targetHit:containedHit(t,rect(t)),valueVisible:visible(value)&&containedHit(value,rect(value)),
        card:value?.textContent?.trim()??null,focus:t===document.activeElement,focusVisible:t?.matches(":focus-visible")??false,
        hover:t?.matches(":hover")??false,sameFocus:f.originalActive===document.activeElement,
        activeTag:document.activeElement?.tagName??null,tooltipCount:tipNodes.length,
        ownPopup:!!popup&&tipNodes.includes(popup),popupId:popup?.id??null,popupText:visible(popup)?popup.textContent:null,
        samePopup:!!popup&&popup===f.originalPopup,popupHit:containedHit(popup,rect(popup)),
        popupFullyVisible:visible(popup)&&popup.scrollHeight<=popup.clientHeight+2&&!!rect(popup)&&
          rect(popup)[0]>=0&&rect(popup)[1]>=0&&rect(popup)[2]<=innerWidth+1&&rect(popup)[3]<=innerHeight+1,
        totalLine:totalLine(popup),targetEvents:f.events.slice(),keys:f.keys.slice()};
    },label);
    return {...ui,ax:await readAX()};
  };
  const numberText=(value,n)=>typeof value==="string"&&new RegExp("总调用："+n+"(?:\\s|$)").test(value)&&
    new RegExp("成功调用："+n+"(?:\\s|$)").test(value)&&new RegExp("异常调用：0(?:\\s|$)").test(value);
  const current=(a,n)=>a.route==="#/"&&a.stage==="reentry"&&a.documentVisible==="visible"&&a.targetConnected&&a.detailConnected&&
    a.targetVisible&&a.valueVisible&&a.card===String(n)&&a.descHidden&&numberText(a.descText,n)&&
    a.ax?.role==="button"&&a.ax.name==="查看说明"&&numberText(a.ax.description,n);
  const owner=(a,m)=>m.owner==="pointer"?a.hover&&a.sameFocus:a.focus&&a.focusVisible;
  const sameOwner=(a,b,m)=>owner(a,m)&&a.ax?.backendId===b.ax?.backendId&&a.descId===b.descId&&
    eq(a.targetEvents,b.targetEvents)&&eq(a.keys,b.keys);
  const popupShows=(a,n)=>a.tooltipCount===1&&a.ownPopup&&a.samePopup&&a.popupHit&&a.popupFullyVisible&&
    a.totalLine?.visible&&a.totalLine.value===n&&numberText(a.popupText,n);
  const hidden=a=>!a.ownPopup&&a.tooltipCount===0;
  await page.addInitScript(({origin,marker,modes,now})=>{
    const path=new URL(location.href),mode=modes.find(m=>m.id===path.searchParams.get("metricHelpMode"));
    if(path.origin!==origin||path.pathname!=="/__byok-api__/demo/index.html"||!mode)return;
    if(path.hash!=="#/"||path.searchParams.get("locale")!=="zh-CN"||path.searchParams.get("theme")!=="default-dark"||
      [...path.searchParams].length!==3||window.overviewMetricTooltipFixture||"__TAURI_INTERNALS__" in window)
      throw Error("Fresh exact synthetic app boot required");
    localStorage.setItem("cursor-byok.locale","zh-CN");
    const f=window.overviewMetricTooltipFixture={mode,stage:"initial",allowed:null,hourQuery:null,held:null,heldNumber:null,
      fetchAssigned:0,receipts:[],denied:[],blocked:[],clicks:[],keys:[],events:[],targetNode:null,detailNode:null,
      originalPopup:null,originalActive:null,openCalls:0,clipboardCalls:0,fileCalls:0,submits:0};
    // Eight legal, same-group historical local provider_llm records. The
    // initial eighth call is running with unknown usage; it completes during
    // the cached route visit. server/store/overview/tests.rs explicitly allows
    // a historic model with no model_configs row (migration 0007 removes FK).
    // Canonical ordinary configuration ID is 16 hex digits (configuration.rs
    // hex::encode(&digest[..8])). The final receipt's eighth call completes
    // at frozen now after 120 seconds, not before the old running snapshot.
    // The fictitious invalid-domain URL is inert DTO data, never requested.
    const model={model_hash:"37be01aa9d42c018",model_id:"synthetic-history",display_name:"Synthetic historical model",
      provider_type:"openai-responses",provider_url:"https://fixture.invalid/v1"};
    const minute=60000,hour=60*minute,day=24*hour;
    const calls=count=>Array.from({length:8},(_,i)=>{
      const completed=i<count;
      return {alias:null,call_kind:"provider_llm",route:"local_byok",call_id:"fixture-call-"+(i+1),
        run_id:"fixture-"+(i+1),conversation_id:"fixture-"+(i+1),provider_call_index:0,
        ...model,request_type:"openai-responses",request_url:"https://fixture.invalid/v1/responses",
        reasoning_effort:null,fast:null,status:completed?"completed":"running",finish_reason:completed?"stop":null,
        created_at_ms:now-(9-i)*minute,ttfb_ms:completed?(i===7?119900:100):null,ttft_ms:null,ttfr_ms:null,
        duration_ms:completed?(i===7?120000:200):null,
        input_tokens:completed?10:null,output_tokens:completed?5:null,total_tokens:completed?15:null,
        cache_read_tokens:completed?0:null,cache_write_tokens:completed?0:null,reasoning_tokens:null,
        message_count:1,tool_count:0,http_status:completed?200:null,error_kind:null,error_message:null,detailed:true};
    }).reverse();
    const metrics=rows=>{
      const n=rows.filter(r=>r.status!=="running").length,successful=rows.filter(r=>r.status==="completed").length;
      const input=rows.reduce((sum,c)=>sum+(c.input_tokens??0),0),output=rows.reduce((sum,c)=>sum+(c.output_tokens??0),0);
      return {llm_calls:n,successful_calls:successful,failed_calls:n-successful,token_usage:input+output,prompt_tokens:input,
        input_tokens:input,cache_read_tokens:0,cache_write_tokens:0,output_tokens:output};
    };
    const overview=(params,count)=>{
      const keys=[...params.keys()],filtered=params.has("start_ms")||params.has("end_ms");
      let bucket=day,start=Math.floor(now/day)*day-364*day,n=365,selected=calls(count);
      if(filtered){
        const a=Number(params.get("start_ms")),b=Number(params.get("end_ms"));
        if(!params.has("start_ms")||!params.has("end_ms")||!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a>=b||
          (keys.length!==2&&keys.length!==3)||new Set(keys).size!==keys.length||
          !keys.every(k=>["start_ms","end_ms","bucket_ms"].includes(k)))throw Error("Invalid synthetic overview query");
        bucket=params.has("bucket_ms")?Number(params.get("bucket_ms")):b-a<=hour?minute:b-a<=60*hour?hour:day;
        if(!Number.isSafeInteger(bucket)||bucket<minute)throw Error("Illegal bucket");
        for(;;){
          start=Math.floor(a/bucket)*bucket;n=Math.floor((b-1)/bucket)-Math.floor(a/bucket)+1;
          if(n<=1440)break;bucket*=2;
        }
        selected=selected.filter(c=>c.created_at_ms>=a&&c.created_at_ms<b);
      }else if(keys.length)throw Error("Unexpected nonempty aggregate query");
      const m=metrics(selected);
      const series=Array.from({length:n},(_,i)=>({bucket_start_ms:start+i*bucket,input_tokens:0,
        cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}));
      for(const c of selected){
        const index=Math.floor((c.created_at_ms-start)/bucket);
        if(index>=0&&index<series.length){series[index].input_tokens+=c.input_tokens??0;series[index].output_tokens+=c.output_tokens??0}
      }
      return {metrics:m,model_usage:selected.length?[{...model,metrics:m}]:[],
        token_usage_granularity:bucket<hour?"minute":bucket<day?"hour":"day",token_usage_series:series};
    };
    const globalPricing={input_per_million:5,output_per_million:25,cache_read_per_million:0.5,cache_write_per_million:6.25};
    const settings={
      "/settings/observability":{detailed:false},"/settings/ports":{proxy_port:32000,service_port:32001},
      "/settings/token-pricing":{global:globalPricing,models:[]},"/settings/model-pricing":[],
      "/settings/proxy":{mode:"default",address:"",auth_enabled:false,username:"",has_password:false},
      "/settings/tab":{mode:"public",address:""},"/settings/app-api":{enabled:false,auth_required:false,auth_method:"bearer",has_api_key:false},
      "/settings/external-api":{enabled:false,api_key:""},"/settings/image-generation":{enabled:false,output_directory:"assets",keep_originals:false},
      "/settings/cheaper-explore":false,"/settings/compaction":{auto_compaction_prompt_file:"",auto_compaction_timeout_secs:180,
        auto_compaction_output_tokens:16384,auto_compaction_reserve_tokens:null},
      "/settings/compaction/prompt-files":{directory:"fixture-only",files:[]},"/settings/cursor-prompts":{
        settings:{enabled:false,common_prefix:"",modes:{}},defaults:Object.fromEntries(["agent","ask","plan","debug","multitask","subagent","compaction"].map(x=>[x,"Fixture prompt"])),max_document_bytes:65536},
      "/settings/commit":{model_id:"",prompt:"",prompt_locale:"zh-CN",default_prompt:"编写简洁的提交说明。"},
      "/settings/desktop":{silent_start:false,show_dock_icon:true},"/settings/theme":"default-dark"};
    const staticReads={...settings,"/aliases/metrics":[],"/aliases":[],"/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,
      authorization_seconds:600,connect_timeout_seconds:30,first_token_timeout_seconds:60},"/models":[],
      "/harness/cursor/status":{platform:"linux",ca:"ready",configured_models:0,enabled_models:0,integration:"disabled",
        settings_applied:false,proxy_url:null,ca_install_command:"[Fixture-only marker; not executable]"},
      "/plugins/runtime":{state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null},
      "/plugins":[],"/channels":{channels:[],selection:{mode:"all"}}};
    const prefix="/__byok-api__/api",deny=(m,u,reason)=>{
      f.denied.push({m,path:u.pathname,reason});return Promise.resolve(Response.json({message:"Unexpected fixture read/action denied"},{status:403}));
    };
    f.fetch=(input,init)=>{
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(m!=="GET"||u.origin!==origin||init?.body!=null||(input instanceof Request&&input.body!==null)||
        !u.pathname.startsWith(prefix+"/")||f.fetchAssigned!==1)return deny(m,u,"nonfixture transport");
      const p=u.pathname.slice(prefix.length),count=f.stage==="reentry"?mode.next:7;
      let payload,hold=false;
      if(p==="/overview"){
        try{payload=overview(u.searchParams,count)}catch(e){return deny(m,u,String(e))}
        const isRange=u.searchParams.has("start_ms")&&!u.searchParams.has("bucket_ms");
        const hourly=isRange&&Number(u.searchParams.get("start_ms"))===now-hour&&Number(u.searchParams.get("end_ms"))===now;
        if(f.stage==="hour"&&hourly){
          if(f.hourQuery!==null)return deny(m,u,"Unexpected duplicate initial hourly range");f.hourQuery=u.search;
        }
        if(f.stage==="reentry"&&isRange){
          if(!hourly||u.search!==f.hourQuery||f.heldNumber!==null)return deny(m,u,"Expected exactly one held reentry of unchanged hourly range");
          hold=true;
        }
      }else if(p==="/llm-calls"&&u.search==="?limit=200")payload=calls(count);
      else if(p==="/settings/storage/statistics"&&!u.search)payload={call_count:8,trace_count:8};
      else if(!u.search&&Object.hasOwn(staticReads,p))payload=staticReads[p];
      else return deny(m,u,"Unlisted path/query");
      const response=Response.json(payload);
      const r={number:f.receipts.length+1,path:p,query:u.search,stage:f.stage,response,held:hold,released:!hold,
        count:p==="/overview"?payload.metrics.llm_calls:null,seriesLength:p==="/overview"?payload.token_usage_series.length:null,
        granularity:p==="/overview"?payload.token_usage_granularity:null,groupCount:p==="/overview"?payload.model_usage.length:null,
        tokens:p==="/overview"?payload.metrics.token_usage:null,seriesTokens:p==="/overview"?payload.token_usage_series.reduce((sum,b)=>
          sum+b.input_tokens+b.cache_read_tokens+b.cache_write_tokens+b.output_tokens,0):null,
        firstBucket:p==="/overview"?payload.token_usage_series[0]?.bucket_start_ms:null,
        lastBucket:p==="/overview"?payload.token_usage_series.at(-1)?.bucket_start_ms:null};
      f.receipts.push(r);if(!hold)return Promise.resolve(response);
      f.heldNumber=r.number;
      return new Promise(resolve=>{f.held=()=>{if(r.released)throw Error("Already released");r.released=true;f.held=null;resolve(response)}});
    };
    Object.defineProperty(window,"fetch",{configurable:false,get:()=>f.fetch,set:next=>{
      f.fetchAssigned++;if(typeof next!=="function"||f.fetchAssigned!==1||f.receipts.length)f.blocked.push("fetch replacement");
    }});
    const stop=(e,why)=>{f.blocked.push({type:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    const allowed=e=>e.isTrusted&&f.allowed?.el?.contains(e.target)&&f.allowed.el.isConnected&&f.stage===f.allowed.from;
    for(const type of ["pointerdown","pointerup"])document.addEventListener(type,e=>{
      if(!allowed(e)||e.pointerType!=="mouse"||e.button!==0)stop(e,"Only the armed exact navigation/hourly preset");
    },true);
    document.addEventListener("click",e=>{
      if(!allowed(e)||e.detail<=0)return stop(e,"Unexpected activation");
      const {from,to}=f.allowed;f.clicks.push({from,to,trusted:e.isTrusted,detail:e.detail});f.stage=to;f.allowed=null;
    },true);
    document.addEventListener("keydown",e=>{
      if(!e.isTrusted||f.stage!=="reentry"||!f.targetNode||!(e.key==="Tab"||e.key==="Escape")||
        e.altKey||e.ctrlKey||e.metaKey||(e.key==="Escape"&&e.shiftKey))return stop(e,"Only real Tab/Escape in the owner case");
      f.keys.push({key:e.key,shift:e.shiftKey,trusted:e.isTrusted});
    },true);
    for(const type of ["pointerover","pointerout","focusin","focusout"])document.addEventListener(type,e=>{
      const t=f.targetNode;if(t&&t.contains(e.target)&&!t.contains(e.relatedTarget))f.events.push({type,trusted:e.isTrusted});
    },true);
    for(const type of ["wheel","beforeinput","input","change","copy","cut","paste"])document.addEventListener(type,e=>stop(e,"No edit/scroll/clipboard action"),{capture:true,passive:false});
    document.addEventListener("submit",e=>{f.submits++;stop(e,"submit")},true);
    window.open=()=>{f.openCalls++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{f.clipboardCalls++;throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])Object.defineProperty(window,k,{configurable:true,value:async()=>{f.fileCalls++;throw Error("No file picker")}});
    const click=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){f.fileCalls++;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){f.fileCalls++;return}return picker.apply(this,args)};
  },{origin,marker,modes,now});
  const results=[];
  try{
    for(const mode of modes){
      await page.goto(origin+entry+"?scene="+mode.id,{waitUntil:"domcontentloaded"});
      check(await page.evaluate(({marker,id})=>document.documentElement.dataset.fixtureBootstrap===marker&&new URL(location.href).searchParams.get("scene")===id&&
        !document.getElementById("root")&&!window.overviewMetricTooltipFixture&&!("__TAURI_INTERNALS__" in window),{marker,id:mode.id}),"Fresh neutral scene");
      await page.goto(origin+"/__byok-api__/demo/index.html?locale=zh-CN&theme=default-dark&metricHelpMode="+mode.id+"#/",{waitUntil:"domcontentloaded"});
      await card(7).waitFor({state:"visible"});
      await page.waitForFunction(async()=>{const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        const f=window.overviewMetricTooltipFixture;return !appStore.getSnapshot().busy&&f?.fetchAssigned===1&&f.receipts.every(r=>r.response.bodyUsed)});
      await frames();await page.waitForTimeout(350);await card(7).waitFor({state:"visible"});
      await activate(page.getByRole("button",{name:"近1小时",exact:true}),"initial","hour");
      await page.waitForFunction(()=>{const f=window.overviewMetricTooltipFixture;return f.hourQuery!==null&&f.receipts.some(r=>r.query===f.hourQuery&&r.response.bodyUsed)});
      await card(7).waitFor({state:"visible"});await frames();
      const confirmed=await ledgers(),hourRows=confirmed.receipts.filter(r=>r.query===confirmed.hourQuery);
      check(hourRows.length===1&&hourRows[0].count===7&&hourRows[0].groupCount===1&&hourRows[0].seriesLength===60&&hourRows[0].granularity==="minute"&&
        hourRows[0].tokens===105&&hourRows[0].seriesTokens===105&&hourRows[0].firstBucket===now-3600000&&hourRows[0].lastBucket===now-60000,
        "Legal exact hour has 60 minute buckets, one historical group, seven calls");
      await activate(page.getByRole("link",{name:"系统设置",exact:true}),"hour","away");
      await page.waitForURL(u=>u.hash==="#/settings");await page.getByRole("button",{name:"界面语言",exact:true}).waitFor({state:"visible"});
      await page.waitForTimeout(700);await frames();check(!await region.isVisible(),"Real cached Home exit");
      await activate(page.getByRole("link",{name:"数据概览",exact:true}),"away","reentry");
      await page.waitForURL(u=>u.hash==="#/");
      await page.waitForFunction(()=>{const f=window.overviewMetricTooltipFixture;return !!f.held&&f.receipts.filter(r=>r.query===f.hourQuery).length===2});
      await page.waitForTimeout(250);await frames();await card(7).waitFor({state:"visible"});
      check(await help.count()===1&&await help.isVisible(),"Real cached successful metric and unique explanation still visible during held read");
      await help.evaluate(el=>{const f=window.overviewMetricTooltipFixture;f.targetNode=el;f.detailNode=el.closest("article").querySelector('button[class*="_details_"]')});
      if(mode.owner==="pointer")await help.hover();
      else{
        for(let i=0;i<48&&!await help.evaluate(el=>document.activeElement===el);i++)await page.keyboard.press("Tab");
        check(await help.evaluate(el=>document.activeElement===el&&el.matches(":focus-visible")),"Actually reached metric explanation through native Tab");
      }
      await tooltip.waitFor({state:"visible"});await frames();
      await help.evaluate(el=>{const f=window.overviewMetricTooltipFixture;f.originalPopup=document.getElementById(el.getAttribute("aria-describedby")+"-popup");f.originalActive=document.activeElement});
      const pre=await sample("old-confirmed-held"),beforeWait=await ledgers();
      check(current(pre,7)&&owner(pre,mode)&&popupShows(pre,7)&&pre.popupText===pre.descText&&
        (mode.owner==="pointer"?pre.targetEvents.some(e=>e.type==="pointerover"&&e.trusted):
          pre.keys.some(e=>e.key==="Tab"&&e.trusted)&&pre.targetEvents.some(e=>e.type==="focusin"&&e.trusted)),
        "Old card, live visible tooltip, current AX description, same actual trusted owner");
      const initialHeld=beforeWait.receipts.filter(r=>r.held);
      check(initialHeld.length===1&&initialHeld[0].query===beforeWait.hourQuery&&!initialHeld[0].released&&!initialHeld[0].consumed&&
        initialHeld[0].count===mode.next&&initialHeld[0].seriesLength===60&&initialHeld[0].groupCount===1&&
        initialHeld[0].tokens===15*mode.next&&initialHeld[0].seriesTokens===15*mode.next,
        "Exactly one legitimate same query fresh in-memory body still held");
      if(mode.dismiss){await page.keyboard.press("Escape");await tooltip.waitFor({state:"hidden"});await frames()}
      const beforeReceipt=await sample("before-receipt");
      check(current(beforeReceipt,7)&&owner(beforeReceipt,mode)&&(mode.dismiss?hidden(beforeReceipt):popupShows(beforeReceipt,7)),
        "Original explanation owner/dismissal remains stable immediately before receipt");
      await page.evaluate(()=>window.overviewMetricTooltipFixture.held());
      await page.waitForFunction(()=>{const f=window.overviewMetricTooltipFixture;return !f.held&&f.receipts.find(r=>r.number===f.heldNumber)?.response.bodyUsed});
      await card(mode.next).waitFor({state:"visible"});await frames();
      const samples=[];
      for(const ms of [100,350,700]){await page.waitForTimeout(ms);await frames();samples.push(await sample("fresh+"+ms))}
      const finalLedger=await ledgers(),settled=finalLedger.receipts.find(r=>r.number===finalLedger.heldNumber);
      const safe=clean()&&finalLedger.fetchAssigned===1&&!finalLedger.held&&!finalLedger.denied.length&&!finalLedger.blocked.length&&
        !finalLedger.openCalls&&!finalLedger.clipboardCalls&&!finalLedger.fileCalls&&!finalLedger.submits&&
        eq(finalLedger.clicks.map(c=>[c.from,c.to,c.trusted]),[["initial","hour",true],["hour","away",true],["away","reentry",true]])&&
        finalLedger.clicks.every(c=>c.detail>0)&&finalLedger.keys.every(k=>k.trusted)&&finalLedger.receipts.every(r=>r.status===200&&r.released&&r.consumed)&&
        finalLedger.receipts.filter(r=>r.query===finalLedger.hourQuery).length===2&&settled?.query===confirmed.hourQuery&&
        settled?.count===mode.next&&settled?.seriesLength===60&&settled?.granularity==="minute"&&settled?.groupCount===1&&
        settled?.tokens===15*mode.next&&settled?.seriesTokens===15*mode.next&&settled?.firstBucket===now-3600000&&settled?.lastBucket===now-60000&&
        finalLedger.receipts.filter(r=>r.path==="/overview").every(r=>r.tokens===r.seriesTokens&&r.groupCount===1)&&
        finalLedger.receipts.some(r=>r.path==="/overview"&&r.query.includes("bucket_ms=86400000"))&&
        finalLedger.receipts.filter(r=>r.path==="/overview"&&r.query.includes("bucket_ms=86400000")).every(r=>r.seriesLength===365&&r.granularity==="day");
      const authority=safe&&samples.every(a=>current(a,mode.next)&&a.ax?.backendId===pre.ax?.backendId&&a.descId===pre.descId);
      const unchangedOwner=authority&&samples.every(a=>sameOwner(a,beforeReceipt,mode));
      const stale=mode.target&&unchangedOwner&&samples.every(a=>popupShows(a,7)&&a.popupText!==a.descText);
      const live=unchangedOwner&&samples.every(a=>popupShows(a,mode.next)&&a.popupText===a.descText);
      const naturallyDismissed=authority&&samples.every(hidden);
      // A product fix must keep the user's current visible explanation live;
      // natural retirement remains a non-qualifying observation, not a green fix.
      const correct=mode.dismiss?unchangedOwner&&naturallyDismissed:live;
      const excluded=mode.target&&!stale&&!correct;
      check(safe,"No unexpected transport, actions or malformed authority");
      // A normal Escape after the observation must not move the focused explanation
      // or trigger another read. The pre-dismissed control already used its Escape.
      if(!mode.dismiss){await page.keyboard.press("Escape");await tooltip.waitFor({state:"hidden"});await frames()}
      const escape=await sample("escape"),end=await ledgers();
      const escapeSafe=hidden(escape)&&end.receipts.length===finalLedger.receipts.length&&
        !end.denied.length&&!end.blocked.length&&clean()&&(mode.owner!=="keyboard"||escape.focus);
      results.push({mode:mode.id,target:mode.target,authority,unchangedOwner,qualifiedStale:stale,live,naturallyDismissed,
        correct:correct&&escapeSafe,excluded,escapeSafe,pre,beforeReceipt,samples,escape,initialHeld,confirmed,beforeWait,finalLedger,end});
    }
  }finally{await ax.detach()}
  const controls=results.filter(r=>!r.target),targets=results.filter(r=>r.target);
  const complete=results.length===4&&controls.length===2&&targets.length===2&&results.every(r=>r.authority&&r.escapeSafe);
  const controlsHealthy=complete&&controls.every(r=>r.correct);
  const boundarySafe=clean();
  return {passed:complete&&controlsHealthy&&boundarySafe&&targets.every(r=>r.correct),complete,controlsHealthy,boundarySafe,
    qualifiedStale:complete&&controlsHealthy&&boundarySafe?targets.filter(r=>r.qualifiedStale).map(r=>r.mode):[],
    excluded:targets.filter(r=>r.excluded||!r.authority).map(r=>r.mode),results,
    outer:{raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"Real Home cached success, Settings and same query reentry, exact old and current metric/AX, direct rich InfoTooltip; synthetic GET-only, no actual service, provider, account, CA, settings or other mutation."};
}