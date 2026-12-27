async page=>{
  const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
  const entry=new URL("/__byok-api__/tests/browser/connection-settings.html?storageToolbar=fixture#/",page.url());
  assert(["127.0.0.1","localhost","[::1]"].includes(entry.hostname),"Use the local synthetic fixture only");
  await page.goto(entry.href);
  const settings=page.getByRole("link",{name:"系统设置",exact:true}), overview=page.getByRole("link",{name:"数据概览",exact:true});
  await settings.waitFor();
  await page.evaluate(()=>{
    const previous=window.fetch;
    const apiRoot="/__byok-api__/api";
    const probe=window.storageToolbarProbe={confirmed:{call_count:7,trace_count:2},hold:false,status:200,storage:[],models:0,writes:[],pending:null};
    window.fetch=async(input,init)=>{
      const url=new URL(input instanceof Request?input.url:input,location.href);
      const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(url.origin!==location.origin||method!=="GET"){
        probe.writes.push([method,url.pathname]);throw Error("Fixture blocks all non-GET and external actions");
      }
      if(url.pathname===apiRoot+"/models")probe.models++;
      if(url.pathname===apiRoot+"/settings/storage/statistics"){
        const row={status:probe.status,counts:{...probe.confirmed}};
        probe.storage.push(row);
        const reply=()=>Response.json(row.status===200?row.counts:{message:"Fixture count read unavailable"},{status:row.status});
        if(!probe.hold)return reply();
        if(probe.pending!==null)throw Error("A duplicate held GET was issued");
        return new Promise(resolve=>{probe.pending=()=>{probe.pending=null;resolve(reply())}});
      }
      const response=await previous(input,init);
      if(url.pathname===apiRoot+"/settings/commit"&&response.ok){
        return Response.json({...await response.json(),prompt_locale:"zh-CN"});
      }
      return response;
    };
  });
  const card=page.getByText("存储管理",{exact:true}).locator("xpath=ancestor::section[1]");
  const localRetry=card.getByRole("button",{name:"刷新",exact:true});
  const toolbar=page.locator('button[aria-label="刷新"]');
  const status=()=>card.getByRole("status").textContent();
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const snapshot=()=>page.evaluate(()=>{
    const f=window.storageToolbarProbe;return {models:f.models,storage:f.storage.map(r=>({...r})),writes:[...f.writes],held:f.pending!==null};
  });
  const waitReady=()=>toolbar.locator("xpath=self::button[not(@disabled)]").waitFor();
  const ordinaryRefresh=async()=>{
    await waitReady();
    const before=(await snapshot()).models;
    await toolbar.click();
    await page.waitForFunction(n=>window.storageToolbarProbe.models>n,before);
    await waitReady();await frames();
  };
  const change=async(calls,traces,hold=false,code=200)=>page.evaluate(({calls,traces,hold,code})=>{
    const f=window.storageToolbarProbe;f.confirmed={call_count:calls,trace_count:traces};f.hold=hold;f.status=code;
  },{calls,traces,hold,code});
  const title=(calls,traces)=>`调用记录 ${calls} 条 · 追踪记录 ${traces} 条`;
  const readBack=async(calls,traces)=>card.getByText(title(calls,traces),{exact:true}).waitFor();
  const exit=async()=>{await overview.click();await card.waitFor({state:"hidden"});await frames();await page.waitForTimeout(350)};
  const enter=async()=>{await settings.click();await card.waitFor({state:"visible"});await frames()};
  await enter();await readBack(7,2);
  const initial=await snapshot();
  assert(initial.storage.length===1&&await localRetry.count()===0,"Initial success and #361 retry-disappears control");
  await change(13,4,true);
  await ordinaryRefresh();
  const during=await snapshot(), pendingStatus=await status();
  // Continue all controls even on baseline. Do not edit app state to fake the toolbar read.
  let duplicateSafe=false, updated=false, afterManual=during;
  if(during.held&&during.storage.length===2){
    await ordinaryRefresh();
    const repeat=await snapshot();
    duplicateSafe=repeat.storage.length===2&&repeat.held;
    await page.evaluate(()=>{const f=window.storageToolbarProbe;f.hold=false;f.pending()});
    await readBack(13,4);
    updated=await localRetry.count()===0;
    afterManual=await snapshot();
  }else{
    updated=await status()===title(13,4);
    await change(13,4,false);
  }
  const manual={passed:during.models>initial.models&&during.storage.length===2&&during.held&&pendingStatus==="计算中…"&&duplicateSafe&&updated,
    duringReads:during.storage.length,modelsBefore:initial.models,modelsAfter:during.models,pendingStatus,duplicateSafe,actualAfter:await status(),afterManual};
  const beforeExit=(await snapshot()).storage.length;
  await exit();await enter();
  await page.waitForFunction(n=>window.storageToolbarProbe.storage.length>n,beforeExit);
  await readBack(13,4);
  const reentry={passed:await localRetry.count()===0,counts:await status()};
  await change(23,0,false,503);
  await exit();await enter();
  await card.getByText("来源不可用",{exact:true}).waitFor();
  assert(await localRetry.isEnabled(),"Existing initial failed-read button must remain usable");
  await change(23,0,true,200);
  const beforeRetry=(await snapshot()).storage.length;
  await localRetry.click();
  await page.waitForFunction(n=>window.storageToolbarProbe.storage.length===n+1&&window.storageToolbarProbe.pending!==null,beforeRetry);
  assert(await localRetry.isDisabled()&&await status()==="计算中…","Read-only retry stays locked");
  await localRetry.evaluate(el=>el.click());
  const dup=(await snapshot()).storage.length===beforeRetry+1;
  await page.evaluate(()=>{const f=window.storageToolbarProbe;f.hold=false;f.pending()});
  await readBack(23,0);
  const retry={passed:dup&&await localRetry.count()===0,counts:await status()};
  const audit=await snapshot();
  return {passed:manual.passed&&reentry.passed&&retry.passed&&audit.writes.length===0,manual,reentry,retry,audit};
}
