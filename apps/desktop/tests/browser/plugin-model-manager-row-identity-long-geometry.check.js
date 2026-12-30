// Actual nested plugin model-management table; ambiguous names, local draft only and Cancel.
async (page,options={})=>{
  const check=(ok,msg)=>{if(!ok)throw Error("Fixture precondition: "+msg)};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,entry="/__byok-api__/__fixture_bootstrap__",marker="plugin-model-manager-row-identity-long-geometry-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname===entry&&(!options.origin||options.origin===origin)&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m,marker),"Exact neutral loopback entry");
  const pluginName="Synthetic catalog",providerName="Synthetic provider",shared="Synthetic shared",
    sameDescription="Synthetic equal description",literal=shared+" · release-alpha",unique="Synthetic unique";
  const models=[{tag:"A",modelId:"releasealpha"+"a".repeat(96),displayName:shared,description:sameDescription,enabled:false},
    {tag:"B",modelId:"releasebeta"+"b".repeat(96),displayName:shared,description:sameDescription,enabled:false},
    {tag:"C",modelId:"release-literal",displayName:literal,description:"Synthetic literal description",enabled:true},
    {tag:"D",modelId:"release-unique",displayName:unique,description:null,enabled:true}];
  const modes=[{locale:"zh-CN",button:"模型管理",title:n=>n+" 模型管理",enable:n=>"启用 "+n,cancel:"取消"},
    {locale:"en-US",button:"Model management",title:n=>n+" model management",enable:n=>"Enable "+n,cancel:"Cancel"}];
  const serial=modes.map(m=>({locale:m.locale,button:m.button,cancel:m.cancel,outerTitle:m.title(pluginName),innerTitle:m.title(providerName)}));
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
  const clean=()=>[raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>x.length===0);
  const now=Date.UTC(2026,11,18,12);
  await page.clock.setFixedTime(new Date(now));await page.setViewportSize({width:820,height:1100});
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const cdp=await page.context().newCDPSession(page);
  await page.addInitScript(({origin,serial,models,pluginName,providerName,now})=>{
    const u=new URL(location.href),mode=serial.find(x=>x.locale===u.searchParams.get("locale"));
    if(u.origin!==origin||u.pathname!=="/__byok-api__/demo/index.html"||!mode||u.searchParams.get("modelRowIdentity")!==mode.locale)return;
    if(u.hash!=="#/plugins"||u.searchParams.get("theme")!=="default-dark"||[...u.searchParams].length!==3||
      window.pluginModelRowIdentity||"__TAURI_INTERNALS__"in window)throw Error("Unsafe non-fresh synthetic plugin entry");
    localStorage.setItem("cursor-byok.locale",mode.locale);
    const pluginId="fixture.modelnames",providerId="catalog";
    const icon="data:image/svg+xml;base64,"+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#6688aa"/></svg>');
    const provider={id:providerId,pluginId,displayName:providerName,description:null,providerType:"openai-responses",
      resourceType:null,hasModels:true,configured:true,models:models.map(m=>({id:"plugin:"+pluginId+"/"+providerId+"/"+m.modelId,
        pluginId,pluginName,providerId,modelId:m.modelId,displayName:m.displayName,description:m.description,icon,
        providerType:"openai-responses",maxOutputTokens:1024,images:false,enabled:m.enabled}))};
    const plugin={id:pluginId,name:pluginName,version:"1.0.0",author:null,icon,providers:[provider],resources:[]};
    const f=window.pluginModelRowIdentity={mode,plugin,receipts:[],denied:[],blocked:[],fetchAssigned:0,openCalls:0,clipboardCalls:0,fileCalls:0,submits:0,
      armed:null,keyArmed:null,allowTab:false,actions:[],rowSwitches:{}};
    const day=86400000,start=Math.floor(now/day)*day-364*day;
    const zero={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0};
    const staticReads={"/overview":{metrics:zero,model_usage:[],token_usage_granularity:"day",token_usage_series:Array.from({length:365},(_,i)=>(
      {bucket_start_ms:start+i*day,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}))},
      "/aliases/metrics":[],"/aliases":[],"/aliases/settings":{rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,connect_timeout_seconds:30,first_token_timeout_seconds:60},
      "/models":[],"/channels":{channels:[],selection:{mode:"all"}},"/settings/observability":{detailed:false},
      "/settings/ports":{proxy_port:32000,service_port:32001},"/settings/token-pricing":{global:{input_per_million:5,output_per_million:25,cache_read_per_million:0.5,cache_write_per_million:6.25},models:[]},
      "/harness/cursor/status":{platform:"linux",ca:"ready",configured_models:0,enabled_models:0,integration:"disabled",settings_applied:false,
        proxy_url:null,ca_install_command:"[Fixture-only marker; not executable]"},
      "/plugins/runtime":{state:"ready",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null},
      "/plugins":[plugin]};
    const prefix="/__byok-api__/api",deny=(m,v,why)=>{
      f.denied.push({method:m,path:v.pathname,why});return Promise.resolve(Response.json({message:"Unexpected synthetic action denied"},{status:403}));
    };
    f.fetch=(input,init)=>{
      const v=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(m!=="GET"||v.origin!==origin||init?.body!=null||(input instanceof Request&&input.body!==null)||!v.pathname.startsWith(prefix+"/")||f.fetchAssigned!==1)
        return deny(m,v,"nonfixture transport");
      const path=v.pathname.slice(prefix.length);
      let payload;if(path==="/llm-calls"&&v.search==="?limit=200")payload=[];
      else if(!v.search&&Object.hasOwn(staticReads,path))payload=staticReads[path];
      else return deny(m,v,"Unlisted path/query (no sync, save, resource or business operation)");
      const response=Response.json(payload);
      f.receipts.push({number:f.receipts.length+1,path,query:v.search,response,ids:path==="/plugins"?provider.models.map(m=>m.id):null,
        states:path==="/plugins"?provider.models.map(m=>m.enabled):null});return Promise.resolve(response);
    };
    Object.defineProperty(window,"fetch",{configurable:false,get:()=>f.fetch,set:next=>{
      f.fetchAssigned++;if(typeof next!=="function"||f.fetchAssigned!==1||f.receipts.length)f.blocked.push("fetch replacement");
    }});
    const stop=(e,why)=>{f.blocked.push({type:e.type,why});e.preventDefault();e.stopImmediatePropagation()};
    const exact=(e,el)=>e.isTrusted&&el?.isConnected&&el.contains(e.target)&&!el.disabled;
    for(const type of ["pointerdown","pointerup"])document.addEventListener(type,e=>{
      if(!f.armed||!exact(e,f.armed.el)||e.pointerType!=="mouse"||e.button!==0)return stop(e,"Only armed exact manager/cancel");
      f.actions.push({name:f.armed.name,type,trusted:true});
    },true);
    document.addEventListener("click",e=>{
      if(e.detail>0&&f.armed&&exact(e,f.armed.el)){
        f.actions.push({name:f.armed.name,type:"click",trusted:true,detail:e.detail});return;
      }
      if(e.detail===0&&f.keyArmed&&f.keyArmed.down&&exact(e,f.keyArmed.el)&&document.activeElement===f.keyArmed.el){
        f.actions.push({name:f.keyArmed.name,type:"click",trusted:true,detail:0});return;
      }
      stop(e,"Unarmed activation, including submit/sync");
    },true);
    document.addEventListener("keydown",e=>{
      if(e.isTrusted&&f.allowTab&&e.key==="Tab"&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!f.keyArmed&&!f.armed){
        f.actions.push({name:"tab",type:"keydown",trusted:true});return;
      }
      if(e.isTrusted&&f.keyArmed&&e.key===" "&&!e.repeat&&document.activeElement===f.keyArmed.el&&
        !e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey){
        f.keyArmed.down=true;f.actions.push({name:f.keyArmed.name,type:"keydown",trusted:true});return;
      }
      stop(e,"Only real Tab and one armed synthetic local draft Space");
    },true);
    document.addEventListener("keyup",e=>{
      if(e.isTrusted&&f.allowTab&&e.key==="Tab"&&!f.keyArmed)return;
      if(e.isTrusted&&f.keyArmed&&f.keyArmed.down&&e.key===" "&&document.activeElement===f.keyArmed.el){
        f.actions.push({name:f.keyArmed.name,type:"keyup",trusted:true});return;
      }
      stop(e,"Unexpected keyup");
    },true);
    for(const type of ["wheel","beforeinput","input","change","copy","cut","paste"])document.addEventListener(type,e=>stop(e,"No text, wheel or clipboard action"),{capture:true,passive:false});
    document.addEventListener("submit",e=>{f.submits++;stop(e,"submit")},true);
    window.open=()=>{f.openCalls++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:Object.fromEntries(["readText","writeText","read","write"].map(k=>[k,async()=>{f.clipboardCalls++;throw Error("No clipboard")}]))});
    for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])Object.defineProperty(window,k,{configurable:true,value:async()=>{f.fileCalls++;throw Error("No file picker")}});
    const click=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){f.fileCalls++;return}return click.apply(this,args)};
    const picker=HTMLInputElement.prototype.showPicker;if(typeof picker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){f.fileCalls++;return}return picker.apply(this,args)};
  },{origin,serial,models,pluginName,providerName,now});
  const ledger=()=>page.evaluate(()=>{
    const f=window.pluginModelRowIdentity;
    return {mode:f.mode.locale,fetchAssigned:f.fetchAssigned,denied:f.denied.slice(),blocked:f.blocked.slice(),actions:f.actions.slice(),
      opens:f.openCalls,clipboard:f.clipboardCalls,files:f.fileCalls,submits:f.submits,
      armed:!!f.armed,keyArmed:!!f.keyArmed,allowTab:f.allowTab,
      receipts:f.receipts.map(r=>({path:r.path,query:r.query,number:r.number,status:r.response.status,consumed:r.response.bodyUsed,ids:r.ids,states:r.states}))};
  });
  const click=async(locator,name)=>{
    check(await locator.count()===1&&await locator.isVisible(),"Unique visible action "+name);
    const point=await locator.evaluate((el,name)=>{
      const f=window.pluginModelRowIdentity,r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
      if(f.armed||f.keyArmed||f.allowTab||!el.isConnected||el.disabled||!el.contains(document.elementFromPoint(x,y)))throw Error("Action not owned/center-hit");
      f.armed={name,el,start:f.actions.length};return {x,y};
    },name);
    await page.mouse.click(point.x,point.y);await frames();
    const events=await page.evaluate(()=>{const f=window.pluginModelRowIdentity,a=f.armed;f.armed=null;return f.actions.slice(a.start)});
    check(eq(events.map(e=>e.type),["pointerdown","pointerup","click"])&&events.every(e=>e.trusted&&e.name===name)&&events.at(-1).detail===1,"Trusted exact click "+name);
  };
  const readAX=async tag=>{
    const remote=await cdp.send("Runtime.evaluate",{expression:"window.pluginModelRowIdentity.rowSwitches["+JSON.stringify(tag)+"]",returnByValue:false});
    if(!remote.result.objectId)return null;
    const objectId=remote.result.objectId;
    try{
      const {node}=await cdp.send("DOM.describeNode",{objectId});
      const {nodes}=await cdp.send("Accessibility.getPartialAXTree",{backendNodeId:node.backendNodeId,fetchRelatives:false});
      const found=nodes.find(n=>n.backendDOMNodeId===node.backendNodeId&&n.role?.value==="switch");
      return found?{backendId:node.backendNodeId,role:found.role.value,name:found.name?.value??"",description:found.description?.value??"",checked:found.properties?.find(p=>p.name==="checked")?.value?.value??null}:null;
    }finally{await cdp.send("Runtime.releaseObject",{objectId})}
  };
  const norm=s=>String(s??"").replace(/\s+/gu," ").trim();
  const sample=async(dialog,mode)=>{
    const rows=await dialog.evaluate((el,models)=>{
      const f=window.pluginModelRowIdentity,rs=[...el.querySelectorAll("table tbody tr")];
      if(rs.length!==models.length)throw Error("Unexpected actual provider model row count");
      const hit=(host,r)=>{const x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;return r.width>0&&r.height>0&&
        x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&host.contains(document.elementFromPoint(x,y))};
      f.rowSwitches={};
      return rs.map((row,i)=>{
        const expected=models[i],cell=row.querySelector("td:first-child"),toggle=row.querySelector('button[role="switch"]'),title=cell?.querySelector("strong");
        if(!cell||!toggle||!title)throw Error("Actual model row/switch missing");
        f.rowSwitches[expected.tag]=toggle;
        const c=cell.getBoundingClientRect(),b=toggle.getBoundingClientRect(),d=el.getBoundingClientRect(),style=getComputedStyle(cell),left=c.left+parseFloat(style.paddingLeft||0),right=c.right-parseFloat(style.paddingRight||0);
        const walker=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT),texts=[];
        for(let n=walker.nextNode();n;n=walker.nextNode()){
          if(!n.textContent.trim())continue;
          const range=document.createRange();range.selectNodeContents(n);
          const rects=[...range.getClientRects()];texts.push({text:n.textContent,full:rects.length>0&&rects.every(r=>r.left>=left-1&&r.right<=right+1&&r.top>=c.top-1&&r.bottom<=c.bottom+1&&hit(cell,r)),
            rects:rects.map(r=>[r.left,r.top,r.right,r.bottom])});
        }
        return {tag:expected.tag,text:cell.innerText.trim(),title:title.textContent,checked:toggle.getAttribute("aria-checked"),enabled:!toggle.disabled,
          visible:row.getClientRects().length>0&&getComputedStyle(row).visibility==="visible",hit:hit(toggle,toggle.getBoundingClientRect()),
          texts,full:texts.length>0&&texts.every(t=>t.full),connected:row.isConnected&&toggle.isConnected,rowScoped:toggle.closest("tr")===row,
          viewport:[innerWidth,innerHeight],dialogRect:[d.left,d.top,d.right,d.bottom],cellRect:[c.left,c.top,c.right,c.bottom],switchRect:[b.left,b.top,b.right,b.bottom]};
      });
    },models);
    for(const row of rows)row.ax=await readAX(row.tag);
    return rows;
  };
  const states=rows=>rows.map(x=>x.checked==="true");
  const expectedText=m=>m.displayName+(m.description?"\n"+m.description:"");
  const nativeToggle=async(dialog,index,name)=>{
    const target=dialog.locator("table tbody tr").nth(index).getByRole("switch");
    await page.evaluate(()=>{const f=window.pluginModelRowIdentity;if(f.armed||f.keyArmed||f.allowTab)throw Error("Input already armed");f.allowTab=true});
    for(let i=0;i<30&&!await target.evaluate(el=>el===document.activeElement);i++)await page.keyboard.press("Tab");
    check(await target.evaluate(el=>el===document.activeElement&&el.matches(":focus-visible")&&!el.disabled),"Actual native Tab reached exact physical model switch");
    await target.evaluate((el,name)=>{const f=window.pluginModelRowIdentity;f.allowTab=false;f.keyArmed={el,name,down:false,start:f.actions.length}},name);
    await page.keyboard.press("Space");await frames();
    const events=await page.evaluate(()=>{const f=window.pluginModelRowIdentity,a=f.keyArmed;f.keyArmed=null;return f.actions.slice(a.start)});
    check(events.some(e=>e.type==="keydown"&&e.trusted)&&events.some(e=>e.type==="keyup"&&e.trusted)&&events.some(e=>e.type==="click"&&e.trusted&&e.detail===0)&&
      events.every(e=>e.name===name),"Actual keyboard local draft toggle only");
  };
  const results=[];
  try{
    for(const mode of modes){
      await page.setViewportSize({width:820,height:1100});
      await page.goto(origin+entry+"?scene="+mode.locale,{waitUntil:"domcontentloaded"});
      check(await page.evaluate(({marker,id})=>document.documentElement.dataset.fixtureBootstrap===marker&&new URL(location.href).searchParams.get("scene")===id&&
        !document.getElementById("root")&&!window.pluginModelRowIdentity&&!("__TAURI_INTERNALS__"in window),{marker,id:mode.locale}),"Fresh neutral scene");
      await page.goto(origin+"/__byok-api__/demo/index.html?locale="+mode.locale+"&theme=default-dark&modelRowIdentity="+mode.locale+"#/plugins",{waitUntil:"domcontentloaded"});
      const outer=page.getByRole("dialog",{name:mode.title(pluginName),exact:true}),inner=page.getByRole("dialog",{name:mode.title(providerName),exact:true});
      await page.getByRole("button",{name:mode.button,exact:true}).waitFor({state:"visible"});
      await page.waitForFunction(async()=>{
        const f=window.pluginModelRowIdentity,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !!f&&!s.busy&&s.plugins.length===1&&s.pluginRuntime?.state==="ready"&&f.fetchAssigned===1&&f.receipts.every(r=>r.response.bodyUsed);
      });
      await page.waitForTimeout(200);await frames();
      const accepted=await page.evaluate(async()=>{
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        const p=appStore.getSnapshot().plugins[0];
        return {lang:document.documentElement.lang,route:location.hash,pluginId:p.id,resources:p.resources.length,
          provider:p.providers[0].id,configured:p.providers[0].configured,models:p.providers[0].models.map(m=>({id:m.id,modelId:m.modelId,displayName:m.displayName,description:m.description,enabled:m.enabled}))};
      });
      const expectedIds=models.map(m=>"plugin:fixture.modelnames/catalog/"+m.modelId);
      check(accepted.lang===mode.locale&&accepted.route==="#/plugins"&&accepted.pluginId==="fixture.modelnames"&&accepted.resources===0&&
        accepted.provider==="catalog"&&accepted.configured&&eq(accepted.models,models.map((m,i)=>({id:expectedIds[i],modelId:m.modelId,displayName:m.displayName,description:m.description,enabled:m.enabled}))),
        "Exact accepted provider roster and canonical distinct IDs; no resources/accounts");
      const openInner=async()=>{await click(outer.getByRole("button",{name:mode.button,exact:true}),"open-inner");await inner.waitFor({state:"visible"});await page.waitForTimeout(220);await frames()};
      await click(page.getByRole("button",{name:mode.button,exact:true}),"open-outer");await outer.waitFor({state:"visible"});await frames();
      await openInner();
      const first=await sample(inner,mode);
      const valid=rows=>rows.length===4&&rows.every(r=>r.visible&&r.hit&&r.connected&&r.rowScoped&&r.enabled&&r.ax?.role==="switch"&&r.ax.name&&String(r.ax.checked)===r.checked);
      check(valid(first)&&eq(states(first),[false,false,true,true]),"All actual switches present and independent saved state");
      const controls=first.slice(2).every((r,i)=>r.full&&norm(r.text)===norm(expectedText(models[i+2]))&&r.title===models[i+2].displayName&&r.ax.name===mode.enable(models[i+2].displayName));
      const sameVisible=first[0].full&&first[1].full&&norm(first[0].text)===norm(expectedText(models[0]))&&norm(first[1].text)===norm(expectedText(models[1]))&&norm(first[0].text)===norm(first[1].text);
      const sameAX=first[0].ax.name===mode.enable(shared)&&first[1].ax.name===mode.enable(shared)&&first[0].ax.description===first[1].ax.description;
      const distinct=first[0].full&&first[1].full&&first[0].text!==first[1].text&&first[0].ax.name!==first[1].ax.name&&
        first.slice(0,2).every((r,i)=>r.text.includes(models[i].modelId)&&r.ax.name.includes(models[i].modelId)&&
          !first.slice(2).some(x=>x.ax.name===r.ax.name)&&!r.text.includes(expectedIds[i])&&!r.ax.name.includes(expectedIds[i]));
      // Positive candidate-only geometry: keep exact open nested table, shrink
      // the real viewport, then restore its width without changing the roster.
      await page.setViewportSize({width:390,height:1100});await page.waitForTimeout(200);await frames();
      const narrow=await sample(inner,mode);
      await page.setViewportSize({width:820,height:1100});await page.waitForTimeout(200);await frames();
      const restored=await sample(inner,mode);
      const geometryRows=(rows,width,mustWrap)=>valid(rows)&&rows.every(r=>r.viewport[0]===width&&r.viewport[1]===1100&&r.full&&
        r.texts.every(t=>t.rects.every(q=>q[2]<=r.switchRect[0]+1)))&&rows.slice(0,2).every((r,i)=>{
          const probe=r.texts.find(t=>t.text.includes(models[i].modelId));
          return !!probe&&probe.full&&(!mustWrap||probe.rects.length>1)&&r.ax.name.includes(models[i].modelId)&&
            r.text.includes(models[i].modelId)&&!r.text.includes(expectedIds[i])&&!r.ax.name.includes(expectedIds[i]);
        });
      const geometry=geometryRows(first,820,false)&&geometryRows(narrow,390,true)&&geometryRows(restored,820,false)&&
        eq(first.map(r=>r.text),narrow.map(r=>r.text))&&eq(first.map(r=>r.text),restored.map(r=>r.text))&&
        eq(first.map(r=>r.ax.name),narrow.map(r=>r.ax.name))&&eq(first.map(r=>r.ax.name),restored.map(r=>r.ax.name))&&
        eq(first.map(r=>r.ax.backendId),narrow.map(r=>r.ax.backendId))&&eq(first.map(r=>r.ax.backendId),restored.map(r=>r.ax.backendId))&&
        first.every((r,i)=>Math.abs(r.cellRect[2]-r.cellRect[0]-(restored[i].cellRect[2]-restored[i].cellRect[0]))<=1);
      await nativeToggle(inner,0,"draft-A");const afterA=await sample(inner,mode);
      await nativeToggle(inner,1,"draft-B");const afterB=await sample(inner,mode);
      await nativeToggle(inner,0,"undo-A");const afterUndo=await sample(inner,mode);
      const draftControls=valid(afterA)&&valid(afterB)&&valid(afterUndo)&&eq(states(afterA),[true,false,true,true])&&
        eq(states(afterB),[true,true,true,true])&&eq(states(afterUndo),[false,true,true,true])&&
        eq(first.map(r=>r.ax.name),afterA.map(r=>r.ax.name))&&eq(first.map(r=>r.ax.name),afterB.map(r=>r.ax.name))&&eq(first.map(r=>r.ax.name),afterUndo.map(r=>r.ax.name))&&
        [afterA,afterB,afterUndo].every(rows=>eq(first.map(r=>r.ax.backendId),rows.map(r=>r.ax.backendId)));
      await click(inner.getByRole("button",{name:mode.cancel,exact:true}),"cancel-draft");await inner.waitFor({state:"hidden"});await frames();
      check(await outer.isVisible(),"Cancel only closes inner local draft");
      await openInner();const reopened=await sample(inner,mode);
      const canceled=valid(reopened)&&eq(states(reopened),[false,false,true,true])&&eq(first.map(r=>r.text),reopened.map(r=>r.text))&&eq(first.map(r=>r.ax.name),reopened.map(r=>r.ax.name));
      await click(inner.getByRole("button",{name:mode.cancel,exact:true}),"cancel-fresh");await inner.waitFor({state:"hidden"});await frames();
      await page.waitForFunction(()=>window.pluginModelRowIdentity.receipts.every(r=>r.response.bodyUsed));
      const end=await ledger();
      const safe=clean()&&end.fetchAssigned===1&&!end.denied.length&&!end.blocked.length&&!end.opens&&!end.clipboard&&!end.files&&!end.submits&&
        !end.armed&&!end.keyArmed&&!end.allowTab&&end.receipts.every(r=>r.status===200&&r.consumed)&&
        end.receipts.some(r=>r.path==="/plugins")&&end.receipts.filter(r=>r.path==="/plugins").every(r=>eq(r.ids,expectedIds)&&eq(r.states,[false,false,true,true]));
      check(safe,"No unexpected real transport, plugin operations or unsafe input");
      const allControls=controls&&draftControls&&canceled&&geometry;
      results.push({locale:mode.locale,authority:true,safe,controls,draftControls,canceled,allControls,sameVisible,sameAX,distinct,
        qualifiedAmbiguity:false,correct:allControls&&distinct,
        excluded:!geometry,geometry,accepted,first,narrow,restored,afterA,afterB,afterUndo,reopened,end});
    }
  }finally{await cdp.detach()}
  const complete=results.length===2&&results.every(r=>r.authority&&r.safe),controlsHealthy=complete&&results.every(r=>r.allControls);
  return {passed:complete&&controlsHealthy&&clean()&&results.every(r=>r.correct),complete,controlsHealthy,boundarySafe:clean(),
    qualifiedAmbiguity:[],positiveGeometryOnly:true,
    excluded:results.filter(r=>r.excluded).map(r=>r.locale),results,outer:{raw,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers},
    scope:"Candidate-only positive geometry for a real local plugin model management table, long public IDs, 820→390→820. Actual local draft/Cancel control; no real operation, write or independent RED."};
}
