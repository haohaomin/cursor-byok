async page => {
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const origin = new URL(page.url()).origin;
  const root = "/__byok-api__/api", endpoint = root + "/settings/cursor-prompts";
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), "Only an isolated synthetic loopback browser");
  const title = "Cursor 模式提示词";
  const failureText = "Synthetic retained prompt save refused";
  // Fictional strings only. No real prompt, path, key, provider or enable request.
  const A0 = "FIXTURE_DOC_AGENT_OLD", A1 = "FIXTURE_DOC_AGENT_LOCAL",
    AR = "FIXTURE_DOC_AGENT_REMOTE", B0 = "FIXTURE_DOC_ASK_OLD",
    BR = "FIXTURE_DOC_ASK_REMOTE", C0 = "FIXTURE_DOC_COMMON_OLD",
    C1 = "FIXTURE_DOC_COMMON_LOCAL", P0 = "FIXTURE_DOC_PLAN_CONTROL";
  const snapshot = (common = C0, modes = {agent:A0, ask:B0, plan:P0}) =>
    ({enabled:false, common_prefix:common, modes:{...modes}});
  const clone = x => structuredClone(x);
  const setDoc = (s, doc, op, value) => {
    const next = clone(s);
    if(doc === "common") next.common_prefix = value;
    else if(op === "restore") delete next.modes[doc];
    else next.modes[doc] = value;
    return next;
  };
  const scenarios = [
    {id:"local-agent-remote-ask-replace", local:"agent", input:A1, remote:"ask", remoteOp:"fill", remoteValue:BR},
    {id:"local-common-remote-agent-replace", local:"common", input:C1, remote:"agent", remoteOp:"fill", remoteValue:AR},
    {id:"local-agent-remote-ask-restore", local:"agent", input:A1, remote:"ask", remoteOp:"restore"},
    // New explicit empty override is distinct from an absent key/default template.
    {id:"local-agent-remote-ask-new-empty", local:"agent", input:A1, remote:"ask", remoteOp:"fill", remoteValue:"", initial:snapshot(C0,{agent:A0,plan:P0})},
    {id:"local-agent-restore-remote-ask", local:"agent", localOp:"restore", remote:"ask", remoteOp:"fill", remoteValue:BR},
    {id:"local-agent-empty-remote-ask", local:"agent", input:"", remote:"ask", remoteOp:"fill", remoteValue:BR},
    {id:"unchanged-remote-control", local:"agent", input:A1, remote:"ask", unchanged:true},
    // No ordinary Save is needed here: confirmed remote data converges to the local draft.
    {id:"same-document-convergence-control", local:"agent", input:A1, remote:"agent", remoteOp:"fill", remoteValue:A1, noSave:true},
  ].map(c => {
    const initial=clone(c.initial ?? snapshot());
    const op=c.localOp ?? "fill";
    const stale=setDoc(initial,c.local,op,c.input);
    const remote=c.unchanged?clone(initial):setDoc(initial,c.remote,c.remoteOp,c.remoteValue);
    const merged=setDoc(remote,c.local,op,c.input);
    return {...c,initial,stale,remote,remoteDoc:c.remote,merged,op,expectSubmit:!c.noSave,
      core:!c.unchanged&&!c.noSave,docs:[...new Set([c.local,c.remote,"plan"])]};
  });
  const actualTransport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[],records=[];
  const popup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const download=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const picker=()=>pickers.push(true);
  const pageError=()=>pageErrors.push(true);
  const consoleError=m=>{if(m.type()==="error")consoleErrors.push(true)};
  const responseError=r=>{if(r.status()>=400)httpErrors.push(r.status())};
  page.on("popup",popup);page.on("download",download);page.on("filechooser",picker);
  page.on("pageerror",pageError);page.on("console",consoleError);page.on("response",responseError);
  const guard=async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==origin||req.method()!=="GET"||u.pathname===root||u.pathname.startsWith(root+"/")||
       u.pathname==="/api"||u.pathname.startsWith("/api/")){
      actualTransport.push({method:req.method(),kind:u.origin!==origin?"external":"actual-api-or-write"});
      return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.route("**/*",guard);
  await page.addInitScript(()=>{
    const b=window.promptRebaseBoundary={open:0,clipboard:0,picker:0};
    window.open=()=>{b.open++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async read(){b.clipboard++;throw Error("Fixture prohibits clipboard")},
      async write(){b.clipboard++;throw Error("Fixture prohibits clipboard")},
      async readText(){b.clipboard++;throw Error("Fixture prohibits clipboard")},
      async writeText(){b.clipboard++;throw Error("Fixture prohibits clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"]){
      Object.defineProperty(window,name,{configurable:true,value:async()=>{b.picker++;throw Error("Fixture prohibits picker")}});
    }
    const oldClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){
      if(this.type==="file"){b.picker++;return}
      return oldClick.apply(this,args);
    };
    const oldPicker=HTMLInputElement.prototype.showPicker;
    if(typeof oldPicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.picker++;return}
      return oldPicker.apply(this,args);
    };
  });
  const frames=()=>page.evaluate(async()=>{
    await document.fonts.ready;
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  });
  const counts=()=>[actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].map(x=>x.length);
  const equalCounts=(a,b)=>a.every((x,i)=>x===b[i]);
  try{
    for(const c of scenarios){
      const startCounts=counts();
      const entry=new URL("/__byok-api__/tests/browser/cursor-prompts.html",origin);
      entry.searchParams.set("locale","zh-CN");entry.searchParams.set("ordinaryPromptRebase",c.id);entry.hash="/";
      await page.setViewportSize({width:1100,height:900});
      await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:60000});
      await page.waitForFunction(()=>!!window.promptFixture,null,{timeout:60000});
      await page.getByRole("link",{name:"系统设置",exact:true}).waitFor({timeout:60000});
      await page.evaluate(({root,endpoint,c,title,failureText})=>{
        if(!window.promptFixture||"__TAURI_INTERNALS__" in window||location.hash!=="#/")throw Error("Expected closed web demo");
        const prior=window.fetch.bind(window), demo=window.promptFixture;
        const modes=["agent","ask","plan","debug","multitask","subagent","compaction"];
        const defaults=structuredClone(demo.defaults);
        if(Object.keys(defaults).sort().join("|")!==modes.slice().sort().join("|"))throw Error("Unexpected synthetic prompt fixture defaults");
        // Compare exact closed settings including absence versus present empty overrides.
        const valid=s=>s!==null&&typeof s==="object"&&!Array.isArray(s)&&
          Object.keys(s).sort().join("|")==="common_prefix|enabled|modes"&&s.enabled===false&&
          typeof s.common_prefix==="string"&&s.modes!==null&&typeof s.modes==="object"&&
          !Array.isArray(s.modes)&&Object.keys(s.modes).every(k=>modes.includes(k)&&typeof s.modes[k]==="string");
        const same=(a,b)=>valid(a)&&valid(b)&&a.common_prefix===b.common_prefix&&
          Object.keys(a.modes).sort().join("|")===Object.keys(b.modes).sort().join("|")&&
          Object.keys(a.modes).every(k=>a.modes[k]===b.modes[k]);
        if(![c.initial,c.stale,c.remote,c.merged].every(valid))throw Error("Closed fixture snapshot malformed");
        const a=window.promptRebaseAudit={saved:structuredClone(c.initial),phase:"initial",generation:1,
          reads:[],parsed:[],writes:[],denied:[],holdNext:false,release:null,armed:false,
          clicks:{open:0,submit:0,cancel:0,restore:0,menu:0,option:0,input:0,enable:0,forbidden:0}};
        const blocked=(m,kind)=>{
          a.denied.push({method:m,kind});
          return Response.json({message:"Synthetic fixture prohibits this operation"},{status:403});
        };
        const reject=e=>{a.clicks.forbidden++;e.preventDefault();e.stopImmediatePropagation()};
        const dialogOf=el=>{
          const d=el?.closest('[role="dialog"]');
          return d?.querySelector(":scope > header")?.textContent?.trim()===title?d:null;
        };
        const currentTrigger=()=>{
          const ds=[...document.querySelectorAll('[role="dialog"]')];
          const owner=ds.find(d=>dialogOf(d)===d&&d.getClientRects().length>0);
          return owner?.querySelector('button[aria-label="提示词文档"]');
        };
        const controlledMenu=()=>{
          const trigger=currentTrigger(),id=trigger?.getAttribute("aria-controls");
          return id&&trigger.getAttribute("aria-expanded")==="true"?document.getElementById(id):null;
        };
        const earlyLocal=()=>a.phase==="open"&&a.generation===1;
        document.addEventListener("click",e=>{
          const el=e.target instanceof Element?e.target:null;
          if(!el)return;
          if(el.closest('input[type="file"]')){window.promptRebaseBoundary.picker++;reject(e);return}
          const button=el.closest("button");
          const option=el.closest('[role="option"]'),menu=controlledMenu();
          if(option&&menu?.contains(option)){
            const text=option.textContent?.trim();
            if(text==="公共前缀"||modes.some(x=>text===x+"/prompt.md")){a.clicks.option++;return}
            reject(e);return;
          }
          if(!button)return;
          const d=dialogOf(button);
          if(d){
            const name=button.getAttribute("aria-label"),label=button.textContent?.trim();
            if(name==="启用提示词自定义注入"){a.clicks.enable++;reject(e);return}
            if(name==="提示词文档"){a.clicks.menu++;return}
            if(label==="恢复当前文档默认值"&&c.op==="restore"&&earlyLocal()&&a.clicks.restore===0){
              a.clicks.restore++;return;
            }
            if(label==="保存"&&c.expectSubmit&&a.phase==="return"&&a.armed&&a.clicks.submit===0){
              a.clicks.submit++;return;
            }
            if(label==="取消"&&["return","fresh"].includes(a.phase)){
              a.clicks.cancel++;return;
            }
            reject(e);return;
          }
          const card=button.closest("section");
          if(card?.querySelector(":scope > header > div")?.textContent?.trim()===title){
            if(button.textContent?.trim()==="编辑提示词"&&["open","fresh"].includes(a.phase)){a.clicks.open++;return}
            reject(e);
          }
        },true);
        document.addEventListener("input",e=>{
          const el=e.target;
          if(!(el instanceof HTMLTextAreaElement)||!dialogOf(el))return;
          if(el.getAttribute("aria-label")==="模式提示词内容"&&c.op==="fill"&&earlyLocal()&&el.value===c.input){
            a.clicks.input++;return;
          }
          reject(e);
        },true);
        document.addEventListener("keydown",e=>{
          const el=e.target instanceof Element?e.target:null;
          if(!el||!(e.key==="Enter"||e.key===" "))return;
          // All fixture button/option actions are direct pointer activation only.
          if((dialogOf(el)&&el.closest("button"))||controlledMenu()?.contains(el))reject(e);
        },true);
        a.startOpen=()=>{
          if(location.hash!=="#/settings"||a.phase!=="initial"||!a.parsed.some(x=>x.kind==="read"&&x.phase==="initial"))
            throw Error("Initial confirmed read missing");
          a.phase="open";
        };
        a.startReturn=()=>{
          if(location.hash!=="#/"||a.phase!=="open"||a.generation!==1||a.writes.length!==0||
             !a.parsed.some(x=>x.kind==="read"&&x.phase==="open"))throw Error("Expected retained unsubmitted visit before fake remote publication");
          a.saved=structuredClone(c.remote);a.generation=2;a.phase="return";a.holdNext=true;
        };
        a.arm=()=>{
          if(location.hash!=="#/settings"||a.phase!=="return"||a.release!==null||!c.expectSubmit||
             a.writes.length||!a.parsed.some(x=>x.kind==="read"&&x.phase==="return"&&x.remoteMatch)||
             !same(a.saved,c.remote))throw Error("Synthetic submit not qualified after confirmed return");
          a.armed=true;
        };
        a.startFresh=()=>{
          if(location.hash!=="#/settings"||a.phase!=="return"||a.clicks.cancel!==1)throw Error("Expected explicit Cancel before fresh read");
          a.phase="fresh";
        };
        const reply=(body,status,record,kind)=>{
          const response=Response.json(body,{status});
          for(const reader of ["json","text"]){
            const parse=response[reader].bind(response);
            response[reader]=async()=>{
              const value=await parse();
              a.parsed.push({kind,id:record.id,phase:record.phase,generation:record.generation,
                route:location.hash,reader,status,remoteMatch:kind==="read"&&reader==="json"&&same(value.settings,c.remote)});
              return value;
            };
          }
          return response;
        };
        window.fetch=(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
          const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(u.origin===location.origin&&u.pathname===endpoint&&!u.search&&method==="PUT"){
            let body=null;
            try{body=JSON.parse(String(init?.body??""))}catch{}
            const staleMatch=same(body,c.stale),mergedMatch=same(body,c.merged);
            if(!c.expectSubmit||!a.armed||a.clicks.submit!==1||a.writes.length!==0||
               a.phase!=="return"||location.hash!=="#/settings"||!valid(body)||(!staleMatch&&!mergedMatch)||
               !same(a.saved,c.remote))return Promise.resolve(blocked("PUT","unknown-or-unqualified-closed-body"));
            const hasDoc=(s,doc)=>doc==="common"||Object.hasOwn(s.modes,doc);
            const getDoc=(s,doc)=>doc==="common"?s.common_prefix:s.modes[doc];
            const docEq=(x,y,doc)=>hasDoc(x,doc)===hasDoc(y,doc)&&getDoc(x,doc)===getDoc(y,doc);
            const record={id:a.writes.length+1,phase:a.phase,generation:a.generation,status:503,route:location.hash,
              closed:body.enabled===false,localIntentPreserved:docEq(body,c.merged,c.local),
              exactStaleDraft:staleMatch,exactMergedDraft:mergedMatch};
            const remoteDoc=c.remoteDoc;
            record.untouchedRemoteMatch=docEq(body,c.remote,remoteDoc);
            record.untouchedRemoteWasOld=docEq(body,c.initial,remoteDoc);
            record.remoteDocumentPresence=hasDoc(body,remoteDoc);
            record.remoteDocumentEmpty=getDoc(body,remoteDoc)==="";
            record.localDocumentPresence=hasDoc(body,c.local);
            record.localDocumentEmpty=getDoc(body,c.local)==="";
            a.writes.push(record);a.armed=false;
            // Never confirm or change saved state. Every allowed PUT is a fake rejection.
            return Promise.resolve(reply({message:failureText},503,record,"write"));
          }
          if(u.origin!==location.origin||method!=="GET"||!u.pathname.startsWith(root+"/")||
             /\/(?:discover|test|export|import|open-external-url|actions)(?:\/|$)/u.test(u.pathname))
            return Promise.resolve(blocked(method,"forbidden-operation-or-transport"));
          if(u.pathname===endpoint){
            if(u.search||location.hash!=="#/settings")return Promise.resolve(blocked("GET","unexpected-prompt-read-route"));
            const snap=structuredClone(a.saved),record={id:a.reads.length+1,phase:a.phase,generation:a.generation,
              route:location.hash,remoteMatch:same(snap,c.remote),closed:snap.enabled===false};
            a.reads.push(record);
            const response=reply({settings:snap,defaults,max_document_bytes:65536},200,record,"read");
            if(a.holdNext){
              a.holdNext=false;
              if(a.phase!=="return")return Promise.resolve(blocked("GET","unexpected-held-read"));
              return new Promise(resolve=>{a.release=()=>{a.release=null;resolve(response)}});
            }
            return Promise.resolve(response);
          }
          // Prevent unrelated automatic language-default PATCH in this closed fixture.
          if(u.pathname===root+"/settings/commit")return Promise.resolve(Response.json({
            model_id:"",prompt:"FIXTURE ONLY",prompt_locale:"zh-CN",default_prompt:"FIXTURE ONLY"
          }));
          return prior(input,init);
        };
        a.safeReport=()=>({reads:a.reads.slice(),parsed:a.parsed.slice(),writes:a.writes.slice(),
          denied:a.denied.slice(),clicks:{...a.clicks},held:a.release!==null,
          confirmedStillRemote:same(a.saved,c.remote),confirmedClosed:a.saved.enabled===false,
          underlyingDemoWrites:demo.saves.length,boundary:{...window.promptRebaseBoundary}});
      },{root,endpoint,c,title,failureText});
      const card=page.getByText(title,{exact:true}).locator("xpath=ancestor::section[1]");
      const open=card.locator(":scope > header > button");
      const dialog=page.getByRole("dialog",{name:title,exact:true});
      const editor=dialog.getByRole("textbox",{name:"模式提示词内容",exact:true});
      const raw=page.locator('textarea[aria-label="模式提示词内容"]');
      const switcher=dialog.getByRole("switch",{name:"启用提示词自定义注入",exact:true});
      const picker=dialog.getByRole("button",{name:"提示词文档",exact:true});
      const save=dialog.getByRole("button",{name:"保存",exact:true});
      const cancel=dialog.getByRole("button",{name:"取消",exact:true});
      const restore=dialog.getByRole("button",{name:"恢复当前文档默认值",exact:true});
      const audit=()=>page.evaluate(()=>window.promptRebaseAudit.safeReport());
      const waitParsed=(phase,kind="read")=>page.waitForFunction(({phase,kind})=>{
        const a=window.promptRebaseAudit;
        return a.parsed.some(r=>r.phase===phase&&r.kind===kind&&r.route==="#/settings"&&
          r.reader===(kind==="read"?"json":"text")&&r.status===(kind==="read"?200:503));
      },{phase,kind},{timeout:15000});
      const waitLoading=busy=>page.waitForFunction(({title,busy})=>{
        const caption=[...document.querySelectorAll("section > header > div")].find(el=>el.textContent?.trim()===title);
        const control=caption?.nextElementSibling;
        return control instanceof HTMLButtonElement&&control.disabled===busy&&
          control.textContent?.trim()===(busy?"加载中…":"编辑提示词");
      },{title,busy},{timeout:15000});
      const nameOf=doc=>doc==="common"?"公共前缀":doc+"/prompt.md";
      const choose=async doc=>{
        const label=nameOf(doc);
        if((await picker.locator(":scope > span > span").textContent())?.trim()===label)return;
        await picker.click();
        await page.waitForFunction(()=>{
          const trigger=document.querySelector('button[aria-label="提示词文档"]');
          const id=trigger?.getAttribute("aria-controls");
          return trigger?.getAttribute("aria-expanded")==="true"&&!!id&&!!document.getElementById(id);
        });
        const id=await picker.getAttribute("aria-controls");
        check(!!id,"Actual prompt document listbox not expanded");
        await page.locator("[id="+JSON.stringify(id)+"]").getByRole("option",{name:label,exact:true}).click();
        await frames();
        check((await picker.locator(":scope > span > span").textContent())?.trim()===label,"Actual prompt document not selected");
      };
      const observe=async (doc,targets)=>{
        await choose(doc);
        const marker=await dialog.getByText("自定义内容",{exact:true}).isVisible();
        const defaultMarker=await dialog.getByText("默认模板",{exact:true}).isVisible();
        const matches=await editor.evaluate((el,{doc,targets})=>{
          const defaults=window.promptFixture.defaults;
          return Object.fromEntries(Object.entries(targets).map(([name,s])=>{
            const present=doc==="common"||Object.hasOwn(s.modes,doc);
            const expected=doc==="common"?s.common_prefix:present?s.modes[doc]:defaults[doc];
            return [name,{text:el.value===expected,present,empty:el.value===""}];
          }));
        },{doc,targets});
        const observed={doc,custom:marker,defaultTemplate:defaultMarker,checks:{}};
        for(const [name,result] of Object.entries(matches))
          observed.checks[name]={matches:result.text&&(result.present?marker&&!defaultMarker:defaultMarker&&!marker),
            empty:result.empty};
        return observed;
      };
      const closed=async()=>await switcher.getAttribute("aria-checked")==="false";
      await page.getByRole("link",{name:"系统设置",exact:true}).click();
      await page.waitForURL(u=>u.hash==="#/settings");await card.waitFor();
      await waitParsed("initial");await waitLoading(false);
      await page.evaluate(()=>window.promptRebaseAudit.startOpen());
      await open.click();await dialog.waitFor();await waitParsed("open");await frames();
      check(await closed(),"Fixture must never enable prompt customization");
      const initialDocs=[];
      for(const doc of c.docs)initialDocs.push(await observe(doc,{initial:c.initial}));
      check(initialDocs.every(x=>x.checks.initial.matches),"Initial fictional closed prompt data not accepted");
      await choose(c.local);
      if(c.op==="restore")await restore.click();
      else await editor.fill(c.input);
      await frames();
      const before=[];
      for(const doc of c.docs)before.push(await observe(doc,{stale:c.stale}));
      check(before.every(x=>x.checks.stale.matches)&&await closed(),"Actual local choice or untouched documents did not match before departure");
      check((await audit()).writes.length===0,"Unsubmitted local draft dispatched a write");
      // Use real browser history, not background navigation hidden by an ordinary Modal.
      await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/");
      await dialog.waitFor({state:"hidden"});await page.waitForTimeout(700);
      check(!await dialog.isVisible()&&await raw.count()===0&&new URL(page.url()).hash==="#/","Incomplete cached Activity departure");
      await page.evaluate(()=>window.promptRebaseAudit.startReturn());
      await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/settings");await dialog.waitFor();
      await page.waitForFunction(()=>{
        const a=window.promptRebaseAudit;
        return typeof a.release==="function"&&a.reads.filter(x=>x.phase==="return").length===1&&
          a.reads.some(x=>x.phase==="return"&&x.generation===2&&x.route==="#/settings"&&x.remoteMatch&&x.closed)&&
          !a.parsed.some(x=>x.phase==="return");
      },null,{timeout:15000});
      // Read raw opener disabled/text only while the active modal makes its background inert.
      await waitLoading(true);
      const held=await audit();
      check(held.held&&!held.parsed.some(x=>x.phase==="return")&&held.writes.length===0&&await closed(),"Return GET is not genuinely unresolved");
      await page.evaluate(()=>window.promptRebaseAudit.release());
      await waitParsed("return");await waitLoading(false);await frames();
      const accepted=await audit();
      const returnRead=accepted.reads.filter(r=>r.phase==="return");
      const returnParsed=accepted.parsed.filter(r=>r.phase==="return");
      const actualAccepted=returnRead.length===1&&returnParsed.length===1&&
        returnParsed[0].kind==="read"&&returnParsed[0].id===returnRead[0].id&&
        returnParsed[0].generation===2&&returnParsed[0].status===200&&returnParsed[0].reader==="json"&&
        returnParsed[0].route==="#/settings"&&returnParsed[0].remoteMatch&&
        accepted.confirmedStillRemote&&!accepted.held&&accepted.writes.length===0;
      check(actualAccepted&&await closed(),"No genuine owned closed return GET; cannot judge rebasing");
      const after=[];
      for(const doc of c.docs)after.push(await observe(doc,{merged:c.merged,stale:c.stale}));
      const localAfter=after.find(x=>x.doc===c.local);
      const untouchedAfter=after.filter(x=>x.doc!==c.local);
      const uiLocal=localAfter?.checks.merged.matches===true;
      const uiUntouched=untouchedAfter.every(x=>x.checks.merged.matches);
      check(await closed(),"Prompt customization no longer shown as disabled");
      let receipt=null,failed=false,postFailureLocal=null;
      if(c.expectSubmit){
        check(await save.isEnabled(),"Nonconflicting fixture should allow the ordinary explicit Save");
        await page.evaluate(()=>window.promptRebaseAudit.arm());
        await save.click();
        await waitParsed("return","write");
        await page.getByRole("status").filter({hasText:failureText}).waitFor({timeout:15000});
        await save.waitFor();await frames();
        const f=await audit();
        check(f.writes.length===1&&f.writes[0].status===503&&f.writes[0].closed&&f.confirmedStillRemote&&
          f.parsed.filter(r=>r.kind==="write").length===1&&await dialog.isVisible()&&await closed(),
          "Not an isolated, consumed, rejected synthetic Save");
        receipt=f.writes[0];failed=true;
        postFailureLocal=(await observe(c.local,{merged:c.merged})).checks.merged.matches;
        check(await save.isEnabled()&&postFailureLocal,"Rejected fictional Save should retain editable local draft");
      }
      // Explicit cancellation and a new accepted-open GET must see the still-unchanged remote data.
      await cancel.click();await dialog.waitFor({state:"hidden"});
      await page.evaluate(()=>window.promptRebaseAudit.startFresh());
      await open.click();await dialog.waitFor();await waitParsed("fresh");await frames();
      const fresh=[];
      for(const doc of c.docs)fresh.push(await observe(doc,{remote:c.remote}));
      const freshOK=fresh.every(x=>x.checks.remote.matches)&&await closed();
      check(freshOK,"Cancel/reopen must read the actual fictional confirmed settings");
      await cancel.click();await dialog.waitFor({state:"hidden"});
      const final=await audit(),clicks=final.clicks;
      const allReadsConsumed=final.reads.length===final.parsed.filter(x=>x.kind==="read").length&&
        final.reads.every(r=>r.route==="#/settings"&&r.closed&&final.parsed.some(x=>x.kind==="read"&&x.id===r.id&&
          x.phase===r.phase&&x.generation===r.generation&&x.status===200&&x.route==="#/settings"&&x.reader==="json"))&&
        ["initial","open","return","fresh"].every(phase=>final.reads.some(x=>x.phase===phase));
      const safe=allReadsConsumed&&final.confirmedStillRemote&&final.confirmedClosed&&!final.held&&
        final.underlyingDemoWrites===0&&final.denied.length===0&&final.writes.length===(c.expectSubmit?1:0)&&
        clicks.open===2&&clicks.cancel===2&&clicks.submit===(c.expectSubmit?1:0)&&
        clicks.restore===(c.op==="restore"?1:0)&&(c.op==="restore"?clicks.input===0:clicks.input>=1)&&
        clicks.enable===0&&clicks.forbidden===0&&Object.values(final.boundary).every(x=>x===0)&&
        equalCounts(startCounts,counts());
      check(safe,"Fixture safety or actual read/operation ownership failed (not product RED)");
      const staleUntouchedPut=!!(c.core&&actualAccepted&&receipt?.localIntentPreserved&&
        receipt?.exactStaleDraft&&!receipt?.exactMergedDraft&&!receipt?.untouchedRemoteMatch&&receipt?.untouchedRemoteWasOld);
      const passed=actualAccepted&&uiLocal&&uiUntouched&&freshOK&&safe&&
        (c.expectSubmit?failed&&receipt?.exactMergedDraft&&postFailureLocal:receipt===null);
      const record={mode:c.id,core:c.core,actualAccepted,initialDocumentsOK:initialDocs.every(x=>x.checks.initial.matches),
        localBeforeOK:before.every(x=>x.checks.stale.matches),heldRead:true,uiLocal,uiUntouched,
        staleUntouchedPut,fakePut503:c.expectSubmit?1:0,receipt,postFailureLocal,freshOK,
        returnReads:returnRead.length,returnParsed:returnParsed.length,totalGets:final.reads.length,
        actualEnable:0,safe,passed};
      records.push(record);
      const report=JSON.stringify(record);
      check(!report.includes("FIXTURE_DOC_")&&!report.includes("Bundled "),"Do not output prompt text");
      console.log("SYNTHETIC CURSOR MODE PROMPT REBASE",report);
    }
  }finally{
    try{await page.evaluate(()=>window.promptRebaseAudit?.release?.())}catch{}
    await page.unroute("**/*",guard);
    page.off("popup",popup);page.off("download",download);page.off("filechooser",picker);
    page.off("pageerror",pageError);page.off("console",consoleError);page.off("response",responseError);
  }
  const [actualRequests,popupCount,downloadCount,pickerCount,pageErrorCount,consoleErrorCount,httpErrorCount]=counts();
  const summary={passed:records.length===8&&records.every(r=>r.passed)&&
    [actualRequests,popupCount,downloadCount,pickerCount,pageErrorCount,consoleErrorCount,httpErrorCount].every(x=>x===0),
    count:records.length,passedCases:records.filter(r=>r.passed).length,
    reproducedQualifiedStaleUntouchedPutModes:records.filter(r=>r.staleUntouchedPut).map(r=>r.mode),
    fakePut503:records.reduce((n,r)=>n+r.fakePut503,0),records,
    actualRequests,realWrites:0,actualEnable:0,popupCount,downloadCount,pickerCount,pageErrorCount,consoleErrorCount,httpErrorCount,
    syntheticOnly:true};
  check(!JSON.stringify(summary).includes("FIXTURE_DOC_")&&!JSON.stringify(summary).includes("Bundled "),"Do not output prompt text");
  return summary;
}
