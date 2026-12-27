async page => {
  const check = (ok, why, detail) => { if (!ok) throw Error(why + (detail === undefined ? "" : ": " + JSON.stringify(detail))); };
  const norm = x => String(x ?? "").normalize("NFKC").replace(/\s+/gu, " ").trim();
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const origin = new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&new URL(page.url()).pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="overview-model-usage-long-id-geometry-v1"),
    "Exact neutral isolated loopback bootstrap before application");
  const root = "/__byok-api__/api", fixed = "2026-12-18T12:00:00.000Z";
  const dictionary = {
    "zh-CN": { hour:"近1小时", metric:"按模型查看：LLM 调用", dialog:"LLM 调用 · 按模型统计", calls:"LLM 调用", success:"成功", failure:"异常", close:"关闭" },
    "en-US": { hour:"Last hour", metric:"View by model: LLM calls", dialog:"LLM calls · By model", calls:"LLM calls", success:"Successful", failure:"Failed", close:"Close" }
  };
  const modes = ["same-visible-identity", "distinct-provider-control"];
  const cases = Object.keys(dictionary).flatMap(locale => modes.map(mode => ({locale,mode})));
  const NAME="Fictional shared usage model", UNIQUE="Fictional distinct usage model";
  const common="PublicIdentityModel"+"Q".repeat(94);
  const IDA=common+".Alpha", IDB=common+".Beta", IDC="fictional-usage-control";
  check(IDA.length<=128&&IDB.length<=128&&IDA.length>=110&&IDB.length>=110&&IDA!==IDB&&
    /^[A-Za-z0-9][A-Za-z0-9._/+:@-]*$/.test(IDA)&&/^[A-Za-z0-9][A-Za-z0-9._/+:@-]*$/.test(IDB),
    "Long legal public protocol model identifiers within candidate supported bound");
  const transport=[], pageErrors=[], consoleErrors=[], httpErrors=[], popups=[], downloads=[], pickers=[], requestFailures=[], records=[];
  const onErr=e=>pageErrors.push(String(e)), onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text());};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname]);};
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{});}, onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{});};
  const onPicker=()=>pickers.push(true);
  const onFailure=q=>requestFailures.push({method:q.method(),path:new URL(q.url()).pathname,error:q.failure()?.errorText??null});
  const listeners={pageerror:onErr,console:onConsole,response:onResponse,popup:onPopup,download:onDownload,filechooser:onPicker,requestfailed:onFailure};
  for(const [k,v] of Object.entries(listeners))page.on(k,v);
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET" || req.postData()!==null || (!["data:","blob:"].includes(u.protocol) && (u.origin!==origin || /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      transport.push({method:m,kind:u.origin!==origin?"nonlocal":"api-or-operation"});return route.abort("blockedbyclient");
    }
    return route.fallback(); // preserve the independent outer runner guard
  };
  await page.route("**/*",guard);
  await page.addInitScript(({dictionary})=>{
    const locale=new URL(location.href).searchParams.get("usageIdentityLocale");
    if(!Object.hasOwn(dictionary,locale))return;
    // Install before the source fixture initializes; substitute only its
    // local synthetic locale seed, never visit Settings or change accounts.
    const initialSet=Storage.prototype.setItem;
    initialSet.call(localStorage,"cursor-byok.locale",locale);
    Storage.prototype.setItem=function(key,value){
      return initialSet.call(this,key,key==="cursor-byok.locale"&&this===localStorage?locale:value);
    };
    const b=window.usageIdentityBoundary={denied:[],forbiddenClicks:[],actions:[],openAttempts:0,clipboardAttempts:0,fileAttempts:0};
    const apiPath=/^\/(?:__byok-api__\/)?api(?:\/|$)/,apiPrefix="/__byok-api__/api";
    const known=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
      "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
      "/settings/theme","/settings/desktop","/settings/commit"]);
    const forbiddenPath=/(?:^|\/)(?:resources|oauth|actions|export|import|discover|test|open-external-url|copy)(?:\/|$)/i;
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
      const m=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||m!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null)||
        forbiddenPath.test(u.pathname)||(apiPath.test(u.pathname)&&(!u.pathname.startsWith(apiPrefix+"/")||
          !known.has(u.pathname.slice(apiPrefix.length))))){
        b.denied.push({method:m,kind:u.origin!==location.origin?"external":"operation"});return Promise.resolve(Response.json({message:"Synthetic boundary denied operation"},{status:403}));
      }
      if(u.pathname===apiPrefix+"/settings/commit")return Promise.resolve(Response.json({
        model_id:"",prompt:"FICTIONAL GEOMETRY ONLY",prompt_locale:locale,default_prompt:"FICTIONAL GEOMETRY ONLY"}));
      return fn.call(window,input,init);
    };
    let installed=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>installed,set:fn=>{installed=wrap(fn);}});
    window.open=()=>{b.openAttempts++;return null;};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      readText:async()=>{b.clipboardAttempts++;throw Error("No clipboard");},writeText:async()=>{b.clipboardAttempts++;throw Error("No clipboard");},
      read:async()=>{b.clipboardAttempts++;throw Error("No clipboard");},write:async()=>{b.clipboardAttempts++;throw Error("No clipboard");}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,name,{configurable:true,value:async()=>{b.fileAttempts++;throw Error("No picker");}});
    const click=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.fileAttempts++;return;}return click.apply(this,args);};
    const picker=HTMLInputElement.prototype.showPicker;
    if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.fileAttempts++;return;}return picker.apply(this,args);
    };
    const reject=e=>{b.forbiddenClicks.push({trusted:e.isTrusted,kind:"unexpected activation"});e.preventDefault();e.stopImmediatePropagation();};
    const L=dictionary[locale];
    document.addEventListener("click",e=>{
      const x=e.target instanceof Element?e.target.closest("button,a,input,[role=button],[role=menuitem],[role=switch]"):null;
      if(!x)return;
      if(e.isTrusted&&x.matches("button")&&x.textContent.trim()===L.hour&&b.actions.length===0){
        b.actions.push({kind:"hour",trusted:true});return;
      }
      if(e.isTrusted&&x.matches("button")&&x.getAttribute("aria-label")===L.metric&&e.detail===0&&b.actions.length===1){
        b.actions.push({kind:"metric-keyboard",trusted:true,detail:e.detail});return;
      }
      reject(e);
    },true);
    document.addEventListener("submit",reject,true);
  },{dictionary});
  await page.clock.setFixedTime(new Date(fixed));
  const frames=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  const allSafe=()=>[transport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,requestFailures].every(x=>x.length===0);
  const safeAudit=a=>a && !a.denied.length && !a.forbiddenClicks.length && !a.openAttempts && !a.clipboardAttempts && !a.fileAttempts;
  try{
    for(const {locale,mode} of cases){
      const L=dictionary[locale];
      const entry=new URL("/__byok-api__/tests/browser/overview.html",origin);
      entry.searchParams.set("usageIdentityLocale",locale);entry.searchParams.set("usageIdentityMode",mode);entry.hash="/";
      await page.setViewportSize({width:1100,height:900});
      await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(()=>!!window.overviewFixture&&!!window.usageIdentityBoundary);
      await page.waitForFunction(l=>document.documentElement.lang===l,locale);
      const metric=page.getByRole("button",{name:L.metric,exact:true});
      await metric.getByText("9",{exact:true}).waitFor({state:"visible",timeout:60000});
      await page.waitForFunction(async()=>!(await import("/__byok-api__/src/shared/store/appStore.ts")).appStore.getSnapshot().busy);
      const established=await page.evaluate(async({mode,NAME,UNIQUE,IDA,IDB,IDC,root,fixed})=>{
        if("__TAURI_INTERNALS__" in window||!window.overviewFixture||!window.usageIdentityBoundary)throw Error("Actual synthetic web fixture required");
        const old=window.fetch, now=Date.parse(fixed), measuredAt=now-30_000, endpoint="/v1/responses";
        const baseURL="https://u.invalid"+endpoint, alternateURL="https://v.invalid"+endpoint;
        const specs=[
          {name:NAME,id:IDA,url:baseURL,calls:7,success:5,failed:2, input:40,read:2,write:1,out:17},
          {name:NAME,id:IDB,url:mode==="same-visible-identity"?baseURL:alternateURL,calls:11,success:9,failed:2,input:80,read:5,write:2,out:13},
          {name:UNIQUE,id:IDC,url:baseURL,calls:3,success:3,failed:0,input:20,read:0,write:0,out:10},
        ];
        const rows=[],models=[];
        for(const [i,s] of specs.entries()){
          // Canonical host Model identity with use_full_url=true and exact
          // normalized endpoint, not arbitrary hex. These are fictional
          // placeholder keys, never used in an API request, audit or label.
          const key="INERT_USAGE_GEOMETRY_MARKER_"+(i+1);
          const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode([s.url,s.id,key,s.name,endpoint].join("\n")));
          const hash=[...new Uint8Array(digest).slice(0,8)].map(x=>x.toString(16).padStart(2,"0")).join("");
          const stamp=now-86400000+i;
          models.push({model_hash:hash,sort_order:i+1,display_name:s.name,group_name:null,type:"openai",
            base_url:s.url,use_full_url:true,api_key:key,tooltip_data:"Synthetic usage fixture",model_id:s.id,reasoning_effort:null,openai_endpoint:endpoint,
            openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,custom_headers:{},strip_images:false,
            anthropic_extra_params_enabled:false,anthropic_extra_params:{},context_window_tokens:4096,max_completion_tokens:512,
            anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,
            system_prompt_enabled:false,system_prompt:"",system_prompt_position:"before",created_at_ms:stamp,updated_at_ms:stamp});
          const prompt=s.input+s.read+s.write;
          rows.push({model_hash:hash,model_id:s.id,display_name:s.name,provider_type:"openai-responses",provider_url:s.url,
            metrics:{llm_calls:s.calls,successful_calls:s.success,failed_calls:s.failed,token_usage:prompt+s.out,prompt_tokens:prompt,
              input_tokens:s.input,cache_read_tokens:s.read,cache_write_tokens:s.write,output_tokens:s.out}});
        }
        if(new Set(models.map(m=>m.model_hash)).size!==3||models.some(m=>!/^[a-f0-9]{16}$/.test(m.model_hash)))throw Error("Invalid canonical fictional model hashes");
        rows.sort((a,b)=>b.metrics.token_usage-a.metrics.token_usage);
        const totals=Object.fromEntries(Object.keys(rows[0].metrics).map(k=>[k,rows.reduce((sum,r)=>sum+r.metrics[k],0)]));
        const zeros=Object.fromEntries(Object.keys(totals).map(k=>[k,0]));
        if(totals.llm_calls!==21||totals.successful_calls!==17||totals.failed_calls!==4||totals.token_usage!==190)throw Error("Metric conservation");
        const p=window.usageIdentityProbe={phase:"catalog",receipts:[],denied:[],specs,hashes:models.map(m=>m.model_hash),rows};
        p.summary=()=>({phase:p.phase,receipts:p.receipts.map(r=>({kind:r.kind,phase:r.phase,start:r.start,end:r.end,interval:r.interval,granularity:r.granularity,
          bucketCount:r.bucketCount,consumed:r.response.bodyUsed,calls:r.calls,sourceCount:r.sourceCount,seriesConserved:r.seriesConserved})),
          denied:p.denied.slice(),boundary:{...window.usageIdentityBoundary}});
        function overview(u){
          const day=86400000,hour=3600000,minute=60000,hasRange=u.searchParams.has("start_ms"),explicit=Number(u.searchParams.get("bucket_ms"));
          if(u.searchParams.has("model_hashes"))throw Error("Fixture did not select a model filter");
          let start,end,step,first,count;
          if(hasRange){
            start=Number(u.searchParams.get("start_ms"));end=Number(u.searchParams.get("end_ms"));
            if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end)throw Error("Invalid actual range");
            step=explicit>=minute?explicit:end-start<=hour?minute:end-start<=60*hour?hour:day;
            do{first=Math.floor(start/step)*step;count=(Math.floor((end-1)/step)*step-first)/step+1;if(count>1440)step*=2;}while(count>1440);
          }else{
            step=day;first=Math.floor(now/day)*day-364*day;count=365;start=first;end=now;
          }
          const included=start<=measuredAt&&measuredAt<end, actual=included?totals:zeros;
          const selected=included?rows:[];
          const measuredBucket=Math.floor(measuredAt/step)*step;
          const series=Array.from({length:count},(_,i)=>{
            const ms=first+i*step,at=included&&ms===measuredBucket;
            return {bucket_start_ms:ms,input_tokens:at?actual.input_tokens:0,cache_read_tokens:at?actual.cache_read_tokens:0,
              cache_write_tokens:at?actual.cache_write_tokens:0,output_tokens:at?actual.output_tokens:0};
          });
          const conserved=["input_tokens","cache_read_tokens","cache_write_tokens","output_tokens"].every(k=>series.reduce((sum,b)=>sum+b[k],0)===actual[k]);
          if(!conserved)throw Error("Fixture series totals not conserved");
          const granularity=step<hour?"minute":step<day?"hour":"day";
          const response=Response.json({metrics:actual,model_usage:selected,token_usage_granularity:granularity,token_usage_series:series});
          p.receipts.push({kind:!hasRange?"global":explicit===day?"annual":"range",phase:p.phase,start,end,interval:end-start,granularity,bucketCount:count,
            response,calls:actual.llm_calls,sourceCount:selected.length,seriesConserved:conserved});
          return response;
        }
        window.fetch=(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
          const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(u.origin!==location.origin||method!=="GET"){p.denied.push("unexpected operation");return Promise.resolve(Response.json({message:"Synthetic operation refused"},{status:403}));}
          if(u.pathname===root+"/overview")return Promise.resolve(overview(u));
          if(u.pathname===root+"/models"&&!u.search)return Promise.resolve(Response.json(models));
          if(u.pathname===root+"/channels"&&!u.search)return Promise.resolve(Response.json({channels:[],selection:{mode:"all"}}));
          return old(input,init);
        };
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        await appStore.refresh();
        const s=appStore.getSnapshot();
        return {
          modelCatalogAccepted:s.models.length===3&&s.models.every((m,i)=>m.model_hash===models[i].model_hash&&m.model_id===models[i].model_id&&m.display_name===models[i].display_name),
          globalAccepted:s.overview.metrics.llm_calls===21&&s.overview.model_usage.length===3&&s.overview.model_usage.every((r,i)=>r.model_hash===rows[i].model_hash&&r.metrics.llm_calls===rows[i].metrics.llm_calls),
          noModelsFilter:s.overviewModels.applied.length===0,
          specs:specs.map(s=>({name:s.name,id:s.id,host:new URL(s.url).hostname,calls:s.calls,success:s.success,failed:s.failed})),
          boundary:p.summary().boundary, denied:p.denied.slice(),
        };
      },{mode,NAME,UNIQUE,IDA,IDB,IDC,root,fixed});
      check(established.modelCatalogAccepted&&established.globalAccepted&&established.noModelsFilter&&safeAudit(established.boundary)&&!established.denied.length,
        "Actual canonical catalog and global aggregate acceptance missing",established);
      await page.evaluate(()=>{window.usageIdentityProbe.phase="hour";});
      const hour=page.getByRole("button",{name:L.hour,exact:true});
      await hour.waitFor({state:"visible",timeout:6000});check(await hour.isEnabled(),"Actual hour preset unavailable");
      await hour.click();
      await page.waitForFunction(()=>{
        const a=window.usageIdentityProbe.summary();
        return a.receipts.some(r=>r.phase==="hour"&&r.kind==="range"&&r.interval===3600000&&r.calls===21&&r.sourceCount===3&&r.seriesConserved&&r.consumed)&&
          a.receipts.some(r=>r.kind==="annual"&&r.calls===21&&r.sourceCount===3&&r.bucketCount===365&&r.seriesConserved&&r.consumed);
      },null,{timeout:6000});
      await page.waitForFunction(label=>{
        const b=[...document.querySelectorAll("button[aria-label]")].find(e=>e.getAttribute("aria-label")===label);
        return !!b&&b.querySelector("[title]")?.getAttribute("title")==="21";
      },L.metric,{timeout:6000});
      check(await hour.getAttribute("aria-pressed")==="true"&&await metric.isEnabled(),"Actual current accepted hour metric not shown");
      await page.setViewportSize({width:820,height:558});
      await metric.waitFor({state:"visible",timeout:6000});await metric.scrollIntoViewIfNeeded();await frames();
      await page.mouse.move(0,0); // no pointer activation/hover on an identity
      await metric.focus();check(await metric.evaluate(el=>el===document.activeElement),"Actual metric keyboard opener not focused");
      await page.keyboard.press("Enter");
      const dialog=page.getByRole("dialog",{name:L.dialog,exact:true});
      await dialog.waitFor({state:"visible",timeout:6000});await frames();
      const cards=dialog.locator("article");
      check(await cards.count()===3,"Actual three distinct usage cards not rendered");
      const expectedOrder=[11,7,3]; // server sorts by descending tokens: 100,60,30
      const order=await cards.evaluateAll(els=>els.map(e=>Number(e.querySelector("dl > div:first-child > dd")?.textContent)));
      check(same(order,expectedOrder),"Actual server-sorted synthetic cards or first metric mismatch",order);
      const cdp=await page.context().newCDPSession(page);
      const target=mode==="same-visible-identity";
      const widths=[820,390,820];
      const snapshots=[];
      const close=dialog.getByRole("button",{name:L.close,exact:true});
      const namedView=dialog.getByRole("region",{name:L.dialog,exact:true});
      const layout=()=>dialog.evaluate(d=>{
        const view=[...d.querySelectorAll("div")].find(el=>["auto","scroll"].includes(getComputedStyle(el).overflowY)&&!!el.querySelector("article"));
        if(!view)return {absent:true};
        const rect=el=>{const r=el.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
        const rows=[...view.querySelectorAll("article")].map(a=>{
          const wr=a.closest("[data-index]"),id=Number(a.querySelector("dl > div:first-child > dd")?.textContent);
          if(!wr)throw Error("Actual virtual row wrapper absent");
          return {idx:Number(wr.dataset.index),calls:id,row:rect(a),wrapper:rect(wr)};
        }).sort((a,b)=>a.idx-b.idx);
        const wrappers=[...view.querySelectorAll("[data-index]")];
        const spacer=wrappers[0]?.parentElement;
        const sr=spacer?rect(spacer):null;
        const gaps=rows.slice(1).map((r,i)=>r.wrapper.top-rows[i].wrapper.bottom);
        const measured=!!sr&&rows.length===3&&rows.every((r,i)=>r.idx===i&&
          Math.abs(r.row.height-r.wrapper.height)<=1&&r.row.top>=r.wrapper.top-1&&r.row.bottom<=r.wrapper.bottom+1)&&
          gaps.every(g=>Math.abs(g-12)<=2)&&rows[0].wrapper.top>=sr.top-1&&
          Math.abs(rows.at(-1).wrapper.bottom-sr.bottom)<=2;
        const active=document.activeElement;
        return {absent:false,measured,view:rect(view),rows,gaps,spacer:sr,overflow:view.scrollHeight>view.clientHeight+1,
          top:view.scrollTop,maxTop:view.scrollHeight-view.clientHeight,clientHeight:view.clientHeight,scrollHeight:view.scrollHeight,
          region:view.getAttribute("role"),tabIndex:view.getAttribute("tabindex"),
          viewportFocused:active===view,inside:d.contains(active),rowFocus:!!active?.closest("article"),
          viewportName:view.getAttribute("aria-label")};
      });
      const settleLayout=async()=>{
        await page.waitForFunction(()=>{
          const d=document.querySelector('[role="dialog"][aria-modal="true"]');
          if(!d)return false;
          const v=[...d.querySelectorAll("div")].find(el=>["auto","scroll"].includes(getComputedStyle(el).overflowY)&&!!el.querySelector("article"));
          if(!v)return false;
          const rows=[...v.querySelectorAll("article")].map(a=>({a,w:a.closest("[data-index]")}));
          if(rows.length!==3||rows.some(r=>!r.w))return false;
          const w=rows.map(r=>r.w.getBoundingClientRect()),a=rows.map(r=>r.a.getBoundingClientRect()),sp=rows[0].w.parentElement.getBoundingClientRect();
          return rows.every((r,i)=>Number(r.w.dataset.index)===i&&Math.abs(a[i].height-w[i].height)<=1)&&
            w.slice(1).every((r,i)=>Math.abs(r.top-w[i].bottom-12)<=2)&&Math.abs(w.at(-1).bottom-sp.bottom)<=2;
        },null,{timeout:8000});
        await frames();await page.waitForTimeout(100);await frames();
        const a=await layout();check(!a.absent&&a.measured&&same(a.rows.map(r=>r.calls),expectedOrder),
          "Existing virtual height measurement, order and actual 12px inter-row gaps after reflow",a);
        return a;
      };
      try{
        await cdp.send("DOM.enable");await cdp.send("Accessibility.enable");
        for(const [step,width] of widths.entries()){
          await page.setViewportSize({width,height:558});
          await frames();
          const preLayout=await settleLayout();
          check(await cards.count()===3&&preLayout.rows.every(r=>r.row.height<=preLayout.clientHeight+1),
            "Each actual row must fit independently within the scroll viewport; never prove full visibility by clip",preLayout);
          if(target)check(preLayout.overflow,"Candidate long wrapped rows must exercise an actually overflowing virtual viewport");
          const witnesses=[];
          for(const spec of established.specs){
            const card=cards.filter({has:page.locator("dl > div:first-child > dd").filter({hasText:new RegExp("^"+spec.calls+"$")})});
            check(await card.count()===1,"Exact distinct metric row missing");
            // Bring each real card into the viewport only for geometry sampling.
            // Native Home/End scrolling is tested separately below, never
            // inferred from the programmatic scroll used for per-card measurement.
            await card.scrollIntoViewIfNeeded();await frames();
            const dom=await card.evaluate((el,{spec,L,IDA,IDB,IDC})=>{
              const p=window.usageIdentityProbe,exactly=p.rows.find(r=>r.model_id===spec.id);
              const norm=x=>String(x??"").replace(/\s+/gu," ").trim();
              const rect=n=>{const r=n.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
              const article=rect(el),values=el.querySelector("dl"),strong=el.querySelector("strong");
              const identityRoots=[...el.children].slice(0,[...el.children].indexOf(values));
              const publicRoots=identityRoots.filter(n=>norm(n.textContent)===spec.id);
              const provider=[...el.querySelectorAll("[title]")].find(n=>n.title===exactly.provider_url+"\n"+exactly.model_hash);
              const forbidden=v=>/INERT_USAGE_GEOMETRY_MARKER_|https?:\/\/|\/v1\/responses/i.test(String(v??""))||
                p.hashes.some(h=>String(v??"").toLowerCase().includes(h));
              function clipFor(parent){
                const clip={l:Math.max(0,article.left),r:Math.min(innerWidth,article.right),t:Math.max(0,article.top),b:Math.min(innerHeight,article.bottom)};
                for(let a=parent;a;a=a.parentElement){
                  const s=getComputedStyle(a),r=a.getBoundingClientRect();
                  if(s.visibility!=="visible"||s.display==="none"||Number(s.opacity)===0||s.contentVisibility==="hidden"||
                    (s.clipPath&&s.clipPath!=="none")||(s.clip&&s.clip!=="auto"))return null;
                  const x=r.left+a.clientLeft,y=r.top+a.clientTop;
                  if(/(?:auto|scroll|hidden|clip)/.test(s.overflowX)){clip.l=Math.max(clip.l,x);clip.r=Math.min(clip.r,x+a.clientWidth);}
                  if(/(?:auto|scroll|hidden|clip)/.test(s.overflowY)){clip.t=Math.max(clip.t,y);clip.b=Math.min(clip.b,y+a.clientHeight);}
                }
                return clip;
              }
              function measureText(node){
                if(!node)return null;
                const r=rect(node),s=getComputedStyle(node),clip=clipFor(node),range=document.createRange();
                range.selectNodeContents(node);
                const lines=[...range.getClientRects()].filter(q=>q.width>0.5&&q.height>1).map(q=>{
                  const hit=document.elementFromPoint(q.left+q.width/2,q.top+q.height/2);
                  return {left:q.left,right:q.right,top:q.top,bottom:q.bottom,width:q.width,height:q.height,
                    hit:!!hit&&(hit===node||node.contains(hit))};
                });
                const within=!!clip&&lines.length>0&&lines.every(q=>q.left>=Math.max(clip.l,r.left)-1.5&&
                  q.right<=Math.min(clip.r,r.right)+1.5&&q.top>=Math.max(clip.t,r.top)-1.5&&q.bottom<=Math.min(clip.b,r.bottom)+1.5&&q.hit);
                // Multiple fragment rectangles can share one line. Group by
                // measured top, rather than treating arbitrary text length as wrap.
                const tops=[];
                for(const q of lines)if(!tops.some(y=>Math.abs(y-q.top)<=1))tops.push(q.top);
                return {text:norm(node.textContent),box:r,lines,lineCount:tops.length,within,
                  horizontalOverflow:node.scrollWidth-node.clientWidth,overflowWrap:s.overflowWrap,textOverflow:s.textOverflow,
                  colorVisible:s.color!=="transparent"&&!/rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(s.color)};
              }
              const label=measureText(strong),providerInfo=measureText(provider),extra=publicRoots.length===1?measureText(publicRoots[0]):null;
              const visibleIdentity=norm(identityRoots.map(n=>n.textContent).join(" "));
              const metricFields=[...values.querySelectorAll(":scope > div")].map(n=>{
                const dt=n.querySelector("dt"),dd=n.querySelector("dd"),l=measureText(dt),v=measureText(dd);
                return {label:l?.text,value:v?.text,labelTitleCorrect:dt?.title===l?.text,valueTitleCorrect:dd?.title===v?.text,
                  labelGeometry:l,valueGeometry:v,ordered:!!l&&!!v&&l.box.bottom<=v.box.top+1};
              });
              const good=q=>!!q&&q.within&&q.horizontalOverflow<=1&&q.colorVisible;
              const identityBoxes=[label?.box,...(extra?[extra.box]:[]),providerInfo?.box,rect(values)];
              const ordered=identityBoxes.every(Boolean)&&identityBoxes.slice(1).every((b,i)=>identityBoxes[i].bottom<=b.top+1);
              const allMetricNonOverlap=metricFields.every((a,i)=>metricFields.slice(i+1).every(b=>{
                const A=[a.labelGeometry?.box,a.valueGeometry?.box],B=[b.labelGeometry?.box,b.valueGeometry?.box];
                return A.every(x=>x&&B.every(y=>y&&(x.right<=y.left+1||y.right<=x.left+1||x.bottom<=y.top+1||y.bottom<=x.top+1)));
              }));
              const clip=clipFor(el);
              const cardFullyVisible=!!clip&&article.left>=clip.l-1.5&&article.right<=clip.r+1.5&&article.top>=clip.t-1.5&&article.bottom<=clip.b+1.5;
              return {article,visibleIdentity,publicRootCount:publicRoots.length,label,providerInfo,extra,metricFields,
                publicIdVisible:good(extra)&&extra.text===spec.id,otherPublicIdVisible:[IDA,IDB,IDC].some(id=>id!==spec.id&&visibleIdentity.includes(id)),
                oldModelTitle:strong?.title===spec.id,oldProviderTitle:!!provider,unsafeVisible:forbidden(visibleIdentity),
                cardFullyVisible,baseGeometry:good(label)&&label.text===spec.name&&good(providerInfo)&&providerInfo.text.includes(spec.host)&&
                  ordered&&allMetricNonOverlap&&metricFields.every(f=>good(f.labelGeometry)&&good(f.valueGeometry)&&f.ordered&&f.labelTitleCorrect&&f.valueTitleCorrect),
                ordered,allMetricNonOverlap};
            },{spec,L,IDA,IDB,IDC});
            const expectedFields=[{label:L.calls,value:String(spec.calls)},{label:L.success,value:String(spec.success)},{label:L.failure,value:String(spec.failed)}];
            check(dom.cardFullyVisible&&dom.baseGeometry&&dom.oldModelTitle&&dom.oldProviderTitle&&!dom.unsafeVisible&&!dom.otherPublicIdVisible&&
              same(dom.metricFields.map(({label,value})=>({label,value})),expectedFields),
              "Full actual row/metric geometry, exact fields and safe unchanged legacy controls", {calls:spec.calls,dom});
            const shouldQualify=target&&spec.id!==IDC;
            const publicGeometry=shouldQualify?dom.publicRootCount===1&&dom.publicIdVisible&&dom.extra.lineCount>=2&&
              dom.extra.textOverflow!=="ellipsis"&&dom.extra.horizontalOverflow<=1&&dom.extra.text===spec.id:
              dom.publicRootCount===0&&!dom.publicIdVisible;
            check(publicGeometry,"Candidate-positive actual long own ID must wrap fully or ordinary control must remain unchanged",{calls:spec.calls,width,dom});
            // Actual computed AX for this unique numeric card, not DOM
            // getAttribute alone; distinguish exact article name from old
            // title-exposed descendant ID. Avoid logging raw descendants.
            const expr="Array.from(document.querySelectorAll('[role=dialog][aria-modal=true] article')).find(e=>Number(e.querySelector('dl > div:first-child > dd')?.textContent)==="+spec.calls+")";
            const {result}=await cdp.send("Runtime.evaluate",{expression:expr,returnByValue:false});
            check(!!result.objectId,"Missing actual article DOM node");
            let backend;
            try{backend=(await cdp.send("DOM.describeNode",{objectId:result.objectId})).node.backendNodeId;}
            finally{await cdp.send("Runtime.releaseObject",{objectId:result.objectId});}
            const {nodes}=await cdp.send("Accessibility.getFullAXTree");
            const byId=new Map(nodes.map(n=>[n.nodeId,n])),article=nodes.find(n=>n.backendDOMNodeId===backend);
            check(article&&!article.ignored&&article.role?.value==="article","Actual article absent from computed AX");
            const inArticle=node=>{
              const visited=new Set();
              for(let n=node;n&&!visited.has(n.nodeId);){
                if(n.nodeId===article.nodeId)return true;visited.add(n.nodeId);
                n=byId.get(n.parentId)??nodes.find(x=>x.childIds?.includes(n.nodeId));
              }
              return false;
            };
            const scope=norm([article.name?.value,article.description?.value].filter(Boolean).join(" "));
            const desc=nodes.filter(n=>!n.ignored&&n.nodeId!==article.nodeId&&inArticle(n)).flatMap(n=>[n.name?.value,n.description?.value,n.value?.value].filter(Boolean)).map(norm);
            const valuesInAX=[String(spec.calls),String(spec.success),String(spec.failed)].every(v=>desc.some(x=>x===v));
            const scopeUnsafe=/INERT_USAGE_GEOMETRY_MARKER_|https?:\/\/|\/v1\/responses/i.test(scope)||
              await page.evaluate(scope=>window.usageIdentityProbe.hashes.some(h=>scope.toLowerCase().includes(h)),scope);
            const expectedScope=shouldQualify?norm(spec.name+" · "+spec.id):spec.name;
            const scopeOther=[IDA,IDB,IDC].some(id=>id!==spec.id&&scope.includes(id));
            check(scope===expectedScope&&valuesInAX&&!scopeUnsafe&&!scopeOther&&
              (!shouldQualify||desc.some(text=>text===spec.id)),
              "Exact actual scoped article identity and metric AX, no other ID or raw hash/key/URL",{calls:spec.calls,scopeUnsafe,scopeOther});
            witnesses.push({calls:spec.calls,id:spec.id,name:spec.name,qualified:shouldQualify,scope,valuesInAX,
              scopeUnsafe,scopeOther,publicGeometry,dom});
          }
          const measured=await settleLayout();
          // Actual keyboard reachability of the remeasured list after each
          // width. Measurement scrollIntoView did NOT qualify this control.
          await close.focus();check(await close.evaluate(el=>el===document.activeElement),"Actual Close focus seed");
          await page.keyboard.press("Tab");await frames();
          let keyboard;
          if(measured.overflow){
            const f=await layout();
            check(await namedView.count()===1&&f.viewportFocused&&f.inside&&!f.rowFocus&&f.tabIndex==="0"&&
              f.viewportName===L.dialog,"Exactly one actual named scrolling tab stop (not row actions)",f);
            await page.keyboard.press("Home");
            await page.waitForFunction(()=>{
              const d=document.querySelector('[role="dialog"][aria-modal="true"]');
              const v=d&&[...d.querySelectorAll("div")].find(el=>["auto","scroll"].includes(getComputedStyle(el).overflowY)&&!!el.querySelector("article"));
              return !!v&&v===document.activeElement&&v.scrollTop<=1;
            },null,{timeout:4000});
            await frames();const home=await layout();
            const first=home.rows[0].row;
            check(first.top>=home.view.top-2&&first.bottom<=home.view.bottom+2,"First actual measured full row reachable via Home",home);
            await page.keyboard.press("End");
            await page.waitForFunction(()=>{
              const d=document.querySelector('[role="dialog"][aria-modal="true"]');
              const v=d&&[...d.querySelectorAll("div")].find(el=>["auto","scroll"].includes(getComputedStyle(el).overflowY)&&!!el.querySelector("article"));
              return !!v&&v===document.activeElement&&Math.abs(v.scrollTop-(v.scrollHeight-v.clientHeight))<=2;
            },null,{timeout:4000});
            await frames();const end=await layout(),last=end.rows.at(-1).row;
            check(end.top>home.top+1&&end.measured&&last.top>=end.view.top-2&&last.bottom<=end.view.bottom+2,
              "Native End reaches entire final virtual row, after dynamic heights (no clipped final card)",end);
            await page.keyboard.press("Home");
            await page.waitForFunction(()=>{
              const d=document.querySelector('[role="dialog"][aria-modal="true"]');
              const v=d&&[...d.querySelectorAll("div")].find(el=>["auto","scroll"].includes(getComputedStyle(el).overflowY)&&!!el.querySelector("article"));
              return !!v&&v===document.activeElement&&v.scrollTop<=1;
            },null,{timeout:4000});
            await page.keyboard.press("Shift+Tab");await frames();
            const back=await close.evaluate(el=>el===document.activeElement);
            check(back,"Native reverse Tab returns Close, no added row focus stop");
            keyboard={overflow:true,home,end,back,measured:true};
          }else{
            const back=await close.evaluate(el=>el===document.activeElement),f=await layout();
            check(!target&&back&&await namedView.count()===0&&f.tabIndex===null&&!f.rowFocus,
              "Fitting ordinary control has no additional Tab stop; no target bypass");
            keyboard={overflow:false,back,measured:true};
          }
          snapshots.push({step,width,viewportHeight:558,witnesses,layout:measured,keyboard});
        }
      }finally{await cdp.detach();}
      // Geometry-positive comparison only; the frozen short-ID V1.3 remains
      // the only RED oracle. Both long rows at 390 must occupy more real
      // lines and heights, and widening again returns the measured layout.
      const [wide,narrow,wideAgain]=snapshots;
      const reflow=snapshots.length===3&&same(snapshots.map(s=>s.width),widths)&&
        wide.witnesses.every((w,i)=>{
          const n=narrow.witnesses[i],r=wideAgain.witnesses[i];
          if(w.id!==n.id||w.id!==r.id||w.scope!==n.scope||w.scope!==r.scope||
            Math.abs(w.dom.article.height-r.dom.article.height)>2)return false;
          return w.qualified?n.dom.extra.lineCount>w.dom.extra.lineCount&&
            n.dom.article.height>w.dom.article.height+1&&r.dom.extra.lineCount===w.dom.extra.lineCount:true;
        });
      check(reflow,"Actual narrower long ID wraps further and wide reentry remeasures same card heights, with unchanged identities");
      // Return to the exact initial viewport before testing old opener focus.
      await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden",timeout:6000});await frames();
      const restored=await metric.evaluate(el=>el===document.activeElement);
      const audit=await page.evaluate(()=>window.usageIdentityProbe.summary());
      check(restored&&safeAudit(audit.boundary)&&!audit.denied.length&&
        same(audit.boundary.actions,[{kind:"hour",trusted:true},{kind:"metric-keyboard",trusted:true,detail:0}])&&allSafe(),
        "Actual Escape/return focus, exact trusted action sequence and strict boundary");
      const evidence=audit.receipts.filter(r=>r.kind==="range"&&r.phase==="hour"&&r.interval===3600000&&r.consumed);
      const readEvidence=evidence.length>0&&evidence.every(r=>r.calls===21&&r.sourceCount===3&&r.bucketCount===60&&
        r.granularity==="minute"&&r.seriesConserved);
      check(readEvidence,"Exact actual accepted hour aggregate receipt remains 21 calls/3 stable rows/60 buckets");
      records.push({locale,mode,target,snapshots,reflow,restored,readEvidence,readReceipts:evidence,actualTrustedActions:audit.boundary.actions,
        qualifiedLongIds:target?[IDA.length,IDB.length]:[],safe:safeAudit(audit.boundary)});
    }
  }finally{await page.unroute("**/*",guard);for(const [k,v] of Object.entries(listeners))page.off(k,v);}
  const targets=records.filter(r=>r.target),controls=records.filter(r=>!r.target);
  const complete=records.length===4&&targets.length===2&&controls.length===2&&records.every(r=>r.snapshots.length===3&&
    r.snapshots.every(s=>s.witnesses.length===3&&s.witnesses.every(w=>w.publicGeometry&&w.dom.baseGeometry&&w.dom.cardFullyVisible&&w.valuesInAX)&&
      s.layout.measured&&s.keyboard.measured&&s.keyboard.back)&&r.reflow&&r.restored&&r.readEvidence&&r.safe);
  const boundarySafe=allSafe();
  return {passed:complete&&boundarySafe,complete,boundarySafe,targetCount:targets.length,controlCount:controls.length,
    layoutSnapshots:records.reduce((n,r)=>n+r.snapshots.length,0),rowGeometryChecks:records.reduce((n,r)=>n+r.snapshots.reduce((m,s)=>m+s.witnesses.length,0),0),
    records,transport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,requestFailures,
    realWrites:0,realModelCalls:0,scope:"Candidate-visible long public IDs only; no new RED claim. Actual accepted synthetic usage rows, full Range/hit/metric geometry, virtual measurement and native Home/End at 820/390/820, computed AX article and unique controls; no real provider/configuration/request or history mutation."};
}