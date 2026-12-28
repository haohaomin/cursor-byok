async function(page){
  const check=(v,m)=>{if(!v)throw Error("Fixture precondition: "+m)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,marker="cursor-backup-warning-contrast-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&!window.backupWarningAudit&&!("__TAURI_INTERNALS__" in window),marker),"Exact neutral loopback bootstrap");
  const names={
    "zh-CN":{warning:"备份渠道、内置模型和发布范围；导出文件包含 API Key，请妥善保管",menu:"更多",seed:"新建渠道",measure:"全部目录测速",disabled:"移动模型"},
    "en-US":{warning:"Back up channels, built-in models and publication scope. The file contains API keys; store it securely.",menu:"More",seed:"New channel",measure:"Measure all catalogs",disabled:"Move models"}
  };
  const modes=[];
  for(const locale of Object.keys(names))for(const theme of ["default-light","default-dark"]){
    for(const viewport of [{width:820,height:558},{width:390,height:720}])
      modes.push({id:locale+"-"+theme+"-"+viewport.width,locale,theme,viewport,forced:false,target:theme==="default-light"});
    modes.push({id:locale+"-"+theme+"-forced",locale,theme,viewport:{width:820,height:558},forced:true,target:false});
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
    await page.addInitScript(({modes,names})=>{
      if(window!==window.top)return;
      const u=new URL(location.href),mode=modes.find(m=>m.id===u.searchParams.get("warningContrastCase"));
      if(u.pathname!=="/__byok-api__/demo/index.html"||u.hash!=="#/harness/cursor"||!mode||
        u.searchParams.get("locale")!==mode.locale||u.searchParams.get("theme")!==mode.theme||
        [...u.searchParams].length!==3||!/^http:\/\/127\.0\.0\.1:\d+$/.test(u.origin)||("__TAURI_INTERNALS__" in window))
        throw Error("Unexpected synthetic app document");
      const root="/__byok-api__/api",apiPath=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
        "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
        "/settings/theme","/settings/desktop","/settings/commit"]);
      const a=window.backupWarningAudit={mode,boot:performance.timeOrigin,denied:[],blocked:[],receipts:[],assignments:0,keys:[],keyups:[],clicks:0,
        privileged:0,inputEvents:0,submits:0,seed:null,trigger:null,menu:null,warning:null};
      // An ordinary empty independent channel is legal; export is available
      // without a model or any real provider. The unused fake marker is never read from the UI.
      const channel={id:"channel_00000000-0000-4000-8000-0000000000a1",name:"Fictional empty backup channel",sort_order:0,type:"openai",
        base_url:"http://127.0.0.1:32009",use_full_url:false,api_key:"fictional-unused-channel-key",openai_endpoint:"/v1/responses",
        custom_headers_enabled:false,custom_headers:{},model_hashes:[],created_at_ms:100,updated_at_ms:100};
      const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,
        cache_read_tokens:0,cache_write_tokens:0,output_tokens:0},day=86400000,today=Math.floor(Date.now()/day)*day;
      const overview={metrics,model_usage:[],token_usage_granularity:"day",token_usage_series:Array.from({length:365},(_,i)=>({
        bucket_start_ms:today-(364-i)*day,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}))};
      const runtime={state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null};
      const harness={platform:"linux",ca:"ready",configured_models:0,enabled_models:0,integration:"disabled",
        settings_applied:false,proxy_url:null,ca_install_command:"Fictional CA instruction (not executable)"};
      const replies={
        "/models":[],"/channels":{selection:{mode:"all"},channels:[channel]},"/aliases":[],"/aliases/metrics":[],
        "/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,connect_timeout_seconds:10,first_token_timeout_seconds:60},
        "/overview":overview,"/llm-calls":[],"/settings/observability":{detailed:false},"/settings/ports":{proxy_port:32000,service_port:32001},
        "/settings/token-pricing":{global:{input_per_million:1,output_per_million:2,cache_read_per_million:0,cache_write_per_million:0},models:[]},
        "/harness/cursor/status":harness,"/plugins":[],"/plugins/runtime":runtime,"/settings/theme":mode.theme,
        "/settings/desktop":{silent_start:false,show_dock_icon:true},
        "/settings/commit":{model_id:"",prompt:"",prompt_locale:mode.locale,default_prompt:"Fictional default"}};
      const deny=(m,u,why)=>{a.denied.push([m,u.pathname,why]);return Promise.resolve(Response.json({message:"Fictional GET-only boundary"},{status:403}))};
      const wrap=fn=>async function(input,init){
        const url=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
        const m=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(url.origin!==location.origin||m!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))return deny(m,url,"method/origin/body");
        if(apiPath.test(url.pathname)){
          if(!url.pathname.startsWith(root+"/"))return deny(m,url,"raw API");
          const path=url.pathname.slice(root.length);
          if(!allowed.has(path))return deny(m,url,"unknown GET");
          if(path==="/llm-calls"?url.search!=="?limit=200":!!url.search)return deny(m,url,"unknown query");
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
      const stop=(e,why)=>{a.blocked.push([e.type,why,e.isTrusted]);e.preventDefault();e.stopImmediatePropagation()};
      for(const k of ["pointerdown","pointerup","click","dblclick","auxclick","contextmenu","copy","cut","paste"])
        document.addEventListener(k,e=>{if(k==="click")a.clicks++;stop(e,"No activation or clipboard")},true);
      const active=()=>{const n=document.activeElement;return {seed:n===a.seed,trigger:n===a.trigger,menuItem:!!a.menu?.contains(n)&&n?.getAttribute("role")==="menuitem",text:n?.textContent?.trim()??null,documentFocused:document.hasFocus()}};
      document.addEventListener("keydown",e=>{
        const s=active();a.keys.push({key:e.key,trusted:e.isTrusted,...s});
        if(!e.isTrusted||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||
           !(a.keys.length===1&&e.key==="Tab"&&s.seed||
             a.keys.length===2&&e.key==="ArrowDown"&&s.trigger||
             a.keys.length===3&&e.key==="Escape"&&s.menuItem))
          stop(e,"Only exact native Tab, ArrowDown, Escape");
      },true);
      document.addEventListener("keyup",e=>a.keyups.push({key:e.key,trusted:e.isTrusted,...active()}),true);
      for(const k of ["beforeinput","input","change"])document.addEventListener(k,e=>{a.inputEvents++;stop(e,"No input")},true);
      document.addEventListener("submit",e=>{a.submits++;stop(e,"No submit")},true);
    },{modes,names});
    const audit=()=>page.evaluate(async()=>{
      const a=window.backupWarningAudit,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
      return {mode:a.mode.id,receipts:a.receipts.map(x=>({...x})),denied:a.denied,blocked:a.blocked,assignments:a.assignments,keys:a.keys,keyups:a.keyups,
        clicks:a.clicks,privileged:a.privileged,inputEvents:a.inputEvents,submits:a.submits,authority:{
          busy:s.busy,cursorBusy:s.cursorBusy,error:s.error,confirmed:!("modelChannelsConfirmed" in s)||s.modelChannelsConfirmed===true,
          models:s.models.length,selection:s.modelChannels.selection.mode,channels:s.modelChannels.channels.map(c=>({id:c.id,type:c.type,name:c.name,hashes:c.model_hashes})),
          ca:s.cursorHarness?.ca??null,configured:s.cursorHarness?.configured_models??null,integration:s.cursorHarness?.integration??null,plugins:s.plugins.length}};
    });
    const clean=s=>outerClean()&&s.assignments>=1&&!s.denied.length&&!s.blocked.length&&!s.clicks&&!s.privileged&&!s.inputEvents&&!s.submits&&
      s.keys.every(k=>k.trusted&&k.documentFocused)&&s.keyups.every(k=>k.trusted&&k.documentFocused);
    const authority=s=>!s.authority.busy&&!s.authority.cursorBusy&&s.authority.error===null&&s.authority.confirmed&&
      s.authority.models===0&&s.authority.selection==="all"&&eq(s.authority.channels,[{id:"channel_00000000-0000-4000-8000-0000000000a1",
        type:"openai",name:"Fictional empty backup channel",hashes:[]}])&&s.authority.ca==="ready"&&s.authority.configured===0&&
      s.authority.integration==="disabled"&&s.authority.plugins===0&&["/models","/channels","/harness/cursor/status"].every(path=>{
        const rows=s.receipts.filter(r=>r.path===path);return rows.length===1&&rows[0].parseCount===1&&rows[0].consumed&&rows[0].parsed==="json"
      });
    const measure=async(loc,kind,mode)=>{
      const probe=await loc.evaluate((el,kind)=>{
        const a=window.backupWarningAudit,m=a.menu,r=el.getBoundingClientRect(),mr=m.getBoundingClientRect(),css=getComputedStyle(el);
        const visible=e=>e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible"&&!e.closest("[hidden],[inert],[aria-hidden=true]");
        const range=document.createRange();range.selectNodeContents(el);
        const lines=[...range.getClientRects()].map(x=>({l:x.left,t:x.top,r:x.right,b:x.bottom}));
        const inside=(x,y,z)=>x>=z.left-1&&x<=z.right+1&&y>=z.top-1&&y<=z.bottom+1;
        const inBounds=(x,y)=>x>=0&&x<innerWidth&&y>=0&&y<innerHeight;
        const hit=(x,y)=>el.contains(document.elementFromPoint(x,y));
        const pixels=[2,4].map(dx=>({x:Math.floor(r.left+dx),y:Math.floor((r.top+r.bottom)/2)}));
        const geometry=visible(el)&&m.contains(el)&&lines.length>0&&lines.every(q=>{
          const x=(q.l+q.r)/2,y=(q.t+q.b)/2;
          return inside(q.l,q.t,mr)&&inside(q.r,q.b,mr)&&inBounds(x,y)&&hit(x,y)
        })&&pixels.every(p=>inBounds(p.x+.5,p.y+.5)&&inside(p.x+.5,p.y+.5,r)&&hit(p.x+.5,p.y+.5)&&
          !lines.some(q=>p.x+1>q.l&&p.x<q.r&&p.y+1>q.t&&p.y<q.b));
        return {kind,pixels,geometry,lines:lines.length,text:el.textContent.trim(),tag:el.tagName,role:el.getAttribute("role"),disabled:!!el.disabled,
          ariaDisabled:el.getAttribute("aria-disabled"),color:css.color,size:css.fontSize,weight:css.fontWeight,visibility:css.visibility,
          opacity:css.opacity,menuBackground:getComputedStyle(m).backgroundColor,rootMuted: getComputedStyle(document.documentElement).getPropertyValue("--vscode-descriptionForeground").trim(),
          rootForeground:getComputedStyle(document.documentElement).getPropertyValue("--vscode-foreground").trim(),
          actualTheme:document.documentElement.dataset.theme,actualLocale:document.documentElement.lang,forced:matchMedia("(forced-colors: active)").matches,
          same:kind!=="warning"||el===a.warning,menuSame:m===document.getElementById(a.trigger.getAttribute("aria-controls")),
          pointerEvents:css.pointerEvents,focused:document.activeElement===el,documentFocused:document.hasFocus()};
      },kind);
      check(probe.geometry&&probe.same&&probe.menuSame&&probe.documentFocused&&probe.actualTheme===mode.theme&&probe.actualLocale===mode.locale&&probe.forced===mode.forced,"Exact visible menu text, geometry and real theme");
      const pngs=[];
      for(const point of probe.pixels)pngs.push((await page.screenshot({clip:{...point,width:1,height:1},animations:"disabled",scale:"css"})).toString("base64"));
      const measured=await loc.evaluate(async(el,{probe,pngs})=>{
        const a=window.backupWarningAudit,m=a.menu,css=getComputedStyle(el),canvas=new OffscreenCanvas(1,1),g=canvas.getContext("2d",{willReadFrequently:true});
        const bgs=[];
        for(const png of pngs){
          const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0)),bitmap=await createImageBitmap(new Blob([bytes],{type:"image/png"}));
          g.clearRect(0,0,1,1);g.drawImage(bitmap,0,0);bgs.push([...g.getImageData(0,0,1,1).data]);bitmap.close()
        }
        const colorPixels=color=>{g.clearRect(0,0,1,1);g.fillStyle="#010203";g.fillStyle=color;g.fillRect(0,0,1,1);return [...g.getImageData(0,0,1,1).data]};
        const sameBG=bgs[0].every((n,i)=>n===bgs[1][i])&&bgs[0][3]===255;
        const bg=bgs[0].slice(0,3),rgba=colorPixels(css.color),rawMuted=colorPixels(probe.rootMuted),rawNormal=colorPixels(probe.rootForeground),menuRGBA=colorPixels(probe.menuBackground);
        const fg=rgba.slice(0,3).map((c,i)=>c*rgba[3]/255+bg[i]*(1-rgba[3]/255));
        const L=v=>v.map(c=>{c/=255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4}).reduce((s,c,i)=>s+c*[.2126,.7152,.0722][i],0);
        const ratio=(Math.max(L(fg),L(bg))+.05)/(Math.min(L(fg),L(bg))+.05);
        const sameColor=css.color===probe.color&&css.opacity===probe.opacity;
        return {bg,fg,rgba,ratio,sameBG,sameColor,menuFlat:menuRGBA[3]===255&&bg.every((c,i)=>c===menuRGBA[i]),
          mutedRaw:rgba.every((c,i)=>c===rawMuted[i]),normalRaw:rgba.every((c,i)=>c===rawNormal[i]),
          stillCurrent:el.isConnected&&m.isConnected&&m.contains(el)&&m===document.getElementById(a.trigger.getAttribute("aria-controls")),
          stillWarn:probe.kind!=="warning"||el===a.warning,documentFocused:document.hasFocus()};
      },{probe,pngs});
      check(measured.sameBG&&measured.sameColor&&measured.stillCurrent&&measured.stillWarn&&measured.documentFocused&&
        (mode.forced||measured.menuFlat),"Two real opaque flat padding pixels, no ambiguous surface");
      return {...probe,...measured};
    };
    for(const mode of modes){
      await page.emulateMedia({colorScheme:mode.theme==="default-light"?"light":"dark",forcedColors:mode.forced?"active":"none"});
      await page.setViewportSize(mode.viewport);
      const entry=new URL("/__byok-api__/demo/index.html",origin);entry.searchParams.set("locale",mode.locale);entry.searchParams.set("theme",mode.theme);
      entry.searchParams.set("warningContrastCase",mode.id);entry.hash="/harness/cursor";
      await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(async()=>{
        const a=window.backupWarningAudit;if(!a||a.boot!==performance.timeOrigin||!a.receipts.some(r=>r.path==="/channels"&&r.consumed))return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&!s.cursorBusy&&s.modelChannels.channels.length===1&&s.models.length===0&&s.cursorHarness?.ca==="ready";
      },null,{timeout:30000});
      await page.waitForFunction(m=>document.documentElement.dataset.theme===m.theme&&document.documentElement.lang===m.locale,mode);
      await page.mouse.move(1,1);await frames();
      const label=names[mode.locale],toolbar=page.locator("main > div:first-child"),seed=toolbar.getByRole("button",{name:label.seed,exact:true}),trigger=toolbar.getByRole("button",{name:label.menu,exact:true});
      for(const loc of [toolbar,seed,trigger]){await loc.waitFor({state:"visible"});check(await loc.count()===1,"Unique real toolbar control")}
      check(await seed.isEnabled()&&await trigger.isEnabled(),"Enabled actual nonactivating seed and More");
      await page.evaluate(label=>{
        const a=window.backupWarningAudit,t=document.querySelector("main > div:first-child"),bs=[...t.querySelectorAll("button")];
        a.seed=bs.find(b=>b.textContent.trim()===label.seed);a.trigger=bs.find(b=>b.getAttribute("aria-haspopup")==="menu"&&b.textContent.trim()===label.menu);
      },label);
      const initial=await audit();check(clean(initial)&&authority(initial),"Accepted synthetic ordinary empty channel; no provider actions");
      await seed.focus();check(await seed.evaluate(n=>n===document.activeElement&&document.hasFocus()),"Exact seed focus");
      await page.keyboard.press("Tab");await frames();check(await trigger.evaluate(n=>n===document.activeElement&&document.hasFocus()&&n.matches(":focus-visible")),"Real native Tab reaches More");
      await page.keyboard.press("ArrowDown");await frames();
      const popup=page.getByRole("menu"),warning=popup.locator(":scope > span").filter({hasText:label.warning}),
        enabled=popup.getByRole("menuitem",{name:label.measure,exact:true}),disabled=popup.getByRole("menuitem",{name:label.disabled,exact:true});
      for(const loc of [popup,warning,enabled,disabled]){await loc.waitFor({state:"visible"});check(await loc.count()===1,"Unique real menu row")}
      check(await warning.textContent()===label.warning&&await enabled.isEnabled()&&await disabled.isDisabled()&&
        await enabled.evaluate(n=>n===document.activeElement&&document.hasFocus()&&n.matches(":focus-visible")),"Native ArrowDown enabled item and warning present, no activation");
      await page.evaluate(label=>{
        const a=window.backupWarningAudit;a.menu=document.getElementById(a.trigger.getAttribute("aria-controls"));
        a.warning=[...a.menu.children].find(e=>e.tagName==="SPAN"&&e.textContent===label.warning);
      },label);
      const w=await measure(warning,"warning",mode),e=await measure(enabled,"enabled",mode),d=await measure(disabled,"disabled",mode);
      check(w.tag==="SPAN"&&w.role===null&&!w.disabled&&w.ariaDisabled===null&&Number.parseFloat(w.size)<18&&Number.parseInt(w.weight,10)<700&&w.opacity==="1"&&
        w.text===label.warning&&e.role==="menuitem"&&!e.disabled&&e.focused&&d.role==="menuitem"&&d.disabled,"Actual small normal visible informational copy; disabled control not the target");
      const preClose=await audit();
      check(clean(preClose)&&authority(preClose)&&eq(initial.receipts,preClose.receipts),"No action/extra read while measuring");
      await page.keyboard.press("Escape");await frames();
      check(await popup.count()===0&&await trigger.evaluate(n=>n===document.activeElement&&n.getAttribute("aria-expanded")==="false"&&document.hasFocus()),"Exact native Escape retires portal and returns to More");
      const end=await audit();
      check(clean(end)&&authority(end)&&eq(initial.receipts,end.receipts)&&eq(end.keys.map(k=>k.key),["Tab","ArrowDown","Escape"])&&
        eq(end.keyups.map(k=>k.key),["Tab","ArrowDown","Escape"]),"Trusted nonactivating controls, no actual operation");
      const common=e.ratio>=4.5&&(mode.forced||d.mutedRaw)&&w.geometry&&e.geometry&&d.geometry;
      const qualified=mode.target&&common&&w.ratio<4.5&&w.mutedRaw;
      const correct=common&&w.ratio>=4.5&&(mode.target||mode.forced||w.mutedRaw);
      records.push({mode,warning:w,enabled:e,disabled:d,qualified,correct,controls:common,initial,end,realOperations:0});
    }
  }finally{
    await page.unroute("**/*",guard);await page.context().unroute("**/*",guard);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const complete=records.length===modes.length&&records.filter(r=>r.mode.target).length===4;
  const controlsHealthy=complete&&records.every(r=>r.controls)&&records.filter(r=>!r.mode.target).every(r=>r.correct);
  const boundarySafe=complete&&outerClean(),targets=records.filter(r=>r.mode.target);
  const decisive=controlsHealthy&&boundarySafe&&(targets.every(r=>r.qualified)||targets.every(r=>r.correct));
  return {passed:decisive&&targets.every(r=>r.correct),complete,controlsHealthy,boundarySafe,decisive,
    qualifiedLightWarning:decisive&&targets.every(r=>r.qualified),records,rawDenied,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,
    realOperations:0,scope:"Exact real Cursor More informational backup warning, two locales, light/dark at two widths and actual forced-colors controls. Measured CSS text color over two actual screenshot padding pixels; geometry/keyboard controls. Synthetic GET only; no menuitem activation, backup/export/import, real key/provider/CA/write or full WCAG/native screen-reader claim."};
}
