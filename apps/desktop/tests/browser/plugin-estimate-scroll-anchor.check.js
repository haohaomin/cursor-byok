// Real plugin list scroll position across an accepted fictional append.
// Only one actual global GET Refresh per case; no plugin action or settings write.
async page=>{
  const check=(ok,msg,d)=>{if(!ok)throw Error("Fixture precondition: "+msg+(d===undefined?"":": "+JSON.stringify(d)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const boot=new URL(page.url()),origin=boot.origin,marker="plugin-estimate-scroll-anchor-v1";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)&&boot.pathname==="/__byok-api__/__fixture_bootstrap__"&&
    await page.evaluate(m=>document.documentElement.dataset.fixtureBootstrap===m&&!("pluginScrollAudit" in window)&&
      !("__TAURI_INTERNALS__" in window),marker),"Exact neutral loopback bootstrap");
  const modes=[{id:"estimate-bucket-cross",initial:21,final:22,target:true,top:false},
    {id:"append-within-bucket-control",initial:20,final:21,target:false,top:false},
    {id:"same-count-metadata-control",initial:21,final:21,target:false,top:false},
    {id:"intentional-top-before-receipt",initial:21,final:22,target:false,top:true}];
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
      const q=new URL(location.href),mode=modes.find(m=>m.id===q.searchParams.get("pluginEstimateScroll"));
      if(q.pathname!=="/__byok-api__/demo/index.html"||q.hash!=="#/plugins"||q.searchParams.get("locale")!=="zh-CN"||
         [...q.searchParams].length!==2||!mode||!/^http:\/\/127\.0\.0\.1:\d+$/.test(q.origin)||"__TAURI_INTERNALS__" in window)
        throw Error("Unexpected non-synthetic document");
      const root="/__byok-api__/api",rawApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/;
      const allowed=new Set(["/models","/channels","/aliases","/aliases/metrics","/aliases/settings","/overview","/llm-calls",
        "/settings/observability","/settings/ports","/settings/token-pricing","/harness/cursor/status","/plugins","/plugins/runtime",
        "/settings/theme","/settings/desktop","/settings/commit"]);
      const a=window.pluginScrollAudit={mode,bootTime:performance.timeOrigin,denied:[],blocked:[],reads:[],calls:0,pending:null,
        armed:false,startCalls:null,refresh:null,grid:null,viewport:null,anchor:null,anchorName:null,
        wheelArmed:null,wheels:[],down:[],up:[],clicks:[],fetchAssignments:0,privileged:0,inputEvents:0,submits:0};
      const plugin=(i,version="0.0.0")=>{
        const index=String(i).padStart(3,"0"),id="fixture.scroll.p"+index;
        return {id,name:"Fictional plugin "+index,version,author:null,
          icon:"data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E",
          providers:[{id:"fixture-provider",pluginId:id,displayName:"Fictional empty model catalogue",description:null,
            providerType:"openai",resourceType:null,hasModels:true,configured:false,models:[]}],resources:[]};
      };
      const initial=Array.from({length:mode.initial},(_,i)=>plugin(i+1));
      const accepted=Array.from({length:mode.final},(_,i)=>plugin(i+1,i===mode.final-1?"0.0.1":"0.0.0"));
      const ready=Promise.resolve();
      const metrics={llm_calls:0,successful_calls:0,failed_calls:0,token_usage:0,prompt_tokens:0,input_tokens:0,
        cache_read_tokens:0,cache_write_tokens:0,output_tokens:0},day=86400000,today=Math.floor(Date.now()/day)*day;
      const overview={metrics,model_usage:[],token_usage_granularity:"day",token_usage_series:Array.from({length:365},(_,i)=>({
        bucket_start_ms:today-(364-i)*day,input_tokens:0,cache_read_tokens:0,cache_write_tokens:0,output_tokens:0}))};
      const runtime={state:"ready",version:"2.9.6",target:"x86_64-unknown-linux-gnu",phase:null,downloaded_bytes:0,total_bytes:null,error:null};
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
          if(path==="/plugins"){
            const n=++a.calls,afterClick=a.clicks.length===1;
            if(a.pending||(!afterClick&&n>3)||(afterClick&&(a.startCalls==null||n!==a.startCalls+1)))return deny(m,u,"unexpected plugin directory read");
            const body=afterClick?accepted:initial,rec={path,number:n,released:false,parseCount:0,parsed:null,consumed:false,
              ids:body.map(p=>p.id),versions:body.map(p=>p.version),afterClick};a.reads.push(rec);
            if(!afterClick)return response(rec,body);
            return new Promise(resolve=>{a.pending={rec,resolve}});
          }
          if(path==="/channels")return Response.json({selection:{mode:"all"},channels:[]});
          if(path==="/harness/cursor/status")return Response.json(harness(0));
          if(["/models","/aliases","/aliases/metrics","/llm-calls"].includes(path))return Response.json([]);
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
        const p=a.pending;
        if(!p||p.rec.number!==a.startCalls+1||p.rec.released||a.clicks.length!==1)throw Error("Held plugin directory receipt not current");
        a.pending=null;p.resolve(response(p.rec,accepted));
      };
      let wrapped=wrap(window.fetch.bind(window));
      Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:fn=>{a.fetchAssignments++;wrapped=wrap(fn)}});
      const forbidden=()=>{a.privileged++;throw Error("No actual privileged action")};
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{read:forbidden,readText:forbidden,write:forbidden,writeText:forbidden}});
      window.open=forbidden;
      for(const k of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])if(typeof window[k]==="function")window[k]=forbidden;
      const ic=HTMLInputElement.prototype.click;HTMLInputElement.prototype.click=function(...args){if(this.type==="file")return forbidden();return ic.apply(this,args)};
      const sp=HTMLInputElement.prototype.showPicker;if(typeof sp==="function")HTMLInputElement.prototype.showPicker=function(...args){if(this.type==="file")return forbidden();return sp.apply(this,args)};
      const stop=(e,why)=>{a.blocked.push([e.type,why,e.isTrusted]);e.preventDefault();e.stopImmediatePropagation()};
      const exact=e=>{
        const b=e.target instanceof Element?e.target.closest("button"):null;
        return e.isTrusted&&a.armed&&b===a.refresh&&b?.getAttribute("aria-label")==="刷新"&&
          !b.disabled&&b.getAttribute("aria-disabled")!=="true"&&a.startCalls===a.calls&&a.reads.every(r=>r.consumed);
      };
      document.addEventListener("pointerdown",e=>{
        if(exact(e)&&e.pointerType==="mouse"&&e.button===0&&!a.down.length){a.down.push(true);return;}
        stop(e,"Only exact global Refresh pointerdown");
      },true);
      document.addEventListener("pointerup",e=>{
        if(exact(e)&&e.pointerType==="mouse"&&e.button===0&&a.down.length===1&&!a.up.length){a.up.push(true);return;}
        stop(e,"Only exact global Refresh pointerup");
      },true);
      document.addEventListener("click",e=>{
        if(exact(e)&&e.detail>0&&a.down.length===1&&a.up.length===1&&!a.clicks.length){
          a.clicks.push({trusted:true,detail:e.detail});a.armed=false;return;
        }
        stop(e,"No plugin navigation or operation");
      },true);
      document.addEventListener("wheel",e=>{
        if(e.isTrusted&&a.viewport?.contains(e.target)&&!e.ctrlKey&&!e.deltaX&&e.deltaY!==0&&
          ((a.wheelArmed==="down"&&e.deltaY>0)||(a.wheelArmed==="up"&&e.deltaY<0))){
          a.wheels.push({trusted:true,direction:a.wheelArmed,deltaY:e.deltaY});return;
        }
        stop(e,"Only explicitly authorized native scroll wheel");
      },{capture:true,passive:false});
      document.addEventListener("keydown",e=>stop(e,"No keyboard activation in scroll fixture"),true);
      for(const k of ["beforeinput","input","change"])document.addEventListener(k,e=>{a.inputEvents++;stop(e,"No input")},true);
      document.addEventListener("submit",e=>{a.submits++;stop(e,"No submit")},true);
      for(const k of ["copy","cut","paste"])document.addEventListener(k,e=>stop(e,"No clipboard"),true);
    },{modes});
    const audit=()=>page.evaluate(async()=>{
      const a=window.pluginScrollAudit,{appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
      return {reads:a.reads.map(x=>({...x})),pending:a.pending?.rec.number??null,calls:a.calls,startCalls:a.startCalls,
        guard:{denied:a.denied,blocked:a.blocked,armed:a.armed,wheelArmed:a.wheelArmed,wheels:a.wheels,down:a.down,up:a.up,clicks:a.clicks,
          privileged:a.privileged,inputEvents:a.inputEvents,submits:a.submits,fetchAssignments:a.fetchAssignments},
        authority:{busy:s.busy,error:s.error,runtime:s.pluginRuntime?.state??null,status:s.pluginListRead.status,
          previous:s.pluginListRead.previous??null,plugins:s.plugins.map(p=>({id:p.id,name:p.name,version:p.version,resources:p.resources.length,
            providers:p.providers.map(q=>({id:q.id,configured:q.configured,hasModels:q.hasModels,modelCount:q.models.length}))})),
          models:s.models.length,channels:s.modelChannels.channels.length},route:location.hash};
    });
    const safe=s=>safeOuter()&&!s.guard.denied.length&&!s.guard.blocked.length&&!s.guard.privileged&&!s.guard.inputEvents&&!s.guard.submits&&
      s.guard.fetchAssignments>=1&&s.guard.wheels.every(w=>w.trusted)&&s.route==="#/plugins";
    const readOkay=r=>r?.released&&r.consumed&&r.parseCount===1&&r.parsed==="json";
    const products=(mode,final)=>Array.from({length:final?mode.final:mode.initial},(_,i)=>{
      const index=String(i+1).padStart(3,"0");
      return {id:"fixture.scroll.p"+index,name:"Fictional plugin "+index,version:final&&i===(mode.final-1)?"0.0.1":"0.0.0",resources:0,
        providers:[{id:"fixture-provider",configured:false,hasModels:true,modelCount:0}]};
    });
    const authority=(s,mode,held=false,final=false)=>s.authority.busy===held&&s.authority.error===null&&s.authority.runtime==="ready"&&
      s.authority.models===0&&s.authority.channels===0&&s.authority.status===(held?"pending":"ready")&&
      eq(s.authority.plugins,products(mode,final))&&(held?s.startCalls!=null&&s.calls===s.startCalls+1&&s.pending===s.calls&&
        s.reads.at(-1).afterClick&&!s.reads.at(-1).consumed:!s.pending&&s.reads.every(readOkay));
    const dom=()=>page.evaluate(()=>{
      const a=window.pluginScrollAudit,v=a.viewport,g=a.grid,h=a.anchor,t=a.refresh;
      const visible=n=>!!n&&n.isConnected&&n.getClientRects().length>0&&getComputedStyle(n).visibility==="visible"&&
        !n.closest("[inert],[hidden],[aria-hidden=true]");
      const names=g?[...g.children].map(n=>n.querySelector('[class*="pluginName"]')?.textContent.trim()??null):[];
      const vr=v?.getBoundingClientRect(),hr=h?.getBoundingClientRect();
      const first=g?.firstElementChild?.getBoundingClientRect();
      const inside=r=>!!r&&!!vr&&r.bottom>vr.top+70&&r.top<vr.bottom-4;
      const hits=n=>{if(!visible(n))return false;const r=n.getBoundingClientRect();return n.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))};
      return {sameViewport:!!v?.isConnected&&!!g&&v.contains(g),sameGrid:v?.querySelector('[class*="pluginGrid"]')===g,
        sameRefresh:document.querySelector('main > div:first-child button[aria-label="刷新"]')===t,refreshVisible:visible(t),refreshHit:hits(t),
        refreshDisabled:!!t&&(t.disabled||t.getAttribute("aria-disabled")==="true"),top:v?.scrollTop??null,height:v?.clientHeight??null,
        scrollHeight:v?.scrollHeight??null,anchorName:h?.querySelector('[class*="pluginName"]')?.textContent.trim()??null,
        sameAnchor:!!h?.isConnected&&g?.contains(h)&&[...g.children].find(n=>n.querySelector('[class*="pluginName"]')?.textContent.trim()===a.anchorName)===h,
        anchorConnected:!!h?.isConnected,anchorVisible:visible(h)&&inside(hr),anchorY:hr&&vr?hr.top-vr.top:null,
        firstVisible:inside(first),names,documentFocused:document.hasFocus(),
        dialogs:[...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[role="menu"]')].filter(visible).length};
    });
    const sameShell=d=>d.sameViewport&&d.sameGrid&&d.sameRefresh&&d.refreshVisible&&d.documentFocused&&d.dialogs===0;
    const sameAnchor=d=>sameShell(d)&&d.sameAnchor&&d.anchorConnected;
    const sample=async delays=>{const result=[];for(const delay of delays){await page.waitForTimeout(delay);await frames();result.push(await dom());}return result;};
    const scroll=async(direction,amount)=>{
      const p=await page.evaluate(d=>{
        const a=window.pluginScrollAudit,v=a.viewport,r=v.getBoundingClientRect(),x=(r.left+r.right)/2,y=r.top+Math.max(100,r.height*.56);
        if(a.wheelArmed||!v.contains(document.elementFromPoint(x,y)))throw Error("Exact live scroll viewport center");
        a.wheelArmed=d;return {x,y};
      },direction);
      await page.mouse.move(p.x,p.y);await page.mouse.wheel(0,amount);await frames();await page.waitForTimeout(300);
      await page.evaluate(()=>{window.pluginScrollAudit.wheelArmed=null});
      return dom();
    };
    for(const mode of modes){
      const url=new URL("/__byok-api__/demo/index.html",origin);url.searchParams.set("locale","zh-CN");url.searchParams.set("pluginEstimateScroll",mode.id);url.hash="/plugins";
      await page.setViewportSize({width:900,height:600});await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(async initial=>{
        const a=window.pluginScrollAudit;if(!a||a.bootTime!==performance.timeOrigin||!a.calls||a.reads.some(r=>!r.consumed))return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&s.pluginRuntime?.state==="ready"&&s.pluginListRead.status==="ready"&&s.plugins.length===initial;
      },mode.initial,{timeout:30000});
      await page.waitForFunction(()=>document.documentElement.lang==="zh-CN");await page.evaluate(()=>document.fonts.ready);await frames();
      const toolbar=page.locator("main > div:first-child"),refresh=toolbar.locator('button[aria-label="刷新"]'),
        grid=page.locator('main div[class*="pluginGrid"]');
      for(const loc of [toolbar,refresh,grid]){await loc.waitFor({state:"visible"});check(await loc.count()===1,"Unique real plugin view and Refresh");}
      check(await refresh.isEnabled(),"Actual Refresh initially enabled");
      await page.evaluate(()=>{
        const a=window.pluginScrollAudit,g=document.querySelector('main div[class*="pluginGrid"]'),t=document.querySelector('main > div:first-child button[aria-label="刷新"]');
        let v=g.parentElement;while(v&&!(getComputedStyle(v).overflowY==="auto"&&v.scrollHeight>v.clientHeight+200))v=v.parentElement;
        if(!v)throw Error("Real overflowing plugin viewport missing");
        a.grid=g;a.viewport=v;a.refresh=t;
      });
      const initial=await audit(),initialDom=await dom();check(safe(initial)&&authority(initial,mode)&&initial.calls>=1&&initial.calls<=3&&
        sameShell(initialDom)&&!initialDom.refreshDisabled&&initialDom.top<=2&&initialDom.scrollHeight>initialDom.height+600&&
        eq(initialDom.names,products(mode,false).map(x=>x.name)),"Accepted ordered fictional plugin catalogue and genuinely overflowing page",{initial,initialDom});
      await page.waitForTimeout(500);check((await audit()).calls===initial.calls,"Initial read count stabilized before manual Refresh");
      await scroll("down",750);
      await page.evaluate(()=>{
        const a=window.pluginScrollAudit,v=a.viewport,g=a.grid,r=v.getBoundingClientRect();
        const h=[...g.children].find((n,i)=>{
          const b=n.getBoundingClientRect();return i>=6&&i<g.children.length-3&&b.top>=r.top+90&&b.bottom<=r.bottom-10;
        });
        if(!h)throw Error("No same future anchor fully visible after trusted wheel");
        a.anchor=h;a.anchorName=h.querySelector('[class*="pluginName"]')?.textContent.trim();
      });
      const before=await sample([100,150,250]);const original=before.at(-1);
      check(before.every(d=>sameAnchor(d)&&d.anchorVisible&&d.top>=250&&Math.abs(d.top-original.top)<=3&&Math.abs(d.anchorY-original.anchorY)<=3)&&
        !original.firstVisible,"Trusted wheel reached a stable interior old card before refresh",before);
      const p=await refresh.evaluate(n=>{
        const a=window.pluginScrollAudit,r=n.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
        if(n!==a.refresh||n.disabled||n.getAttribute("aria-disabled")==="true"||!n.contains(document.elementFromPoint(x,y))||a.armed)
          throw Error("Exact global Refresh center");
        a.startCalls=a.calls;a.armed=true;return {x,y};
      });
      await page.mouse.click(p.x,p.y);
      await page.waitForFunction(()=>window.pluginScrollAudit.pending?.rec.afterClick===true,null,{timeout:30000});await frames();
      const held=await audit(),heldSamples=await sample([150,250,250]);
      check(safe(held)&&authority(held,mode,true)&&held.startCalls===initial.calls&&held.guard.clicks.length===1&&
        heldSamples.every(d=>sameAnchor(d)&&d.anchorVisible&&d.top>=200&&d.refreshDisabled&&eq(d.names,products(mode,false).map(x=>x.name))),
        "Old actual anchor remains visible and nonzero while manual plugin GET is held",{held,heldSamples});
      let intentional=null;
      if(mode.top){
        await scroll("up",-2200);intentional=await sample([100,150,250]);
        check(intentional.every(d=>sameAnchor(d)&&d.top<=3&&!d.anchorVisible&&d.firstVisible),"User deliberately returned to top while pending",intentional);
      }
      await page.evaluate(()=>window.pluginScrollAudit.release());
      await page.waitForFunction(async final=>{
        const a=window.pluginScrollAudit,r=a.reads.at(-1);if(!r?.afterClick||!r.released||!r.consumed||r.parseCount!==1||a.pending)return false;
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts"),s=appStore.getSnapshot();
        return !s.busy&&s.pluginRuntime?.state==="ready"&&s.pluginListRead.status==="ready"&&s.plugins.length===final&&s.plugins.at(-1).version==="0.0.1";
      },mode.final,{timeout:30000});
      const samples=await sample([150,250,350]),accepted=await audit();
      check(safe(accepted)&&authority(accepted,mode,false,true)&&accepted.calls===initial.calls+1&&
        eq(accepted.reads.at(-1).ids,products(mode,true).map(x=>x.id))&&samples.every(d=>sameAnchor(d)&&!d.refreshDisabled&&
          eq(d.names,products(mode,true).map(x=>x.name))),"Accepted authoritative B; exact old anchor DOM still mounted",accepted);
      const preserved=samples.every(d=>d.anchorVisible&&!d.firstVisible&&Math.abs(d.top-original.top)<=12&&Math.abs(d.anchorY-original.anchorY)<=12);
      const intentionalStayed=mode.top&&samples.every(d=>d.top<=3&&d.firstVisible&&!d.anchorVisible);
      const crossed=Math.ceil(mode.initial/3)!==Math.ceil(mode.final/3);
      const qualified=mode.target&&crossed&&samples.every(d=>d.top<=3&&d.firstVisible&&!d.anchorVisible&&d.scrollHeight>=original.scrollHeight);
      const correct=mode.top?intentionalStayed:preserved;
      const end=await audit();check(safe(end)&&authority(end,mode,false,true)&&end.calls===initial.calls+1&&end.reads.every(readOkay)&&
        !end.guard.armed&&end.guard.wheelArmed===null&&end.guard.down.length===1&&end.guard.up.length===1&&end.guard.clicks.length===1&&
        end.guard.wheels.some(w=>w.direction==="down")&&(mode.top===end.guard.wheels.some(w=>w.direction==="up")),
        "Only real trusted read-only Refresh and wheel, zero other actions",end);
      records.push({mode:mode.id,target:mode.target,crossed,correct,qualified,initial,initialDom,before,held,heldSamples,intentional,accepted,samples,end,realOperations:0});
    }
  }finally{
    await page.unroute("**/*",outer);await page.context().unroute("**/*",outer);
    for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const complete=records.length===4&&records.filter(r=>r.target).length===1;
  const controlsHealthy=complete&&records.filter(r=>!r.target).every(r=>r.correct),boundarySafe=complete&&safeOuter();
  const target=records.find(r=>r.target),decisive=controlsHealthy&&boundarySafe&&!!target&&(target.correct||target.qualified);
  return {passed:decisive&&target.correct,complete,controlsHealthy,boundarySafe,decisive,qualifiedScrollReset:decisive&&target.qualified,
    records,blocked,pageErrors,consoleErrors,httpErrors,requestFailures,popups,downloads,pickers,realOperations:0,
    scope:"Actual stable interior plugin card before/while explicit GET Refresh, accepted legal append crossing only estimated page height bucket, same physical anchor remains mounted; require stably reset top and anchor offscreen. Controls same-bucket append/metadata/user intentionally top. No real plugin/account/provider/file/operation/write."};
}
