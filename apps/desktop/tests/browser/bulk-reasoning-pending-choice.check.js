// Actual reasoning dialog and accepted-select lifecycle. Only a fictional
// in-memory PUT is permitted; the outer runner MUST block every actual API.
async page => {
 const check=(ok,m,e)=>{if(!ok)throw Error(m+(e===undefined?"":": "+JSON.stringify(e)))};
 const origin=new URL(page.url()).origin;
 check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback Vite fixture only");
 const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const results=[];
 const channelId="fixture-bulk-reasoning";
 const channelName="Synthetic bulk reasoning target";
 const errorText="Synthetic reasoning save refused";
 const dialog=page.getByRole("dialog",{name:"批量设置推理强度",exact:true});
 const target=dialog.getByRole("button",{name:"推理强度",exact:true});
 const submit=dialog.getByRole("button",{name:"应用到全部成员",exact:true});
 const pending=dialog.getByRole("button",{name:"处理中…",exact:true});
 const cancel=dialog.getByRole("button",{name:"取消",exact:true});
 const toolbar=page.locator('main button[aria-label="刷新"]').first();
 const toolbarEnabled=()=>toolbar.locator("xpath=self::button[not(@disabled)]");
 const actualValue=async()=> (await target.innerText()).trim();
 async function start(mode){
  await page.setViewportSize({width:1100,height:720});
  await page.goto(origin+"/__byok-api__/tests/browser/channels.html?locale=zh-CN&reasoningPending="+mode+"#/model-groups",{waitUntil:"domcontentloaded"});
  await page.waitForFunction(()=>Boolean(window.channelFixture));
  await page.getByRole("link",{name:/^Cursor/}).waitFor();
  await page.evaluate(async({channelId,channelName,errorText})=>{
   const f=window.channelFixture;
   const original={...f.models[0],type:"openai",openai_endpoint:"/v1/responses",
    base_url:"http://127.0.0.1:9",api_key:"fictional-no-credential",use_full_url:false,
    custom_headers_enabled:false,custom_headers:{}};
   const ids=["fixture-reasoning-a","fixture-reasoning-b"];
   f.models=[
    {...original,model_hash:ids[0],model_id:ids[0],display_name:"Synthetic member A",group_name:channelName,reasoning_effort:"low",sort_order:1},
    {...original,model_hash:ids[1],model_id:ids[1],display_name:"Synthetic member B",group_name:channelName,reasoning_effort:"low",sort_order:2},
    {...original,model_hash:"fixture-reasoning-unrelated",model_id:"fixture-reasoning-unrelated",display_name:"Synthetic standalone",group_name:null,reasoning_effort:"medium",sort_order:3}
   ];
   f.catalog={selection:{mode:"all"},channels:[{
    id:channelId,name:channelName,type:"openai",base_url:original.base_url,api_key:original.api_key,
    use_full_url:false,openai_endpoint:"/v1/responses",custom_headers_enabled:false,custom_headers:{},
    sort_order:0,model_hashes:ids,created_at_ms:1,updated_at_ms:1
   }]};
   const previous=window.fetch;
   const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
   const audit=window.bulkReasoningPendingAudit={
    store:appStore,requests:[],blocked:[],reads:[],optionClicks:[],
    allowed:null,held:null,channelId,
    initialUnrelated:JSON.stringify(f.models[2]),
    release(ok){
     if(!this.held)throw Error("No synthetic receipt is held");
     const release=this.held;this.held=null;release(ok);
    }
   };
   document.addEventListener("click",event=>{
    const opt=event.target.closest?.('[role="option"]');
    if(opt)audit.optionClicks.push({label:opt.textContent.trim(),trusted:event.isTrusted});
   });
   const root="/__byok-api__/api";
   const permitted=root+"/channels/"+channelId+"/reasoning";
   window.fetch=async(input,init)=>{
    const u=new URL(input instanceof Request?input.url:input,location.href);
    const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
    if(u.origin!==location.origin||!u.pathname.startsWith(root+"/")){
     audit.blocked.push([method,u.pathname]);throw Error("Nonfixture transport denied");
    }
    if(method==="GET"){
     const response=await previous(input,init);
     audit.reads.push({path:u.pathname,status:response.status});
     return response;
    }
    const body=init?.body?JSON.parse(String(init.body)):null;
    if(method!=="PUT"||u.pathname!==permitted||u.search||
       !body||Object.keys(body).length!==1||body.effort!==audit.allowed||
       !["high","max"].includes(body.effort)||audit.held||audit.requests.length>=2){
     audit.blocked.push([method,u.pathname,body]);throw Error("Unexpected fictional operation");
    }
    // Consume this single explicit permission immediately. Duplicate/automatic
    // submissions have no permission, even after the receipt is released.
    audit.allowed=null;
    const request={effort:body.effort,settled:false,consumed:false,status:null};
    audit.requests.push(request);
    const ok=await new Promise(resolve=>{audit.held=resolve});
    request.settled=true;request.status=ok?200:503;
    const channel=f.catalog.channels.find(c=>c.id===channelId);
    if(ok){for(const model of f.models.filter(m=>channel.model_hashes.includes(m.model_hash)))model.reasoning_effort=body.effort;}
    const response=ok?Response.json(structuredClone(channel)):
      Response.json({message:errorText},{status:503});
    for(const name of ["json","text"]){
     const consume=response[name].bind(response);
     response[name]=async()=>{const data=await consume();request.consumed=true;return data};
    }
    return response;
   };
   await appStore.refresh();
  },{channelId,channelName,errorText});
  await toolbarEnabled().waitFor();
  await page.getByRole("link",{name:/^Cursor/}).click();
  await page.waitForURL(u=>u.hash==="#/harness/cursor");
  const header=page.getByRole("button",{name:channelName+" · 2",exact:true}).locator("../..");
  await header.getByRole("button",{name:"推理强度",exact:true}).click();
  await dialog.waitFor();
  await frames();
  check(await dialog.evaluate(el=>el.contains(document.activeElement)),"Initial reasoning dialog lacks active focus");
 }
 const snap=()=>page.evaluate(()=>{
  const f=window.channelFixture,p=window.bulkReasoningPendingAudit;
  const channel=f.catalog.channels.find(c=>c.id===p.channelId);
  return {requests:structuredClone(p.requests),blocked:p.blocked.slice(),reads:p.reads.slice(),
   held:typeof p.held==="function",cursorBusy:p.store.getSnapshot().cursorBusy,busy:p.store.getSnapshot().busy,
   allowNext:p.allowed,memberEfforts:channel.model_hashes.map(id=>f.models.find(m=>m.model_hash===id).reasoning_effort),
   unrelatedUnchanged:JSON.stringify(f.models.find(m=>m.model_hash==="fixture-reasoning-unrelated"))===p.initialUnrelated,
   memberIds:channel.model_hashes.slice(),optionClicks:p.optionClicks.slice(),route:location.hash};
 });
 function safe(s,n,efforts){
  check(s.blocked.length===0&&s.requests.length===n&&s.unrelatedUnchanged&&
   JSON.stringify(s.memberIds)===JSON.stringify(["fixture-reasoning-a","fixture-reasoning-b"])&&
   JSON.stringify(s.memberEfforts)===JSON.stringify(efforts),"Unexpected mock mutation/transport",s);
 }
 async function select(value){
  await target.click();
  await page.getByRole("option",{name:value,exact:true}).click();
  await frames();
  check(await actualValue()===value,"Intended user selection not actually committed to draft");
 }
 async function explicitSubmit(value,n){
  check(await actualValue()===value&&await submit.isEnabled(),"Intended explicit draft is not actionable");
  await page.evaluate(value=>{const p=window.bulkReasoningPendingAudit;if(p.held||p.allowed!==null)throw Error("Previous request still owns the permit");p.allowed=value},value);
  await submit.click();
  await page.waitForFunction(n=>{const p=window.bulkReasoningPendingAudit;return p.requests.length===n&&typeof p.held==="function"},n);
  await pending.waitFor();
  check(await pending.isDisabled()&&await cancel.isDisabled(),"Submitted footer is not locked");
  const s=await snap();
  check(s.requests[n-1].effort===value&&!s.requests[n-1].consumed&&s.held&&s.cursorBusy,
    "The intended fake PUT is not held",s);
  return s;
 }
 async function leaveAndReturn(){
  const start=await snap();
  await page.goBack({waitUntil:"commit"});
  await page.waitForURL(u=>u.hash==="#/model-groups");
  await dialog.waitFor({state:"hidden"});await page.waitForTimeout(700);await frames();
  const away=await page.evaluate(()=>{
   const dialogs=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')];
   const visible=dialogs.filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=="hidden");
   return {visible:visible.length,focused:!!document.activeElement?.closest('[role="dialog"],[role="alertdialog"]'),
    maskHit:visible.some(el=>el.parentElement?.contains(document.elementFromPoint(20,innerHeight/2)))};
  });
  check(!away.visible&&!away.focused&&!away.maskHit,"Pending owner obstructed destination",away);
  // Ordinary route-owned toolbar is a real read-only action. It is never
  // clicked through an active Modal or while a previous refresh is busy.
  await toolbarEnabled().waitFor();
  await toolbar.click();
  await page.waitForFunction(n=>window.bulkReasoningPendingAudit.reads.filter(r=>r.path==="/__byok-api__/api/overview").length>n,
   start.reads.filter(r=>r.path==="/__byok-api__/api/overview").length);
  await toolbarEnabled().waitFor();
  await page.waitForFunction(()=>!window.bulkReasoningPendingAudit.store.getSnapshot().busy);
  const onOtherRoute=await snap();
  safe(onOtherRoute,1,["low","low"]);
  check(onOtherRoute.held&&!onOtherRoute.requests[0].consumed&&onOtherRoute.cursorBusy&&
   onOtherRoute.reads.slice(start.reads.length).some(r=>r.path==="/__byok-api__/api/overview"&&r.status===200),
   "Destination toolbar didn't complete its own synthetic GET while the original receipt was held",onOtherRoute);
  await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/harness/cursor");
  await dialog.waitFor();await pending.waitFor();await page.waitForTimeout(700);await frames();
  check(await dialog.evaluate(el=>el.contains(document.activeElement))&&await pending.isDisabled()&&await cancel.isDisabled()&&await actualValue()==="high",
   "Returning pending owner lost its initial draft, focus, or footer lock");
  return {away,onOtherRoute};
 }
 async function tryLaterChoice(){
  const enabled=await target.isEnabled();
  let menuVisible=false,accepted=false,trusted=false;
  const before=await snap();
  if(enabled){
   await target.click();
   const option=page.getByRole("option",{name:"max",exact:true});
   try{await option.waitFor({state:"visible",timeout:1200});menuVisible=true}
   catch(error){if(error?.name!=="TimeoutError")throw error}
   check(menuVisible,"Enabled pending select did not expose its actual option menu (invalid setup)");
   if(menuVisible){
    await option.click();await frames();
    accepted=await actualValue()==="max";
    const after=await snap();
    trusted=after.optionClicks.slice(before.optionClicks.length).some(x=>x.label==="max"&&x.trusted);
    check(trusted,"Later selection did not come from a real trusted browser click",after);
   }
  }else{
   // Actual physical input against the disabled controls must not open a
   // menu or schedule a second write. Never force-enable or click via DOM.
   for(const control of [target,pending]){
    const box=await control.boundingBox();
    check(box&&await control.isDisabled(),"Expected actual disabled pending control");
    const point={x:box.x+box.width/2,y:box.y+box.height/2};
    check(await control.evaluate((el,p)=>{const hit=document.elementFromPoint(p.x,p.y);return !!hit&&el.contains(hit)},point),
      "Pending control was not the actual hit target");
    await page.mouse.click(point.x,point.y);await frames();
   }
   await page.keyboard.press("Tab");await frames();
   check(!(await target.evaluate(el=>el===document.activeElement))&&await dialog.evaluate(el=>el.contains(document.activeElement)),
     "Disabled pending selector acquired keyboard focus or focus escaped dialog");
   check(await page.getByRole("listbox").count()===0&&await actualValue()==="high",
     "Disabled pending input unexpectedly changed the submitted choice");
  }
  const s=await snap();safe(s,1,["low","low"]);
  check(s.held&&!s.requests[0].consumed&&s.cursorBusy&&await pending.isDisabled(),"Late choice changed the held request or unlocked the footer",s);
  return {enabled,menuVisible,accepted,trusted,current:await actualValue(),receipt:s.requests[0]};
 }
 async function release(n,ok){
  await page.evaluate(ok=>window.bulkReasoningPendingAudit.release(ok),ok);
  if(!ok)await page.getByRole("status").filter({hasText:errorText}).waitFor();
  await page.waitForFunction(n=>{const p=window.bulkReasoningPendingAudit;return p.requests[n-1]?.consumed&&!p.store.getSnapshot().cursorBusy&&!p.store.getSnapshot().busy},n);
  await frames();await frames();
  const s=await snap();check(s.requests[n-1].status===(ok?200:503)&&s.requests[n-1].consumed&&!s.held,
   "Receipt was not actually consumed by the owning application",s);
  return s;
 }
 for(const mode of ["active-success","route-success","active-failure","route-failure","ordinary-success"]){
  await start(mode);
  await select("high");
  const held=await explicitSubmit("high",1);safe(held,1,["low","low"]);
  const route=mode.startsWith("route")?await leaveAndReturn():null;
  const later=mode==="ordinary-success"?{enabled:null,menuVisible:false,accepted:false,trusted:false,current:"high"}:await tryLaterChoice();
  const ok=!mode.endsWith("failure");
  const settled=await release(1,ok);
  safe(settled,1,ok?["high","high"]:["low","low"]);
  const visible=await dialog.isVisible();
  let current=null,unlocked=false,correct=false,retry=null;
  if(visible){current=await actualValue();unlocked=await submit.isEnabled()&&await cancel.isEnabled()&&await target.isEnabled();}
  const qualifiedRed=ok&&later.accepted&&later.trusted&&!visible&&settled.requests[0].effort==="high";
  if(ok){
   if(later.accepted){
    // A product may either prevent acceptance or retain the new unsaved
    // choice. If it actually accepted max, don't call a closed dialog success.
    correct=visible&&current==="max"&&unlocked;
    if(correct){
     const retried=await explicitSubmit("max",2);safe(retried,2,["high","high"]);
     retry=await release(2,true);safe(retry,2,["max","max"]);await dialog.waitFor({state:"hidden"});
    }
   }else{
    correct=!visible;
    if(visible)await cancel.click();
   }
  }else{
   correct=visible&&unlocked&&current===(later.accepted?"max":"high");
   check(visible&&unlocked,"Failed bulk operation did not recover its editable controls");
   if(current!=="max")await select("max");
   const retried=await explicitSubmit("max",2);safe(retried,2,["low","low"]);
   retry=await release(2,true);safe(retry,2,["max","max"]);await dialog.waitFor({state:"hidden"});
  }
  const final=await snap();
  safe(final,retry?2:1,retry?["max","max"]:ok?["high","high"]:["low","low"]);
  results.push({mode,passed:correct,qualifiedRed,held,route,later,
   settled:{visible,current,unlocked,snapshot:settled},retry,final});
 }
 return {passed:results.every(r=>r.passed),qualifiedRed:results.some(r=>r.qualifiedRed),results,
  realOperations:0,realNetworkWrites:0,boundary:"Real React UI; fictional channel-member reasoning requests only"};
}
