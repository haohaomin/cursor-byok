// Real Calls time-column repetition across a DST fallback; synthetic GET only.
async (page, options={}) => {
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,entry="/__byok-api__/__fixture_bootstrap__";
  const marker="calls-repeated-local-time-v2";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname===entry&&(!options.origin||options.origin===origin)&&await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m,marker),"Exact neutral loopback entry");
  const now=Date.UTC(2026,11,18,12);
  const ny=[
    {key:"first",stamp:Date.UTC(2026,10,1,5,30),offset:240,wall:[2026,10,1,1,30,0,0],ambiguous:true},
    {key:"second",stamp:Date.UTC(2026,10,1,6,30),offset:300,wall:[2026,10,1,1,30,0,0],ambiguous:true},
    {key:"singleton",stamp:Date.UTC(2026,10,1,5,46),offset:240,wall:[2026,10,1,1,46,0,0],ambiguous:true},
    {key:"before",stamp:Date.UTC(2026,10,1,4,30),offset:240,wall:[2026,10,1,0,30,0,0],ambiguous:false},
    {key:"after",stamp:Date.UTC(2026,10,1,7,30),offset:300,wall:[2026,10,1,2,30,0,0],ambiguous:false},
    {key:"sameA",stamp:Date.UTC(2026,10,1,8,10,20,100),offset:300,wall:[2026,10,1,3,10,20,100],ambiguous:false},
    {key:"sameB",stamp:Date.UTC(2026,10,1,8,10,20,900),offset:300,wall:[2026,10,1,3,10,20,900],ambiguous:false}];
  const lh=[
    {key:"first",stamp:Date.UTC(2026,3,4,14,45),offset:-660,wall:[2026,3,5,1,45,0,0],ambiguous:true},
    {key:"second",stamp:Date.UTC(2026,3,4,15,15),offset:-630,wall:[2026,3,5,1,45,0,0],ambiguous:true},
    {key:"singleton",stamp:Date.UTC(2026,3,4,14,35),offset:-660,wall:[2026,3,5,1,35,0,0],ambiguous:true},
    {key:"before",stamp:Date.UTC(2026,3,4,14),offset:-660,wall:[2026,3,5,1,0,0,0],ambiguous:false},
    {key:"after",stamp:Date.UTC(2026,3,4,15,45),offset:-630,wall:[2026,3,5,2,15,0,0],ambiguous:false},
    {key:"sameA",stamp:Date.UTC(2026,3,4,17,0,20,100),offset:-630,wall:[2026,3,5,3,30,20,100],ambiguous:false},
    {key:"sameB",stamp:Date.UTC(2026,3,4,17,0,20,900),offset:-630,wall:[2026,3,5,3,30,20,900],ambiguous:false}];
  // UTC uses the identical NY epochs; they are NOT repeated local times in UTC.
  const utc=ny.map(x=>{const d=new Date(x.stamp);return {...x,offset:0,wall:[d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate(),d.getUTCHours(),d.getUTCMinutes(),d.getUTCSeconds(),d.getUTCMilliseconds()],ambiguous:false}});
  const ids=(rows)=>rows.map((x,i)=>({...x,id:"00000000-0000-4000-8000-"+String(i+1).padStart(12,"0")}));
  const modes=[["ny-zh","America/New_York","zh-CN","时间",ny,3600000,true],
    ["ny-en","America/New_York","en-US","Time",ny,3600000,true],
    ["ny-pt","America/New_York","pt-BR","Horário",ny,3600000,true],
    ["ny-ru","America/New_York","ru-RU","Время",ny,3600000,true],
    ["lh-zh","Australia/Lord_Howe","zh-CN","时间",lh,1800000,true],
    ["lh-en","Australia/Lord_Howe","en-US","Time",lh,1800000,true],
    ["utc-en","UTC","en-US","Time",utc,3600000,false]]
    .map(([id,zone,locale,header,rows,elapsed,target])=>({id,zone,locale,header,rows:ids(rows),elapsed,target}));
  const raw=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const guard=route=>{
    const q=route.request(),u=new URL(q.url()),m=q.method().toUpperCase();
    if(m!=="GET"||q.postData()!==null||(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      raw.push({method:m,path:u.pathname,external:u.origin!==origin});return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  page.on("pageerror",e=>pageErrors.push(String(e)));
  page.on("console",e=>{if(e.type()==="error")consoleErrors.push(e.text())});
  page.on("response",r=>{if(r.status()>=400)httpErrors.push({status:r.status(),path:new URL(r.url()).pathname})});
  page.on("requestfailed",r=>requestFailures.push({method:r.request().method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText??null}));
  page.on("popup",p=>{popups.push(true);void p.close().catch(()=>{})});
  page.on("download",d=>{downloads.push(true);void d.cancel().catch(()=>{})});
  page.on("filechooser",()=>pickers.push(true));
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  const clean=()=>[raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(a=>a.length===0);
  await page.clock.setFixedTime(new Date(now));await page.setViewportSize({width:1440,height:900});
  const cdp=await page.context().newCDPSession(page);
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  await page.addInitScript(({origin,marker,modes,now})=>{
    const u=new URL(location.href),mode=modes.find(m=>m.id===u.searchParams.get("callTimeMode"));
    if(u.origin!==origin||u.pathname!=="/__byok-api__/demo/index.html"||!mode)return;
    if(u.hash!=="#/calls"||u.searchParams.get("locale")!==mode.locale||u.searchParams.get("theme")!=="default-dark"||
      [...u.searchParams].length!==3||window.callsRepeatedLocalTimeFixture||"__TAURI_INTERNALS__"in window)
      throw Error("Exact fresh synthetic web entry required");
    localStorage.setItem("cursor-byok.locale",mode.locale);
    const f=window.callsRepeatedLocalTimeFixture={mode,receipts:[],denied:[],blocked:[],fetchAssigned:0,openCalls:0,clipboardCalls:0,fileCalls:0,submits:0,cellNodes:new Map()};
    const model={model_hash:"37be01aa9d42c018",model_id:"synthetic-history",display_name:"Synthetic historical model",provider_type:"openai-responses",provider_url:"https://fixture.invalid/v1"};
    // Historical model FK was removed; no configured catalogue row is necessary.
    // All call identities, timestamps and values are inert, legitimate synthetic DTOs.
    const calls=mode.rows.map((r,i)=>({
      alias:null,call_kind:"provider_llm",route:"local_byok",call_id:r.id,
      run_id:"10000000-0000-4000-8000-"+String(i+1).padStart(12,"0"),
      conversation_id:"20000000-0000-4000-8000-"+String(i+1).padStart(12,"0"),provider_call_index:0,
      ...model,request_type:"openai-responses",request_url:"https://fixture.invalid/v1/responses",
      reasoning_effort:null,fast:false,status:"completed",finish_reason:"stop",created_at_ms:r.stamp,
      request_started_at_ms:r.stamp,response_headers_at_ms:r.stamp+100,first_event_at_ms:r.stamp+110,first_text_at_ms:r.stamp+110,
      first_valid_response_at_ms:r.stamp+110,finished_at_ms:r.stamp+200,queue_ms:0,
      ttfb_ms:100,ttft_ms:110,ttfr_ms:110,duration_ms:200,input_tokens:10,output_tokens:5,total_tokens:15,
      cache_read_tokens:0,cache_write_tokens:0,reasoning_tokens:null,
      usage:{input_tokens:10,context_input_tokens:null,output_tokens:5,total_tokens:15,cache_read_tokens:0,cache_write_tokens:0,reasoning_tokens:null},
      message_count:1,tool_count:0,request_bytes:128,response_bytes:256,stream_event_count:2,http_status:200,
      error_kind:null,error_message:null,detailed:false
    })).sort((a,b)=>b.created_at_ms-a.created_at_ms);
    const metrics={llm_calls:calls.length,successful_calls:calls.length,failed_calls:0,token_usage:15*calls.length,
      prompt_tokens:10*calls.length,input_tokens:10*calls.length,cache_read_tokens:0,cache_write_tokens:0,output_tokens:5*calls.length};
    const day=86400000,start=Math.floor(now/day)*day-364*day;
    const series=Array.from({length:365},(_,i)=>({bucket_start_ms:start+i*day,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}));
    for(const c of calls){const i=Math.floor((c.created_at_ms-start)/day);if(i<0||i>=series.length)throw Error("Invalid historic fixture epoch");series[i].input_tokens+=10;series[i].output_tokens+=5}
    const staticReads={
      "/overview":{metrics,model_usage:[{...model,metrics}],token_usage_granularity:"day",token_usage_series:series},
      "/settings/observability":{detailed:false},"/settings/ports":{proxy_port:32000,service_port:32001},
      "/settings/token-pricing":{global:{input_per_million:5,output_per_million:25,cache_read_per_million:0.5,cache_write_per_million:6.25},models:[]},
      "/settings/model-pricing":[],"/settings/proxy":{mode:"default",address:"",auth_enabled:false,username:"",has_password:false},
      "/settings/tab":{mode:"public",address:""},"/settings/app-api":{enabled:false,auth_required:false,auth_method:"bearer",has_api_key:false},
      "/settings/external-api":{enabled:false,api_key:""},"/settings/image-generation":{enabled:false,output_directory:"assets",keep_originals:false},
      "/settings/cheaper-explore":false,"/settings/compaction":{auto_compaction_prompt_file:"",auto_compaction_timeout_secs:180,auto_compaction_output_tokens:16384,auto_compaction_reserve_tokens:null},
      "/settings/compaction/prompt-files":{directory:"fixture-only",files:[]},"/settings/cursor-prompts":{
        settings:{enabled:false,common_prefix:"",modes:{}},defaults:Object.fromEntries(["agent","ask","plan","debug","multitask","subagent","compaction"].map(x=>[x,"Fixture prompt"])),max_document_bytes:65536},
      "/settings/commit":{model_id:"",prompt:"",prompt_locale:mode.locale==="zh-CN"?"zh-CN":"en-US",default_prompt:"Fixture only"},
      "/settings/desktop":{silent_start:false,show_dock_icon:true},"/settings/theme":"default-dark",
      "/aliases/metrics":[],"/aliases":[],"/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,connect_timeout_seconds:30,first_token_timeout_seconds:60},
      "/models":[],"/harness/cursor/status":{platform:"linux",ca:"ready",configured_models:0,enabled_models:0,integration:"disabled",settings_applied:false,proxy_url:null,ca_install_command:"[Fixture-only marker; not executable]"},
      "/plugins/runtime":{state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null},
      "/plugins":[],"/channels":{channels:[],selection:{mode:"all"}},"/settings/storage/statistics":{call_count:calls.length,trace_count:0}};
    const prefix="/__byok-api__/api";
    const deny=(m,v,why)=>{f.denied.push({method:m,path:v.pathname,why});return Promise.resolve(Response.json({message:"Unexpected fixture API denied"},{status:403}))};
    f.fetch=(input,init)=>{
      const v=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(m!=="GET"||v.origin!==origin||init?.body!=null||(input instanceof Request&&input.body!==null)||!v.pathname.startsWith(prefix+"/")||f.fetchAssigned!==1)
        return deny(m,v,"nonfixture transport");
      const path=v.pathname.slice(prefix.length);
      let payload;
      if(path==="/llm-calls"&&v.search==="?limit=200")payload=calls;
      else if(!v.search&&Object.hasOwn(staticReads,path))payload=staticReads[path];
      else return deny(m,v,"Unexpected path/query (no details or actions)");
      const response=Response.json(payload);
      f.receipts.push({number:f.receipts.length+1,path,query:v.search,response,
        callIds:path==="/llm-calls"?calls.map(c=>c.call_id):null,stamps:path==="/llm-calls"?calls.map(c=>c.created_at_ms):null});
      return Promise.resolve(response);
    };
    Object.defineProperty(window,"fetch",{configurable:false,get:()=>f.fetch,set:next=>{
      f.fetchAssigned++;if(typeof next!=="function"||f.fetchAssigned!==1||f.receipts.length)f.blocked.push("fetch replacement");
    }});
    const stop=(e,why)=>{f.blocked.push({type:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    for(const t of ["pointerdown","pointerup","click","keydown","wheel","beforeinput","input","change","copy","cut","paste"])
      document.addEventListener(t,e=>stop(e,"Read-only fixture never activates details, pages, forms or clipboard"),{capture:true,passive:false});
    document.addEventListener("submit",e=>{f.submits++;stop(e,"submit")},true);
    window.open=()=>{f.openCalls++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{f.clipboardCalls++;throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])Object.defineProperty(window,k,{configurable:true,value:async()=>{f.fileCalls++;throw Error("No file picker")}});
    const click=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){f.fileCalls++;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){f.fileCalls++;return}return picker.apply(this,args)};
  },{origin,marker,modes,now});
  const ledger=()=>page.evaluate(()=>{
    const f=window.callsRepeatedLocalTimeFixture;
    return {fetchAssigned:f.fetchAssigned,denied:f.denied.slice(),blocked:f.blocked.slice(),openCalls:f.openCalls,clipboardCalls:f.clipboardCalls,fileCalls:f.fileCalls,submits:f.submits,
      receipts:f.receipts.map(r=>({number:r.number,path:r.path,query:r.query,status:r.response.status,consumed:r.response.bodyUsed,callIds:r.callIds,stamps:r.stamps}))};
  });
  const norm=s=>String(s??"").replace(/\s+/gu," ").trim();
  const readAx=async key=>{
    const remote=await cdp.send("Runtime.evaluate",{expression:"window.callsRepeatedLocalTimeFixture.cellNodes.get("+JSON.stringify(key)+")",returnByValue:false});
    if(!remote.result.objectId)return null;
    const objectId=remote.result.objectId;
    try{
      const {node}=await cdp.send("DOM.describeNode",{objectId});
      const {nodes}=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:node.backendNodeId,fetchRelatives:true});
      const cell=nodes.find(n=>n.backendDOMNodeId===node.backendNodeId&&["cell","gridcell"].includes(n.role?.value));
      if(!cell||cell.ignored)return null;
      const walk=(n,visited=new Set())=>{
        if(!n||visited.has(n.nodeId))return [];
        visited.add(n.nodeId);
        if(n.role?.value==="StaticText")return [n.name?.value??""];
        return (n.childIds??[]).flatMap(id=>walk(nodes.find(x=>x.nodeId===id),visited));
      };
      return {backendId:node.backendNodeId,role:cell.role.value,name:cell.name?.value??"",text:cell.name?.value||walk(cell).join(" ")};
    }finally{await cdp.send("Runtime.releaseObject",{objectId})}
  };
  const sample=async(mode)=>{
    const sense=await page.evaluate(mode=>{
      const f=window.callsRepeatedLocalTimeFixture,table=[...document.querySelectorAll("table")].find(t=>[...t.querySelectorAll("thead th")].some(h=>h.textContent.trim()===mode.header));
      if(!table)return null;
      const headers=[...table.querySelectorAll("thead th")],column=headers.findIndex(h=>h.textContent.trim()===mode.header);
      const rows=[...table.querySelectorAll("tbody tr")];
      const viewport=table.closest('[class*="_tableViewport_"]');
      const rect=e=>{const r=e.getBoundingClientRect();return [r.left,r.top,r.right,r.bottom]};
      const inside=(a,b)=>a[0]>=b[0]-1&&a[1]>=b[1]-1&&a[2]<=b[2]+1&&a[3]<=b[3]+1;
      const readRange=(range,cell,viewRect,content)=>{
        const r=range.getBoundingClientRect(),box=[r.left,r.top,r.right,r.bottom],x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        return {rect:box,visible:r.width>0&&r.height>0&&inside(box,content)&&inside(box,viewRect)&&inside(box,[0,0,innerWidth,innerHeight])&&
          cell.contains(document.elementFromPoint(x,y))};
      };
      const pad=n=>String(n).padStart(2,"0");
      const samples=mode.rows.map(expect=>{
        const row=rows.find(r=>[...r.querySelectorAll("td")].some(c=>c.textContent===expect.id));
        const cell=row?.querySelectorAll("td")[column];if(!cell||!viewport)return null;
        f.cellNodes.set(expect.key,cell);
        const d=new Date(expect.stamp),offset=d.getTimezoneOffset(),wall=[d.getFullYear(),d.getMonth(),d.getDate(),d.getHours(),d.getMinutes(),d.getSeconds(),d.getMilliseconds()];
        const base=d.toLocaleString(mode.locale),utc="UTC"+(offset>0?"-":"+")+pad(Math.floor(Math.abs(offset)/60))+":"+pad(Math.abs(offset)%60);
        const txt=cell.textContent,range=document.createRange();range.selectNodeContents(cell);
        const r=rect(cell),vr=rect(viewport),style=getComputedStyle(cell);
        const content=[r[0]+parseFloat(style.paddingLeft||0),r[1],r[2]-parseFloat(style.paddingRight||0),r[3]];
        const full=readRange(range,cell,vr,content);
        let offsetRange=null;
        if(txt.includes(utc)){
          const walker=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT);
          for(let node=walker.nextNode();node;node=walker.nextNode()){
            const i=node.textContent.indexOf(utc);if(i>=0){const part=document.createRange();part.setStart(node,i);part.setEnd(node,i+utc.length);offsetRange=readRange(part,cell,vr,content);break}
          }
        }
        return {key:expect.key,id:expect.id,stamp:expect.stamp,offset,wall,base,utc,text:txt,title:cell.getAttribute("title"),full,offsetRange,cellRect:r,viewRect:vr,
          rowConnected:row.isConnected,cellConnected:cell.isConnected,cellVisible:getComputedStyle(cell).visibility==="visible"&&!!cell.getClientRects().length};
      });
      const actualOrder=rows.map(r=>[...r.querySelectorAll("td")].map(c=>c.textContent).find(x=>mode.rows.some(s=>s.id===x))??null);
      return {route:location.hash,lang:document.documentElement.lang,documentVisible:document.visibilityState,viewport:!!viewport,headers:headers.map(h=>h.textContent.trim()),column,rowCount:rows.length,actualOrder,samples};
    },mode);
    check(sense&&sense.samples.every(Boolean),"Actual Calls table header/cell/viewport available");
    for(const row of sense.samples)row.ax=await readAx(row.key);
    return sense;
  };
  const results=[];
  try{
    for(const mode of modes){
      await cdp.send("Emulation.setTimezoneOverride",{timezoneId:mode.zone});
      await page.goto(origin+entry+"?scene="+mode.id,{waitUntil:"domcontentloaded"});
      check(await page.evaluate(({marker,id})=>document.documentElement.dataset.fixtureBootstrap===marker&&new URL(location.href).searchParams.get("scene")===id&&
        !document.getElementById("root")&&!window.callsRepeatedLocalTimeFixture&&!("__TAURI_INTERNALS__"in window),{marker,id:mode.id}),"Fresh neutral scene");
      await page.goto(origin+"/__byok-api__/demo/index.html?locale="+mode.locale+"&theme=default-dark&callTimeMode="+mode.id+"#/calls",{waitUntil:"domcontentloaded"});
      // The public demo entry supports only zh-CN/en-US URL locales and overwrites storage.
      // Set the other supported app locales via the real local i18n store in
      // this synthetic scene after observing that known demo fallback.
      if(mode.locale==="pt-BR"||mode.locale==="ru-RU"){
        await page.getByRole("columnheader",{name:"时间",exact:true}).waitFor({state:"visible"});
        check(await page.evaluate(()=>document.documentElement.lang==="zh-CN"&&window.callsRepeatedLocalTimeFixture?.fetchAssigned===1),"Actual demo zh-CN fallback before synthetic locale setup");
        await page.evaluate(async locale=>{const {setLocalePreference}=await import("/__byok-api__/src/i18n/store.ts");setLocalePreference(locale)},mode.locale);
        await page.waitForFunction(locale=>document.documentElement.lang===locale&&localStorage.getItem("cursor-byok.locale")===locale,mode.locale);
      }
      await page.getByRole("columnheader",{name:mode.header,exact:true}).waitFor({state:"visible"});
      await page.waitForFunction(async()=>{
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        const f=window.callsRepeatedLocalTimeFixture,s=appStore.getSnapshot();
        return !!f&&!s.busy&&s.callsRead==="ready"&&s.calls.length===f.mode.rows.length&&f.fetchAssigned===1&&f.receipts.every(r=>r.response.bodyUsed);
      });
      await frames();await page.waitForTimeout(220);await frames();
      const before=await ledger(),first=await sample(mode),expectedOrder=mode.rows.slice().sort((a,b)=>b.stamp-a.stamp).map(x=>x.id);
      const noCallsBefore=before.receipts.filter(r=>r.path==="/llm-calls").length;
      // Observe one further ordinary 2s Calls read without activating refresh or details.
      await page.waitForFunction(n=>{
        const f=window.callsRepeatedLocalTimeFixture;return f.receipts.filter(r=>r.path==="/llm-calls"&&r.response.bodyUsed).length>n;
      },noCallsBefore,{timeout:6500});
      await frames();await page.waitForTimeout(120);await frames();
      const second=await sample(mode),end=await ledger();
      const validSample=s=>{
        if(s.route!=="#/calls"||s.lang!==mode.locale||s.documentVisible!=="visible"||!s.viewport||s.rowCount!==mode.rows.length||!eq(s.actualOrder,expectedOrder)||s.column<0)return false;
        return s.samples.every(a=>{
          const r=mode.rows.find(x=>x.id===a.id);
          return r&&a.key===r.key&&a.offset===r.offset&&eq(a.wall,r.wall)&&a.rowConnected&&a.cellConnected&&a.cellVisible&&
            a.ax&&["cell","gridcell"].includes(a.ax.role)&&norm(a.ax.text)===norm(a.text);
        });
      };
      const safe=clean()&&end.fetchAssigned===1&&!end.denied.length&&!end.blocked.length&&!end.openCalls&&!end.clipboardCalls&&!end.fileCalls&&!end.submits&&
        end.receipts.every(r=>r.status===200&&r.consumed)&&end.receipts.filter(r=>r.path==="/llm-calls").length>noCallsBefore&&
        end.receipts.filter(r=>r.path==="/llm-calls").every(r=>r.query==="?limit=200"&&eq(r.callIds,expectedOrder)&&
          eq(r.stamps,mode.rows.slice().sort((a,b)=>b.stamp-a.stamp).map(x=>x.stamp)));
      const by=(s,key)=>s.samples.find(a=>a.key===key);
      const pairPre=[first,second].every(s=>{
        const a=by(s,"first"),b=by(s,"second"),sameA=by(s,"sameA"),sameB=by(s,"sameB");
        return b.stamp-a.stamp===mode.elapsed&&sameA.stamp!==sameB.stamp&&sameA.base===sameB.base&&sameA.offset===sameB.offset&&
          (mode.target?a.base===b.base&&a.offset!==b.offset:a.base!==b.base&&a.offset===b.offset);
      });
      check(safe&&validSample(first)&&validSample(second)&&pairPre,"Actual accepted legal call order, visible cell, actual AX cell, timezone and transport authority");
      const ordinary=[first,second].every(s=>s.samples.every(a=>{
        const r=mode.rows.find(x=>x.id===a.id);return r.ambiguous||a.text===a.base&&a.full.visible&&a.offsetRange===null;
      }));
      const pairCollision=mode.target&&[first,second].every(s=>{
        const a=by(s,"first"),b=by(s,"second");
        return a.text===a.base&&b.text===b.base&&a.text===b.text&&a.full.visible&&b.full.visible&&norm(a.ax.text)===norm(b.ax.text);
      });
      const pairFixed=mode.target&&[first,second].every(s=>{
        const a=by(s,"first"),b=by(s,"second");
        return a.text===a.base+" "+a.utc&&b.text===b.base+" "+b.utc&&a.text!==b.text&&
          norm(a.ax.text)!==norm(b.ax.text)&&a.full.visible&&b.full.visible&&a.offsetRange?.visible&&b.offsetRange?.visible;
      });
      const singletonFixed=mode.target&&[first,second].every(s=>{const a=by(s,"singleton");return a.text===a.base+" "+a.utc&&a.full.visible&&a.offsetRange?.visible});
      const control=ordinary&&(!mode.target&&[first,second].every(s=>by(s,"first").text!==by(s,"second").text)||mode.target);
      const correct=control&&(!mode.target||pairFixed&&singletonFixed);
      results.push({mode:mode.id,target:mode.target,safe,authority:true,control,qualifiedCollision:pairCollision&&control,
        pairFixed,singletonFixed,correct,excluded:mode.target&&!pairCollision&&!correct,first,second,before,end});
    }
  }finally{await cdp.detach()}
  const complete=results.length===modes.length&&results.every(r=>r.safe&&r.authority),controlsHealthy=complete&&results.every(r=>r.control);
  return {passed:complete&&controlsHealthy&&clean()&&results.every(r=>r.correct),complete,controlsHealthy,boundarySafe:clean(),
    qualifiedCollision:complete&&controlsHealthy&&clean()?results.filter(r=>r.qualifiedCollision).map(r=>r.mode):[],
    excluded:results.filter(r=>r.excluded).map(r=>r.mode),results,outer:{raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"Real Calls time column, two DST fallback zones including 30-minute transition, four display locales, UTC/ordinary/same-second controls. Synthetic local read-only; no actual history/details/credentials/provider/actions."};
}
