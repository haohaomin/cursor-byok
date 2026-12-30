// Actual built titlebar entry; synthetic Tauri IPC only. No OS window action.
async (page,{origin=new URL(page.url()).origin}={})=>{
 const check=(ok,m)=>{if(!ok)throw Error(m)};
 check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback only");
 const reads={
  "/models":[], "/aliases":[], "/aliases/settings":{}, "/aliases/metrics":[],
  "/overview":{metrics:{},model_usage:[],token_usage_series:[],token_usage_granularity:"day"},
  "/settings/observability":{detailed:false}, "/settings/ports":{proxy_port:32000,service_port:32001},
  "/settings/token-pricing":{global:{input_per_million:5,output_per_million:25,cache_read_per_million:0.5,cache_write_per_million:6.25},models:[]},
  "/harness/cursor/status":{settings_applied:false}, "/plugins/runtime":{state:"unsupported"},
  "/plugins":[], "/channels":{channels:[],selection:{mode:"all"}}, "/llm-calls":[]
 };
 const unexpected=[],errors=[];
 page.on("pageerror",error=>errors.push(String(error)));
 await page.addInitScript(()=>{
  const q=new URLSearchParams(location.search),mode=q.get("toggleRepeat");
  localStorage.setItem("cursor-byok.locale","zh-CN");
  Object.defineProperty(navigator,"userAgent",{configurable:true,get:()=>mode==="linux-repeat"?"Linux":"Windows"});
  const f=window.toggleRepeatFixture={
   mode, max:false, reads:0, attempts:[], settled:[], pending:[], keys:[], clicks:[], listeners:[], unexpected:[],
   releaseAll(ok){const held=this.pending.splice(0);held.forEach(item=>item.resolve(ok));return held.length}
  };
  document.addEventListener("keydown",event=>{
   if(event.key==="Enter")f.keys.push({trusted:event.isTrusted,repeat:event.repeat,onHeader:!!event.target.closest?.("header")});
  });
  document.addEventListener("click",event=>{
   const button=event.target.closest?.("header button");
   if(button)f.clicks.push({trusted:event.isTrusted,detail:event.detail,label:button.getAttribute("aria-label")});
  });
  if(mode==="ordinary-web")return;
  Object.defineProperty(window,"isTauri",{value:true,configurable:true});
  let eventId=0;
  Object.defineProperty(window,"__TAURI_INTERNALS__",{value:{
   metadata:{currentWindow:{label:"main"}},
   transformCallback(){return ++eventId},
   async invoke(command,args={}){
    if(command==="plugin:app|version")return "1.2.71-fixture";
    if(command==="plugin:event|listen"){f.listeners.push({command,event:args.event??null});return ++eventId}
    if(command==="plugin:event|unlisten"){f.listeners.push({command,event:args.event??null});return null}
    if(command==="check_portable_update"||command==="plugin:updater|check")return null;
    if(command==="plugin:window|is_maximized"){f.reads++;return f.max}
    if(command==="plugin:window|toggle_maximize"){
     const id=f.attempts.length+1;f.attempts.push({id,before:f.max});
     const ok=await new Promise(resolve=>f.pending.push({id,resolve}));
     if(ok)f.max=!f.max;
     f.settled.push({id,ok,max:f.max});
     if(!ok)throw new Error("Synthetic held maximize rejected");
     return null;
    }
    f.unexpected.push(command);throw Error("Forbidden synthetic IPC: "+command);
   }
  }});
 });
 await page.route("**/__byok-api__/api/**",route=>{
  const request=route.request(),u=new URL(request.url());
  const path=u.pathname.slice("/__byok-api__/api".length);
  check(u.origin===origin,"No external endpoint");
  if(request.method()==="GET"&&path==="/settings/theme.js")
   return route.fulfill({contentType:"application/javascript",body:'document.documentElement.dataset.themePreference="default-dark";'});
  if(request.method()==="GET"&&Object.hasOwn(reads,path))return route.fulfill({json:reads[path]});
  unexpected.push([request.method(),path]);return route.abort();
 });
 const header=page.locator("header");
 const maxButton=()=>header.getByRole("button",{name:"最大化窗口",exact:true});
 const restoreButton=()=>header.getByRole("button",{name:"还原窗口",exact:true});
 const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const snapshot=()=>page.evaluate(()=>{
  const f=window.toggleRepeatFixture;
  return {max:f.max,reads:f.reads,attempts:f.attempts,settled:f.settled,pending:f.pending.length,keys:f.keys,clicks:f.clicks,listeners:f.listeners,unexpected:f.unexpected};
 });
 const release=ok=>page.evaluate(ok=>window.toggleRepeatFixture.releaseAll(ok),ok);
 async function open(mode){
  await page.goto(origin+"/__byok-api__/?toggleRepeat="+mode+"#/calls");
  await page.getByRole("navigation").waitFor();
  if(mode==="ordinary-web")return;
  await maxButton().waitFor();
  await page.waitForFunction(()=>window.toggleRepeatFixture.reads>0);
  check((await snapshot()).attempts.length===0,"Native toggle on init");
 }
 async function pressHeld(repeat){
  const button=maxButton();
  await button.focus();
  await page.keyboard.down("Enter");
  await page.waitForFunction(()=>window.toggleRepeatFixture.pending.length>=1);
  if(repeat){
   // Two physical repeat keydowns while the first request is still pending.
   await page.keyboard.down("Enter");
   await page.keyboard.down("Enter");
  }
  await page.keyboard.up("Enter");
  await frames();
  return snapshot();
 }
 async function finish(ok,before){
  const released=await release(ok);
  check(released===before.pending,"Unexpected queued native command");
  await page.waitForFunction(n=>window.toggleRepeatFixture.settled.length>=n,before.attempts.length);
  await frames();await frames();
  return snapshot();
 }
 const results=[];
 for(const mode of ["windows-repeat","linux-repeat","rejected-repeat","pointer-repeat","pointer-even"]){
  await open(mode);
  let before;
  if(mode==="pointer-repeat"||mode==="pointer-even"){
   const box=await maxButton().boundingBox();
   check(!!box,"Missing maximize target");
   await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
   await page.waitForFunction(()=>window.toggleRepeatFixture.pending.length>=1);
   await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
   if(mode==="pointer-repeat")await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
   await frames();before=await snapshot();
   check(before.clicks.length>=1&&before.clicks[0].trusted&&before.clicks[0].detail===1,"First trusted pointer action not observed");
  }else{
   before=await pressHeld(true);
   check(before.keys[0]?.trusted&&before.keys[0]?.onHeader&&!before.keys[0]?.repeat&&before.keys.filter(k=>k.repeat&&k.trusted).length===2,
    "Trusted held keyboard repeat input not observed");
  }
  check(before.attempts.length>=1&&before.pending===before.attempts.length,"Missing held first request");
  const pendingFocused=await header.evaluate(el=>el.contains(document.activeElement));
  const failed=mode==="rejected-repeat";
  const after=await finish(!failed,before);
  let labelCorrect=failed?await maxButton().isVisible():after.max?await restoreButton().isVisible():await maxButton().isVisible();
  let retryCorrect=true;
  const focusedAfterFirst=await header.evaluate(el=>el.contains(document.activeElement));
  if(failed){
   await page.getByRole("status").filter({hasText:"Synthetic held maximize rejected"}).waitFor();
   check(labelCorrect&&!after.max,"Rejected command changed state");
   // Deliberate fresh keyboard action after failure remains usable.
   const secondBefore=await pressHeld(false);
   check(secondBefore.pending===1,"Fresh retry could not start");
   await finish(true,secondBefore);
   await restoreButton().waitFor();
   retryCorrect=(await snapshot()).max;
  }
  const settledFocused=await header.evaluate(el=>el.contains(document.activeElement));
  const focusCorrect=mode==="pointer-repeat"||mode==="pointer-even"||focusedAfterFirst&&settledFocused;
  const correct=before.attempts.length===1&&focusCorrect&&labelCorrect&&after.max===!failed&&retryCorrect;
  results.push({mode,correct,before,after,pendingFocused,focusedAfterFirst,settledFocused,labelCorrect,retryCorrect});
 }
 // Across cached route change the same app-shell titlebar still owns the
 // pending command; no duplicate listener or stale UI reset on navigation.
 await open("route-pending");
 const original=await maxButton().elementHandle();
 const routeBefore=await pressHeld(false);
 check(routeBefore.pending===1,"Route test first toggle absent");
 const listenerCount=routeBefore.listeners.length;
 await page.getByRole("link",{name:"数据概览",exact:true}).click();
 await page.waitForURL(u=>u.hash==="#/");
 await page.getByRole("link",{name:"调用详细",exact:true}).click();
 await page.waitForURL(u=>u.hash==="#/calls");
 const stillSameTitlebar=await original.evaluate(el=>el.isConnected&&!!el.closest("header"));
 const routePending=await snapshot();
 check(stillSameTitlebar&&routePending.pending===1&&routePending.attempts.length===1&&routePending.listeners.length===listenerCount,"Route recreated titlebar, lost pending receipt, or duplicated native listener");
 await finish(true,routePending);await restoreButton().waitFor();
 check(await restoreButton().evaluate((el,original)=>el===original&&el.isConnected,original),"Settled titlebar lost element identity");
 await original.dispose();
 results.push({mode:"route-pending",correct:true,routePending,final:await snapshot()});
 // Two distinct confirmed user actions remain valid: Maximize, then Restore.
 await open("ordinary-sequential");
 const first=await pressHeld(false);
 check(first.pending===1,"First ordinary action absent");
 await finish(true,first);await restoreButton().waitFor();
 await restoreButton().press("Enter");
 await page.waitForFunction(()=>window.toggleRepeatFixture.pending.length===1);
 const second=await snapshot();
 await finish(true,second);await maxButton().waitFor();
 const normal=await snapshot();
 check(normal.attempts.length===2&&!normal.max,"Explicit subsequent Restore did not work");
 results.push({mode:"ordinary-sequential",correct:true,normal});
 await open("ordinary-web");
 const webCount=(await maxButton().count())+(await restoreButton().count())
   +await header.getByRole("button",{name:"最小化窗口",exact:true}).count()
   +await header.getByRole("button",{name:"关闭窗口",exact:true}).count();
 check(webCount===0&&(await snapshot()).attempts.length===0,"Web exposes native actions");
 results.push({mode:"ordinary-web",correct:true,webCount});
 check(errors.length===0&&unexpected.length===0&&results.every(x=>!x.before?.unexpected.length&&!x.after?.unexpected.length),"Unexpected fixture behavior");
 return {passed:results.every(x=>x.correct),results,errors,unexpected,realNativeActions:0};
}
