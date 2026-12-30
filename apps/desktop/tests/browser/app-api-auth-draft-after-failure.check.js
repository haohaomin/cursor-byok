// Ordinary App API auth draft after an ACTIVE failed synthetic submission.
// Exact fake non-key PUT503 only. No actual credentials/API, service always closed.
async page => {
  const check=(ok,why)=>{if(!ok)throw Error(why)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Synthetic loopback fixture required");
  const endpoint="/__byok-api__/api/settings/app-api";
  const errorText="Fictional App API authentication preference save refused";
  const actualTransport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[];
  page.on("popup",p=>{popups.push(true);void p.close().catch(()=>{})});
  page.on("download",d=>{downloads.push(true);void d.cancel().catch(()=>{})});
  page.on("filechooser",()=>pickers.push(true));
  page.on("pageerror",e=>pageErrors.push(String(e)));
  page.on("console",m=>{if(m.type()==="error")consoleErrors.push(m.text())});
  page.on("response",r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])});
  // No actual API transport, even for the one allowed in-page mock PUT.
  await page.route("**/*",route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    if(m!=="GET"||u.origin!==origin||u.pathname==="/__byok-api__/api"||u.pathname.startsWith("/__byok-api__/api/")||
      u.pathname==="/api"||u.pathname.startsWith("/api/")){
      actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  });
  await page.addInitScript(()=>{
    const b=window.appApiAuthFailureBoundary={allowNew:false,methodOpenClicks:0,methodChoiceClicks:0,saveClicks:0,authEditClicks:0,
      failureConsumed:false,forbiddenClicks:[],keyInputEvents:0,clipboardAttempts:0,openAttempts:0,fileAttempts:0};
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardAttempts++;throw Error("Fixture prohibits clipboard")},
      async writeText(){b.clipboardAttempts++;throw Error("Fixture prohibits clipboard")},
      async read(){b.clipboardAttempts++;throw Error("Fixture prohibits clipboard")},
      async write(){b.clipboardAttempts++;throw Error("Fixture prohibits clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"]){
      Object.defineProperty(window,name,{configurable:true,value:async()=>{b.fileAttempts++;throw Error("Fixture prohibits pickers")}});
    }
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){
      if(this.type==="file"){b.fileAttempts++;return}
      return nativeClick.apply(this,args);
    };
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.fileAttempts++;return}
      return nativePicker.apply(this,args);
    };
    const isAppCard=el=>el?.querySelector(":scope > header > :first-child")?.textContent?.trim()==="应用 API";
    const reject=e=>{e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const target=e.target instanceof Element?e.target:null;
      if(!target)return;
      if(target.closest("input[type=file]")){b.fileAttempts++;reject(e);return}
      // The method option is portaled. It must belong to the genuine App API trigger's
      // current controlled listbox, not any other Settings dropdown.
      const option=target.closest("[role=option]");
      const trigger=document.querySelector('button[aria-label="应用 API 验证方式"]');
      const menu=trigger?.getAttribute("aria-controls");
      const controlled=menu?document.getElementById(menu):null;
      if(option&&controlled?.contains(option)){
        if(option.textContent?.trim()==="X-Api-Key"&&b.methodOpenClicks===1&&b.methodChoiceClicks===0&&b.saveClicks===0){
          b.methodChoiceClicks++;return;
        }
        b.forbiddenClicks.push("method-option");reject(e);return;
      }
      const card=target.closest("section");
      if(!isAppCard(card))return;
      const control=target.closest("button,a,input,[role=switch],[role=button]");
      if(!control)return;
      const label=control.getAttribute("aria-label")??control.textContent?.trim();
      if(label==="应用 API 验证方式"&&b.methodOpenClicks===0&&b.saveClicks===0){
        b.methodOpenClicks++;return;
      }
      if(label==="保存"&&b.methodChoiceClicks===1&&b.saveClicks===0&&b.authEditClicks===0){
        b.saveClicks++;return;
      }
      if(label==="要求密钥验证"&&b.allowNew&&b.failureConsumed&&b.saveClicks===1&&b.authEditClicks===0&&control.getAttribute("aria-checked")==="false"){
        // This is only a LOCAL draft change, while master service switch stays off.
        b.authEditClicks++;return;
      }
      // No master enable, key edit/reveal/generate/clear/copy, or second Save.
      b.forbiddenClicks.push([control.tagName,control.getAttribute("role")??"control"]);
      reject(e);
    },true);
    document.addEventListener("input",e=>{
      const target=e.target;
      if(target instanceof HTMLInputElement&&isAppCard(target.closest("section"))){
        b.keyInputEvents++;reject(e);
      }
    },true);
    document.addEventListener("keydown",e=>{
      const target=e.target instanceof Element?e.target:null;
      if(!target||!(e.key==="Enter"||e.key===" "))return;
      // This fixture uses pointer activation only for its three authorized
      // draft/submit controls; never trigger another control from keyboard.
      const card=target.closest("section"),trigger=document.querySelector('button[aria-label="应用 API 验证方式"]');
      const menu=trigger?.getAttribute("aria-controls"),controlled=menu?document.getElementById(menu):null;
      if(isAppCard(card)||controlled?.contains(target)){b.forbiddenClicks.push("keyboard-activation");reject(e)}
    },true);
  });
  const cases=[
    {tag:"active-refused-no-new-edit",newEdit:false},
    {tag:"active-refused-then-required-draft",newEdit:true},
  ];
  const records=[];
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  for(const test of cases){
    const entry=new URL("/__byok-api__/tests/browser/connection-settings.html",origin);
    entry.searchParams.set("appApiOrdinaryAfterFailure",test.tag);entry.hash="/";
    await page.setViewportSize({width:1100,height:860});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
    await page.getByRole("link",{name:"系统设置",exact:true}).waitFor();
    await page.evaluate(({endpoint,errorText,newEdit})=>{
      if(!window.connectionSettingsFixture||"__TAURI_INTERNALS__" in window||location.hash!=="#/")throw Error("Synthetic connection-settings demo on Overview only");
      const fake=window.fetch,b=window.appApiAuthFailureBoundary;
      b.allowNew=newEdit;
      // No key at all; every simulated confirmed state stays closed.
      const saved={enabled:false,auth_required:false,auth_method:"bearer",has_api_key:false};
      const f=window.appApiAuthFailure={saved,phase:"initial",reads:[],writes:[],parsed:[],blocked:[]};
      const reply=(body,status,record,kind)=>{
        const res=Response.json(body,{status});
        for(const reader of ["json","text"]){
          const parse=res[reader].bind(res);
          res[reader]=async()=>{
            const v=await parse();
            f.parsed.push({kind,id:record.id,tag:record.tag,status,reader,route:location.hash});
            if(kind==="write"&&status===503&&reader==="text")b.failureConsumed=true;
            return v;
          };
        }
        return res;
      };
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin===location.origin&&u.pathname===endpoint&&!u.search&&method==="PUT"){
          // Only the one exact fixture failure is handled. It never reaches fallback.
          let body=null;
          try{body=JSON.parse(String(init?.body??""))}catch{}
          const exact=body&&Object.keys(body).sort().join("|")==="auth_method|auth_required|enabled"&&
            body.enabled===false&&body.auth_required===false&&body.auth_method==="x_api_key";
          if(!exact||f.writes.length!==0||b.saveClicks!==1||b.authEditClicks!==0||location.hash!=="#/settings"){
            f.blocked.push(["PUT","invalid-closed-synthetic-submission"]);return Response.json({message:"Blocked by synthetic fixture"},{status:403});
          }
          // Record only noncredential abstract settings; never raw body.
          const record={id:f.writes.length+1,tag:"explicit-first-submit",status:503,route:location.hash,
            enabledOff:body.enabled===false,authOff:body.auth_required===false,method:body.auth_method,hasNoApiKeyField:!Object.hasOwn(body,"api_key")};
          f.writes.push(record);
          // Deliberate failure: saved confirmed snapshot is NEVER changed.
          return reply({message:errorText},503,record,"write");
        }
        if(u.origin!==location.origin||method!=="GET"||!u.pathname.startsWith("/__byok-api__/api/")||
          /\/(?:discover|test|export|import|open-external-url|actions)(?:\/|$)/u.test(u.pathname)){
          f.blocked.push([method,"forbidden-operation"]);return Response.json({message:"Synthetic fixture rejects operation"},{status:403});
        }
        // Avoid unrelated automatic Commit locale write.
        if(u.pathname==="/__byok-api__/api/settings/commit")return Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:"zh-CN",default_prompt:"FIXTURE ONLY"});
        if(u.pathname!==endpoint)return fake(input,init);
        if(u.search){f.blocked.push(["GET","unexpected-query"]);return Response.json({message:"Blocked query"},{status:403})}
        const record={id:f.reads.length+1,tag:f.phase,status:200,route:location.hash,snapshot:{...saved}};
        f.reads.push(record);
        return reply({...saved},200,record,"read");
      };
      f.prepareReturn=()=>{
        if(location.hash!=="#/"||!b.failureConsumed)throw Error("Expected observed active failure before navigating");
        f.phase="return";
      };
    },{endpoint,errorText,newEdit:test.newEdit});
    const card=page.getByText("应用 API",{exact:true}).locator("xpath=ancestor::section[1]");
    const key=card.locator('input[aria-label="应用 API 密钥"]');
    const method=card.getByRole("button",{name:"应用 API 验证方式",exact:true});
    const service=card.getByRole("switch",{name:"开启应用 API",exact:true});
    const auth=card.getByRole("switch",{name:"要求密钥验证",exact:true});
    const save=card.getByRole("button",{name:"保存",exact:true});
    const nav=async(name,hash)=>{await page.getByRole("link",{name,exact:true}).click();await page.waitForURL(u=>u.hash===hash)};
    const audit=()=>page.evaluate(()=>{
      const f=window.appApiAuthFailure,b=window.appApiAuthFailureBoundary;
      return {saved:{...f.saved},reads:f.reads.slice(),writes:f.writes.slice(),parsed:f.parsed.slice(),blocked:f.blocked.slice(),
        clicks:{...b,forbiddenClicks:b.forbiddenClicks.slice()}};
    });
    const waitParsed=(kind,tag)=>page.waitForFunction(({kind,tag})=>window.appApiAuthFailure.parsed.some(r=>r.kind===kind&&r.tag===tag),{kind,tag});
    const observe=async()=>{
      await frames();
      return {method:(await method.locator(":scope > span > span").textContent())?.trim(),
        serviceOff:await service.getAttribute("aria-checked")==="false",authChecked:await auth.getAttribute("aria-checked"),
        keyEmpty:await key.evaluate(el=>el.value===""),keyPassword:await key.getAttribute("type")==="password",
        keyAvailable:await key.isEnabled(),methodAvailable:await method.isEnabled(),authAvailable:await auth.isEnabled(),
        saveEnabled:await save.isEnabled(),route:new URL(page.url()).hash};
    };
    const closed=o=>o.serviceOff&&o.keyEmpty&&o.keyPassword&&o.keyAvailable&&o.methodAvailable&&o.authAvailable;
    const initialClean=o=>closed(o)&&o.method==="Authorization: Bearer"&&o.authChecked==="false"&&!o.saveEnabled;
    await nav("系统设置","#/settings");await card.waitFor();await waitParsed("read","initial");await frames();
    await method.waitFor();
    const initial=await observe();
    check(initialClean(initial),"Initial synthetic closed confirmed settings not accepted");
    await method.click();
    const controlled=await method.getAttribute("aria-controls");
    check(!!controlled&&await method.getAttribute("aria-expanded")==="true","Actual auth method popup not opened");
    const menu=page.locator("[id="+JSON.stringify(controlled)+"]");
    await menu.waitFor();
    await menu.getByRole("option",{name:"X-Api-Key",exact:true}).click();
    const firstDraft=await observe();
    check(closed(firstDraft)&&firstDraft.method==="X-Api-Key"&&firstDraft.authChecked==="false"&&firstDraft.saveEnabled,
      "Explicit unsaved auth-method change not represented");
    // The ONLY submit in this case; exact in-memory handler above always returns 503.
    await save.click();
    await waitParsed("write","explicit-first-submit");
    await page.getByText(errorText,{exact:false}).first().waitFor();
    await save.waitFor();await frames();
    const afterFailure=await observe();
    const failureAudit=await audit();
    check(afterFailure.route==="#/settings"&&closed(afterFailure)&&afterFailure.method==="X-Api-Key"&&afterFailure.authChecked==="false"&&
      afterFailure.saveEnabled&&failureAudit.writes.length===1&&failureAudit.writes[0].status===503&&
      failureAudit.writes[0].enabledOff&&failureAudit.writes[0].authOff&&failureAudit.writes[0].hasNoApiKeyField&&
      failureAudit.parsed.some(r=>r.kind==="write"&&r.status===503&&r.reader==="text"&&r.route==="#/settings")&&
      failureAudit.clicks.failureConsumed&&!failureAudit.blocked.length,"Active fake failure must keep immediate retry draft");
    let editedAfterFailed=afterFailure;
    if(test.newEdit){
      await auth.click(); // Ordinary unsaved, local only. No second Save.
      editedAfterFailed=await observe();
      check(closed(editedAfterFailed)&&editedAfterFailed.method==="X-Api-Key"&&editedAfterFailed.authChecked==="true"&&editedAfterFailed.saveEnabled,
        "New explicit ordinary auth_required draft not represented while old failure is displayed");
    }
    check((await audit()).writes.length===1,"Unsubmitted local later edit sent a write");
    await nav("数据概览","#/");await card.waitFor({state:"hidden"});await page.waitForTimeout(700);
    await page.evaluate(()=>window.appApiAuthFailure.prepareReturn());
    await nav("系统设置","#/settings");await card.waitFor();await waitParsed("read","return");await frames();
    const returned=await observe(),final=await audit(),c=final.clicks;
    const readsOk=final.reads.length===2&&final.parsed.filter(r=>r.kind==="read").length===2&&
      ["initial","return"].every(tag=>{
        const read=final.reads.find(r=>r.tag===tag);
        return read?.route==="#/settings"&&read.status===200&&read.snapshot.enabled===false&&read.snapshot.auth_required===false&&
          read.snapshot.auth_method==="bearer"&&read.snapshot.has_api_key===false&&
          final.parsed.some(r=>r.kind==="read"&&r.tag===tag&&r.id===read.id&&r.status===200&&r.reader==="json"&&r.route==="#/settings");
      });
    const safe=readsOk&&final.saved.enabled===false&&final.saved.auth_required===false&&final.saved.auth_method==="bearer"&&final.saved.has_api_key===false&&
      final.writes.length===1&&final.parsed.filter(r=>r.kind==="write").length===1&&c.methodOpenClicks===1&&c.methodChoiceClicks===1&&
      c.saveClicks===1&&c.authEditClicks===(test.newEdit?1:0)&&c.failureConsumed&&c.forbiddenClicks.length===0&&c.keyInputEvents===0&&
      c.clipboardAttempts===0&&c.openAttempts===0&&c.fileAttempts===0&&final.blocked.length===0;
    check(safe,"Synthetic ownership, read/receipt consumption, closed service or safety gate invalid");
    // A returned confirmed read must retire the failed-submitted method in BOTH cases.
    // Only the independently authored later required draft is ordinary and must survive.
    const methodRetired=returned.route==="#/settings"&&closed(returned)&&returned.method==="Authorization: Bearer";
    const ordinaryRetained=returned.authChecked===(test.newEdit?"true":"false")&&returned.saveEnabled===test.newEdit;
    records.push({tag:test.tag,initial,firstDraft,afterFailure,editedAfterFailed,returned,methodRetired,ordinaryRetained,final,pass:methodRetired&&ordinaryRetained&&safe});
  }
  const totals={cases:records.length,mockPut503:records.reduce((n,r)=>n+r.final.writes.length,0),
    consumedGets:records.reduce((n,r)=>n+r.final.parsed.filter(x=>x.kind==="read").length,0),
    newOrdinaryAuthEdits:records.reduce((n,r)=>n+r.final.clicks.authEditClicks,0),
    keyInputEvents:records.reduce((n,r)=>n+r.final.clicks.keyInputEvents,0),
    forbiddenClicks:records.reduce((n,r)=>n+r.final.clicks.forbiddenClicks.length,0)};
  const safe=totals.cases===2&&totals.mockPut503===2&&totals.consumedGets===4&&totals.newOrdinaryAuthEdits===1&&
    totals.keyInputEvents===0&&totals.forbiddenClicks===0&&
    [actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0);
  const summary={passed:safe&&records.every(r=>r.pass),tests:records.length,accepted:records.filter(r=>r.pass).length,
    records,totals,actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors,realKeys:0,realWrites:0};
  console.log("SYNTHETIC APP API ORDINARY AFTER FAILED SUBMIT",JSON.stringify(summary));
  // Product RED is retained as full records; actual harness violations throw above.
  return summary;
}
