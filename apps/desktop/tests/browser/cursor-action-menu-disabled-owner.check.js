// Actual Cursor More menu keyboard owner disabled by accepted fictional catalogue.
// Only one exact trusted GET Refresh activation; no menuitem execution.
async page=>{
  const check=(ok,msg,d)=>{if(!ok)throw Error("Fixture precondition: "+msg+(d===undefined?"":": "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,marker="cursor-action-menu-disabled-owner-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&!("actionMenuReadAudit" in window)&&
      !("__TAURI_INTERNALS__" in window),marker),"Exact neutral loopback bootstrap");
  const modes=[{id:"disabled-current-owner",empty:true,target:true,leave:false},
    {id:"same-owner-metadata-control",empty:false,target:false,leave:false},
    {id:"intentional-tab-leave-control",empty:true,target:false,leave:true}];
  const blocked=[],pageErrors=[],consoleErrors=[],httpErrors=[],requestFailures=[],popups=[],downloads=[],pickers=[],records=[];
  const outer=route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase();
    if(m!=="GET"||req.postData()!==null||(!["data:","blob:"].includes(u.protocol)&&
      (u.origin!==origin||/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)))){
      blocked.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    requestfailed:r=>requestFailures.push([r.method(),new URL(r.url()).pathname,r.failure()?.errorText??null]),
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},
    filechooser:()=>pickers.push(true)};
  await page.context().route("**/*",outer);await page.route("**/*",outer);
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  const safeOuter=()=>[blocked,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers].every(x=>!x.length);
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
  try{
    await page.addInitScript(({modes})=>{
      if(window!==window.top)return;
      const q=new URL(location.href),mode=modes.find(m=>m.id===q.searchParams.get("actionMenuDisabledOwner"));
      if(q.pathname!=="/__byok-api__/demo/index.html"||q.hash!=="#/harness/cursor"||q.searchParams.get("locale")!=="zh-CN"||
         [...q.searchParams].length!==2||!mode||!/^http:\/\/127\.0\.0\.1:\d+$/.test(q.origin)||"__TAURI_INTERNALS__" in window)
        throw Error("Unexpected non-synthetic document");
      const root="/__byok-api__/api",rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
        "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
        "/settings/theme","/settings/desktop","/settings/commit"]);
      const a=window.actionMenuReadAudit={mode,bootTime:performance.timeOrigin,denied:[],blocked:[],reads:[],calls:0,pending:null,
        armed:false,refresh:null,trigger:null,menu:null,row:null,departed:null,down:[],up:[],clicks:[],
        keys:[],keyups:[],focusEvents:[],fetchAssignments:0,privileged:0,inputEvents:0,submits:0};
      const model={model_hash:"",sort_order:0,display_name:"Fictional retained keyboard model",group_name:null,type:"openai",
        base_url:"http://127.0.0.1:32008",use_full_url:false,api_key:"fictional-unused-model-key",
        tooltip_data:"Fictional metadata A",model_id:"fictional-keyboard-model",reasoning_effort:"medium",openai_endpoint:"/v1/responses",
        openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,custom_headers:{},strip_images:false,
        anthropic_extra_params_enabled:false,anthropic_extra_params:{},context_window_tokens:4096,max_completion_tokens:512,
        anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,system_prompt_enabled:false,
        system_prompt:"",system_prompt_position:"before",created_at_ms:100,updated_at_ms:100};
      // All states keep the same independent empty channel, not a dangling model membership.
      const channel={id:"channel_00000000-0000-4000-8000-0000000000a1",name:"Fictional empty independent channel",sort_order:0,type:"openai",
        base_url:"http://127.0.0.1:32009",use_full_url:false,api_key:"fictional-unused-channel-key",
        openai_endpoint:"/v1/responses",custom_headers_enabled:false,custom_headers:{},model_hashes:[],created_at_ms:100,updated_at_ms:100};
      const ready=(async()=>{
        const canonical=[model.base_url+model.openai_endpoint,model.model_id,model.api_key,model.display_name,model.openai_endpoint].join("\n");
        const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical));
        model.model_hash=[...new Uint8Array(digest).slice(0,8)].map(n=>n.toString(16).padStart(2,"0")).join("");a.hash=model.model_hash;
      })();
      const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,
        cache_read_tokens:0,cache_write_tokens:0,output_tokens:0},day=86400000,today=Math.floor(Date.now()/day)*day;
      const overview={metrics,model_usage:[],token_usage_granularity:"day",token_usage_series:Array.from({length:365},(_,i)=>({
        bucket_start_ms:today-(364-i)*day,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}))};
      const runtime={state:"uninitialized",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null};
      const harness=count=>({platform:"linux",ca:"ready",configured_models:count,enabled_models:count,integration:"disabled",
        settings_applied:false,proxy_url:null,ca_install_command:"Fictional CA instruction (not executable)"});
      const deny=(m,u,why)=>{a.denied.push([m,u.pathname,why]);return Promise.resolve(Response.json({message:"Fictional GET-only boundary"},{status:403}))};
      const response=(rec,body)=>{
        const res=Response.json(body);
        for(const k of ["json","text"]){const fn=res[k].bind(res);res[k]=async(...args)=>{
          rec.parseCount++;const value=await fn(...args);rec.parsed=k;rec.consumed=res.bodyUsed;return value;
        }}
        rec.released=true;return res;
      };
      const wrap=fn=>async function(input,init){
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:String(input),location.href);
        const m=String(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||m!=="GET"||init?.body!=null||(input instanceof Request&&input.body!==null))return deny(m,u,"method/origin/body");
        if(rawApi.test(u.pathname)){
          if(!u.pathname.startsWith(root+"/"))return deny(m,u,"raw API");
          const path=u.pathname.slice(root.length);
          if(!allowed.has(path))return deny(m,u,"unknown GET");
          if(path==="/llm-calls"?u.search!=="?limit=200":!!u.search)return deny(m,u,"unknown query");
          await ready;
          if(path==="/models"){
            const n=++a.calls;
            if(n>2||a.pending||(n===2&&a.clicks.length!==1))return deny(m,u,"unexpected models read");
            const rec={path,number:n,released:false,parseCount:0,parsed:null,consumed:false,count:n===2&&mode.empty?0:1,
              hash:n===2&&mode.empty?null:model.model_hash};a.reads.push(rec);
            if(n===1)return response(rec,[model]);
            return new Promise(resolve=>{a.pending={rec,resolve}});
          }
          if(path==="/channels")return Response.json({selection:{mode:"all"},channels:[channel]});
          if(path==="/harness/cursor/status")return Response.json(harness(a.clicks.length&&mode.empty?0:1));
          if(["/plugins","/aliases","/aliases/metrics","/llm-calls"].includes(path))return Response.json([]);
          if(path==="/aliases/settings")return Response.json({rate_limit_seconds:60,transient_seconds:30,authorization_seconds:600,connect_timeout_seconds:10,first_token_timeout_seconds:60});
          if(path==="/settings/ports")return Response.json({proxy_port:32000,service_port:32001});
          if(path==="/settings/observability")return Response.json({detailed:false});
          if(path==="/settings/token-pricing")return Response.json({global:{input_per_million:1,output_per_million:2,cache_read_per_million:0,cache_write_per_million:0},models:[]});
          if(path==="/overview")return Response.json(overview);
          if(path==="/plugins/runtime")return Response.json(runtime);
          if(path==="/settings/commit")return Response.json({model_id:"",prompt:"",prompt_locale:"zh-CN",default_prompt:"Fictional default"});
        }
        return fn.call(window,input,init);
      };
      a.release=async()=>{
        await ready;const p=a.pending;
        if(!p||p.rec.number!==2||p.rec.released||a.clicks.length!==1)throw Error("Held second models receipt not current");
        a.pending=null;p.resolve(response(p.rec,mode.empty?[]:[{...model,tooltip_data:"Fictional metadata B",updated_at_ms:200}]));
      };
      let wrapped=wrap(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:fn=>{a.fetchAssignments++;wrapped=wrap(fn)}});
      const forbidden=()=>{a.privileged++;throw Error("No actual privileged action")};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:forbidden,readText:forbidden,write:forbidden,writeText:forbidden}});
      window.open=forbidden;
      for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])if(typeof window[k]==="function")window[k]=forbidden;
      const ic=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file")return forbidden();return ic.apply(this,args)};
      const sp=HTMLInputElement.prototype.showPicker;if(typeof sp==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file")return forbidden();return sp.apply(this,args)};
      const exactRefresh=e=>{
        const b=e.target instanceof Element?e.target.closest("button"):null;
        return e.isTrusted&&a.armed&&b&&b===a.refresh&&b.getAttribute("aria-label")==="刷新"&&!b.disabled&&a.calls===1&&a.reads[0]?.consumed;
      };
      const stop=(e,why)=>{a.blocked.push([e.type,why,e.isTrusted]);e.preventDefault();e.stopImmediatePropagation()};
      document.addEventListener("pointerdown",e=>{
        if(exactRefresh(e)&&e.pointerType==="mouse"&&e.button===0&&a.down.length===0)a.down.push(true);else stop(e,"Only exact GET Refresh pointerdown");
      },true);
      document.addEventListener("pointerup",e=>{
        if(exactRefresh(e)&&e.pointerType==="mouse"&&e.button===0&&a.down.length===1&&!a.up.length)a.up.push(true);else stop(e,"Only exact GET Refresh pointerup");
      },true);
      document.addEventListener("click",e=>{
        if(exactRefresh(e)&&e.detail>0&&a.down.length===1&&a.up.length===1&&!a.clicks.length){a.clicks.push({trusted:true,detail:e.detail});a.armed=false;return;}
        stop(e,"Never activate menuitem or other control");
      },true);
      const activeInfo=()=>{const n=document.activeElement;return {tag:n?.tagName??null,aria:n?.getAttribute("aria-label")??null,
        body:n===document.body,inMenu:!!a.menu?.contains(n),atRow:n===a.row,atTrigger:n===a.trigger}};
      document.addEventListener("keydown",e=>{
        a.keys.push({key:e.key,shift:e.shiftKey,trusted:e.isTrusted,focused:document.hasFocus(),active:activeInfo()});
        if(e.isTrusted&&!e.ctrlKey&&!e.altKey&&!e.metaKey&&["Tab","Shift","ArrowDown","Escape"].includes(e.key))return;
        stop(e,"No activation key");
      },true);
      document.addEventListener("keyup",e=>a.keyups.push({key:e.key,shift:e.shiftKey,trusted:e.isTrusted,focused:document.hasFocus(),active:activeInfo()}),true);
      for(const k of ["focusin","focusout"])document.addEventListener(k,e=>{if(a.focusEvents.length<160)a.focusEvents.push({kind:k,trusted:e.isTrusted,active:activeInfo()})},true);
      for(const k of ["beforeinput","input","change"])document.addEventListener(k,e=>{a.inputEvents++;stop(e,"No input")},true);
      document.addEventListener("submit",e=>{a.submits++;stop(e,"No submit")},true);
      for(const k of ["copy","cut","paste"])document.addEventListener(k,e=>stop(e,"No clipboard"),true);
    },{modes});
    const audit=()=>page.evaluate(async()=>{
      const a=window.actionMenuReadAudit,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
      return {hash:a.hash,reads:a.reads.map(x=>({...x})),pending:a.pending?.rec.number??null,calls:a.calls,
        guard:{denied:a.denied,blocked:a.blocked,armed:a.armed,down:a.down,up:a.up,clicks:a.clicks,keys:a.keys,keyups:a.keyups,
          focusEvents:a.focusEvents,privileged:a.privileged,inputEvents:a.inputEvents,submits:a.submits,fetchAssignments:a.fetchAssignments},
        authority:{busy:s.busy,cursorBusy:s.cursorBusy,error:s.error,confirmed:!("modelChannelsConfirmed" in s)||s.modelChannelsConfirmed===true,
          models:s.models.map(m=>({hash:m.model_hash,name:m.display_name,type:m.type,created:m.created_at_ms,updated:m.updated_at_ms,metadata:m.tooltip_data})),
          channels:s.modelChannels.channels.map(c=>({id:c.id,name:c.name,type:c.type,hashes:c.model_hashes,created:c.created_at_ms,updated:c.updated_at_ms})),
          selection:s.modelChannels.selection.mode,ca:s.cursorHarness?.ca??null,configured:s.cursorHarness?.configured_models??null,
          integration:s.cursorHarness?.integration??null,plugins:s.plugins.length},route:location.hash};
    });
    const safe=s=>safeOuter()&&!s.guard.denied.length&&!s.guard.blocked.length&&!s.guard.armed&&!s.guard.privileged&&!s.guard.inputEvents&&!s.guard.submits&&
      s.guard.fetchAssignments>=1&&s.guard.keys.every(k=>k.trusted&&k.focused)&&s.guard.keyups.every(k=>k.trusted&&k.focused)&&s.route==="#/harness/cursor";
    const readOkay=r=>r?.released&&r.consumed&&r.parseCount===1&&r.parsed==="json";
    const authority=(s,count,held=false,updated=100)=>s.authority.busy===held&&!s.authority.cursorBusy&&s.authority.error===null&&
      s.authority.confirmed&&s.authority.ca==="ready"&&s.authority.integration==="disabled"&&s.authority.configured===count&&s.authority.plugins===0&&
      s.authority.selection==="all"&&eq(s.authority.channels,[{id:"channel_00000000-0000-4000-8000-0000000000a1",name:"Fictional empty independent channel",type:"openai",hashes:[],created:100,updated:100}])&&
      eq(s.authority.models,count===0?[]:[{hash:s.hash,name:"Fictional retained keyboard model",type:"openai",created:100,updated,metadata:updated===100?"Fictional metadata A":"Fictional metadata B"}])&&
      (held?s.calls===2&&s.pending===2&&s.reads.length===2&&!s.reads[1].consumed:!s.pending);
    const dom=()=>page.evaluate(()=>{
      const a=window.actionMenuReadAudit,t=a.trigger,m=a.menu,r=a.row,active=document.activeElement;
      const visible=n=>!!n&&n.isConnected&&n.getClientRects().length>0&&getComputedStyle(n).visibility==="visible";
      const hit=n=>{if(!visible(n))return false;const b=n.getBoundingClientRect();return n.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2))};
      const toolbar=document.querySelector("main > div:first-child");
      return {triggerStill:[...toolbar.querySelectorAll("button[aria-haspopup=menu]")].find(n=>n.textContent.trim()==="更多")===t,
        triggerConnected:!!t?.isConnected,triggerEnabled:!!t&&!t.disabled,triggerHit:hit(t),expanded:t?.getAttribute("aria-expanded")==="true",
        menuStill:!!t?.getAttribute("aria-controls")&&document.getElementById(t.getAttribute("aria-controls"))===m,
        menuId:m?.id??null,menuConnected:!!m?.isConnected,menuVisible:visible(m),menuHit:hit(m),
        menuCount:[...document.querySelectorAll('[role="menu"]')].filter(visible).length,
        sameRow:!!m&&m.querySelector('[data-action-index="1"]')===r,rowConnected:!!r?.isConnected,rowDisabled:!!r?.disabled,
        rowText:r?.textContent.trim()??null,rowIndex:r?.getAttribute("data-action-index")??null,rowVisible:visible(r),
        activeRow:active===r,activeTrigger:active===t,activeBody:active===document.body,activeMenuRoot:active===m,
        activeEnabledItem:active instanceof HTMLButtonElement&&!!m?.contains(active)&&active.getAttribute("role")==="menuitem"&&!active.disabled,
        activeDeparted:active===a.departed,departedConnected:!!a.departed?.isConnected,focusTag:active?.tagName??null,
        documentFocused:document.hasFocus(),focusVisible:active instanceof Element&&active.matches(":focus-visible"),
        dialogs:[...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter(visible).length};
    });
    const sameOpen=d=>d.triggerStill&&d.triggerConnected&&d.triggerEnabled&&d.triggerHit&&d.expanded&&d.menuStill&&d.menuConnected&&
      d.menuVisible&&d.menuHit&&d.menuCount===1&&d.sameRow&&d.rowConnected&&d.rowVisible&&d.rowText==="移动模型"&&d.rowIndex==="1"&&d.documentFocused&&d.dialogs===0;
    const closed=d=>!d.expanded&&!d.menuVisible&&d.menuCount===0&&d.documentFocused&&d.dialogs===0;
    const lost=d=>d.activeBody||d.activeRow&&d.rowDisabled;
    const owned=d=>d.activeMenuRoot||d.activeEnabledItem;
    for(const mode of modes){
      const url=new URL("/__byok-api__/demo/index.html",origin);url.searchParams.set("locale","zh-CN");url.searchParams.set("actionMenuDisabledOwner",mode.id);url.hash="/harness/cursor";
      await page.setViewportSize({width:1280,height:850});await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(async()=>{
        const a=window.actionMenuReadAudit;if(!a||a.bootTime!==performance.timeOrigin||a.calls!==1||!a.reads[0]?.consumed)return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&!s.cursorBusy&&s.models.length===1&&s.models[0].model_hash===a.hash&&s.cursorHarness?.ca==="ready"&&s.modelChannels.channels.length===1;
      },null,{timeout:30000});
      await page.waitForFunction(()=>document.documentElement.lang==="zh-CN");await page.evaluate(()=>document.fonts.ready);await frames();
      const toolbar=page.locator("main > div:first-child"),refresh=toolbar.locator('button[aria-label="刷新"]'),
        seed=toolbar.getByRole("button",{name:"新建渠道",exact:true}),trigger=toolbar.getByRole("button",{name:"更多",exact:true});
      for(const loc of [toolbar,refresh,seed,trigger]){await loc.waitFor({state:"visible"});check(await loc.count()===1,"Unique toolbar control");}
      check(await refresh.isEnabled()&&await seed.isEnabled()&&await trigger.isEnabled(),"Initial enabled controls");
      await page.evaluate(()=>{
        const a=window.actionMenuReadAudit,t=document.querySelector("main > div:first-child");a.refresh=t.querySelector('button[aria-label="刷新"]');
        a.trigger=[...t.querySelectorAll("button[aria-haspopup=menu]")].find(b=>b.textContent.trim()==="更多");
      });
      const initial=await audit();check(safe(initial)&&authority(initial,1)&&readOkay(initial.reads[0])&&/^[0-9a-f]{16}$/.test(initial.hash),"Accepted legal catalogue");
      const point=await refresh.evaluate(b=>{
        const a=window.actionMenuReadAudit,r=b.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        if(b!==a.refresh||b.disabled||!b.contains(document.elementFromPoint(x,y))||a.armed)throw Error("Exact Refresh center");
        a.armed=true;return {x,y};
      });
      await page.mouse.click(point.x,point.y);
      await page.waitForFunction(()=>window.actionMenuReadAudit.pending?.rec.number===2,null,{timeout:30000});await frames();
      const held=await audit();check(safe(held)&&authority(held,1,true)&&await refresh.isDisabled()&&await trigger.isEnabled(),"Held second models GET, unchanged old authority");
      const heading=page.getByRole("heading",{name:"Cursor",exact:true});
      const hp=await heading.evaluate(n=>{const r=n.getBoundingClientRect();return {x:(r.left+r.right)/2,y:(r.top+r.bottom)/2}});
      await page.mouse.move(hp.x,hp.y);
      await seed.focus();check(await seed.evaluate(n=>n===document.activeElement&&document.hasFocus()),"Actual nonactivating nearby seed");
      await page.keyboard.press("Tab");await frames();
      check(await trigger.evaluate(n=>n===document.activeElement&&document.hasFocus()&&n.matches(":focus-visible")),"Native Tab reaches exact More");
      await page.keyboard.press("ArrowDown");await frames();
      const menu=page.getByRole("menu"),measure=menu.getByRole("menuitem",{name:"全部目录测速",exact:true}),move=menu.getByRole("menuitem",{name:"移动模型",exact:true});
      await menu.waitFor();await measure.waitFor();await move.waitFor();
      check(await measure.isEnabled()&&await move.isEnabled()&&await measure.evaluate(n=>n===document.activeElement),"Native ArrowDown opened and focused first action");
      await page.keyboard.press("ArrowDown");await frames();
      await page.evaluate(()=>{const a=window.actionMenuReadAudit;a.menu=document.getElementById(a.trigger.getAttribute("aria-controls"));a.row=a.menu.querySelector('[data-action-index="1"]')});
      const opened=await dom();check(sameOpen(opened)&&!opened.rowDisabled&&opened.activeRow&&opened.focusVisible&&safe(await audit()),"Actual enabled Move focused without activation",opened);
      let left=null;
      if(mode.leave){
        await page.keyboard.press("Tab");await frames();
        await page.evaluate(()=>{window.actionMenuReadAudit.departed=document.activeElement});
        left=await dom();check(closed(left)&&!left.activeBody&&!left.activeTrigger&&left.activeDeparted&&left.departedConnected,
          "Native Tab left closed menu, concrete other focused control before receipt",left);
      }
      await page.evaluate(()=>window.actionMenuReadAudit.release());
      await page.waitForFunction(async empty=>{
        const a=window.actionMenuReadAudit,r=a.reads[1];if(!r?.released||!r.consumed||r.parseCount!==1||a.pending)return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&!s.cursorBusy&&(!("modelChannelsConfirmed" in s)||s.modelChannelsConfirmed)&&
          s.models.length===(empty?0:1)&&s.cursorHarness?.configured_models===(empty?0:1)&&
          (empty||s.models[0].model_hash===a.hash&&s.models[0].updated_at_ms===200);
      },mode.empty,{timeout:30000});
      const samples=[];for(const delay of [150,250,350]){await page.waitForTimeout(delay);await frames();samples.push(await dom());}
      const accepted=await audit();check(safe(accepted)&&authority(accepted,mode.empty?0:1,false,mode.empty?100:200)&&
        accepted.reads.length===2&&accepted.reads.every(readOkay)&&accepted.guard.clicks.length===1&&
        samples.every(d=>d.documentFocused&&d.triggerStill&&d.triggerConnected&&d.triggerEnabled&&d.dialogs===0),
        "Actual accepted publication and same live toolbar",accepted);
      let arrow=null,escape=null,correct=false,qualified=false;
      if(mode.leave)correct=samples.every(d=>closed(d)&&d.activeDeparted&&d.departedConnected&&!d.activeBody);
      else if(!mode.target){
        const retained=samples.every(d=>sameOpen(d)&&!d.rowDisabled&&d.activeRow&&d.focusVisible);
        await page.keyboard.press("Escape");await frames();escape=await dom();correct=retained&&closed(escape)&&escape.activeTrigger;
      }else{
        const disabled=samples.every(d=>sameOpen(d)&&d.rowDisabled),lostStable=disabled&&samples.every(lost),navigable=disabled&&samples.every(owned),
          properlyClosed=samples.every(d=>closed(d)&&d.activeTrigger);
        if(disabled){
          await page.keyboard.press("ArrowDown");await frames();arrow=await dom();check(arrow.documentFocused,"Native ArrowDown remains in document");
          await page.keyboard.press("Escape");await frames();escape=await dom();check(escape.documentFocused,"Native Escape remains in document");
          correct=navigable&&arrow.activeEnabledItem&&sameOpen(arrow)&&closed(escape)&&escape.activeTrigger;
          qualified=lostStable&&sameOpen(arrow)&&lost(arrow)&&!arrow.activeEnabledItem&&sameOpen(escape)&&lost(escape)&&!escape.activeTrigger;
        }else correct=properlyClosed;
      }
      const end=await audit();check(safe(end)&&authority(end,mode.empty?0:1,false,mode.empty?100:200)&&end.reads.length===2&&end.reads.every(readOkay)&&
        end.guard.down.length===1&&end.guard.up.length===1&&end.guard.clicks.length===1&&
        end.guard.keys.every(k=>["Tab","Shift","ArrowDown","Escape"].includes(k.key))&&
        end.guard.keyups.every(k=>["Tab","Shift","ArrowDown","Escape"].includes(k.key)),"One synthetic GET Refresh, no action activation",end);
      records.push({mode:mode.id,target:mode.target,correct,qualified,initial,held,opened,left,accepted,samples,arrow,escape,end,realOperations:0});
    }
  }finally{
    await page.unroute("**/*",outer);await page.context().unroute("**/*",outer);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const complete=records.length===3&&records.filter(r=>r.target).length===1;
  const controlsHealthy=complete&&records.filter(r=>!r.target).every(r=>r.correct),boundarySafe=complete&&safeOuter();
  const target=records.find(r=>r.target),decisive=controlsHealthy&&boundarySafe&&!!target&&(target.correct||target.qualified);
  return {passed:decisive&&target.correct,complete,controlsHealthy,boundarySafe,decisive,qualifiedLostMenuOwner:decisive&&target.qualified,
    records,blocked,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,realOperations:0,
    scope:"Same physical Cursor Move menuitem native disabled after actual accepted empty in-memory catalogue; native Arrow/Escape lost owner only if menu remains visible and unreachable. Healthy metadata and intentional Tab-leave controls. No menuitem activation, settings write, provider, files, account or actual API."};
}