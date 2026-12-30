async function(page){
  const check=(v,m,d)=>{if(!v)throw Error("Fixture precondition: "+m+(d===undefined?"":": "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,marker="plugin-status-badge-contrast-v2";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&!window.pluginBadgeAudit&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral loopback bootstrap");
  const labels={
    "zh-CN":{configured:"已配置",unconfigured:"未配置"},
    "en-US":{configured:"Configured",unconfigured:"Not configured"}
  };
  const modes=[];
  for(const locale of Object.keys(labels))for(const theme of ["default-light","default-dark"]){
    for(const viewport of [{width:820,height:720},{width:550,height:820}])
      modes.push({id:locale+"-"+theme+"-"+viewport.width,locale,theme,viewport,forced:false,target:theme==="default-light"});
    modes.push({id:locale+"-"+theme+"-forced",locale,theme,viewport:{width:820,height:720},forced:true,target:false});
  }
  const kinds=[
    {id:"fixture.badge.configured",name:"FxA",configured:true,modelCount:1},
    {id:"fixture.badge.unconfigured",name:"FxB",configured:false,modelCount:0}
  ];
  const rawDenied=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[];
  const guard=route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET"||req.postData()!==null||(!["data:","blob:"].includes(u.protocol)&&(u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      rawDenied.push({method:m,path:u.pathname,external:u.origin!==origin});return route.abort("blockedbyclient")
    }
    return route.fallback();
  };
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    requestfailed:r=>requestFailures.push([r.method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  await page.context().route("**/*",guard);await page.route("**/*",guard);
  const outerClean=()=>[rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>x.length===0);
  const frames=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))))});
  const records=[];
  try{
    await page.addInitScript(({modes,kinds})=>{
      if(window!==window.top)return;
      const u=new URL(location.href),mode=modes.find(m=>m.id===u.searchParams.get("pluginBadgeCase"));
      if(u.pathname!=="/__byok-api__/demo/index.html"||u.hash!=="#/plugins"||!mode||
        u.searchParams.get("locale")!==mode.locale||u.searchParams.get("theme")!==mode.theme||
        [...u.searchParams].length!==3||!/^http:\/\/127\.0\.0\.1:\d+$/.test(u.origin)||("__TAURI_INTERNALS__" in window))
        throw Error("Unexpected synthetic app document");
      const root="/__byok-api__/api",apiPath=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
        "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
        "/settings/theme","/settings/desktop","/settings/commit"]);
      const a=window.pluginBadgeAudit={mode,boot:performance.timeOrigin,denied:[],blocked:[],receipts:[],assignments:0,
        privileged:0,events:[],nodes:{}};
      const icon="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E";
      // provider_configured requires a nonempty catalogue for hasModels,
      // and an enabled resource only if resourceType is non-null.
      // No account or resource of either plugin exists; the first has one
      // inert cached model and the second has an empty model catalogue.
      const plugins=kinds.map(k=>({id:k.id,name:k.name,version:"0.0.0",author:null,icon,
        providers:[{id:"catalog",pluginId:k.id,displayName:"Demo",description:null,providerType:"openai",resourceType:null,hasModels:true,
          configured:k.configured,models:k.configured?[{id:"plugin:"+k.id+"/catalog/model-a",pluginId:k.id,pluginName:k.name,
            providerId:"catalog",modelId:"model-a",displayName:"Fictional cached model",description:null,icon,providerType:"openai",
            maxOutputTokens:null,images:false,enabled:true}]:[]}],resources:[]}));
      const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,
        cache_read_tokens:0,cache_write_tokens:0,output_tokens:0},day=86400000,today=Math.floor(Date.now()/day)*day;
      const overview={metrics,model_usage:[],token_usage_granularity:"day",token_usage_series:Array.from({length:365},(_,i)=>({
        bucket_start_ms:today-(364-i)*day,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}))};
      const runtime={state:"ready",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null};
      const harness={platform:"linux",ca:"ready",configured_models:0,enabled_models:0,integration:"disabled",
        settings_applied:false,proxy_url:null,ca_install_command:"Fictional CA instruction (not executable)"};
      const replies={
        "/models":[],"/channels":{selection:{mode:"all"},channels:[]},"/aliases":[],"/aliases/metrics":[],
        "/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,connect_timeout_seconds:10,first_token_timeout_seconds:60},
        "/overview":overview,"/llm-calls":[],"/settings/observability":{detailed:false},"/settings/ports":{proxy_port:32000,service_port:32001},
        "/settings/token-pricing":{global:{input_per_million:1,output_per_million:2,cache_read_per_million:0,cache_write_per_million:0},models:[]},
        "/harness/cursor/status":harness,"/plugins":plugins,"/plugins/runtime":runtime,"/settings/theme":mode.theme,
        "/settings/desktop":{silent_start:false,show_dock_icon:true},
        "/settings/commit":{model_id:"",prompt:"",prompt_locale:mode.locale,default_prompt:"Fictional default"}};
      const deny=(method,url,why)=>{a.denied.push([method,url.pathname,why]);return Promise.resolve(Response.json({message:"Fictional GET-only boundary"},{status:403}))};
      const wrap=fn=>async function(input,init){
        const url=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
        const method=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(url.origin!==location.origin||method!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))
          return deny(method,url,"method/origin/body");
        if(apiPath.test(url.pathname)){
          if(!url.pathname.startsWith(root+"/"))return deny(method,url,"raw API");
          const path=url.pathname.slice(root.length);
          if(!allowed.has(path))return deny(method,url,"unknown GET");
          if(path==="/llm-calls"?url.search!=="?limit=200":!!url.search)return deny(method,url,"unknown query");
          const res=Response.json(replies[path]),rec={path,status:200,parseCount:0,consumed:false};
          a.receipts.push(rec);
          for(const k of ["json","text"]){const original=res[k].bind(res);res[k]=async(...args)=>{
            rec.parseCount++;const value=await original(...args);rec.parsed=k;rec.consumed=res.bodyUsed;return value
          }}
          return res;
        }
        return fn.call(window,input,init);
      };
      let wrapped=wrap(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:fn=>{a.assignments++;wrapped=wrap(fn)}});
      const forbidden=()=>{a.privileged++;throw Error("No privileged action")};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:forbidden,readText:forbidden,write:forbidden,writeText:forbidden}});
      window.open=forbidden;
      for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])if(typeof window[k]==="function")window[k]=forbidden;
      const ic=HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click=function(...args){if(this.type==="file")return forbidden();return ic.apply(this,args)};
      const sp=HTMLInputElement.prototype.showPicker;
      if(typeof sp==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file")return forbidden();return sp.apply(this,args)};
      const stop=e=>{a.events.push([e.type,e.isTrusted]);a.blocked.push(e.type);e.preventDefault();e.stopImmediatePropagation()};
      // This test is passive. No mouse or keyboard activation, no
      // provider or model action, no focus changes, no form edits or scroll.
      for(const k of ["pointerdown","pointerup","click","dblclick","auxclick","contextmenu","copy","cut","paste",
        "wheel","keydown","keyup","beforeinput","input","change","submit"])
        document.addEventListener(k,stop,true);
    },{modes,kinds});
    const audit=()=>page.evaluate(async()=>{
      const a=window.pluginBadgeAudit,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
      return {mode:a.mode.id,assignments:a.assignments,denied:a.denied,blocked:a.blocked,events:a.events,privileged:a.privileged,
        receipts:a.receipts.map(x=>({...x})),authority:{busy:s.busy,error:s.error,runtime:s.pluginRuntime?.state??null,
          pluginRead:s.pluginListRead?.status??null,ordinaryModels:s.models.length,channels:s.modelChannels.channels.length,
          plugins:s.plugins.map(p=>({id:p.id,name:p.name,resources:p.resources.length,providers:p.providers.map(v=>({
            id:v.id,configured:v.configured,resourceType:v.resourceType,hasModels:v.hasModels,models:v.models.map(m=>({id:m.id,enabled:m.enabled}))}))})),
          batchTargets:[...s.pluginBatches.values()].reduce((n,targets)=>n+targets.length,0)}};
    });
    const clean=s=>outerClean()&&s.assignments>=1&&!s.denied.length&&!s.blocked.length&&!s.events.length&&!s.privileged;
    const authority=s=>!s.authority.busy&&s.authority.error===null&&s.authority.runtime==="ready"&&s.authority.pluginRead==="ready"&&
      s.authority.ordinaryModels===0&&s.authority.channels===0&&s.authority.batchTargets===0&&
      eq(s.authority.plugins,kinds.map(k=>({id:k.id,name:k.name,resources:0,providers:[{id:"catalog",configured:k.configured,
        resourceType:null,hasModels:true,models:k.configured?[{id:"plugin:"+k.id+"/catalog/model-a",enabled:true}]:[]}]})))&&
      ["/models","/channels","/plugins","/plugins/runtime"].every(path=>{
        const rows=s.receipts.filter(r=>r.path===path);return rows.length>=1&&rows.every(r=>r.status===200&&r.parseCount===1&&r.consumed&&r.parsed==="json")
      })&&s.receipts.every(r=>r.status===200&&r.parseCount===1&&r.consumed&&r.parsed==="json");
    const measure=async(loc,k,nameLabel,mode)=>{
      const probe=await loc.evaluate((el,{id,configured,want})=>{
        const a=window.pluginBadgeAudit,card=el.parentElement.parentElement,top=el.parentElement;
        const names=[...top.querySelectorAll("span")].filter(n=>n.textContent===a.nodes[id]?.name?.textContent&&!n.querySelector("span"));
        const name=names.length===1?names[0]:null;
        const bad=why=>({valid:false,why});
        if(!name||name!==a.nodes[id]?.name||el!==a.nodes[id]?.badge||card!==a.nodes[id]?.card||el.textContent.trim()!==want)
          return bad("Expected exact current badge, card and ordinary name");
        const r=el.getBoundingClientRect(),cr=card.getBoundingClientRect(),nr=name.getBoundingClientRect(),css=getComputedStyle(el),
          cardCss=getComputedStyle(card),nameCss=getComputedStyle(name);
        const visible=e=>e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&!e.closest("[hidden],[inert],[aria-hidden=true]");
        const linesFor=e=>{const range=document.createRange();range.selectNodeContents(e);return [...range.getClientRects()].map(x=>({l:x.left,t:x.top,r:x.right,b:x.bottom,w:x.width,h:x.height}))};
        const lines=linesFor(el),nameLines=linesFor(name);
        const inside=(x,y,z)=>x>=z.left-1&&x<=z.right+1&&y>=z.top-1&&y<=z.bottom+1;
        const bounds=(x,y)=>x>=0&&x<innerWidth&&y>=0&&y<innerHeight;
        const hit=(host,x,y)=>host.contains(document.elementFromPoint(x,y));
        const lineVisible=(host,rect,line)=>line.w>0&&line.h>0&&inside(line.l,line.t,rect)&&inside(line.r,line.b,rect)&&
          inside(line.l,line.t,cr)&&inside(line.r,line.b,cr)&&bounds((line.l+line.r)/2,(line.t+line.b)/2)&&hit(host,(line.l+line.r)/2,(line.t+line.b)/2);
        const overlap=(p,q)=>p.x+1>q.l&&p.x<q.r&&p.y+1>q.t&&p.y<q.b;
        const fullRect=q=>q.left>=0&&q.top>=0&&q.right<=innerWidth+1&&q.bottom<=innerHeight+1&&q.width>0&&q.height>0;
        const badgePixels=[4,6].map(dx=>({x:Math.floor(r.left+dx),y:Math.floor((r.top+r.bottom)/2)}));
        const cardPixels=[9,12].map(dx=>({x:Math.floor(cr.left+dx),y:Math.floor(cr.top+10)}));
        const pixelValid=(p,rect,host)=>bounds(p.x+.5,p.y+.5)&&inside(p.x+.5,p.y+.5,rect)&&hit(host,p.x+.5,p.y+.5)&&
          ![...lines,...nameLines].some(q=>overlap(p,q));
        const opacityChain=n=>{for(let e=n;e;e=e.parentElement){if(getComputedStyle(e).opacity!=="1")return false}return true};
        const transparentNameChain=()=>{let bg=[];for(let e=name;e&&e!==card;e=e.parentElement)bg.push(getComputedStyle(e).backgroundColor);return bg};
        const normalText=!el.matches("button,input,select,textarea,[role=button],[disabled],[aria-disabled=true]")&&
          !el.closest("[disabled],[aria-disabled=true]")&&el.tagName==="SPAN";
        const styleProof=css.display!=="none"&&css.visibility==="visible"&&css.pointerEvents!=="none"&&
          Number.parseFloat(css.fontSize)===12&&Number.parseFloat(css.fontWeight)<700&&opacityChain(el)&&opacityChain(name);
        const geometry=visible(el)&&visible(card)&&visible(name)&&card.contains(el)&&fullRect(r)&&fullRect(cr)&&fullRect(nr)&&
          lines.length>0&&nameLines.length>0&&lines.every(q=>lineVisible(el,r,q))&&nameLines.every(q=>lineVisible(name,nr,q))&&
          badgePixels.every(p=>pixelValid(p,r,el))&&cardPixels.every(p=>pixelValid(p,cr,card)&&document.elementFromPoint(p.x+.5,p.y+.5)===card);
        // Diagnostic only: all original geometry predicates remain verbatim.
        // Never move/scroll the page or force a hit. Distinguish hit-testing,
        // ancestor state, and pure geometry before any fixture correction.
        const summarize=e=>e?{tag:e.tagName,className:typeof e.className==="string"?e.className:null,
          role:e.getAttribute("role"),card:e===card,containsByCard:card.contains(e),badge:e===el,containsByBadge:el.contains(e),
          name:e===name,containsByName:name.contains(e)}:null;
        const actualTop=(x,y)=>summarize(document.elementFromPoint(x,y));
        const visibilityProof=e=>({visible:visible(e),connected:e.isConnected,rects:e.getClientRects().length,
          computed:getComputedStyle(e).visibility,blockedAncestor:summarize(e.closest("[hidden],[inert],[aria-hidden=true]"))});
        const lineProof=(host,rect,q)=>({line:q,valid:lineVisible(host,rect,q),
          hostRect:inside(q.l,q.t,rect)&&inside(q.r,q.b,rect),cardRect:inside(q.l,q.t,cr)&&inside(q.r,q.b,cr),
          viewport:bounds((q.l+q.r)/2,(q.t+q.b)/2),hostHit:hit(host,(q.l+q.r)/2,(q.t+q.b)/2),
          top:actualTop((q.l+q.r)/2,(q.t+q.b)/2)});
        const pixelProof=(host,rect,p)=>({point:p,valid:pixelValid(p,rect,host),
          viewport:bounds(p.x+.5,p.y+.5),hostRect:inside(p.x+.5,p.y+.5,rect),hostHit:hit(host,p.x+.5,p.y+.5),
          textOverlap:[...lines,...nameLines].some(q=>overlap(p,q)),
          exactCard:document.elementFromPoint(p.x+.5,p.y+.5)===card,top:actualTop(p.x+.5,p.y+.5)});
        const geometryDiagnostic={badgeVisible:visibilityProof(el),cardVisible:visibilityProof(card),nameVisible:visibilityProof(name),
          contained:card.contains(el),badgeFull:fullRect(r),cardFull:fullRect(cr),nameFull:fullRect(nr),
          badgeLines:lines.map(q=>lineProof(el,r,q)),nameLines:nameLines.map(q=>lineProof(name,nr,q)),
          badgePixels:badgePixels.map(p=>pixelProof(el,r,p)),cardPixels:cardPixels.map(p=>pixelProof(card,cr,p))};
        const rootCss=getComputedStyle(document.documentElement),greenFallback=rootCss.getPropertyValue("--vscode-testing-iconPassed").trim()||"#73c991";
        const rect=q=>({left:q.left,top:q.top,right:q.right,bottom:q.bottom,width:q.width,height:q.height});
        return {valid:true,id,configured,modeId:a.mode.id,actualViewport:{width:innerWidth,height:innerHeight},geometry,geometryDiagnostic,styleProof,normalText,lines,nameLines,badgePixels,cardPixels,
          text:el.textContent.trim(),ordinaryName:name.textContent,tag:el.tagName,role:el.getAttribute("role"),
          color:css.color,background:css.backgroundColor,border:css.borderTopColor,fontSize:css.fontSize,fontWeight:css.fontWeight,
          opacity:css.opacity,ordinaryNameColor:nameCss.color,ordinaryNameOpacity:nameCss.opacity,ordinaryNameBGs:transparentNameChain(),
          cardBackground:cardCss.backgroundColor,rootMuted:rootCss.getPropertyValue("--vscode-descriptionForeground").trim(),
          rootForeground:rootCss.getPropertyValue("--vscode-foreground").trim(),rootGreen:greenFallback,
          actualTheme:document.documentElement.dataset.theme,actualLocale:document.documentElement.lang,
          forced:matchMedia("(forced-colors: active)").matches,forcedAdjust:css.forcedColorAdjust,
          documentFocused:document.hasFocus(),badgeRect:rect(r),nameRect:rect(nr),cardRect:rect(cr),
          pointerEvents:css.pointerEvents,same:true};
      },{id:k.id,configured:k.configured,want:nameLabel});
      check(probe.valid&&probe.geometry&&probe.styleProof&&probe.normalText&&probe.same&&probe.documentFocused&&
        probe.actualTheme===mode.theme&&probe.actualLocale===mode.locale&&probe.forced===mode.forced&&probe.modeId===mode.id&&eq(probe.actualViewport,mode.viewport),
        "Exact visible ordinary 12px status span and card/name geometry, not disabled text",probe);
      const pngs=[];
      for(const point of [...probe.badgePixels,...probe.cardPixels])
        pngs.push((await page.screenshot({clip:{...point,width:1,height:1},animations:"disabled",scale:"css"})).toString("base64"));
      const measured=await loc.evaluate(async(el,{p,pngs})=>{
        const a=window.pluginBadgeAudit,n=a.nodes[p.id],css=getComputedStyle(el),canvas=new OffscreenCanvas(1,1),g=canvas.getContext("2d",{willReadFrequently:true});
        const pixels=[];
        for(const png of pngs){
          const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0)),bitmap=await createImageBitmap(new Blob([bytes],{type:"image/png"}));
          g.clearRect(0,0,1,1);g.drawImage(bitmap,0,0);pixels.push([...g.getImageData(0,0,1,1).data]);bitmap.close()
        }
        const rgba=color=>{g.clearRect(0,0,1,1);g.fillStyle="#010203";g.fillStyle=color;g.fillRect(0,0,1,1);return [...g.getImageData(0,0,1,1).data]};
        const eq=(x,y)=>x.length===y.length&&x.every((v,i)=>v===y[i]);
        const close=(x,y,tol=2)=>x.length===y.length&&x.every((v,i)=>Math.abs(v-y[i])<=tol);
        const pairFlat=eq(pixels[0],pixels[1])&&eq(pixels[2],pixels[3])&&pixels.every(v=>v[3]===255);
        const mix=(fg,bg)=>fg.slice(0,3).map((v,i)=>v*fg[3]/255+bg[i]*(1-fg[3]/255));
        const L=v=>v.map(c=>{c/=255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4}).reduce((s,c,i)=>s+c*[.2126,.7152,.0722][i],0);
        const ratio=(fg,bg)=>(Math.max(L(fg),L(bg))+.05)/(Math.min(L(fg),L(bg))+.05);
        const badgeBG=pixels[0].slice(0,3),cardBG=pixels[2].slice(0,3),
          badgeRaw=rgba(css.color),ordinaryRaw=rgba(getComputedStyle(n.name).color),
          badgeBGComputed=rgba(css.backgroundColor),cardBGComputed=rgba(getComputedStyle(n.card).backgroundColor);
        const bgPrediction=mix(badgeBGComputed,cardBG);
        const normalSurfaces=cardBGComputed[3]===255&&close(cardBG,cardBGComputed.slice(0,3),1)&&close(badgeBG,bgPrediction)&&
          p.ordinaryNameBGs.every(c=>rgba(c)[3]===0)&&
          (p.configured?badgeBGComputed[3]>0&&badgeBGComputed[3]<255:badgeBGComputed[3]===0);
        const fg=mix(badgeRaw,badgeBG),ordinaryFG=mix(ordinaryRaw,cardBG),
          rawMuted=rgba(p.rootMuted),rawGreen=rgba(p.rootGreen),rawNormal=rgba(p.rootForeground);
        return {pixels,pairFlat,normalSurfaces,badgeBG,cardBG,badgeBGComputed,cardBGComputed,bgPrediction,badgeRaw,fg,
          ordinaryRaw,ordinaryFG,ratio:ratio(fg,badgeBG),ordinaryRatio:ratio(ordinaryFG,cardBG),
          rawStatusColor:eq(badgeRaw,p.configured?rawGreen:rawMuted),ordinaryRawNormal:eq(ordinaryRaw,rawNormal),
          sameColor:css.color===p.color&&css.backgroundColor===p.background&&css.opacity===p.opacity&&
            getComputedStyle(n.name).color===p.ordinaryNameColor&&getComputedStyle(n.card).backgroundColor===p.cardBackground,
          current:el===n.badge&&el.isConnected&&n.card.isConnected&&n.card.contains(el)&&n.card.contains(n.name)&&n.name.isConnected,
          documentFocused:document.hasFocus()};
      },{p:probe,pngs});
      check(measured.pairFlat&&measured.sameColor&&measured.current&&measured.documentFocused&&
        (mode.forced||measured.normalSurfaces)&&
        (mode.forced||measured.ordinaryRawNormal),"Actual opaque flat screenshot padding, computed translucent surface composition, same elements",measured);
      return {...probe,...measured,passes:measured.ratio>=4.5,ordinaryPass:measured.ordinaryRatio>=4.5};
    };
    for(const mode of modes){
      await page.emulateMedia({colorScheme:mode.theme==="default-light"?"light":"dark",forcedColors:mode.forced?"active":"none"});
      await page.setViewportSize(mode.viewport);
      const entry=new URL("/__byok-api__/demo/index.html",origin);entry.searchParams.set("locale",mode.locale);entry.searchParams.set("theme",mode.theme);
      entry.searchParams.set("pluginBadgeCase",mode.id);entry.hash="/plugins";
      await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(async()=>{
        const a=window.pluginBadgeAudit;if(!a||a.boot!==performance.timeOrigin||a.assignments<1||
          !a.receipts.some(r=>r.path==="/plugins"&&r.consumed))return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&s.pluginRuntime?.state==="ready"&&s.pluginListRead?.status==="ready"&&s.plugins.length===2&&s.models.length===0;
      },null,{timeout:30000});
      await page.waitForFunction(m=>document.documentElement.dataset.theme===m.theme&&document.documentElement.lang===m.locale&&
        matchMedia("(forced-colors: active)").matches===m.forced,mode);
      const actualViewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
      check(eq(actualViewport,mode.viewport),"Actual requested supported contrast viewport",{mode:mode.id,expected:mode.viewport,actual:actualViewport});
      await page.mouse.move(1,1);await frames();
      const wording=labels[mode.locale],handles=[];
      for(const k of kinds){
        const name=page.getByText(k.name,{exact:true});await name.waitFor({state:"visible"});
        check(await name.count()===1,"Unique exact synthetic public plugin name");
        const top=name.locator("..").locator(".."),card=top.locator(".."),want=k.configured?wording.configured:wording.unconfigured;
        const badge=top.getByText(want,{exact:true});await badge.waitFor({state:"visible"});
        check(await badge.count()===1,"Unique exact ordinary card status");
        await name.evaluate((el,id)=>{const a=window.pluginBadgeAudit;a.nodes[id]={name:el,card:el.parentElement.parentElement.parentElement}},k.id);
        await badge.evaluate((el,id)=>{const a=window.pluginBadgeAudit;if(el.parentElement.parentElement!==a.nodes[id].card)throw Error("Wrong card status owner");a.nodes[id].badge=el},k.id);
        const cardControl=card.locator("button:not([aria-haspopup])");
        // Only observe actual controls. Neither the model manager nor the
        // More menu is ever focused, hovered, clicked, opened or activated.
        check(await cardControl.count()===1&&await cardControl.first().isEnabled()&&await cardControl.first().isVisible(),"Same ordinary model manager capability on both legal cards");
        handles.push({k,name,badge,want});
      }
      const initial=await audit();check(clean(initial)&&authority(initial),"Accepted exact synthetic resource-free catalogues, no operation",initial);
      const observed=[];
      for(const h of handles)observed.push(await measure(h.badge,h.k,h.want,mode));
      await frames();
      const end=await audit();check(clean(end)&&authority(end)&&eq(initial.receipts,end.receipts),"Only consumed stable startup GETs, no action",end);
      const ordinaryHealthy=observed.every(r=>r.ordinaryPass);
      const rawLow=observed.every(r=>!r.passes&&r.rawStatusColor);
      const qualified=mode.target&&ordinaryHealthy&&rawLow;
      const correct=ordinaryHealthy&&observed.every(r=>r.passes)&&
        (mode.target||mode.forced||observed.every(r=>r.rawStatusColor));
      records.push({mode,qualified,correct,ordinaryHealthy,observed,initial,end,realOperations:0});
    }
  }finally{
    await page.emulateMedia({colorScheme:null,forcedColors:null});
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const complete=records.length===12&&records.filter(r=>r.mode.target).length===4;
  const controlsHealthy=complete&&records.every(r=>r.ordinaryHealthy)&&records.filter(r=>!r.mode.target).every(r=>r.correct);
  const boundarySafe=complete&&outerClean(),targets=records.filter(r=>r.mode.target);
  const decisive=complete&&controlsHealthy&&boundarySafe&&(targets.every(r=>r.qualified)||targets.every(r=>r.correct));
  return {passed:decisive&&targets.every(r=>r.correct),complete,controlsHealthy,boundarySafe,decisive,
    qualifiedLowContrast:decisive&&targets.every(r=>r.qualified),records,
    rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,realOperations:0,
    scope:"Actual ordinary root plugin cards' 12px configured/unconfigured status text, opaque padding screenshot pixels over the actual tinted/card backgrounds, computed foreground and relative luminance. Non-disabled localized names and status only at 820 and 550 px widths; dark and forced controls. The 390 px viewport edge-clip V1 diagnostic is excluded from contrast measurement, no claim of that geometry or actual native AT or full accessibility conformance, no resource/model/provider/credential/service or write."};
}
