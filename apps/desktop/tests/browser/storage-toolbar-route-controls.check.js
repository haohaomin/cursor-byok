async page=>{
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const entry=new URL("/__byok-api__/tests/browser/connection-settings.html?storageRouteControl=1#/",page.url());
  check(["127.0.0.1","localhost","[::1]"].includes(entry.hostname),"Use only local fictional fixture");
  const settings=page.getByRole("link",{name:"系统设置",exact:true});
  const calls=page.locator('a[href="#/calls"]');
  const card=page.getByText("存储管理",{exact:true}).locator("xpath=ancestor::section[1]");
  const toolbar=page.locator('button[aria-label="刷新"]');
  const enabled=()=>toolbar.locator("xpath=self::button[not(@disabled)]").waitFor();
  const localRetry=card.getByRole("button",{name:"刷新",exact:true});
  const status=()=>card.getByRole("status").textContent();
  const title=(calls,traces)=>`调用记录 ${calls} 条 · 追踪记录 ${traces} 条`;
  const readBack=(calls,traces)=>card.getByText(title(calls,traces),{exact:true}).waitFor();
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const results=[];
  async function start(tag){
    const url=new URL(entry);url.searchParams.set("storageRouteCase",tag);
    await page.goto(url.href);
    await settings.waitFor();
    await page.evaluate(()=>{
      const original=window.fetch;
      const root="/__byok-api__/api";
      const p=window.storageRouteProbe={counts:{call_count:7,trace_count:2},holdNext:false,records:[],pending:{},models:0,callReads:0,blocked:[]};
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(method!=="GET"||u.origin!==location.origin){p.blocked.push([method,u.pathname]);throw Error("Only synthetic same-origin GETs allowed")}
        if(u.pathname===root+"/models")p.models++;
        if(u.pathname===root+"/llm-calls")p.callReads++;
        if(u.pathname===root+"/settings/storage/statistics"){
          const index=p.records.length;
          const rec={index,held:p.holdNext,counts:{...p.counts},consumed:false};
          p.records.push(rec);p.holdNext=false;
          const reply=()=>{
            const response=Response.json(rec.counts);
            const originalJson=response.json.bind(response);
            response.json=async()=>{const result=await originalJson();rec.consumed=true;return result};
            return response;
          };
          if(!rec.held)return reply();
          return new Promise(resolve=>{p.pending[index]=()=>{delete p.pending[index];resolve(reply())}});
        }
        const response=await original(input,init);
        if(u.pathname===root+"/settings/commit"&&response.ok)return Response.json({...await response.json(),prompt_locale:"zh-CN"});
        return response;
      };
    });
    await enterSettings();await readBack(7,2);
    await checkInitial();
  }
  const snapshot=()=>page.evaluate(()=>{
    const p=window.storageRouteProbe;return {records:p.records.map(r=>({...r})),pending:Object.keys(p.pending).map(Number),models:p.models,callReads:p.callReads,blocked:[...p.blocked]};
  });
  const change=(calls,traces,holdNext=false)=>page.evaluate(({calls,traces,holdNext})=>{
    const p=window.storageRouteProbe;p.counts={call_count:calls,trace_count:traces};p.holdNext=holdNext;
  },{calls,traces,holdNext});
  async function enterSettings(){
    await settings.click();await page.waitForURL(u=>u.hash==="#/settings");await card.waitFor({state:"visible"});await frames();
  }
  async function leaveToCalls(){
    await calls.click();await page.waitForURL(u=>u.hash==="#/calls");
    await card.waitFor({state:"hidden"});
    // Match old #361 and the corrected primary A/B: the Activity-exit
    // cleanup needs its observed transition before the next activation.
    await page.waitForTimeout(350);await frames();
    await page.getByRole("heading",{name:"调用",exact:true}).waitFor();
  }
  async function checkInitial(){
    const s=await snapshot();
    check(s.records.length===1&&s.records[0].consumed&&await localRetry.count()===0,"Initial count must be a single settled read with no local retry");
  }
  async function actualToolbar(){
    await enabled();
    const before=(await snapshot()).models;
    await toolbar.click();
    await page.waitForFunction(n=>window.storageRouteProbe.models>n,before);
    await enabled();await frames();
  }
  await start("calls-refresh-isolation");
  const initial=await snapshot();
  await leaveToCalls();
  await change(13,4);
  const before=await snapshot();
  await actualToolbar();await page.waitForTimeout(350);await frames();
  const hidden=await snapshot();
  const isolated=hidden.models>before.models&&hidden.callReads>before.callReads&&hidden.records.length===initial.records.length&&hidden.pending.length===0;
  await enterSettings();await readBack(13,4);await frames();
  const returned=await snapshot();
  results.push({mode:"calls-toolbar-does-not-refresh-hidden-storage",passed:isolated&&returned.records.length===initial.records.length+1&&returned.blocked.length===0&&await localRetry.count()===0,
    initial,hidden,returned});
  await start("held-storage-visit");
  await change(19,3,true);
  const beforeManual=await snapshot();
  await actualToolbar();
  let during=await snapshot();
  const manualHeld=during.records.length===beforeManual.records.length+1&&during.pending.length===1;
  let oldIndex;
  if(manualHeld){
    oldIndex=during.pending[0];
    check(await status()==="计算中…","Manual held read must display pending counts");
  }else{
    // Baseline diagnostic, NOT a pass for the new manual contract. Exercise
    // the preexisting activation token guard using the same fictional data
    // if the current source has no Settings toolbar storage read at all.
    check(during.records.length===beforeManual.records.length&&during.pending.length===0,
      "Unexpectedly completed/duplicated manual count GET");
    await leaveToCalls();await enterSettings();
    await page.waitForFunction(()=>Object.keys(window.storageRouteProbe.pending).length===1);
    during=await snapshot();oldIndex=during.pending[0];
    check(await status()==="计算中…","Held activation must display pending counts");
  }
  // In either branch an actually held older read belongs to the visit
  // about to exit. Return a newer count before releasing that older read.
  await leaveToCalls();await change(27,5,false);
  await enterSettings();await readBack(27,5);await frames();
  const newer=await snapshot(),newerCount=newer.records.length;
  check(newer.pending.includes(oldIndex)&&!newer.records[oldIndex].consumed,
    "Old fictional read must still be held while reentry uses its own receipt");
  const oneNewer=newerCount===during.records.length+1&&newer.records.at(-1).consumed;
  await page.evaluate(index=>window.storageRouteProbe.pending[index](),oldIndex);
  await page.waitForFunction(index=>window.storageRouteProbe.records[index].consumed,oldIndex);
  await page.waitForTimeout(350);await frames();
  const after=await snapshot(),visibleAfter=await status();
  const guard=oneNewer&&after.pending.length===0&&after.records.length===newerCount&&visibleAfter===title(27,5)&&after.blocked.length===0&&await localRetry.count()===0;
  results.push({mode:"held-storage-visit-cannot-overwrite-reentry",passed:manualHeld&&guard,manualHeld,guard,oldIndex,during,newer,after,visibleAfter});
  return {passed:results.every(r=>r.passed),results};
}
