async page => {
  const check=(ok,m)=>{if(!ok)throw Error(m)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Loopback synthetic runner required");
  const endpoint="/__byok-api__/api/settings/external-api";
  const before="fixture-external-original";
  const current="fixture-external-current";
  const draft="fixture-external-unsaved";
  const problem="Synthetic External API warm read unavailable";
  const card=page.getByText("外部 API",{exact:true}).locator("xpath=ancestor::section[1]");
  const key=card.locator("input[type=password]");
  const enabled=card.getByRole("switch",{name:"开启外部 API",exact:true});
  const save=card.getByRole("button",{name:"保存",exact:true});
  const refresh=card.getByRole("button",{name:/^(刷新|重试)(:.*)?$/});
  const toolbar=page.locator('main > div:first-child button[aria-label="刷新"]');
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const equalKey=(expected)=>key.evaluate((el,x)=>el.value===x,expected); // booleans only
  const results=[];
  const state=()=>page.evaluate(()=>{
    const f=window.externalWarmProbe;
    return {reads:f.reads.map(x=>({...x})),denied:f.denied.slice(),models:f.models,overview:f.overview,
      pending:f.pending!==null,toastSeen:f.toastSeen,syntheticWrites:f.syntheticWrites,proxyWrites:window.connectionSettingsFixture.proxy.length,
      tabWrites:window.connectionSettingsFixture.tab.length};
  });
  const waitRead=async n=>{
    await page.waitForFunction(x=>window.externalWarmProbe.reads.length>=x,n);
    check((await state()).reads.length===n,"Unexpected duplicate External API GET");
  };
  const consumed=async n=>{
    await page.waitForFunction(x=>window.externalWarmProbe.reads[x-1]?.consumed===true,n);
    await frames();
  };
  const localFeedback=async()=>{
    const status=await card.locator('[role="status"],[role="alert"]').allTextContents();
    const unavailable=card.getByText("来源不可用",{exact:true});
    const exactError=card.getByText(problem,{exact:false});
    const cue=(await unavailable.count()>0&&await unavailable.first().isVisible())||
      (await exactError.count()>0&&await exactError.first().isVisible())||
      status.some(t=>/来源不可用|读取失败|刷新失败/.test(t));
    return {cue,status:status.map(t=>t.trim()),
      retryVisible:await refresh.count()===1&&await refresh.isVisible(),
      retryEnabled:await refresh.count()===1&&await refresh.isVisible()&&await refresh.isEnabled()};
  };
  const stillClosed=async()=>check(await enabled.getAttribute("aria-checked")==="false"&&
    await key.getAttribute("type")==="password","Synthetic External API must remain closed and concealed");
  const audit=async()=>{
    const s=await state();
    check(s.denied.length===0&&s.proxyWrites===0&&s.tabWrites===0,"Unexpected synthetic or external operation: "+JSON.stringify(s.denied));
    return s;
  };
  async function setup(tag){
    await page.goto(origin+"/__byok-api__/tests/browser/connection-settings.html?externalWarm="+tag+"#/");
    await page.getByRole("link",{name:"系统设置",exact:true}).waitFor();
    await page.evaluate(({before,current,draft,problem,endpoint})=>{
      const original=window.fetch;
      const f=window.externalWarmProbe={
        tag:"original",nextStatus:200,holdNext:false,pending:null,reads:[],denied:[],
        models:0,overview:0,toastSeen:false,syntheticWrites:0,allowSave:false,failSave:false
      };
      // Observe only global transient status notifications, never the field
      // itself or actual stored key. Local in-card alert/status is separate.
      const observe=()=>{
        const external=[...document.querySelectorAll("section")].find(s=>
          s.querySelector("header")?.textContent.includes("外部 API"));
        if([...document.querySelectorAll('[role="status"]')].some(el=>
          !external?.contains(el)&&el.getClientRects().length>0&&el.textContent.includes(problem)))
          f.toastSeen=true;
      };
      new MutationObserver(observe).observe(document.documentElement,{childList:true,subtree:true,characterData:true,attributes:true});
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        const deny=()=>{
          f.denied.push({method,path:u.pathname});
          return Response.json({message:"Synthetic blocked operation"},{status:400});
        };
        if(u.origin!==location.origin)return deny();
        if(method==="PUT"&&u.pathname===endpoint&&f.allowSave&&!u.search){
          let body;try{body=JSON.parse(String(init?.body));}catch{return deny()}
          if(body.enabled!==false||body.api_key!==draft)return deny();
          f.syntheticWrites++;
          return f.failSave?Response.json({message:"Synthetic External API save unavailable"},{status:503}):
            Response.json({enabled:false,api_key:draft});
        }
        if(method!=="GET")return deny();
        if(u.pathname==="/__byok-api__/api/models")f.models++;
        if(u.pathname==="/__byok-api__/api/overview")f.overview++;
        if(u.pathname===endpoint){
          if(u.search)return deny();
          const row={index:f.reads.length,status:f.nextStatus,tag:f.tag,route:location.hash,
            held:f.holdNext,released:false,consumed:false};
          f.nextStatus=200;f.holdNext=false;f.reads.push(row);
          const reply=()=>{
            row.released=true;
            const r=Response.json(row.status===200?
              {enabled:false,api_key:row.tag==="original"?before:current}:
              {message:problem},{status:row.status});
            for(const name of ["json","text"]){
              const parse=r[name].bind(r);
              r[name]=async()=>{const body=await parse();row.consumed=true;return body;};
            }
            return r;
          };
          if(!row.held)return reply();
          if(f.pending)return deny();
          return new Promise(resolve=>{f.pending=()=>{f.pending=null;resolve(reply());};});
        }
        const r=await original(input,init);
        // Unrelated Commit language auto-sync should not attempt a PATCH.
        if(u.pathname==="/__byok-api__/api/settings/commit"&&r.ok)
          return Response.json({...await r.json(),prompt_locale:"zh-CN"});
        return r;
      };
    },{before,current,draft,problem,endpoint});
    await page.getByRole("link",{name:"系统设置",exact:true}).click();
    await page.waitForURL(u=>u.hash==="#/settings");
    await card.waitFor();await waitRead(1);await consumed(1);
    check(await key.isEnabled()&&await equalKey(before)&&await save.isDisabled(),
      "Initial confirmed invented value not restored");
    await stillClosed();
    await key.fill(draft);
    check(await equalKey(draft)&&await save.isEnabled(),"Unsaved invented field should be editable");
  }
  async function away(){
    await page.getByRole("link",{name:"数据概览",exact:true}).click();
    await page.waitForURL(u=>u.hash==="#/");
    await card.waitFor({state:"hidden"});
    await page.waitForTimeout(700);await frames(); // real complete Activity departure
  }
  async function back(n){
    await page.getByRole("link",{name:"系统设置",exact:true}).click();
    await page.waitForURL(u=>u.hash==="#/settings");
    await card.waitFor({state:"visible"});await waitRead(n);
  }
  async function next(tag,status,hold=false){
    await page.evaluate(({tag,status,hold})=>{
      const f=window.externalWarmProbe;f.tag=tag;f.nextStatus=status;f.holdNext=hold;
    },{tag,status,hold});
  }
  async function toastEnded(){
    // MutationObserver records that a real transient notification appeared,
    // even if the runner was slow. Wait for natural dismissal, never hide it.
    await page.waitForFunction(()=>window.externalWarmProbe.toastSeen,undefined,{timeout:7000});
    await page.waitForFunction(text=>{
      const external=[...document.querySelectorAll("section")].find(s=>
        s.querySelector("header")?.textContent.includes("外部 API"));
      return ![...document.querySelectorAll('[role="status"]')].some(el=>
        !external?.contains(el)&&el.getClientRects().length>0&&el.textContent.includes(text));
    },problem,{timeout:10000});
    await frames();
  }
  async function verifyDraft(){
    await stillClosed();
    check(await key.isEnabled()&&await equalKey(draft)&&await save.isEnabled(),
      "A known unsaved draft must remain intact and editable");
  }
  async function verifyNewConfirmed(){
    await verifyDraft();
    // Typing this exact invented current value proves successful GET updated
    // the confirmed comparison base, without revealing or saving any field.
    await key.fill(current);
    check(await equalKey(current)&&await save.isDisabled(),"New confirmed key did not become comparison base");
    await stillClosed();
  }

  await setup("warm-failure");
  await away();await next("current",503);
  await back(2);await consumed(2);await toastEnded();await verifyDraft();
  const beforeToolbar=await state(),feedbackAfterToast=await localFeedback();
  check(beforeToolbar.reads.map(x=>x.status).join(",")==="200,503","Exact warm failure was not consumed");
  // Actual global toolbar, not a forged event; the fixture service is now
  // healthy. Determine whether an existing in-page control can reread.
  await next("current",200);
  await toolbar.locator("xpath=self::button[not(@disabled)]").waitFor();
  await toolbar.click();
  await page.waitForFunction(n=>window.externalWarmProbe.models>n,beforeToolbar.models);
  await toolbar.locator("xpath=self::button[not(@disabled)]").waitFor();
  await frames();await page.waitForTimeout(350);
  const afterToolbar=await state(),feedbackAfterToolbar=await localFeedback();
  check(afterToolbar.models>beforeToolbar.models,"Top refresh not actually executed");
  const toolbarRecovered=afterToolbar.reads.length===3;
  check(afterToolbar.reads.length===2||toolbarRecovered,"Unexpected warm refresh GET count");
  let localRecovered=false,routeOnlyRecovered=false,localRetryAttempted=false;
  if(toolbarRecovered){
    await consumed(3);await verifyNewConfirmed(); // already viable in-page recovery
  }else if(feedbackAfterToolbar.retryEnabled){
    localRetryAttempted=true;
    await next("current",200,true);
    await refresh.click();await waitRead(3);await frames();
    const pending=await state();
    check(pending.pending&&pending.reads[2].held&&!pending.reads[2].released,
      "Local retry control did not issue the held GET");
    check(await refresh.count()===0||await refresh.isDisabled(),"Pending Retry remained activatable");
    check(await key.isEnabled()&&await equalKey(draft),"Warm retry must retain the editable draft");
    await page.evaluate(()=>window.externalWarmProbe.pending());
    await consumed(3);await verifyNewConfirmed();
    localRecovered=true;
  }else{
    // Baseline comparison only: service has recovered, but the old view cannot
    // reread within the page. Revisit is a positive control, not local recovery.
    await away();await next("current",200);await back(3);await consumed(3);
    await verifyNewConfirmed();routeOnlyRecovered=true;
  }
  const afterRecovery=await localFeedback(),warmAudit=await audit();
  check(warmAudit.reads.map(x=>x.status).join(",")==="200,503,200","Exactly 3 synthetic External settings GETs expected");
  const existingInPageRecovery=toolbarRecovered||localRecovered;
  const actualGap=!feedbackAfterToast.cue&&!existingInPageRecovery&&routeOnlyRecovered;
  results.push({mode:"warm-failure",feedbackAfterToast,feedbackAfterToolbar,
    toolbar:{before:beforeToolbar.reads.length,after:afterToolbar.reads.length,
      modelsBefore:beforeToolbar.models,modelsAfter:afterToolbar.models,
      overviewBefore:beforeToolbar.overview,overviewAfter:afterToolbar.overview,recovered:toolbarRecovered},
    localRetryAttempted,localRecovered,routeOnlyRecovered,existingInPageRecovery,actualGap,
    afterRecovery,audit:warmAudit,
    passed:existingInPageRecovery&&!afterRecovery.cue&&!afterRecovery.retryVisible,
    functionalDraftControls:true});

  await setup("healthy-warm");
  await away();await next("current",200);
  await back(2);await consumed(2);await verifyNewConfirmed();
  const healthyCue=await localFeedback(),healthyAudit=await audit();
  check(healthyAudit.reads.map(x=>x.status).join(",")==="200,200",
    "Healthy full Activity return must reread once");
  results.push({mode:"healthy-warm",feedback:healthyCue,audit:healthyAudit,
    passed:!healthyCue.cue&&!healthyCue.retryVisible,functionalDraftControls:true});
  // The warm recovery itself must be single-request and survive a retired
  // route visit. Keep an older failed response held until a new successful
  // reentry has updated the confirmation base.
  await setup("warm-retired-retry");
  await away();await next("current",503);await back(2);await consumed(2);await toastEnded();
  const canRetry=(await localFeedback()).retryEnabled;
  if(canRetry){
    await next("current",503,true);await refresh.click();await waitRead(3);await frames();
    check(await refresh.isDisabled()&&await key.isEnabled(),"Pending local read must block only repeating the read");
    const box=await refresh.boundingBox();check(box,"Missing actual pending refresh");
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);await frames();
    check((await state()).reads.length===3,"Repeated pointer click dispatched another held read");
    await away();await next("current",200);await back(4);await consumed(4);
    await verifyNewConfirmed();
    await page.evaluate(()=>window.externalWarmProbe.pending());await consumed(3);
    await page.waitForTimeout(300);await frames();
    check(await equalKey(current)&&await save.isDisabled(),"Retired failed read reverted the fresh confirmed state");
    const retired=await localFeedback(),retireAudit=await audit();
    const lateToast=await page.evaluate(text=>[...document.querySelectorAll('[role="status"]')].some(el=>el.getClientRects().length>0&&el.textContent.includes(text)),problem);
    check(retireAudit.reads.length===4&&retireAudit.syntheticWrites===0&&!lateToast&&!retired.cue&&!retired.retryVisible,"Old rejected read revived feedback or requested again");
    results.push({mode:"warm-retired-retry",passed:true,retired,lateToast,syntheticWrites:retireAudit.syntheticWrites});
  }else results.push({mode:"warm-retired-retry",passed:false,missingLocalRetry:true});

  // A new confirmed save may retire a previous read failure. Only the exact
  // disabled invented marker is handled in this isolated fetch implementation.
  await setup("warm-failure-save");
  await away();await next("current",503);await back(2);await consumed(2);await toastEnded();
  const cueBeforeSave=(await localFeedback()).cue;
  await page.evaluate(()=>{const f=window.externalWarmProbe;f.allowSave=true;f.failSave=true;});
  await save.click();await page.waitForFunction(()=>window.externalWarmProbe.syntheticWrites===1);
  await save.locator("xpath=self::button[not(@disabled)]").waitFor();await frames();
  await verifyDraft();
  const cueAfterFailedSave=(await localFeedback()).cue;
  await page.evaluate(()=>{window.externalWarmProbe.failSave=false;});
  await save.click();await page.waitForFunction(()=>window.externalWarmProbe.syntheticWrites===2);
  await save.locator("xpath=self::button[@disabled]").waitFor();await frames();
  const afterConfirmedSave=await localFeedback();
  check(await equalKey(draft)&&await save.isDisabled(),"Synthetic saved receipt was not the comparison base");
  await stillClosed();
  const saveAudit=await audit();
  check(saveAudit.reads.length===2&&saveAudit.syntheticWrites===2,"Unexpected management operation");
  results.push({mode:"warm-failure-save",passed:cueBeforeSave&&cueAfterFailedSave&&!afterConfirmedSave.cue&&!afterConfirmedSave.retryVisible,
    cueBeforeSave,cueAfterFailedSave,afterConfirmedSave,syntheticWrites:saveAudit.syntheticWrites});

  return {passed:results.every(r=>r.passed),actualGap,
    // If global or already-existing local recovery works, do not justify a new
    // product change merely by absence of extra card text.
    synthesis:actualGap?"warm error loses durable feedback and cannot reread in place":
      "existing recovery or feedback may already be adequate; review evidence",
    results,syntheticOnly:true,syntheticSettingsWrites:results.find(r=>r.mode==="warm-failure-save")?.syntheticWrites??0,realSettingsWrites:0,actualProviderCalls:0};
}
