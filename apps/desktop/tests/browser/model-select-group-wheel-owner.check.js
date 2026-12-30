async function(page,options={}){
  const check=(ok,msg,d)=>{if(!ok)throw Error("Fixture precondition: "+msg+(d===undefined?"":": "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,marker="model-select-group-wheel-owner-v3";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    (!options.origin||options.origin===origin)&&await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&
    !window.groupWheelAudit&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral loopback bootstrap");
  const now=Date.UTC(2026,11,18,12,0,0);
  const modes=[
    {id:"group-first-wheel-down",target:true,owner:"group",group:1,delta:5000,evict:true},
    {id:"group-last-wheel-up",target:true,owner:"group",group:8,delta:-5000,evict:true},
    {id:"group-retained-small-wheel",target:false,owner:"group",group:1,delta:3,evict:false},
    {id:"option-wheel-eviction",target:false,owner:"option",group:1,delta:5000,evict:true},
    {id:"intentional-footer-departure",target:false,owner:"footer",group:1,delta:5000,evict:true}
  ];
  const raw=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const routeGuard=route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET"||req.postData()!==null||(!["data:","blob:"].includes(u.protocol)&&
      (u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      raw.push([m,u.pathname,u.origin!==origin]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    requestfailed:r=>requestFailures.push([r.method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",routeGuard);await page.route("**/*",routeGuard);
  await page.setViewportSize({width:1440,height:900});await page.clock.setFixedTime(new Date(now));
  const cleanOuter=()=>[raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(a=>!a.length);
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
  const dialog=page.getByRole("dialog",{name:"自定义概览筛选",exact:true});
  const trigger=dialog.getByRole("button",{name:"筛选项：模型，全部",exact:true});
  const list=page.getByRole("listbox",{name:"模型",exact:true});
  const custom=page.getByRole("button",{name:"自定义",exact:true});
  const modelName=n=>"Fictional model "+String(n).padStart(2,"0");
  const groupName=n=>"Fictional group "+String(n).padStart(2,"0");
  const results=[];
  try{
    await page.addInitScript(({origin,now,modes})=>{
      if(window!==window.top)return;
      const u=new URL(location.href),mode=modes.find(m=>m.id===u.searchParams.get("groupWheelMode"));
      if(u.origin!==origin||u.pathname!=="/__byok-api__/demo/index.html"||!mode)return;
      if(u.hash!=="#/"||u.searchParams.get("locale")!=="zh-CN"||u.searchParams.get("theme")!=="default-dark"||
        [...u.searchParams].length!==3||"__TAURI_INTERNALS__" in window||window.groupWheelAudit)throw Error("Nonfresh or non-synthetic document");
      localStorage.setItem("cursor-byok.locale","zh-CN");
      const a=window.groupWheelAudit={mode,documentRef:document,models:[],receipts:[],fetchAssigned:0,denied:[],blocked:[],
        keys:[],keyups:[],clicks:[],wheels:[],privileged:0,inputs:0,submits:0,armed:null,wheelArmed:false,
        custom:null,trigger:null,list:null,portal:null,viewport:null,source:null,sourceRow:null,departed:null,dialog:null};
      // Exact ordinary model DTO and canonical 16-hex model hash from the
      // already validated Home filter fixture. No real model or credentials.
      const ready=(async()=>{
        for(let i=0;i<64;i++){
          const num=String(i+1).padStart(2,"0"),group=String(1+Math.trunc(i/8)).padStart(2,"0");
          const m={sort_order:i+1,display_name:"Fictional model "+num,group_name:"Fictional group "+group,type:"openai",
            base_url:"https://group-wheel-"+num+".invalid/v1/responses",use_full_url:true,api_key:"fictional-never-use-"+num,
            tooltip_data:"Fictional local model",model_id:"fixture-model-"+num,reasoning_effort:null,openai_endpoint:"/v1/responses",
            openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,strip_images:false,custom_headers:{},
            anthropic_extra_params_enabled:false,anthropic_extra_params:{},context_window_tokens:null,max_completion_tokens:null,
            anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,system_prompt_enabled:false,system_prompt:"",
            system_prompt_position:"before",created_at_ms:now-2*86400000+i,updated_at_ms:now-2*86400000+i};
          const raw=new TextEncoder().encode([new URL(m.base_url).href,m.model_id,m.api_key,m.display_name,m.openai_endpoint].join("\n"));
          const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",raw));
          m.model_hash=Array.from(bytes.slice(0,8),x=>x.toString(16).padStart(2,"0")).join("");
          a.models.push(m);
        }
        if(a.models.length!==64||new Set(a.models.map(m=>m.model_hash)).size!==64||a.models.some(m=>!/^[0-9a-f]{16}$/.test(m.model_hash)))
          throw Error("Invalid independent fictional model roster");
      })();
      const minute=60000,hour=60*minute,day=24*hour;
      const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0};
      const overview=q=>{
        const keys=[...q.keys()],filtered=q.has("start_ms")||q.has("end_ms");
        if(keys.some(k=>!["start_ms","end_ms","bucket_ms"].includes(k))||new Set(keys).size!==keys.length)throw Error("No applied model filter permitted");
        let start=Math.floor(now/day)*day-364*day,n=365,bucket=day,kind="global",begin=null,end=null;
        if(filtered){
          begin=Number(q.get("start_ms"));end=Number(q.get("end_ms"));
          if(!q.has("start_ms")||!q.has("end_ms")||!Number.isSafeInteger(begin)||!Number.isSafeInteger(end)||begin>=end)throw Error("Unexpected range");
          kind=q.has("bucket_ms")?"annual":"range";
          bucket=kind==="annual"?Number(q.get("bucket_ms")):end-begin<=hour?minute:end-begin<=60*hour?hour:day;
          if(!Number.isSafeInteger(bucket)||bucket<minute||kind==="annual"&&bucket!==day)throw Error("Unexpected granularity");
          for(;;){start=Math.floor(begin/bucket)*bucket;n=Math.floor((end-1)/bucket)-Math.floor(begin/bucket)+1;if(n<=1440)break;bucket*=2}
        }else if(keys.length)throw Error("Unexpected aggregate query");
        return {payload:{metrics,model_usage:[],token_usage_granularity:bucket<hour?"minute":bucket<day?"hour":"day",
          token_usage_series:Array.from({length:n},(_,i)=>({bucket_start_ms:start+i*bucket,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}))},
          kind,begin,end};
      };
      const staticReads={"/aliases/metrics":[],"/aliases":[],"/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,
        connect_timeout_seconds:30,first_token_timeout_seconds:60},"/settings/observability":{detailed:false},
        "/settings/ports":{proxy_port:32000,service_port:32001},"/settings/token-pricing":{global:{input_per_million:5,output_per_million:25,
          cache_read_per_million:0.5,cache_write_per_million:6.25},models:[]},"/harness/cursor/status":{platform:"linux",ca:"ready",
          configured_models:64,enabled_models:64,integration:"disabled",settings_applied:false,proxy_url:null,ca_install_command:"Fictional fixture only"},
        "/plugins/runtime":{state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null},
        "/channels":{channels:[],selection:{mode:"all"}},"/plugins":[]};
      const root="/__byok-api__/api",deny=(m,u,why)=>{a.denied.push([m,u.pathname,why]);return Promise.resolve(Response.json({message:"Synthetic GET-only boundary"},{status:403}))};
      const fake=async(input,init)=>{
        const url=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href),
          method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(method!=="GET"||url.origin!==origin||init?.body!=null||(input instanceof Request&&input.body!==null)||
          !url.pathname.startsWith(root+"/")||a.fetchAssigned!==1)return deny(method,url,"nonfixture transport");
        await ready;
        const path=url.pathname.slice(root.length);let payload,kind=null,begin=null,end=null;
        if(path==="/overview"){
          try{({payload,kind,begin,end}=overview(url.searchParams))}catch(e){return deny(method,url,String(e))}
        }else if(path==="/models"&&!url.search)payload=a.models;
        else if(path==="/llm-calls"&&url.search==="?limit=200")payload=[];
        else if(!url.search&&Object.hasOwn(staticReads,path))payload=staticReads[path];
        else return deny(method,url,"unlisted read");
        const response=Response.json(payload),r={path,kind,query:url.search,begin,end,status:200,parseCount:0,consumed:false,response};
        a.receipts.push(r);
        for(const k of ["json","text"]){const original=response[k].bind(response);response[k]=async(...args)=>{
          r.parseCount++;const value=await original(...args);r.parsed=k;r.consumed=response.bodyUsed;return value;
        }}
        return response;
      };
      Object.defineProperty(window,"fetch",{configurable:false,get:()=>fake,set:f=>{
        a.fetchAssigned++;if(typeof f!=="function"||a.fetchAssigned!==1||a.receipts.length)a.blocked.push("Unexpected demo assignment");
      }});
      const block=(e,why)=>{a.blocked.push([e.type,why,e.isTrusted]);e.preventDefault();e.stopImmediatePropagation()};
      const focused=()=>{
        const x=document.activeElement,label=x?.closest?.("label"),role=x?.getAttribute?.("role");
        return {body:x===document.body,doc:document.hasFocus(),tag:x?.tagName??null,role,name:x?.getAttribute?.("aria-label")??null,
          text:label?.textContent.trim()??x?.textContent?.trim()?.slice(0,120)??null,sameCustom:x===a.custom,sameTrigger:x===a.trigger,
          inPortal:!!a.portal?.contains(x),inList:!!a.list?.contains(x),sameSource:x===a.source,sameDeparted:x===a.departed,
          focusVisible:x?.matches?.(":focus-visible")===true};
      };
      for(const type of ["pointerdown","pointerup","dblclick","auxclick","contextmenu","copy","cut","paste"])
        document.addEventListener(type,e=>block(e,"No pointer activation or clipboard"),true);
      document.addEventListener("click",e=>{
        const expected=a.armed==="custom"?a.custom:a.armed==="picker"?a.trigger:null;
        if(!expected?.isConnected||!expected.contains(e.target)||!e.isTrusted||e.detail!==0)return block(e,"Only exact trusted keyboard opening");
        a.clicks.push({action:a.armed,trusted:true,detail:e.detail});a.armed=null;
      },true);
      document.addEventListener("keydown",e=>{
        const active=focused();a.keys.push({key:e.key,shift:e.shiftKey,trusted:e.isTrusted,active});
        if(!e.isTrusted||!active.doc||e.altKey||e.ctrlKey||e.metaKey)return block(e,"Untrusted/extraneous key");
        if(e.key==="Enter"&&!e.shiftKey&&((a.armed==="custom"&&active.sameCustom)||(a.armed==="picker"&&active.sameTrigger)))return;
        if(e.key==="Escape"&&!e.shiftKey&&(active.body||active.inPortal||active.sameTrigger))return;
        if(e.key==="End"&&!e.shiftKey&&active.inList&&active.role==="option")return;
        if((e.key==="Tab"||e.key==="Shift")&&active.inPortal)return;
        block(e,"Only authorized open/navigate/dismiss; never select/apply");
      },true);
      document.addEventListener("keyup",e=>a.keyups.push({key:e.key,shift:e.shiftKey,trusted:e.isTrusted,active:focused()}),true);
      document.addEventListener("wheel",e=>{
        if(!a.wheelArmed||!e.isTrusted||!a.viewport?.contains(e.target)||e.ctrlKey||e.deltaX!==0||
          Math.sign(e.deltaY)!==Math.sign(mode.delta))return block(e,"Only authorized native scroll inside actual virtual viewport");
        a.wheels.push({trusted:true,delta:e.deltaY,mode:e.deltaMode,targetInViewport:true});
      },{capture:true,passive:false});
      for(const type of ["beforeinput","input","change"])document.addEventListener(type,e=>{a.inputs++;block(e,"No selection/input")},true);
      document.addEventListener("submit",e=>{a.submits++;block(e,"No submit")},true);
      const refuse=()=>{a.privileged++;throw Error("No real privileged operation")};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:refuse,readText:refuse,write:refuse,writeText:refuse}});
      window.open=refuse;
      for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])if(typeof window[k]==="function")window[k]=refuse;
      const click=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file")return refuse();return click.apply(this,args)};
      const picker=HTMLInputElement.prototype.showPicker;if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
        if(this.type==="file")return refuse();return picker.apply(this,args)};
    },{origin,now,modes});
    const audit=()=>page.evaluate(async()=>{
      const a=window.groupWheelAudit,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
      return {mode:a.mode.id,route:location.hash,fetchAssigned:a.fetchAssigned,denied:a.denied,blocked:a.blocked,
        receipts:a.receipts.map(({response,...r})=>({...r,bodyUsed:response.bodyUsed})),keys:a.keys,keyups:a.keyups,clicks:a.clicks,wheels:a.wheels,
        privileged:a.privileged,inputs:a.inputs,submits:a.submits,armed:a.armed,wheelArmed:a.wheelArmed,
        authority:{roster:s.models.length===64&&a.models.every(m=>s.models.some(x=>x.model_hash===m.model_hash&&x.model_id===m.model_id&&
          x.display_name===m.display_name&&x.group_name===m.group_name)),models:s.models.length,groups:new Set(s.models.map(m=>m.group_name)).size,
          busy:s.busy,error:s.error,aliases:s.aliases.length,plugins:s.plugins.length,applied:s.overviewModels.applied,draft:s.overviewModels.draft,
          llmCalls:s.overview.metrics.llm_calls}};
    });
    const validRead=r=>r.status===200&&r.parseCount===1&&r.parsed==="json"&&r.consumed&&r.bodyUsed;
    const authority=s=>{const x=s.authority;return s.route==="#/"&&x.roster&&x.models===64&&x.groups===8&&!x.busy&&x.error===null&&x.aliases===0&&x.plugins===0&&
      eq(x.applied,[])&&eq(x.draft,[])&&x.llmCalls===0&&s.receipts.length>0&&s.receipts.every(validRead)&&
      s.receipts.filter(r=>r.path==="/models").length===1&&["global","range","annual"].every(kind=>s.receipts.some(r=>r.path==="/overview"&&r.kind===kind))};
    const safe=s=>cleanOuter()&&s.fetchAssigned===1&&!s.denied.length&&!s.blocked.length&&!s.privileged&&!s.inputs&&!s.submits&&
      !s.armed&&!s.wheelArmed&&s.keys.every(k=>k.trusted&&k.active.doc)&&s.keyups.every(k=>k.trusted&&k.active.doc)&&
      s.clicks.every(k=>k.trusted&&k.detail===0)&&s.wheels.every(k=>k.trusted&&k.targetInViewport);
    const press=async(key)=>{await page.keyboard.press(key);await frames()};
    const openByKeyboard=async(locator,which)=>{
      check(await locator.count()===1&&await locator.isVisible()&&await locator.isEnabled(),"Exact visible "+which+" opener");
      await locator.evaluate((el,which)=>{const a=window.groupWheelAudit;a[which==="custom"?"custom":"trigger"]=el;a.armed=which},which);
      await locator.focus();await frames();
      check(await locator.evaluate(el=>{const r=el.getBoundingClientRect();return el===document.activeElement&&document.hasFocus()&&
        r.width>0&&r.height>0&&el.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))}),"Only initial actual focus on exact opener");
      await press("Enter");
      check(await page.evaluate(()=>window.groupWheelAudit.armed===null),"Trusted keyboard actually opened local control");
    };
    const snapshot=()=>page.evaluate(()=>{
      const a=window.groupWheelAudit,x=document.activeElement,lr=a.list?.getBoundingClientRect(),vr=a.viewport?.getBoundingClientRect(),
        row=a.sourceRow,source=a.source,r=row?.getBoundingClientRect(),rect=b=>b?{left:b.left,right:b.right,top:b.top,bottom:b.bottom,width:b.width,height:b.height}:null;
      const visible=e=>!!e?.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&!e.closest("[hidden],[inert],[aria-hidden=true]");
      const hit=(e,b)=>!!e&&!!b&&b.width>0&&b.height>0&&e.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2));
      const inBox=(b,v)=>!!(b&&v&&b.left>=v.left-1&&b.right<=v.right+1&&b.top>=v.top-1&&b.bottom<=v.bottom+1);
      const popupVisible=visible(a.portal)&&visible(a.list)&&!!lr&&hit(a.list,lr);
      const selected=[...(a.list?.querySelectorAll('[role="option"][aria-selected="true"]')??[])].length;
      const groups=[...(a.list?.querySelectorAll('label:not([role="option"])>input[type="checkbox"]')??[])];
      return {documentFocused:document.hasFocus(),body:x===document.body,activeType:x?.tagName??null,activeRole:x?.getAttribute?.("role")??null,
        activeText:x?.closest?.("label")?.textContent.trim()??x?.getAttribute?.("aria-label")??x?.textContent?.trim()?.slice(0,120)??null,
        activeSource:x===source,activeDeparted:x===a.departed,activeTrigger:x===a.trigger,activeList:x===a.list,
        activeInMenu:!!a.portal?.contains(x),focusVisible:x?.matches?.(":focus-visible")===true,sourceConnected:!!source?.isConnected,rowConnected:!!row?.isConnected,
        sourceName:row?.textContent.trim()??null,sourceVisible:visible(row)&&inBox(r,vr)&&hit(row,r),
        checkboxOutline:source?.matches?.('input[type="checkbox"]')?getComputedStyle(row.querySelector("span")).outlineStyle:null,
        popupVisible,rawMenus:document.querySelectorAll('[role="listbox"][aria-label="模型"]').length,
        sameMenu:!!a.portal?.isConnected&&a.portal===a.list?.parentElement&&document.getElementById(a.trigger.getAttribute("aria-controls"))===a.portal,
        sameList:!!a.list?.isConnected&&a.list===document.querySelector('[role="listbox"][aria-label="模型"]'),
        sameViewport:!!a.viewport?.isConnected&&a.list?.contains(a.viewport),sameTrigger:!!a.trigger?.isConnected&&a.dialog?.contains(a.trigger),
        sameDialog:!!a.dialog?.isConnected&&a.dialog===document.querySelector('[role="dialog"][aria-label="自定义概览筛选"]'),
        dialogVisible:visible(a.dialog),expanded:a.trigger?.getAttribute("aria-expanded"),summary:a.trigger?.getAttribute("aria-label"),
        scrollTop:a.viewport?.scrollTop??null,scrollHeight:a.viewport?.scrollHeight??null,viewportHeight:a.viewport?.clientHeight??null,
        rowRect:rect(r),viewportRect:rect(vr),groupCount:groups.length,renderedOptions:a.list?.querySelectorAll('[role="option"]').length??0,
        selectedOptions:selected,groupChecked:groups.filter(e=>e.checked||e.indeterminate).length};
    });
    const currentGroup=()=>page.evaluate(()=>{
      const a=window.groupWheelAudit,x=document.activeElement,label=x?.closest?.("label");
      return x instanceof HTMLInputElement&&x.type==="checkbox"&&x.tabIndex!==-1&&a.list.contains(x)&&label?.getAttribute("role")!=="option"
        ?label?.textContent.trim()??null:null;
    });
    const currentOption=()=>page.evaluate(()=>{
      const a=window.groupWheelAudit,x=document.activeElement;
      return x?.getAttribute("role")==="option"&&a.list.contains(x)?x.textContent.trim():null;
    });
    for(const mode of modes){
      // Match the already proven Home filter fixture: a fresh neutral
      // document between each exact scene, not a clock-derived timeOrigin
      // token (Playwright's fake clock can replace that getter).
      await page.goto(origin+"/__byok-api__/__fixture_bootstrap__?scene="+mode.id,{waitUntil:"domcontentloaded",timeout:60000});
      check(await page.evaluate(({marker,id})=>{
        const u=new URL(location.href);
        return document.documentElement.dataset.fixtureBootstrap===marker&&u.pathname==="/__byok-api__/__fixture_bootstrap__"&&
          u.searchParams.get("scene")===id&&[...u.searchParams].length===1&&!document.getElementById("root")&&
          !window.groupWheelAudit&&!("__TAURI_INTERNALS__" in window);
      },{marker,id:mode.id}),"Fresh neutral scene without previous app audit");
      await page.goto(origin+"/__byok-api__/demo/index.html?locale=zh-CN&theme=default-dark&groupWheelMode="+mode.id+"#/",{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(({id,origin})=>{
        const a=window.groupWheelAudit,u=new URL(location.href);
        return Boolean(a&&a.documentRef===document&&a.mode.id===id&&a.fetchAssigned===1&&document.getElementById("root")&&
          u.origin===origin&&u.pathname==="/__byok-api__/demo/index.html"&&u.hash==="#/"&&
          u.searchParams.get("locale")==="zh-CN"&&u.searchParams.get("theme")==="default-dark"&&u.searchParams.get("groupWheelMode")===id&&
          [...u.searchParams].length===3&&!("__TAURI_INTERNALS__" in window));
      },{id:mode.id,origin},{timeout:15000});
      // Keep V2's actual synchronous readiness gate; only the safe
      // document witness changes. Never seed or modify application store.
      await page.evaluate(async id=>{
        const a=window.groupWheelAudit;
        if(!a||a.documentRef!==document||a.mode.id!==id||a.fetchAssigned!==1)throw Error("Exact fresh synthetic document absent");
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        a.readSnapshot=()=>appStore.getSnapshot();
      },mode.id);
      await page.waitForFunction(()=>{
        const a=window.groupWheelAudit,s=a?.readSnapshot?.();
        if(!a||!s||a.documentRef!==document||a.models.length!==64||s.models.length!==64||s.busy||s.error!==null)return false;
        const roster=a.models.every(m=>s.models.some(x=>x.model_hash===m.model_hash&&x.model_id===m.model_id&&
          x.display_name===m.display_name&&x.group_name===m.group_name));
        return roster&&new Set(s.models.map(m=>m.group_name)).size===8&&s.aliases.length===0&&s.plugins.length===0&&
          s.overview?.metrics?.llm_calls===0&&s.overviewModels.applied.length===0&&s.overviewModels.draft.length===0&&
          a.receipts.filter(r=>r.path==="/models").length===1&&["global","range","annual"].every(kind=>a.receipts.some(r=>r.path==="/overview"&&r.kind===kind))&&
          a.receipts.every(r=>r.status===200&&r.parseCount===1&&r.parsed==="json"&&r.response.bodyUsed&&r.consumed);
      },null,{timeout:30000});
      await page.waitForFunction(()=>document.documentElement.lang==="zh-CN");await frames();await page.waitForTimeout(300);
      const initial=await audit();check(safe(initial)&&authority(initial),"Accepted legal synthetic roster and settled zero-usage overview",initial.authority);
      await openByKeyboard(custom,"custom");await dialog.waitFor({state:"visible"});
      await dialog.evaluate(el=>window.groupWheelAudit.dialog=el);
      await openByKeyboard(trigger,"picker");await list.waitFor({state:"visible"});await frames();
      const setup=await list.evaluate(el=>{
        const a=window.groupWheelAudit;a.list=el;a.portal=el.parentElement;
        const candidates=[...el.querySelectorAll("div")].filter(x=>getComputedStyle(x).overflowY==="auto"&&x.clientHeight>0);
        a.viewport=candidates.length===1?candidates[0]:null;
        return {count:candidates.length,scrollHeight:a.viewport?.scrollHeight??0,clientHeight:a.viewport?.clientHeight??0,
          rawMenus:document.querySelectorAll('[role="listbox"][aria-label="模型"]').length,options:el.querySelectorAll('[role="option"]').length};
      });
      check(setup.count===1&&setup.rawMenus===1&&setup.scrollHeight>setup.clientHeight+100&&setup.options<64,
        "Actual virtual menu with one physical scroll viewport and unmounted terminal options",setup);
      await page.waitForFunction(name=>document.activeElement?.getAttribute("role")==="option"&&document.activeElement.textContent.trim()===name,modelName(1),{timeout:4000});
      const openState=await audit();check(safe(openState)&&authority(openState)&&eq(openState.receipts,initial.receipts),"No Apply or new reads on draft popup opening");
      if(mode.group===8){
        await press("End");await page.waitForFunction(name=>document.activeElement?.getAttribute("role")==="option"&&document.activeElement.textContent.trim()===name,modelName(64),{timeout:4000});
      }
      if(mode.owner!=="option"){
        for(let n=0;n<16&&await currentGroup()!==groupName(mode.group);n++)await press("Tab");
        check(await currentGroup()===groupName(mode.group),"Actual native Tab reached precise real group checkbox",await currentGroup());
      }else check(await currentOption()===modelName(1),"Actual focused first option control");
      await page.evaluate(()=>{const a=window.groupWheelAudit,x=document.activeElement;a.source=x;a.sourceRow=x.closest("label")});
      const initialFocus=await snapshot();
      check(initialFocus.documentFocused&&initialFocus.activeSource&&initialFocus.focusVisible&&initialFocus.sourceConnected&&initialFocus.rowConnected&&
        initialFocus.sourceVisible&&initialFocus.popupVisible&&initialFocus.sameMenu&&initialFocus.sameList&&initialFocus.sameViewport&&initialFocus.sameTrigger&&
        (mode.owner==="option"?initialFocus.activeRole==="option":initialFocus.activeType==="INPUT"&&initialFocus.checkboxOutline!=="none"),
        "Actual keyboard-focused, visible physical source row, not a programmatic group click",initialFocus);
      let departure=null;
      if(mode.owner==="footer"){
        await press("Shift+Tab");check(await currentOption()===modelName(1),"Native Shift+Tab returned to first option");
        await press("Shift+Tab");
        const footer=await page.evaluate(()=>{
          const a=window.groupWheelAudit,x=document.activeElement;
          if(x instanceof HTMLButtonElement&&a.portal.contains(x)&&!a.list.contains(x)&&x.textContent.trim()==="全不选"){a.departed=x;return true}
          return false;
        });
        check(footer,"Native Shift+Tab reached real bulk footer without activation");
        departure=await snapshot();check(departure.activeDeparted&&departure.focusVisible&&departure.sourceConnected&&departure.rowConnected,
          "User intentionally departed exact group while original row still connected",departure);
      }
      const beforeWheel=await snapshot(),point=await page.evaluate(()=>{
        const a=window.groupWheelAudit,v=a.viewport,r=v.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        if(!v.isConnected||!v.contains(document.elementFromPoint(x,y)))throw Error("Actual viewport center is covered");
        return {x,y};
      });
      await page.mouse.move(point.x,point.y);
      await page.evaluate(()=>window.groupWheelAudit.wheelArmed=true);
      await page.mouse.wheel(0,mode.delta);await frames();await page.waitForTimeout(180);await frames();
      await page.evaluate(()=>window.groupWheelAudit.wheelArmed=false);
      const samples=[];
      for(let i=0;i<3;i++){await page.waitForTimeout(100);await frames();samples.push(await snapshot())}
      const wheelState=await audit();
      check(safe(wheelState)&&authority(wheelState)&&eq(wheelState.receipts,initial.receipts)&&wheelState.wheels.length>=1&&
        wheelState.wheels.every(w=>Math.sign(w.delta)===Math.sign(mode.delta)),"Only actual trusted local virtual scroll; selection and read receipts unchanged");
      check(samples.every(s=>s.documentFocused&&s.sameTrigger&&s.sameDialog&&s.dialogVisible&&s.summary==="筛选项：模型，全部"&&s.selectedOptions===0&&s.groupChecked===0),
        "No page/selection change; exact filter draft still active",samples);
      const scrolled=samples.every(s=>Number.isFinite(s.scrollTop)&&Math.sign(s.scrollTop-beforeWheel.scrollTop)===Math.sign(mode.delta)&&
        Math.abs(s.scrollTop-beforeWheel.scrollTop)>=(mode.evict?100:1));
      const retired=samples.every(s=>!s.sourceConnected&&!s.rowConnected);
      const retained=samples.every(s=>s.sourceConnected&&s.rowConnected&&s.activeSource);
      const sameOpen=samples.every(s=>s.rawMenus===1&&s.popupVisible&&s.sameMenu&&s.sameList&&s.sameViewport&&s.expanded==="true");
      const naturalDismiss=samples.every(s=>s.rawMenus===0&&s.expanded==="false"&&s.activeTrigger);
      check(scrolled||mode.target&&naturalDismiss,"Actual wheel moved the physical viewport, or target menu naturally dismissed coherently",samples);
      // Only the planned, genuinely unmounted source row while the exact menu
      // survives qualifies. A naturally dismissed/coherent menu is not this RED.
      check(mode.evict?(retired&&(sameOpen||naturalDismiss)):(retained&&sameOpen),
        "Actual planned virtual eviction/retention with current portal",samples);
      if(mode.owner==="footer")check(samples.every(s=>s.activeDeparted&&s.activeInMenu&&s.focusVisible),"Existing intentional owner not replaced");
      const lost=sameOpen&&samples.every(s=>s.body&&!s.activeInMenu&&!s.activeTrigger);
      const currentOwner=sameOpen&&samples.every(s=>s.activeInMenu&&!s.body);
      let escape=null,closed=naturalDismiss;
      if(sameOpen){
        const prior=wheelState.keys.length;
        await press("Escape");await page.waitForTimeout(200);await frames();escape=await snapshot();
        const afterEscape=await audit(),native=afterEscape.keys.slice(prior);
        check(native.length===1&&native[0].key==="Escape"&&native[0].trusted&&native[0].active.doc&&
          afterEscape.keyups.at(-1)?.key==="Escape"&&afterEscape.keyups.at(-1)?.trusted,"Actual in-document native Escape after real scroll");
        closed=escape.rawMenus===0&&escape.expanded==="false"&&escape.activeTrigger&&escape.documentFocused&&escape.sameTrigger&&escape.sameDialog&&escape.dialogVisible;
      }
      const end=await audit();check(safe(end)&&authority(end)&&eq(end.receipts,initial.receipts)&&
        eq(end.clicks.map(x=>x.action),["custom","picker"]),"No choice/apply/real operation after complete keyboard sequence");
      const qualified=mode.target&&scrolled&&retired&&lost&&sameOpen&&!closed&&escape?.rawMenus===1&&escape?.sameMenu&&escape?.popupVisible&&
        escape?.body&&escape?.documentFocused&&escape?.sameDialog&&escape?.dialogVisible&&escape?.expanded==="true";
      const correct=closed&&(naturalDismiss||currentOwner||lost);
      results.push({mode:mode.id,target:mode.target,correct,qualified,setup,initial,initialFocus,departure,beforeWheel,samples,scrolled,retired,retained,
        sameOpen,naturalDismiss,lost,currentOwner,escape,closed,end,realOperations:0});
    }
  }finally{
    await page.unroute("**/*",routeGuard);await page.context().unroute("**/*",routeGuard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const complete=results.length===5&&results.filter(r=>r.target).length===2,controlsHealthy=complete&&results.filter(r=>!r.target).every(r=>r.correct),
    boundarySafe=complete&&cleanOuter(),targets=results.filter(r=>r.target),decisive=controlsHealthy&&boundarySafe&&targets.every(r=>r.correct||r.qualified);
  return {passed:decisive&&targets.every(r=>r.correct),complete,controlsHealthy,boundarySafe,decisive,
    qualifiedLostGroupMenuOwner:decisive&&targets.every(r=>r.qualified),qualifiedModes:decisive?targets.filter(r=>r.qualified).map(r=>r.mode):[],
    results,raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,realOperations:0,
    scope:"Actual ordinary Home multiple model picker, 64 canonical fictional models in eight public groups, real native Tab owner and wheel eviction, strict lost menu Escape only; positive retained group/model option/intentionally moved bulk footer controls. Only exact simulated GET queries; no Apply, selection, model operation, real service, history, credentials or external writes."};
}
