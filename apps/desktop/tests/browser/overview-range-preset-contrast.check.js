async function(page){
  const check=(v,m,d)=>{if(!v)throw Error("Fixture precondition: "+m+(d===undefined?"":": "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,marker="overview-range-preset-contrast-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&!window.rangeContrastAudit&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral loopback bootstrap");
  const labels={
    "zh-CN":{normal:["近1小时","近1自然日","近10分钟","近一周","近一个月","自定义"],quick:["近4小时","近24小时"],dialog:"自定义概览筛选"},
    "en-US":{normal:["Last hour","Last calendar day","Last 10 minutes","Last week","Last month","Custom"],quick:["Last 4 hours","Last 24 hours"],dialog:"Custom overview filters"}
  };
  const modes=[];
  for(const locale of Object.keys(labels))for(const theme of ["default-light","default-dark"]){
    for(const width of [1100,1440])modes.push({id:locale+"-"+theme+"-"+width,locale,theme,viewport:{width,height:820},forced:false,target:theme==="default-light"});
    modes.push({id:locale+"-"+theme+"-forced",locale,theme,viewport:{width:1100,height:820},forced:true,target:false});
  }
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
    await page.addInitScript(({modes})=>{
      if(window!==window.top)return;
      const u=new URL(location.href),mode=modes.find(m=>m.id===u.searchParams.get("overviewPresetContrastCase"));
      if(u.pathname!=="/__byok-api__/demo/index.html"||u.hash!=="#/"||!mode||
        u.searchParams.get("locale")!==mode.locale||u.searchParams.get("theme")!==mode.theme||
        [...u.searchParams].length!==3||!/^http:\/\/127\.0\.0\.1:\d+$/.test(u.origin)||("__TAURI_INTERNALS__" in window))
        throw Error("Unexpected synthetic app document");
      const root="/__byok-api__/api",apiPath=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
        "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
        "/settings/theme","/settings/desktop","/settings/commit"]);
      const a=window.rangeContrastAudit={mode,boot:performance.timeOrigin,denied:[],blocked:[],receipts:[],assignments:0,
        privileged:0,events:[],keys:[],keyups:[],opens:[],phase:null,nodes:{toolbar:{},quick:{}},dialog:null,month:null,custom:null,firstQuick:null};
      const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,
        cache_read_tokens:0,cache_write_tokens:0,output_tokens:0},day=86400000,today=Math.floor(Date.now()/day)*day;
      const overview=q=>{
        const keys=[...q.keys()];let kind="global",start=today-364*day,n=365,from=null,to=null;
        if(keys.length){
          if(keys.some(k=>!["start_ms","end_ms","bucket_ms"].includes(k))||new Set(keys).size!==keys.length||
            !q.has("start_ms")||!q.has("end_ms"))throw Error("Only legal startup overview queries");
          from=Number(q.get("start_ms"));to=Number(q.get("end_ms"));
          if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from>=to)throw Error("Invalid range");
          kind=q.has("bucket_ms")?"annual":"month";
          if(kind==="month"&&(to-from<27*day||to-from>32*day))throw Error("Unexpected non-month query");
          if(kind==="annual"&&(Number(q.get("bucket_ms"))!==day||from%day!==0||to-from<=364*day||to-from>365*day))
            throw Error("Unexpected annual query");
          start=Math.floor(from/day)*day;n=Math.floor((to-1)/day)-Math.floor(from/day)+1;
          if(kind==="annual"&&n!==365||n<1||n>365)throw Error("Invalid day bucket count");
        }
        return {kind,from,to,payload:{metrics,model_usage:[],token_usage_granularity:"day",
          token_usage_series:Array.from({length:n},(_,i)=>({bucket_start_ms:start+i*day,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}))}};
      };
      const runtime={state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null};
      const harness={platform:"linux",ca:"ready",configured_models:0,enabled_models:0,integration:"disabled",
        settings_applied:false,proxy_url:null,ca_install_command:"Fictional CA instruction (not executable)"};
      const replies={
        "/models":[],"/channels":{selection:{mode:"all"},channels:[]},"/aliases":[],"/aliases/metrics":[],
        "/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,connect_timeout_seconds:10,first_token_timeout_seconds:60},
        "/llm-calls":[],"/settings/observability":{detailed:false},"/settings/ports":{proxy_port:32000,service_port:32001},
        "/settings/token-pricing":{global:{input_per_million:1,output_per_million:2,cache_read_per_million:0,cache_write_per_million:0},models:[]},
        "/harness/cursor/status":harness,"/plugins":[],"/plugins/runtime":runtime,"/settings/theme":mode.theme,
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
          let data,kind=null,from=null,to=null;
          if(path==="/overview"){
            try{const item=overview(url.searchParams);data=item.payload;kind=item.kind;from=item.from;to=item.to}catch(e){return deny(method,url,String(e))}
          }else{
            if(path==="/llm-calls"?url.search!=="?limit=200":!!url.search)return deny(method,url,"unknown query");
            data=replies[path];
          }
          const res=Response.json(data),rec={path,kind,from,to,status:200,parseCount:0,consumed:false};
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
      const stop=(e,why)=>{a.events.push([e.type,e.isTrusted]);a.blocked.push([e.type,why]);e.preventDefault();e.stopImmediatePropagation()};
      for(const k of ["pointerdown","pointerup","dblclick","auxclick","contextmenu","copy","cut","paste","wheel","beforeinput","input","change","submit"])
        document.addEventListener(k,e=>stop(e,"No pointer action, input or commit"),true);
      // The single trusted keyboard-generated click on the Custom button
      // opens a local draft. Never select a preset or activate Apply.
      document.addEventListener("click",e=>{
        if(a.phase==="open"&&e.isTrusted&&e.detail===0&&a.custom?.isConnected&&a.custom.contains(e.target)&&a.opens.length===0){
          a.opens.push({trusted:e.isTrusted,detail:e.detail,phase:a.phase});return;
        }
        stop(e,"Only exact local keyboard draft opener");
      },true);
      const owner=()=>{const n=document.activeElement;return {month:n===a.month,custom:n===a.custom,
        dialog:n===a.dialog,quick:n===a.firstQuick,dialogOwned:!!a.dialog?.contains(n),focused:document.hasFocus()}};
      for(const type of ["keydown","keyup"])document.addEventListener(type,e=>{
        const current=owner(),record={phase:a.phase,key:e.key,trusted:e.isTrusted,...current};
        (type==="keydown"?a.keys:a.keyups).push(record);
        const down=type==="keydown";
        const permitted=a.phase==="tab-custom"&&e.key==="Tab"&&(down?current.month:current.custom)||
          a.phase==="open"&&e.key==="Enter"&&(down?current.custom:current.custom||current.dialog||current.dialogOwned||a.opens.length===1)||
          a.phase==="tab-quick"&&e.key==="Tab"&&(down?current.dialog:current.quick)||
          a.phase==="escape"&&e.key==="Escape"&&(down?current.quick:current.custom||current.quick);
        if(!e.isTrusted||!current.focused||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||!permitted)
          stop(e,"Only exact native Tab/Enter draft opener/Tab/Escape");
      },true);
    },{modes});
    const audit=()=>page.evaluate(async()=>{
      const a=window.rangeContrastAudit,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
      return {mode:a.mode.id,assignments:a.assignments,denied:a.denied,blocked:a.blocked,events:a.events,privileged:a.privileged,
        keys:a.keys,keyups:a.keyups,opens:a.opens,receipts:a.receipts.map(x=>({...x})),
        authority:{busy:s.busy,error:s.error,models:s.models.length,channels:s.modelChannels.channels.length,plugins:s.plugins.length,
          applied:s.overviewModels.applied,draft:s.overviewModels.draft,overviewCalls:s.overview.metrics.llm_calls}};
    });
    const clean=s=>outerClean()&&s.assignments>=1&&!s.denied.length&&!s.blocked.length&&!s.events.length&&!s.privileged&&
      s.keys.every(k=>k.trusted&&k.focused)&&s.keyups.every(k=>k.trusted&&k.focused)&&s.opens.length<=1;
    const authority=s=>!s.authority.busy&&s.authority.error===null&&s.authority.models===0&&s.authority.channels===0&&s.authority.plugins===0&&
      s.authority.overviewCalls===0&&!s.authority.applied.length&&!s.authority.draft.length&&
      ["global","month","annual"].every(kind=>s.receipts.some(r=>r.kind===kind&&r.consumed&&r.parseCount===1))&&
      s.receipts.every(r=>r.status===200&&r.parseCount===1&&r.consumed&&r.parsed==="json");
    const probe=async(loc,kind,mode,expect)=>{
      const p=await loc.evaluate((el,{kind,expect})=>{
        const a=window.rangeContrastAudit,r=el.getBoundingClientRect(),css=getComputedStyle(el),root=getComputedStyle(document.documentElement),
          range=document.createRange();
        range.selectNodeContents(el);const lines=[...range.getClientRects()].map(x=>({l:x.left,t:x.top,r:x.right,b:x.bottom,w:x.width,h:x.height}));
        const visible=e=>e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&!e.closest("[hidden],[inert],[aria-hidden=true]");
        const hit=(x,y)=>el.contains(document.elementFromPoint(x,y)),inside=(x,y,b)=>x>=b.left-1&&x<=b.right+1&&y>=b.top-1&&y<=b.bottom+1;
        const clip=(q)=>{
          if(q.l<0||q.r>innerWidth+1||q.t<0||q.b>innerHeight+1)return false;
          for(let e=el.parentElement;e;e=e.parentElement){
            const s=getComputedStyle(e),v=e.getBoundingClientRect(),x=v.left+e.clientLeft,y=v.top+e.clientTop;
            if(["hidden","clip","auto","scroll"].includes(s.overflowX)&&(q.l<x-1||q.r>x+e.clientWidth+1))return false;
            if(["hidden","clip","auto","scroll"].includes(s.overflowY)&&(q.t<y-1||q.b>y+e.clientHeight+1))return false;
          }
          return true;
        };
        const pixels=[3,5].map(dx=>({x:Math.floor(r.left+dx),y:Math.floor((r.top+r.bottom)/2)}));
        const geometry=visible(el)&&r.width>0&&r.height>0&&clip({l:r.left,r:r.right,t:r.top,b:r.bottom})&&
          lines.length>0&&lines.every(q=>q.w>0&&q.h>0&&clip(q)&&inside(q.l,q.t,r)&&inside(q.r,q.b,r)&&hit((q.l+q.r)/2,(q.t+q.b)/2))&&
          pixels.every(p=>p.x>=0&&p.x<innerWidth&&p.y>=0&&p.y<innerHeight&&inside(p.x+.5,p.y+.5,r)&&hit(p.x+.5,p.y+.5)&&
            !lines.some(q=>p.x+1>q.l&&p.x<q.r&&p.y+1>q.t&&p.y<q.b));
        const bgs=[],opacities=[];for(let n=el;n;n=n.parentElement){const c=getComputedStyle(n);bgs.push(c.backgroundColor);opacities.push(c.opacity)}
        const nodes=expect.group==="quick"?a.nodes.quick:a.nodes.toolbar;
        return {kind,text:el.textContent.trim(),actualViewport:{width:innerWidth,height:innerHeight},actualTheme:document.documentElement.dataset.theme,
          actualLocale:document.documentElement.lang,forced:matchMedia("(forced-colors: active)").matches,
          geometry,lines,pixels,rect:{l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height},
          normalText:el.tagName==="BUTTON"&&!el.disabled&&el.getAttribute("aria-disabled")!=="true"&&Number.parseFloat(css.fontSize)===13&&
            Number.parseFloat(css.fontWeight)<700&&opacities.every(v=>v==="1"),
          pressed:el.getAttribute("aria-pressed"),hovered:el.matches(":hover"),focused:document.activeElement===el,focusVisible:el.matches(":focus-visible"),
          fontSize:css.fontSize,fontWeight:css.fontWeight,color:css.color,background:css.backgroundColor,border:css.borderTopColor,opacities,bgs,
          rootMuted:root.getPropertyValue("--vscode-descriptionForeground").trim(),rootForeground:root.getPropertyValue("--vscode-foreground").trim(),
          rootSelected:root.getPropertyValue("--vscode-list-activeSelectionForeground").trim(),forcedAdjust:css.forcedColorAdjust,
          same:el===nodes[expect.index],documentFocused:document.hasFocus()};
      },{kind,expect});
      check(p.geometry&&p.normalText&&p.same&&p.documentFocused&&p.actualTheme===mode.theme&&p.actualLocale===mode.locale&&p.forced===mode.forced&&
        eq(p.actualViewport,mode.viewport)&&p.pressed===String(expect.pressed)&&p.hovered===expect.hovered&&p.focused===expect.focused&&
        (!expect.focused||p.focusVisible),"Exact real enabled 13px button and expected normal/hover/pressed/focus state",p);
      const pngs=[];
      for(const point of p.pixels)pngs.push((await page.screenshot({clip:{...point,width:1,height:1},animations:"disabled",scale:"css"})).toString("base64"));
      const m=await loc.evaluate(async(el,{p,pngs,expect})=>{
        const a=window.rangeContrastAudit,g=new OffscreenCanvas(1,1).getContext("2d",{willReadFrequently:true}),pixels=[];
        for(const png of pngs){
          const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(png),c=>c.charCodeAt(0))],{type:"image/png"}));
          g.clearRect(0,0,1,1);g.drawImage(bitmap,0,0);pixels.push([...g.getImageData(0,0,1,1).data]);bitmap.close()
        }
        const rgba=color=>{g.clearRect(0,0,1,1);g.fillStyle="#010203";g.fillStyle=color;g.fillRect(0,0,1,1);return [...g.getImageData(0,0,1,1).data]};
        const equal=(x,y)=>x.length===y.length&&x.every((v,i)=>v===y[i]),close=(x,y)=>x.every((v,i)=>Math.abs(v-y[i])<=2);
        const bg=pixels[0].slice(0,3),flat=equal(pixels[0],pixels[1])&&pixels[0][3]===255;
        const ancestorColors=p.bgs.map(rgba),opaque=ancestorColors.findIndex(c=>c[3]===255);
        const blend=(fg,bg)=>fg.slice(0,3).map((v,i)=>v*fg[3]/255+bg[i]*(1-fg[3]/255));
        let predicted=opaque<0?null:ancestorColors[opaque].slice(0,3);
        if(predicted)for(let i=opaque-1;i>=0;i--)predicted=blend(ancestorColors[i],predicted);
        const actual=getComputedStyle(el),raw=rgba(actual.color),fg=blend(raw,bg);
        const L=v=>v.map(c=>{c/=255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4}).reduce((s,c,i)=>s+c*[.2126,.7152,.0722][i],0);
        const ratio=(Math.max(L(fg),L(bg))+.05)/(Math.min(L(fg),L(bg))+.05);
        const nodes=expect.group==="quick"?a.nodes.quick:a.nodes.toolbar;
        return {pixels,bg,flat,predicted,normalSurface:!!predicted&&close(bg,predicted),raw,fg,ratio,
          mutedRaw:equal(raw,rgba(p.rootMuted)),normalRaw:equal(raw,rgba(p.rootForeground)),selectedRaw:equal(raw,rgba(p.rootSelected)),
          same:el===nodes[expect.index]&&el.isConnected&&actual.color===p.color&&actual.backgroundColor===p.background&&
            el.getAttribute("aria-pressed")===p.pressed&&el.matches(":hover")===p.hovered&&(document.activeElement===el)===p.focused&&document.hasFocus()};
      },{p,pngs,expect});
      check(m.flat&&m.same&&(mode.forced||m.normalSurface),"Two actual opaque padding pixels over computed painted ancestors, same button/state",m);
      return {...p,...m,pass:m.ratio>=4.5};
    };
    const setPhase=p=>page.evaluate(p=>{window.rangeContrastAudit.phase=p},p);
    const pointerAt=async(loc)=>{
      const point=await loc.evaluate(el=>{const r=el.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        if(!el.contains(document.elementFromPoint(x,y)))throw Error("Actual pointer target is covered");return {x,y}});
      await page.mouse.move(point.x,point.y);await frames();
      check(await loc.evaluate(el=>el.matches(":hover")),"Actual hover target");
    };
    const safeAway=async()=>{await page.mouse.move(1,1);await frames()};
    for(const mode of modes){
      await page.emulateMedia({colorScheme:mode.theme==="default-light"?"light":"dark",forcedColors:mode.forced?"active":"none"});
      await page.setViewportSize(mode.viewport);
      const url=new URL("/__byok-api__/demo/index.html",origin);url.searchParams.set("locale",mode.locale);url.searchParams.set("theme",mode.theme);
      url.searchParams.set("overviewPresetContrastCase",mode.id);url.hash="/";
      await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(async()=>{
        const a=window.rangeContrastAudit;if(!a||a.boot!==performance.timeOrigin||a.assignments<1||
          !["global","month","annual"].every(k=>a.receipts.some(r=>r.kind===k&&r.consumed)))return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&!s.models.length&&!s.plugins.length&&!s.overview.metrics.llm_calls;
      },null,{timeout:30000});
      await page.waitForFunction(m=>document.documentElement.dataset.theme===m.theme&&document.documentElement.lang===m.locale,mode);
      await safeAway();await page.waitForTimeout(160);await frames();
      const wording=labels[mode.locale],toolbar=page.locator("main > div:first-child"),buttons=wording.normal.map(name=>toolbar.getByRole("button",{name,exact:true}));
      for(let i=0;i<buttons.length;i++){
        const loc=buttons[i];await loc.waitFor({state:"visible"});check(await loc.count()===1&&await loc.isEnabled(),"Unique enabled actual toolbar button");
        await loc.evaluate((el,i)=>{const a=window.rangeContrastAudit;a.nodes.toolbar[i]=el;if(i===4)a.month=el;if(i===5)a.custom=el},i);
      }
      check(await buttons[4].getAttribute("aria-pressed")==="true"&&await buttons[5].getAttribute("aria-expanded")==="false","Actual default month and closed Custom");
      const initial=await audit();check(clean(initial)&&authority(initial),"Accepted exact synthetic global/month/annual data, no actual filter request",initial);
      const normal=[],quickNormal=[],focus=[],hover=[];
      for(let i=0;i<buttons.length;i++)normal.push(await probe(buttons[i],"toolbar-normal",mode,{group:"toolbar",index:i,pressed:i===4,hovered:false,focused:false}));
      await pointerAt(buttons[0]);hover.push(await probe(buttons[0],"toolbar-hover",mode,{group:"toolbar",index:0,pressed:false,hovered:true,focused:false}));
      await safeAway();
      await buttons[4].focus();
      check(await buttons[4].evaluate(el=>document.activeElement===el&&document.hasFocus()),"Exact selected Month seed");
      await setPhase("tab-custom");await page.keyboard.press("Tab");await frames();await setPhase(null);
      check(await buttons[5].evaluate(el=>document.activeElement===el&&document.hasFocus()),"Real Tab to Custom");
      focus.push(await probe(buttons[5],"toolbar-focus",mode,{group:"toolbar",index:5,pressed:false,hovered:false,focused:true}));
      await setPhase("open");await page.keyboard.press("Enter");
      const dialog=page.getByRole("dialog",{name:wording.dialog,exact:true});await dialog.waitFor({state:"visible"});
      await dialog.evaluate(el=>{window.rangeContrastAudit.dialog=el});await frames();await setPhase(null);
      check(await dialog.count()===1&&await dialog.evaluate(el=>document.activeElement===el&&document.hasFocus())&&
        await buttons[5].getAttribute("aria-expanded")==="true","Actual local draft opens and receives focus");
      const quick=wording.quick.map(name=>dialog.getByRole("button",{name,exact:true}));
      for(let i=0;i<quick.length;i++){
        const loc=quick[i];await loc.waitFor({state:"visible"});check(await loc.count()===1&&await loc.isEnabled(),"Actual quick preset available but not activated");
        await loc.evaluate((el,i)=>{const a=window.rangeContrastAudit;a.nodes.quick[i]=el;if(i===0)a.firstQuick=el},i);
        quickNormal.push(await probe(loc,"quick-normal",mode,{group:"quick",index:i,pressed:false,hovered:false,focused:false}));
      }
      await setPhase("tab-quick");await page.keyboard.press("Tab");await frames();await setPhase(null);
      check(await quick[0].evaluate(el=>document.activeElement===el&&document.hasFocus()),"Real native first quick focus");
      focus.push(await probe(quick[0],"quick-focus",mode,{group:"quick",index:0,pressed:false,hovered:false,focused:true}));
      await pointerAt(quick[1]);hover.push(await probe(quick[1],"quick-hover",mode,{group:"quick",index:1,pressed:false,hovered:true,focused:false}));
      await safeAway();
      await setPhase("escape");await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});await frames();await setPhase(null);
      check(await buttons[5].evaluate(el=>el===document.activeElement&&el.getAttribute("aria-expanded")==="false"&&document.hasFocus())&&
        await buttons[4].getAttribute("aria-pressed")==="true","Actual Escape returns to same trigger; selected month unchanged");
      const end=await audit();check(clean(end)&&authority(end)&&eq(initial.receipts,end.receipts)&&end.opens.length===1&&
        eq(end.keys.map(k=>k.key),["Tab","Enter","Tab","Escape"])&&eq(end.keyups.map(k=>k.key),["Tab","Enter","Tab","Escape"]),
        "Only actual local draft opening Escape/Tab, no preset selection or refresh/commit",end);
      const targetSamples=[...normal.filter(x=>x.pressed==="false"),...quickNormal,...focus],positive=[normal[4],...hover];
      const positiveHealthy=positive.every(x=>x.pass)&&
        (mode.forced||normal[4].selectedRaw&&hover.every(x=>x.normalRaw));
      const qualified=mode.target&&positiveHealthy&&targetSamples.every(x=>!x.pass&&x.mutedRaw);
      const correct=positiveHealthy&&targetSamples.every(x=>x.pass)&&
        (mode.target||mode.forced||targetSamples.every(x=>x.mutedRaw));
      records.push({mode,qualified,correct,positiveHealthy,normal,quickNormal,focus,hover,initial,end,realOperations:0});
    }
  }finally{
    await page.emulateMedia({colorScheme:null,forcedColors:null});
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const complete=records.length===12&&records.filter(r=>r.mode.target).length===4;
  const controlsHealthy=complete&&records.every(r=>r.positiveHealthy)&&records.filter(r=>!r.mode.target).every(r=>r.correct);
  const boundarySafe=complete&&outerClean(),targets=records.filter(r=>r.mode.target);
  const decisive=complete&&controlsHealthy&&boundarySafe&&(targets.every(r=>r.qualified)||targets.every(r=>r.correct));
  return {passed:decisive&&targets.every(r=>r.correct),complete,controlsHealthy,boundarySafe,decisive,
    qualifiedLowPresetContrast:decisive&&targets.every(r=>r.qualified),records,
    rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,realOperations:0,
    scope:"Actual enabled ordinary 13px Overview toolbar and quick-range preset text at real wide 1100/1440 px, zh/en. Actual two background padding pixels and computed foreground with source normal/pressed/hover/focus and forced-color controls. One trusted local Custom draft opening and Escape, no range/quick preset apply, model selection, service, account, credential or write. No full WCAG/native AT claim."};
}
