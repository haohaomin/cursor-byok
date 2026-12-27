// App API ordinary GET authority only: fake has_api_key boolean, never a key.
// Only local clear/cancel-clear intent may be clicked. Never Save/generate/copy/enable.
async page => {
  const check=(ok,why)=>{if(!ok)throw Error(why)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Synthetic loopback fixture required");
  const endpoint="/__byok-api__/api/settings/app-api";
  const transport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[];
  page.on("popup",p=>{popups.push(true);void p.close().catch(()=>{})});
  page.on("download",d=>{downloads.push(true);void d.cancel().catch(()=>{})});
  page.on("filechooser",()=>pickers.push(true));
  page.on("pageerror",e=>pageErrors.push(String(e)));
  page.on("console",m=>{if(m.type()==="error")consoleErrors.push(m.text())});
  page.on("response",r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])});
  await page.route("**/*",route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    if(m!=="GET"||u.origin!==origin||u.pathname==="/__byok-api__/api"||u.pathname.startsWith("/__byok-api__/api/")||
      u.pathname==="/api"||u.pathname.startsWith("/api/")){
      transport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  });
  await page.addInitScript(()=>{
    const b=window.appApiClearBoundary={clearClicks:0,cancelClearClicks:0,forbiddenClicks:[],keyInputEvents:0,clipboardAttempts:0,openAttempts:0,fileAttempts:0};
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardAttempts++;throw Error("No clipboard in fixture")},
      async writeText(){b.clipboardAttempts++;throw Error("No clipboard in fixture")},
      async read(){b.clipboardAttempts++;throw Error("No clipboard in fixture")},
      async write(){b.clipboardAttempts++;throw Error("No clipboard in fixture")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"]){
      Object.defineProperty(window,name,{configurable:true,value:async()=>{b.fileAttempts++;throw Error("No file picker in fixture")}});
    }
    document.addEventListener("click",e=>{
      const target=e.target instanceof Element?e.target:null, card=target?.closest("section");
      if(card?.querySelector(":scope > header > :first-child")?.textContent?.trim()!=="应用 API")return;
      const control=target.closest("button,a,input,[role=switch],[role=button]");
      if(!control)return;
      const label=(control.textContent??"").trim();
      if(label==="清除已保存密钥"){b.clearClicks++;return}
      if(label==="取消清除"){b.cancelClearClicks++;return}
      b.forbiddenClicks.push([control.tagName,control.getAttribute("role")??"control"]);
      e.preventDefault();e.stopImmediatePropagation();
    },true);
    document.addEventListener("input",e=>{
      const target=e.target;
      if(!(target instanceof HTMLInputElement))return;
      const card=target.closest("section");
      if(card?.querySelector(":scope > header > :first-child")?.textContent?.trim()!=="应用 API")return;
      b.keyInputEvents++;e.preventDefault();e.stopImmediatePropagation();
    },true);
  });
  const cases=[
    {tag:"same-present",clear:true,visits:[{presence:true,status:200}],cancelControl:true},
    {tag:"accepted-absent",clear:true,visits:[{presence:false,status:200}]},
    {tag:"held-absent",clear:true,visits:[{presence:false,status:200,hold:true}]},
    {tag:"failed-absent",clear:true,visits:[{presence:false,status:503}],cancelControl:true},
    {tag:"failed-then-accepted-absent",clear:true,visits:[{presence:false,status:503},{presence:false,status:200}]},
    {tag:"ordinary-no-clear",clear:false,visits:[{presence:false,status:200}]},
    {tag:"accepted-absent-then-present",clear:true,visits:[{presence:false,status:200},{presence:true,status:200}]},
  ];
  const records=[];
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  for(const test of cases){
    const boundary={transport:transport.length,popups:popups.length,downloads:downloads.length,pickers:pickers.length,
      pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors:httpErrors.length};
    const entry=new URL("/__byok-api__/tests/browser/connection-settings.html",origin);
    entry.searchParams.set("appApiClearAuthority",test.tag);entry.hash="/";
    await page.setViewportSize({width:1100,height:860});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
    await page.getByRole("link",{name:"系统设置",exact:true}).waitFor();
    await page.evaluate(endpoint=>{
      if(!window.connectionSettingsFixture||"__TAURI_INTERNALS__" in window||location.hash!=="#/")throw Error("Synthetic web-only connection-settings demo on Overview required");
      const fake=window.fetch;
      const make=(presence,method)=>({enabled:false,auth_required:false,auth_method:method,has_api_key:presence});
      const f=window.appApiClearAuthority={
        tag:"initial",next:make(true,"bearer"),status:200,hold:false,release:null,reads:[],parsed:[],blocked:[]
      };
      f.prepare=(tag,presence,status,hold)=>{
        if(f.release||location.hash!=="#/")throw Error("Previous held fake GET not released or wrong route for remote update");
        f.tag=tag;f.next=make(presence,"x_api_key");f.status=status;f.hold=!!hold;
      };
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href),
          method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin!==location.origin||method!=="GET"||!u.pathname.startsWith("/__byok-api__/api/")||
          /\/(?:discover|test|export|import|open-external-url|actions)(?:\/|$)/u.test(u.pathname)){
          f.blocked.push([method,"forbidden-operation"]);return Response.json({message:"GET-only fixture forbids every operation"},{status:403});
        }
        // Fixed nonempty synthetic Commit prompt avoids unrelated demo locale PATCH.
        if(u.pathname==="/__byok-api__/api/settings/commit")return Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:"zh-CN",default_prompt:"FIXTURE ONLY"});
        if(u.pathname!==endpoint)return fake(input,init);
        const record={id:f.reads.length+1,tag:f.tag,status:f.status,held:f.hold,route:location.hash,snapshot:{...f.next}};
        f.reads.push(record);
        if(record.held)await new Promise(resolve=>{f.release=()=>{f.release=null;resolve()}});
        const res=record.status===200?Response.json(record.snapshot):Response.json({message:"Synthetic App API read unavailable"},{status:503});
        for(const kind of ["json","text"]){
          const parse=res[kind].bind(res);
          res[kind]=async()=>{
            const v=await parse();
            f.parsed.push({id:record.id,tag:record.tag,status:record.status,kind,route:location.hash});
            return v;
          };
        }
        return res;
      };
    },endpoint);
    const card=page.getByText("应用 API",{exact:true}).locator("xpath=ancestor::section[1]");
    const key=card.locator('input[aria-label="应用 API 密钥"]');
    const save=card.getByRole("button",{name:"保存",exact:true});
    const clear=card.getByRole("button",{name:"清除已保存密钥",exact:true});
    const cancelClear=card.getByRole("button",{name:"取消清除",exact:true});
    const method=card.getByRole("button",{name:"应用 API 验证方式",exact:true});
    const enabled=card.getByRole("switch",{name:"开启应用 API",exact:true});
    const auth=card.getByRole("switch",{name:"要求密钥验证",exact:true});
    const nav=async(name,hash)=>{await page.getByRole("link",{name,exact:true}).click();await page.waitForURL(u=>u.hash===hash)};
    const back=async()=>{await nav("系统设置","#/settings");await card.waitFor()};
    const away=async()=>{await nav("数据概览","#/");await card.waitFor({state:"hidden"});await page.waitForTimeout(700);check(!await card.isVisible()&&new URL(page.url()).hash==="#/","Expected full hidden Activity departure")};
    const getAudit=()=>page.evaluate(()=>{
      const f=window.appApiClearAuthority,b=window.appApiClearBoundary;
      return {reads:f.reads.slice(),parsed:f.parsed.slice(),blocked:f.blocked.slice(),pending:typeof f.release==="function",
        clicks:{...b,forbiddenClicks:b.forbiddenClicks.slice()}};
    });
    const readStarted=tag=>page.waitForFunction(tag=>window.appApiClearAuthority.reads.some(r=>r.tag===tag),tag);
    const parsed=tag=>page.waitForFunction(tag=>window.appApiClearAuthority.parsed.some(r=>r.tag===tag),tag);
    const observe=async()=>{
      await frames();
      const placeholder=await key.getAttribute("placeholder");
      return {presence:placeholder==="留空保留已保存的密钥"?true:placeholder==="输入或生成密钥"?false:null,
        placeholder,keyEnabled:await key.isEnabled(),keyEmpty:await key.evaluate(el=>el.value===""),
        clearVisible:await clear.isVisible(),cancelClearVisible:await cancelClear.isVisible(),
        saveEnabled:await save.isEnabled(),clearHint:await card.getByText("保存后将清除密钥。",{exact:true}).isVisible(),
        ordinaryHint:await card.getByText("保存前请复制新密钥；已保存的密钥不会再次显示。",{exact:true}).isVisible(),
        method:(await method.locator(":scope > span > span").textContent())?.trim(),
        enabled:await enabled.getAttribute("aria-checked"),auth:await auth.getAttribute("aria-checked")};
    };
    const closed=o=>o.keyEmpty&&o.enabled==="false"&&o.auth==="false";
    const draftClear=o=>closed(o)&&o.presence===true&&!o.keyEnabled&&!o.clearVisible&&o.cancelClearVisible&&o.saveEnabled&&o.clearHint;
    const cleanPresent=o=>closed(o)&&o.presence===true&&o.keyEnabled&&o.clearVisible&&!o.cancelClearVisible&&!o.saveEnabled&&!o.clearHint&&o.ordinaryHint;
    const cleanAbsent=o=>closed(o)&&o.presence===false&&o.keyEnabled&&!o.clearVisible&&!o.cancelClearVisible&&!o.saveEnabled&&!o.clearHint&&o.ordinaryHint;
    await back();await parsed("initial");await frames();
    await clear.waitFor();
    const initial=await observe();
    check(cleanPresent(initial)&&initial.method==="Authorization: Bearer","Initial fake boolean present is not actually accepted: "+JSON.stringify(initial));
    let drafted=initial;
    if(test.clear){
      // This local button only sets clearKey; no API receipt or actual key exists.
      // Never click Save, Generate, Copy, a switch, the key input, or method picker.
      await clear.click();
      drafted=await observe();
      check(draftClear(drafted),"Local clear intent not represented without any submission");
    }
    const visits=[];let lastPresence=true,lastMethod="Authorization: Bearer",clearExpected=test.clear;
    for(let i=0;i<test.visits.length;i++){
      const visit=test.visits[i],tag="return-"+i;
      await away();
      await page.evaluate(({tag,visit})=>window.appApiClearAuthority.prepare(tag,visit.presence,visit.status,visit.hold),{tag,visit});
      await back();await readStarted(tag);
      let pending=null;
      if(visit.hold){
        await page.waitForFunction(()=>typeof window.appApiClearAuthority.release==="function");
        pending=await observe();
        const pendingAudit=await getAudit();
        check(!pendingAudit.parsed.some(r=>r.tag===tag)&&pendingAudit.pending&&
          pendingAudit.reads.some(r=>r.tag===tag&&r.held&&r.snapshot.has_api_key===false&&r.status===200),
          "Expected false response is not yet delivered/parsed");
        check(draftClear(pending)&&pending.method===lastMethod,
          "Pending GET must retain last-known true and local clear draft, not speculate");
        await page.evaluate(()=>window.appApiClearAuthority.release());
      }
      await parsed(tag);await frames();
      const after=await observe(),evidence=await getAudit();
      const read=evidence.reads.filter(r=>r.tag===tag),consumed=evidence.parsed.filter(r=>r.tag===tag);
      check(read.length===1&&consumed.length===1&&consumed[0].id===read[0].id&&consumed[0].status===visit.status&&
        consumed[0].kind===(visit.status===200?"json":"text")&&read[0].route==="#/settings"&&consumed[0].route==="#/settings"&&read[0].snapshot.has_api_key===visit.presence&&
        read[0].snapshot.enabled===false&&read[0].snapshot.auth_required===false&&!evidence.pending,
        "GET ownership or consumption not exactly verified");
      if(visit.status===200){lastPresence=visit.presence;lastMethod="X-Api-Key";if(!lastPresence)clearExpected=false}
      // The saved.has_api_key-dependent live placeholder and independently
      // changed untouched auth method prove the accepted public snapshot.
      check(after.presence===lastPresence&&after.method===lastMethod&&closed(after),
        "Expected confirmed snapshot not actually published (or failed read did publish): "+JSON.stringify({visit,after,lastPresence,lastMethod}));
      const wanted=lastPresence?(clearExpected?draftClear(after):cleanPresent(after)):cleanAbsent(after);
      visits.push({tag,visit,pending,after,wanted,consumed,read});
    }
    let cancelled=null;
    if(test.cancelControl){
      check(await cancelClear.isVisible(),"Same/failed true must keep local cancel immediately reachable");
      await cancelClear.click();cancelled=await observe();
      check(cleanPresent(cancelled)&&cancelled.method===lastMethod,"Explicit local cancel should restore ordinary confirmed-present state");
    }
    const final=await getAudit(),c=final.clicks;
    const safe=final.blocked.length===0&&c.clearClicks===(test.clear?1:0)&&c.cancelClearClicks===(test.cancelControl?1:0)&&
      c.forbiddenClicks.length===0&&c.keyInputEvents===0&&c.clipboardAttempts===0&&c.openAttempts===0&&c.fileAttempts===0&&
      final.reads.length===test.visits.length+1&&final.parsed.length===test.visits.length+1&&
      final.reads.every(r=>Object.keys(r.snapshot).sort().join("|")==="auth_method|auth_required|enabled|has_api_key"&&
        r.snapshot.enabled===false&&r.snapshot.auth_required===false&&r.route==="#/settings")&&final.parsed.every(r=>r.route==="#/settings")&&
      transport.length===boundary.transport&&popups.length===boundary.popups&&downloads.length===boundary.downloads&&pickers.length===boundary.pickers&&
      pageErrors.length===boundary.pageErrors&&consoleErrors.length===boundary.consoleErrors&&httpErrors.length===boundary.httpErrors;
    check(safe,"Fixture attempted prohibited action, failed to consume exact fake GET, or actual transport/error occurred");
    records.push({tag:test.tag,initial,drafted,visits,cancelled,final,safe,pass:safe&&visits.every(v=>v.wanted)});
  }
  const totals={cases:records.length,localClearClicks:records.reduce((n,r)=>n+r.final.clicks.clearClicks,0),
    localCancelClearClicks:records.reduce((n,r)=>n+r.final.clicks.cancelClearClicks,0),
    forbiddenClicks:records.reduce((n,r)=>n+r.final.clicks.forbiddenClicks.length,0),
    keyInputEvents:records.reduce((n,r)=>n+r.final.clicks.keyInputEvents,0),
    writesBlocked:records.reduce((n,r)=>n+r.final.blocked.length,0),
    consumedReads:records.reduce((n,r)=>n+r.final.parsed.length,0)};
  const safeTotals=records.length===7&&totals.localClearClicks===6&&totals.localCancelClearClicks===2&&
    totals.forbiddenClicks===0&&totals.keyInputEvents===0&&totals.writesBlocked===0&&totals.consumedReads===16&&
    [transport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0);
  const summary={passed:safeTotals&&records.every(r=>r.pass),tests:records.length,accepted:records.filter(r=>r.pass).length,
    totals,records,transport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors,realKeys:0,realWrites:0};
  console.log("SYNTHETIC APP API CLEAR AUTHORITY",JSON.stringify(summary));
  // Return all actual records to the strict runner, including failing fixtures.
  return summary;
}
