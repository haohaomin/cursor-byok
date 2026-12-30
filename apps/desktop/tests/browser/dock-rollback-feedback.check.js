// Actual AppLifecycleSettingsCard in existing React Activity fixture.
// All native visibility and PATCH results are fictional, in memory.
async page => {
 const check=(ok,label)=>{if(!ok)throw Error(label)};
 const origin=new URL(page.url()).origin;
 check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Synthetic loopback only");
 const primary="Fixture desktop preference save failed";
 const rollbackReason="Synthetic Dock rollback denied";
 const initialReason="Synthetic initial Dock denied";
 const card=page.getByText("应用设置",{exact:true}).locator("xpath=ancestor::section[1]");
 const toggle=card.getByRole("switch",{name:"在 Dock 栏显示",exact:true});
 const hide=page.getByRole("button",{name:"Hide fake settings",exact:true});
 const show=page.getByRole("button",{name:"Show fake settings",exact:true});
 const warning=card.getByRole("alert").filter({hasText:rollbackReason});
 const status=reason=>page.getByRole("status").filter({hasText:reason});
 const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const cases=[];
 async function start(mode) {
  await page.goto(origin+"/__byok-api__/tests/browser/desktop-settings-activation.html?platform=macos&dockRollback="+mode);
  await page.waitForFunction(()=>Boolean(window.desktopActivationFixture));
  await page.evaluate(mode=>{
   const f=window.desktopActivationFixture;
   const bridge=window.__TAURI_INTERNALS__;
   const native=bridge.invoke.bind(bridge);
   const oldFetch=window.fetch;
   const p=window.dockRollbackProbe={mode,fakeActual:true,attempts:[],forbiddenIPC:[],forbiddenFetch:[]};
   // Existing fixture bridge already intercepts all native IPC. Only the
   // authorized mock visibility action can succeed or fail below.
   bridge.invoke=async(command,args)=>{
    if(command==="plugin:app|version"||command==="plugin:autostart|is_enabled")return native(command,args);
    if(command!=="plugin:app|set_dock_visibility"||typeof args?.visible!=="boolean"){
     p.forbiddenIPC.push(command);throw Error("Forbidden synthetic IPC");
    }
    const attempt={visible:args.visible,error:null};
    p.attempts.push(attempt);
    if(mode==="initial-failed"&&p.attempts.length===1){
     attempt.error="Synthetic initial Dock denied";throw Error(attempt.error);
    }
    if((mode==="rollback-failed"||mode==="hidden-rollback-failed")&&p.attempts.length===2&&args.visible===true){
     attempt.error="Synthetic Dock rollback denied";throw Error(attempt.error);
    }
    const result=await native(command,args);
    p.fakeActual=args.visible;
    return result;
   };
   window.fetch=(input,init)=>{
    const u=new URL(input instanceof Request?input.url:input,location.href);
    const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
    if(u.origin!==location.origin||u.pathname!=="/__byok-api__/api/settings/desktop"||!["GET","PATCH"].includes(method)){
     p.forbiddenFetch.push([method,u.pathname]);throw Error("Forbidden synthetic fetch");
    }
    if(method==="PATCH") {
     const body=JSON.parse(String(init?.body??"{}"));
     if(Object.keys(body).length!==1||typeof body.show_dock_icon!=="boolean"){
      p.forbiddenFetch.push([method,u.pathname]);throw Error("Only fake Dock preference PATCH is permitted");
     }
    }
    return oldFetch(input,init);
   };
   // The fixture never performs OS reads/writes; f.saved is its fake persistence.
   if(!f.saved.show_dock_icon)throw Error("Expected synthetic initial ON");
  },mode);
  await toggle.waitFor();
  await toggle.locator("xpath=self::button[not(@disabled)]").waitFor();
  check(await toggle.getAttribute("aria-checked")==="true","Initial persisted synthetic value must be ON");
 }
 const snapshot=()=>page.evaluate(()=>{
  const f=window.desktopActivationFixture,p=window.dockRollbackProbe;
  return {persisted:f.saved.show_dock_icon,fakeActual:p.fakeActual,attempts:p.attempts,writes:f.writes,
   nativeSuccessCalls:f.nativeVisibility,reads:f.reads,forbiddenIPC:p.forbiddenIPC,forbiddenFetch:p.forbiddenFetch};
 });
 async function releaseWrite(index,ok){
  await page.waitForFunction(n=>window.desktopActivationFixture.writes.length===n&&typeof window.desktopActivationFixture.releaseWrite==="function",index);
  await page.evaluate(ok=>window.desktopActivationFixture.releaseWrite(ok),ok);
 }
 async function settleToast(reason){
  const toast=status(reason);
  await toast.waitFor({state:"visible"});
  const text=await toast.textContent();
  await toast.waitFor({state:"detached",timeout:7000});
  return text;
 }
 async function readVisibleState(){
  await toggle.waitFor();
  await toggle.locator("xpath=self::button[not(@disabled)]").waitFor();
  await frames();
  return {checked:await toggle.getAttribute("aria-checked"),rollbackWarning:await warning.count()===1&&await warning.isVisible(),
   warningText:await warning.count()===1?await warning.textContent():null,fixture:await snapshot()};
 }
 function safe(state){
  check(state.forbiddenIPC.length===0&&state.forbiddenFetch.length===0,"Unexpected fake operation attempted");
 }
 function expected(state,{saved,actual,calls,writes}){
  safe(state);
  check(state.persisted===saved&&state.fakeActual===actual,"Unexpected fixture state: "+JSON.stringify(state));
  check(JSON.stringify(state.attempts.map(x=>x.visible))===JSON.stringify(calls),"Unexpected mock native sequence");
  check(JSON.stringify(state.writes)===JSON.stringify(writes),"Unexpected synthetic persistence sequence");
 }
 for(const mode of ["rollback-failed","hidden-rollback-failed","rollback-success","initial-failed","persistence-success"]){
  await start(mode);
  await toggle.click();
  const mismatch=mode==="rollback-failed"||mode==="hidden-rollback-failed";
  const hidden=mode==="hidden-rollback-failed";
  const initialFailed=mode==="initial-failed";
  const succeeded=mode==="persistence-success";
  let primaryText=null;
  if(initialFailed){
   primaryText=await settleToast(initialReason);
  }else{
   await page.waitForFunction(()=>window.desktopActivationFixture.writes.length===1&&typeof window.desktopActivationFixture.releaseWrite==="function");
   if(hidden){await hide.click();await toggle.waitFor({state:"hidden"});await frames()}
   await releaseWrite(1,succeeded);
   primaryText=await settleToast(succeeded?"已隐藏 Dock 栏图标":primary);
   // Hidden case must not confuse successful later persistence-only GET
   // with a confirmed actual native state. Read returns old saved preference.
   if(hidden){await show.click();await toggle.waitFor();await frames()}
  }
  const first=await readVisibleState();
  const desired={saved:succeeded?false:true,actual:(succeeded||mismatch)?false:true,
   calls:initialFailed||succeeded?[false]:[false,true],writes:initialFailed?[]:[{show_dock_icon:false}]};
  expected(first.fixture,desired);
  check(first.checked===String(desired.saved),"Switch did not retain last persisted value");
  // Existing code retains checked state after failed write; the distinction
  // from fake actual native state requires explicit persistent uncertainty.
  const correctWarning=first.rollbackWarning===mismatch;
  let retry=null;
  if(mismatch){
   check(first.fixture.attempts[1]?.error===rollbackReason,"Rollback did not actually reject");
   // Next intentional save in the same direction reconciles stored/fake
   // native state; it must remove an earlier rollback ambiguity indication.
   await toggle.click();await releaseWrite(2,true);
   const recoveredToast=await settleToast("已隐藏 Dock 栏图标");
   retry=await readVisibleState();
   expected(retry.fixture,{saved:false,actual:false,calls:[false,true,false],writes:[{show_dock_icon:false},{show_dock_icon:false}]});
   check(retry.checked==="false"&&!retry.rollbackWarning&&Boolean(recoveredToast),"Successful retry did not reconcile fake state");
  }
  cases.push({mode,passed:correctWarning,primaryText,first,retry});
 }
 return {passed:cases.every(c=>c.passed),cases,realNativeActions:0,realPersistenceWrites:0};
}
