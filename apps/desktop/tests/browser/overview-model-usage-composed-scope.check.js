async page => {
  const check = (ok, why, detail) => { if (!ok) throw Error(why + (detail === undefined ? "" : ": " + JSON.stringify(detail))); };
  const norm = x => String(x ?? "").normalize("NFKC").replace(/\s+/gu, " ").trim();
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(()=>document.documentElement.dataset.fixtureBootstrap==="overview-model-usage-composed-scope-v1"&&
      !("overviewFixture" in window)&&!("__TAURI_INTERNALS__" in window)), "Exact neutral isolated synthetic bootstrap");
  const root = "/__byok-api__/api", fixed = "2026-12-18T12:00:00.000Z";
  const dictionary = {
    "zh-CN": { hour:"近1小时", metric:"按模型查看：LLM 调用", dialog:"LLM 调用 · 按模型统计", calls:"LLM 调用", success:"成功", failure:"异常", close:"关闭" },
    "en-US": { hour:"Last hour", metric:"View by model: LLM calls", dialog:"LLM calls · By model", calls:"LLM calls", success:"Successful", failure:"Failed", close:"Close" }
  };
  const modes = ["same-visible-identity", "distinct-provider-control"];
  const cases = Object.keys(dictionary).flatMap(locale => modes.map(mode => ({locale,mode})));
  const NAME="Fictional shared usage model";
  const IDA="fictional-usage-alpha", IDB="fictional-usage-beta", IDC="fictional-usage-control";
  // C is an ordinary distinct legal literal display name, not a new
  // generated qualifier or its actual public ID. It occupies A's naive
  // proposed article accessible name, while C's own ID stays distinct.
  const UNIQUE=NAME+" · "+IDA;
  const transport=[], pageErrors=[], consoleErrors=[], httpErrors=[], popups=[], downloads=[], pickers=[], records=[];
  const onErr=e=>pageErrors.push(String(e)), onConsole=m=>{if(m.type()==="error")consoleErrors.push(m.text());};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname]);};
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{});}, onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{});};
  const onPicker=()=>pickers.push(true);
  const listeners={pageerror:onErr,console:onConsole,response:onResponse,popup:onPopup,download:onDownload,filechooser:onPicker};
  for(const [k,v] of Object.entries(listeners))page.on(k,v);
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET" || (!["data:","blob:"].includes(u.protocol) && (u.origin!==origin || /^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      transport.push({method:m,kind:u.origin!==origin?"nonlocal":"api-or-operation"});return route.abort("blockedbyclient");
    }
    return route.fallback(); // preserve the independent outer runner guard
  };
  await page.route("**/*",guard);
  await page.addInitScript(({dictionary,modes})=>{
    if(window!==window.top)return;
    const url=new URL(location.href),locale=url.searchParams.get("usageIdentityLocale");
    if(url.pathname!=="/__byok-api__/tests/browser/overview.html"||url.hash!=="#/"||[...url.searchParams].length!==2||
      !Object.hasOwn(dictionary,locale)||!modes.includes(url.searchParams.get("usageIdentityMode"))||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(url.origin)||"__TAURI_INTERNALS__" in window)
        throw Error("Unexpected synthetic composition fixture route");
    // Install before the source fixture initializes; substitute only its
    // local synthetic locale seed, never visit Settings or change accounts.
    const initialSet=Storage.prototype.setItem;
    initialSet.call(localStorage,"cursor-byok.locale",locale);
    Storage.prototype.setItem=function(key,value){
      return initialSet.call(this,key,key==="cursor-byok.locale"&&this===localStorage?locale:value);
    };
    const b=window.usageIdentityBoundary={denied:[],forbiddenClicks:[],actions:[],openAttempts:0,clipboardAttempts:0,fileAttempts:0};
    const forbiddenPath=/(?:^|\/)(?:resources|oauth|actions|export|import|discover|test|open-external-url|copy)(?:\/|$)/i;
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
      const m=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||m!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null)||forbiddenPath.test(u.pathname)){
        b.denied.push({method:m,kind:u.origin!==location.origin?"external":"operation"});return Promise.resolve(Response.json({message:"Synthetic boundary denied operation"},{status:403}));
      }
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
  },{dictionary,modes});
  await page.clock.setFixedTime(new Date(fixed));
  const frames=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  const allSafe=()=>[transport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0);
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
        const baseURL="https://usage-identity.invalid"+endpoint, alternateURL="https://usage-other.invalid"+endpoint;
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
          const key="INERT_USAGE_IDENTITY_MARKER_"+(i+1);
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
          if(u.origin!==location.origin||method!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null)){p.denied.push("unexpected operation");return Promise.resolve(Response.json({message:"Synthetic operation refused"},{status:403}));}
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
      const witnesses=[];
      try{
        await cdp.send("DOM.enable");await cdp.send("Accessibility.enable");
        for(const spec of established.specs){
          const card=cards.filter({has:page.locator("dl > div:first-child > dd").filter({hasText:new RegExp("^"+spec.calls+"$")})});
          check(await card.count()===1,"Exact distinct metric row missing");
          await card.scrollIntoViewIfNeeded();await frames();
          const dom=await card.evaluate((el,{spec})=>{
            const p=window.usageIdentityProbe, exactly=p.rows.find(r=>r.model_id===spec.id);
            const norm=x=>String(x??"").replace(/\s+/gu," ").trim();
            const articleRect=el.getBoundingClientRect(), values=el.querySelector("dl");
            const identityRoots=[...el.children].slice(0,[...el.children].indexOf(values));
            const text=[],clipped=[];
            function clipFor(parent){
              const clip={l:Math.max(0,articleRect.left),r:Math.min(innerWidth,articleRect.right),
                t:Math.max(0,articleRect.top),b:Math.min(innerHeight,articleRect.bottom)};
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
            for(const root of identityRoots){
              const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
              for(let n=walker.nextNode();n;n=walker.nextNode()){
                const parent=n.parentElement,value=norm(n.textContent);
                if(!parent||!value)continue;
                const clip=clipFor(parent);if(!clip)continue; // hidden text is not a visible qualifier
                const s=getComputedStyle(parent);if(s.color==="transparent"||/rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(s.color))continue;
                const range=document.createRange();range.selectNodeContents(n);
                const rects=[...range.getClientRects()].filter(r=>r.width>0.5&&r.height>1);
                if(rects.length&&rects.every(r=>r.left>=clip.l-2&&r.right<=clip.r+2&&r.top>=clip.t-2&&r.bottom<=clip.b+2))text.push(value);
                else if(rects.length)clipped.push(true);
              }
            }
            const visibleIdentity=norm(text.join(" ")), strong=el.querySelector("strong"), providerTitle=[...el.querySelectorAll("[title]")].find(n=>n.title===exactly.provider_url+"\n"+exactly.model_hash);
            const forbidden=v=>/INERT_USAGE_IDENTITY_MARKER_|https?:\/\/|\/v1\/responses/i.test(String(v??""))||
              p.hashes.some(h=>String(v??"").toLowerCase().includes(h));
            const metricFields=[...values.querySelectorAll(":scope > div")].map(n=>({label:n.querySelector("dt")?.textContent?.trim(),value:n.querySelector("dd")?.textContent?.trim()}));
            return {visibleIdentity,identityClipped:clipped.length>0,displayVisible:visibleIdentity.includes(spec.name),providerVisible:visibleIdentity.includes(spec.host),
              publicIdVisible:visibleIdentity.includes(spec.id),otherPublicIdVisible:p.specs.some(s=>s.id!==spec.id&&visibleIdentity.includes(s.id)),
              existingModelTitle:strong?.title===spec.id,existingProviderTitle:!!providerTitle,unsafeVisible:forbidden(visibleIdentity),metricFields};
          },{spec});
          check(!dom.identityClipped&&dom.displayVisible&&dom.providerVisible&&dom.existingModelTitle&&dom.existingProviderTitle&&!dom.unsafeVisible&&
            same(dom.metricFields,[{label:L.calls,value:String(spec.calls)},{label:L.success,value:String(spec.success)},{label:L.failure,value:String(spec.failed)}]),
            "Actual visible/metric/legacy-title control failed (not identity RED)",{calls:spec.calls,...dom});
          // Identify the actual DOM card by its unique numeric calls value.
          const expr="Array.from(document.querySelectorAll('[role=dialog][aria-modal=true] article')).find(e=>Number(e.querySelector('dl > div:first-child > dd')?.textContent)==="+spec.calls+")";
          const {result}=await cdp.send("Runtime.evaluate",{expression:expr,returnByValue:false});
          check(!!result.objectId,"Missing actual article DOM node");
          let backend;
          try{backend=(await cdp.send("DOM.describeNode",{objectId:result.objectId})).node.backendNodeId;}
          finally{await cdp.send("Runtime.releaseObject",{objectId:result.objectId});}
          const {nodes}=await cdp.send("Accessibility.getFullAXTree");
          const byId=new Map(nodes.map(n=>[n.nodeId,n]));
          const article=nodes.find(n=>n.backendDOMNodeId===backend);
          check(article&&!article.ignored&&article.role?.value==="article","Actual article absent from computed AX");
          const inArticle=node=>{
            const visited=new Set();
            for(let n=node;n&&!visited.has(n.nodeId);){
              if(n.nodeId===article.nodeId)return true;visited.add(n.nodeId);
              n=byId.get(n.parentId)??nodes.find(x=>x.childIds?.includes(n.nodeId));
            }return false;
          };
          const articleName=norm(article.name?.value),articleDescription=norm(article.description?.value);
          const scope=norm([articleName,articleDescription].filter(Boolean).join(" "));
          const descendantNames=nodes.filter(n=>!n.ignored&&inArticle(n)).flatMap(n=>[n.name?.value,n.description?.value,n.value?.value].filter(Boolean)).map(norm);
          const containsId=descendantNames.some(x=>x.includes(spec.id));
          const valuesInAX=[String(spec.calls),String(spec.success),String(spec.failed)].every(v=>descendantNames.some(x=>x===v));
          // Existing native provider title can contain URL/hash in descendant
          // descriptions. Do not expose/log those; only test new article scope.
          const scopeUnsafe=/INERT_USAGE_IDENTITY_MARKER_|https?:\/\/|\/v1\/responses/i.test(scope)||
            await page.evaluate(scope=>window.usageIdentityProbe.hashes.some(h=>scope.toLowerCase().includes(h)),scope);
          check(valuesInAX&&!scopeUnsafe&&scope.includes(spec.name),"Actual metric AX descendants or safe article scope missing",{calls:spec.calls});
          witnesses.push({calls:spec.calls,publicId:spec.id,display:spec.name,host:spec.host,visible:dom.visibleIdentity,
            publicIdVisible:dom.publicIdVisible,otherPublicIdVisible:dom.otherPublicIdVisible,
            articleName,articleDescription,scope,scopeOwnId:scope.includes(spec.id),scopeOtherId:[IDA,IDB,IDC].some(id=>id!==spec.id&&scope.includes(id)),
            scopeUnsafe,publicIdInAnyAXDescendant:containsId,metricsCorrect:true,geometryCorrect:true});
        }
      }finally{await cdp.detach();}
      // Native Tab cycle only from the existing safe Close; no focus to
      // articles, no hover and no arbitrary click. Test existing keyboard
      // scrolling if this actual viewport overflows; preserve old #174.
      const close=dialog.getByRole("button",{name:L.close,exact:true});
      check(await close.count()===1,"Expected one safe Close");
      await close.focus();check(await close.evaluate(el=>el===document.activeElement),"Actual close starting focus missing");
      const focusState=()=>dialog.evaluate(d=>{
        const a=document.activeElement, p=window.usageIdentityProbe;
        const view=[...d.querySelectorAll("div")].find(el=>["auto","scroll"].includes(getComputedStyle(el).overflowY)&&!!el.querySelector("article"));
        const tooltip=[...document.querySelectorAll('[role=tooltip]')].filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility==="visible");
        const described=String(a?.getAttribute("aria-describedby")??"").split(/\s+/).map(id=>document.getElementById(id)?.textContent??"").join(" ");
        const disclosure=[a?.getAttribute("aria-label"),a?.getAttribute("title"),described,...tooltip.map(el=>el.textContent)].filter(Boolean).join(" ");
        return {inside:!!a&&d.contains(a),rowFocus:!!a?.closest("article"),publicIdDisclosed:p.specs.some(x=>disclosure.includes(x.id)),
          overflow:Boolean(view&&view.scrollHeight>view.clientHeight+1),viewportFocused:a===view,top:view?.scrollTop??0};
      });
      const trace=[];let cycled=false,scrollProved=false,sawViewport=false;
      const initialFocus=await focusState();
      for(let i=0;i<16;i++){
        await page.keyboard.press("Tab");await frames();
        const f=await focusState();trace.push(f);
        check(f.inside,"Native Tab escaped active modal");
        if(f.viewportFocused){
          sawViewport=true;
          if(f.overflow&&!scrollProved){
            await page.keyboard.press("Home");await page.waitForTimeout(320);const top=(await focusState()).top;
            await page.keyboard.press("End");await page.waitForTimeout(320);const bottom=(await focusState()).top;
            scrollProved=bottom>top+1;
            await page.keyboard.press("Home");await page.waitForTimeout(320);
          }
        }
        if(await close.evaluate(el=>el===document.activeElement)){cycled=true;break;}
      }
      const keyboardHealthy=cycled&&(!initialFocus.overflow||(sawViewport&&scrollProved));
      check(keyboardHealthy,"Existing keyboard scrolling/focus-trap control failed; not qualified identity RED",{initialFocus,cycled,sawViewport,scrollProved,trace});
      const anyRowFocus=trace.some(x=>x.rowFocus),keyboardDisclosure=trace.some(x=>x.publicIdDisclosed);
      await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden",timeout:6000});await frames();
      const restored=await metric.evaluate(el=>el===document.activeElement);
      const audit=await page.evaluate(()=>window.usageIdentityProbe.summary());
      check(restored&&safeAudit(audit.boundary)&&!audit.denied.length&&same(audit.boundary.actions,[{kind:"hour",trusted:true},{kind:"metric-keyboard",trusted:true,detail:0}])&&allSafe(),
        "Actual Escape, exact trusted operations or boundary control failed");
      const [a,b,c]=witnesses;
      const key=v=>norm(v).toLocaleLowerCase(locale);
      const originalVisible=w=>norm(w.display+" "+w.host+" · openai-responses");
      const promotedVisible=w=>norm(w.display+" "+w.publicId+" "+w.host+" · openai-responses");
      const baseScopeA=NAME+" · "+IDA,baseScopeB=NAME+" · "+IDB;
      const candidateScopeA=baseScopeA+" (#1)";
      // C's existing literal name contains A's safe public ID by design.
      // Its exact original visible text and exact computed article NAME plus
      // empty description must remain untouched. Do not misclassify the
      // old literal substring as a new foreign ID disclosure.
      const literalCUnchanged=c.display===UNIQUE&&c.publicId===IDC&&c.visible===originalVisible(c)&&
        c.articleName===UNIQUE&&c.articleDescription===""&&c.scope===UNIQUE&&!c.publicIdVisible&&!c.scopeOwnId&&
        !c.scopeUnsafe&&c.metricsCorrect&&c.geometryCorrect;
      check(literalCUnchanged,"Original uniquely named literal C changed or is not the exact control",c);
      const target=mode==="same-visible-identity";
      const aOriginal=a.visible===originalVisible(a)&&a.articleName===NAME&&a.articleDescription===""&&!a.publicIdVisible&&!a.scopeOwnId;
      const bOriginal=b.visible===originalVisible(b)&&b.articleName===NAME&&b.articleDescription===""&&!b.publicIdVisible&&!b.scopeOwnId;
      const promotedSafe=a.visible===promotedVisible(a)&&b.visible===promotedVisible(b)&&a.publicIdVisible&&b.publicIdVisible&&
        !a.otherPublicIdVisible&&!b.otherPublicIdVisible&&a.scopeOwnId&&b.scopeOwnId&&!a.scopeOtherId&&!b.scopeOtherId&&
        !a.scopeUnsafe&&!b.scopeUnsafe&&a.articleDescription===""&&b.articleDescription==="";
      const allThreeUnique=new Set([a.articleName,b.articleName,c.articleName].map(key)).size===3;
      const composedNameCollision=key(a.articleName)===key(c.articleName);
      const neutralControl=!target&&a.host!==b.host&&aOriginal&&bOriginal&&key(a.visible)!==key(b.visible);
      const baselineOriginalOnly=target&&aOriginal&&bOriginal&&key(a.visible)===key(b.visible)&&
        key(a.articleName)===key(b.articleName)&&!composedNameCollision&&!anyRowFocus&&!keyboardDisclosure;
      // The naive candidate improved A/B's own public identity, yet A's
      // actual computed article name now equals previously distinct C.
      const qualifiedComposedCollision=target&&promotedSafe&&a.articleName===baseScopeA&&b.articleName===baseScopeB&&
        key(a.articleName)!==key(b.articleName)&&composedNameCollision&&!allThreeUnique;
      const candidateSafe=target&&promotedSafe&&a.articleName===candidateScopeA&&b.articleName===baseScopeB&&
        allThreeUnique&&!composedNameCollision;
      const classification=target?(baselineOriginalOnly?"original-visible-collision-only":qualifiedComposedCollision?
        "actual-new-composed-article-name-collision":candidateSafe?"collision-safe-qualified-article-name":"unqualified-candidate-or-setup"):
        neutralControl?"distinct-provider-control":"control-changed";
      records.push({locale,mode,target,candidateSafe,neutralControl,classification,literalCUnchanged,aOriginal,bOriginal,promotedSafe,
        allThreeUnique,composedNameCollision,baselineOriginalOnly,qualifiedComposedCollision,keyboardHealthy,anyRowFocus,keyboardDisclosure,
        restored,witnesses,trace,readEvidence:audit.receipts.filter(r=>r.kind==="range"&&r.phase==="hour"&&r.interval===3600000&&r.consumed),
        actualTrustedActions:audit.boundary.actions});
    }
  }finally{await page.unroute("**/*",guard);for(const [k,v] of Object.entries(listeners))page.off(k,v);}
  const targets=records.filter(r=>r.target), controls=records.filter(r=>!r.target);
  const complete=records.length===4&&targets.length===2&&controls.length===2;
  const controlsHealthy=complete&&controls.every(r=>r.neutralControl&&r.keyboardHealthy&&r.literalCUnchanged&&r.restored);
  const boundarySafe=allSafe();
  const safeComplete=complete&&controlsHealthy&&boundarySafe&&targets.every(r=>r.keyboardHealthy&&r.literalCUnchanged&&r.restored);
  return {passed:safeComplete&&targets.every(r=>r.candidateSafe),complete,controlsHealthy,boundarySafe,
    baselineOriginalOnly:safeComplete&&targets.every(r=>r.baselineOriginalOnly),
    qualifiedComposedCollision:safeComplete&&targets.every(r=>r.qualifiedComposedCollision),
    qualifiedComposedLocales:safeComplete?targets.filter(r=>r.qualifiedComposedCollision).map(r=>r.locale):[],
    candidateSafeLocales:safeComplete?targets.filter(r=>r.candidateSafe).map(r=>r.locale):[],
    records,transport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,
    realWrites:0,realModelCalls:0,scope:"Actual distinct accepted literal C and two qualified public IDs on actual article AX names, visible identity and keyboard scroll. No total AX loss, native screen reader or real provider/config/usage claim."};
}