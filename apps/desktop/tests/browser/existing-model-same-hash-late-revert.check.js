async page => {
  // Same-hash own successful fictional model receipt; explicit late edits
  // remain visible and in a second refused wire attempt. No real save/test.
  const check=(ok,m,v)=>{if(!ok)throw Error(m+(v===undefined?"":": "+JSON.stringify(v)))};
  const canonical=x=>Array.isArray(x)?x.map(canonical):x!==null&&typeof x==="object"?
    Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
  const equal=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
  const inputOf=({model_hash,created_at_ms,updated_at_ms,...rest})=>rest;
  const origin=new URL(page.url()).origin;check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Synthetic loopback only");
  const NAME="Fictional same-hash model", ID="fictional-same-hash-receipt";
  const A="Fictional original instructions", P="Fictional submitted instructions", L="Fictional genuinely late instructions";
  const REFUSAL="Fixture refuses second model update";
  const cases=[{tag:"ordinary-close",late:null,control:true},{tag:"late-distinct",late:L,control:true},{tag:"late-revert",late:A,control:false}];
  const actualTransport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[],records=[];
  const handlers={popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},
    filechooser:()=>pickers.push(true),pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])}};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  const guard=route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    if(m!=="GET"||u.origin!==origin||u.pathname==="/__byok-api__/api"||u.pathname.startsWith("/__byok-api__/api/")||
      u.pathname==="/api"||u.pathname.startsWith("/api/")){
      actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  };
  await page.route("**/*",guard);
  await page.addInitScript(()=>{
    const b=window.modelReceiptBoundary={ready:false,armed:false,path:null,saveClicks:0,blocked:[],forbidden:[],inputEvents:[],
      openAttempts:0,clipboardAttempts:0,fileAttempts:0,fixtureCommitReads:0};
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(u.origin!==location.origin||(m!=="GET"&&!(m==="PUT"&&b.ready&&b.armed&&b.saveClicks>0&&b.saveClicks<=2&&u.pathname===b.path&&!u.search))){
        b.blocked.push([m,u.origin,u.pathname]);return Promise.resolve(Response.json({message:"Fixture denies operation"},{status:403}));
      }
      if(m==="GET"&&u.pathname==="/__byok-api__/api/settings/commit"&&!u.search){
        b.fixtureCommitReads++;return Promise.resolve(Response.json({model_id:"",prompt:"",prompt_locale:"zh-CN",default_prompt:"Fictional default"}));
      }
      return fn.call(window,input,init);
    };
    let wrapped=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,set:fn=>{wrapped=wrap(fn)}});
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardAttempts++;throw Error("No clipboard")},async writeText(){b.clipboardAttempts++;throw Error("No clipboard")},
      async read(){b.clipboardAttempts++;throw Error("No clipboard")},async write(){b.clipboardAttempts++;throw Error("No clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,name,{configurable:true,value:async()=>{b.fileAttempts++;throw Error("No picker")}});
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.fileAttempts++;return}return nativeClick.apply(this,args)};
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.fileAttempts++;return}return nativePicker.apply(this,args);
    };
    const editorFor=el=>{
      const dlg=el?.closest('[role="dialog"]');
      return dlg&&document.getElementById(dlg.getAttribute("aria-labelledby")??"")?.textContent?.trim()==="编辑模型"?dlg:null;
    };
    const reject=(e,label)=>{b.forbidden.push(label);e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(el?.closest('input[type="file"]')){b.fileAttempts++;e.preventDefault();e.stopImmediatePropagation();return}
      const btn=el?.closest("button,a,[role=button],[role=menuitem]");
      if(!btn)return;const label=(btn.textContent??"").trim();
      if(label==="保存"){
        if(!b.ready||!b.armed||b.saveClicks>=2||!editorFor(btn)||!e.isTrusted){reject(e,"unexpected Save");return}
        b.saveClicks++;return;
      }
      if(/^(保存并测试|测试|取消测试|全部测试|获取模型|已发现模型|添加模型|批量添加|删除|复制|导入|导出|目录测速|全部目录测速|开启接管Cursor|关闭接管Cursor|打开终端)/.test(label)||
        el?.closest("[role=option]"))reject(e,label||"option");
    },true);
    document.addEventListener("input",e=>{
      if(e.target instanceof HTMLTextAreaElement&&editorFor(e.target)){
        b.inputEvents.push({value:e.target.value,trusted:e.isTrusted,time:performance.now()});
      }
    },true);
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const audit=()=>page.evaluate(()=>window.modelReceiptProbe.audit());
  const safe=s=>!s.blocked.length&&!s.guard.blocked.length&&!s.guard.forbidden.length&&!s.guard.openAttempts&&!s.guard.clipboardAttempts&&
    !s.guard.fileAttempts&&s.sourceFixtureUnchanged&&s.sourceWrites===0&&s.sourceInitialWrites===0&&
    [actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0);
  try{
    for(const t of cases){
      const entry=new URL("/__byok-api__/tests/browser/model-json-drafts.html",origin);
      entry.searchParams.set("locale","zh-CN");entry.searchParams.set("receiptLateRevert",t.tag);entry.hash="/model-groups";
      await page.setViewportSize({width:1280,height:900});
      await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
      const nav=page.getByRole("navigation").getByRole("link",{name:/^Cursor/});await nav.waitFor();
      await page.evaluate(async({NAME,ID,A,P,L,REFUSAL,t})=>{
        if("__TAURI_INTERNALS__" in window||!window.modelJsonDraftFixture)throw Error("Synthetic Web only");
        const f=window.modelJsonDraftFixture,b=window.modelReceiptBoundary,old=window.fetch,prefix="/__byok-api__/api";
        const a={model_hash:"",sort_order:1,display_name:NAME,group_name:null,type:"openai",base_url:"http://127.0.0.1:9",use_full_url:false,
          api_key:"unused-fictional-receipt-key",tooltip_data:"Fictional stable note",model_id:ID,reasoning_effort:"medium",openai_endpoint:"/v1/responses",
          openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,strip_images:false,custom_headers:{},
          anthropic_extra_params_enabled:false,anthropic_extra_params:{},context_window_tokens:4096,max_completion_tokens:512,
          anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,system_prompt_enabled:true,
          system_prompt:A,system_prompt_position:"after",created_at_ms:100,updated_at_ms:100};
        const hash=async m=>{
          const chars=[m.base_url+m.openai_endpoint,m.model_id,m.api_key,m.display_name,m.openai_endpoint].join("\n");
          const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(chars));
          return [...new Uint8Array(d).slice(0,8)].map(n=>n.toString(16).padStart(2,"0")).join("");
        };
        a.model_hash=await hash(a);const saved={...a,system_prompt:P,updated_at_ms:200};
        if(await hash(saved)!==a.model_hash)throw Error("Prompt-only fictional receipt unexpectedly rekeyed");
        const p=window.modelReceiptProbe={base:a,saved,server:structuredClone(a),attempts:[],reads:[],blocked:[],phase:"initial",
          releaseWrite:null,releaseRead:null,heldRead:null,sourceOriginal:structuredClone(f.model),sourceInitialWrites:f.writes};
        b.path=prefix+"/models/"+a.model_hash;
        const consume=(res,r)=>{
          r.status=res.status;
          for(const k of ["json","text"]){
            const fn=res[k].bind(res);res[k]=async()=>{const data=await fn();r.parsed=k;return data};
          }
          return res;
        };
        window.fetch=async(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
          const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(m==="PUT"&&u.origin===location.origin&&u.pathname===b.path&&!u.search){
            const n=p.attempts.length+1;
            if(!b.ready||!b.armed||n>2||b.saveClicks!==n||p.releaseWrite||p.releaseRead||(n===2&&!t.late)){
              p.blocked.push(["unexpected-put",u.pathname]);return Response.json({message:"Denied unexpected synthetic PUT"},{status:403});
            }
            let body;try{body=JSON.parse(String(init?.body))}catch{}
            if(!body||typeof body!=="object"||Array.isArray(body)){
              p.blocked.push(["malformed-put",u.pathname]);return Response.json({message:"Denied malformed synthetic PUT"},{status:403});
            }
            const w={sequence:n,method:m,path:u.pathname,body:structuredClone(body),status:null,parsed:null,serverBefore:structuredClone(p.server),
              acceptedBefore:structuredClone(p.snapshot().models[0]),released:false};
            p.attempts.push(w);
            // Only first explicit legitimate prompt-only save returns fictional
            // 200. Payload is captured unchanged; refuse unexpected other fields
            // instead of creating artificial successful state.
            if(n===1){
              const {model_hash,created_at_ms,updated_at_ms,...expected}=saved;
              const canonical=x=>Array.isArray(x)?x.map(canonical):x!==null&&typeof x==="object"?
                Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
              if(JSON.stringify(canonical(body))!==JSON.stringify(canonical(expected))){
                p.blocked.push(["wrong-first-payload",u.pathname]);return consume(Response.json({message:"Unexpected first synthetic payload"},{status:403}),w);
              }
              await new Promise(resolve=>{p.releaseWrite=()=>{p.releaseWrite=null;w.released=true;p.server=structuredClone(saved);
                p.phase="receipt-refresh";resolve()}});
              return consume(Response.json(saved,{status:200}),w);
            }
            // Second user-intended wire is always refused, regardless of
            // correctness; record exact late value, never fake another commit.
            w.released=true;return consume(Response.json({message:REFUSAL},{status:409}),w);
          }
          if(m!=="GET"||u.origin!==location.origin){
            p.blocked.push([m,u.pathname]);return Response.json({message:"Every other operation denied"},{status:403});
          }
          if(u.pathname===prefix+"/models"){
            const r={phase:p.phase,path:"/models",server:structuredClone(p.server),status:200,parsed:null,held:false,released:false};
            p.reads.push(r);
            // Actual post-receipt refresh remains in flight until this
            // isolated response is released. Product cursorBusy must stay.
            if(p.phase==="receipt-refresh"&&p.attempts[0]?.parsed==="json"&&!p.heldRead){
              p.heldRead=r;r.held=true;
              await new Promise(resolve=>{p.releaseRead=()=>{p.releaseRead=null;r.released=true;resolve()}});
            }
            return consume(Response.json([r.server]),r);
          }
          if(u.pathname===prefix+"/channels"){
            const r={phase:p.phase,path:"/channels",status:200,parsed:null};p.reads.push(r);
            return consume(Response.json({channels:[],selection:{mode:"all"}}),r);
          }
          return old(input,init);
        };
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        p.snapshot=()=>{
          const s=appStore.getSnapshot();return {models:structuredClone(s.models),channels:structuredClone(s.modelChannels),cursorBusy:s.cursorBusy,busy:s.busy,error:s.error};
        };
        p.audit=()=>({base:a,saved,server:structuredClone(p.server),snapshot:p.snapshot(),attempts:structuredClone(p.attempts),
          reads:structuredClone(p.reads),blocked:structuredClone(p.blocked),pendingWrite:!!p.releaseWrite,pendingRead:!!p.releaseRead,
          sourceFixtureUnchanged:JSON.stringify(f.model)===JSON.stringify(p.sourceOriginal),sourceWrites:f.writes,sourceInitialWrites:p.sourceInitialWrites,
          guard:structuredClone(b)});
        b.ready=true;await appStore.refresh();
      },{NAME,ID,A,P,L,REFUSAL,t});
      const initial=await audit(),a=initial.base;
      const authority=(s,m)=>s.models.length===1&&equal(s.models[0],m)&&!s.channels.channels.length&&s.channels.selection.mode==="all";
      check(safe(initial)&&/^[0-9a-f]{16}$/.test(a.model_hash)&&authority(initial.snapshot,a)&&!initial.snapshot.cursorBusy&&!initial.snapshot.busy&&
        initial.reads.some(r=>r.phase==="initial"&&r.path==="/models"&&r.status===200&&r.parsed==="json"&&equal(r.server,a)),
        "Initial actual standalone model authority missing",initial);
      await nav.click();await page.waitForURL(u=>u.hash==="#/harness/cursor");
      const edit=page.getByText(NAME,{exact:true}).locator("xpath=..").getByRole("button",{name:"编辑",exact:true});
      await edit.waitFor();check(await edit.count()===1,"Unique model edit opener absent");
      const dialog=page.getByRole("dialog",{name:"编辑模型",exact:true});
      const prompt=dialog.getByRole("textbox",{name:"提示词内容",exact:true});
      const name=dialog.getByRole("textbox",{name:"显示名称",exact:true});
      const save=dialog.getByRole("button",{name:"保存",exact:true});
      const cancel=dialog.getByRole("button",{name:"取消",exact:true});
      await edit.click();await prompt.waitFor();
      check(await name.inputValue()===NAME&&await prompt.inputValue()===A,"Actual editor A missing");
      await prompt.fill(P);
      check(await prompt.inputValue()===P,"Explicit submitted local prompt P missing");
      await page.evaluate(()=>{window.modelReceiptBoundary.armed=true});
      await save.click();
      await page.waitForFunction(()=>typeof window.modelReceiptProbe.releaseWrite==="function"&&window.modelReceiptProbe.snapshot().cursorBusy);
      const held=await audit();
      check(safe(held)&&held.attempts.length===1&&held.attempts[0].path==="/__byok-api__/api/models/"+a.model_hash&&
        equal(held.attempts[0].body,inputOf(held.saved))&&held.pendingWrite&&!held.attempts[0].released&&
        authority(held.snapshot,a)&&await dialog.getByRole("button",{name:"处理中…",exact:true}).isDisabled(),"Real pending fake PUT prerequisite absent",held);
      let lateAccepted=t.late===null,lateEvidence=null;
      if(t.late!==null&&await prompt.isEditable()){
        await prompt.focus();await prompt.press("ControlOrMeta+a");await page.keyboard.insertText(t.late);await frames();
        const now=await audit(),last=now.guard.inputEvents.at(-1);
        lateEvidence={value:await prompt.inputValue(),trusted:last?.trusted===true,last,stillHeld:now.pendingWrite&&now.snapshot.cursorBusy};
        lateAccepted=lateEvidence.value===t.late&&lateEvidence.trusted&&lateEvidence.stillHeld;
      }
      // Let actual fake success advance current model and begin post-receipt
      // refresh. Await the actual held GET rather than assuming publication.
      await page.evaluate(()=>window.modelReceiptProbe.releaseWrite());
      await page.waitForFunction(()=>window.modelReceiptProbe.attempts[0].parsed==="json"&&typeof window.modelReceiptProbe.releaseRead==="function"&&
        window.modelReceiptProbe.snapshot().cursorBusy);
      const readHeld=await audit();
      check(safe(readHeld)&&readHeld.attempts[0].status===200&&readHeld.attempts[0].released&&readHeld.attempts[0].parsed==="json"&&
        equal(readHeld.server,readHeld.saved)&&authority(readHeld.snapshot,readHeld.saved)&&readHeld.pendingRead&&
        readHeld.reads.some(r=>r.phase==="receipt-refresh"&&r.path==="/models"&&r.held&&!r.released&&r.parsed===null),
        "Actual fake own receipt publication / refresh latch absent",readHeld);
      const whileReadHeld=await dialog.isVisible()?await prompt.inputValue():null;
      await page.evaluate(()=>window.modelReceiptProbe.releaseRead());
      await page.waitForFunction(()=>!window.modelReceiptProbe.snapshot().cursorBusy&&!window.modelReceiptProbe.snapshot().busy&&
        window.modelReceiptProbe.reads.some(r=>r.phase==="receipt-refresh"&&r.path==="/models"&&r.held&&r.released&&r.parsed==="json"));
      await frames();await page.waitForTimeout(100);await frames();
      const settled=await audit();
      check(safe(settled)&&authority(settled.snapshot,settled.saved)&&equal(settled.server,settled.saved)&&!settled.pendingRead&&!settled.pendingWrite&&
        settled.attempts.length===1&&settled.saved.model_hash===a.model_hash&&settled.saved.created_at_ms===a.created_at_ms&&
        settled.saved.updated_at_ms===200&&settled.reads.some(r=>r.phase==="receipt-refresh"&&r.path==="/channels"&&r.status===200&&r.parsed==="json"),
        "Fake successful receipt was not same hash/creation, or read not settled",settled);
      const visible=await dialog.isVisible(),visiblePrompt=visible?await prompt.inputValue():null;
      let retry=null,feedback=false,retained=false;
      if(t.late!==null&&lateAccepted&&visible&&visiblePrompt===t.late&&await save.isEnabled()){
        check(await name.inputValue()===NAME,"Late prompt retry changed identity");
        await save.click();
        await page.waitForFunction(()=>window.modelReceiptProbe.attempts.length===2&&window.modelReceiptProbe.attempts[1].parsed==="text"&&
          !window.modelReceiptProbe.snapshot().cursorBusy);
        retry=(await audit()).attempts[1];
        check(retry.method==="PUT"&&retry.path==="/__byok-api__/api/models/"+a.model_hash&&retry.status===409&&retry.released&&retry.parsed==="text"&&
          equal(retry.acceptedBefore,settled.saved),"Second exact refused same-hash retry not observed",retry);
        await page.getByText(REFUSAL,{exact:true}).first().waitFor({state:"visible",timeout:4000});
        feedback=true;retained=await dialog.isVisible()&&await prompt.inputValue()===t.late;
      }
      const expectedRetry=t.late===null?null:{...inputOf(settled.saved),system_prompt:t.late};
      const pass=t.late===null?!visible:lateAccepted&&visible&&visiblePrompt===t.late&&retry!==null&&equal(retry.body,expectedRetry)&&feedback&&retained;
      // Refused second save (or no retry) cannot change fictional first receipt.
      if(await dialog.isVisible()){await cancel.click();await dialog.waitFor({state:"hidden"})}
      await edit.waitFor();await edit.click();await prompt.waitFor();
      const reopened=await prompt.inputValue();check(reopened===P&&await name.inputValue()===NAME,"Fresh editor did not reflect first saved same-hash P");
      await cancel.click();await dialog.waitFor({state:"hidden"});
      await page.evaluate(()=>{window.modelReceiptBoundary.armed=false});
      const final=await audit();
      check(safe(final)&&authority(final.snapshot,final.saved)&&equal(final.server,final.saved)&&
        final.attempts.length===(retry?2:1)&&final.guard.saveClicks===final.attempts.length,
        "Unexpected mutation, real transport, or fake second commit",final);
      records.push({tag:t.tag,control:t.control,initial,held,lateAccepted,lateEvidence,readHeld,whileReadHeld,settled,
        visible,visiblePrompt,retry,expectedRetry,feedback,retained,reopened,pass,final});
    }
  }finally{
    await page.unroute("**/*",guard);for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const boundarySafe=[actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0);
  const controlsHealthy=cases.filter(t=>t.control).every(t=>records.some(r=>r.tag===t.tag&&r.pass));
  const coverageComplete=records.length===cases.length&&records.every(r=>r.lateAccepted);
  const target=records.find(r=>r.tag==="late-revert");
  return {passed:controlsHealthy&&coverageComplete&&boundarySafe&&records.every(r=>r.pass),controlsHealthy,coverageComplete,boundarySafe,
    accepted:records.filter(r=>r.pass).length,tests:cases.length,
    qualifiedLateRevertLoss:!!(controlsHealthy&&boundarySafe&&target?.lateAccepted&&!target.pass&&
      (!target.visible||target.visiblePrompt!==A||(target.retry&&!equal(target.retry.body,target.expectedRetry)))),
    records,actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors,realWrites:0,realModelCalls:0,
    scope:"One fictional same-hash success per case, second deliberate synthetic 409 only if late draft retained; real service never reachable"};
}
