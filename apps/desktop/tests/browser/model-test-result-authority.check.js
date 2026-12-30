async page=>{
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated loopback synthetic test only");
  const NAME="Fictional connectivity scope model",MID="fictional-connectivity-scope";
  const modes=[
    {tag:"settled-unchanged",publication:"same",control:true},
    {tag:"settled-metadata",publication:"metadata",control:true},
    {tag:"settled-failed-read",publication:"failed",control:true},
    {tag:"settled-accepted-change",publication:"changed",target:true},
    {tag:"held-accepted-change",publication:"changed",held:true,target:true},
    {tag:"fresh-current-control",publication:"changed",fresh:true,control:true}
  ];
  const oldLabel="111.1 tokens/s",newLabel="222.2 tokens/s";
  const results=[],actualTransport=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[];
  const guard=async route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase(),isApi=/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname);
    if(u.origin!==origin||m!=="GET"||isApi){actualTransport.push({method:m,kind:u.origin!==origin?"external":m!=="GET"?"nonget":"actual-api"});await route.abort("blockedbyclient");return}
    await route.fallback();
  };
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true),onError=()=>pageErrors.push(true);
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(true)};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push({status:r.status()})};
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  page.on("pageerror",onError);page.on("console",onConsole);page.on("response",onResponse);
  await page.route("**/*",guard);
  await page.addInitScript(()=>{
    const b=window.modelTestAuthorityBoundary={ready:false,armed:false,modelHash:null,testPrefix:null,
      testClicks:0,deny:[],forbidden:[],openCalls:0,clipboardCalls:0,fileCalls:0,fetchAssignments:0};
    const pattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    b.isExactTestPath=u=>!!b.testPrefix&&u.pathname.startsWith(b.testPrefix)&&
      pattern.test(u.pathname.slice(b.testPrefix.length))&&!u.search;
    const isOperation=u=>/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)&&
      /\/(?:test|discover|export|import|refresh|actions|open-external-url|oauth|begin|poll|sync)(?:\/|$)/i.test(u.pathname);
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href),
        m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      const allowed=u.origin===location.origin&&((m==="GET"&&!isOperation(u))||m==="POST"&&b.ready&&b.armed&&b.testClicks===1&&
        b.isExactTestPath(u)&&init?.body==null);
      if(!allowed){
        b.deny.push({method:m,kind:u.origin!==location.origin?"external":m!=="GET"?"unapproved-operation":"operation-get"});
        return Promise.resolve(Response.json({message:"Only exact synthetic test permitted"},{status:403}));
      }
      if(m==="GET"&&u.pathname==="/__byok-api__/api/settings/commit"&&!u.search)
        return Promise.resolve(Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:"zh-CN",default_prompt:"FIXTURE ONLY"}));
      return fn.call(window,input,init);
    };
    let current=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>current,
      set:fn=>{b.fetchAssignments++;current=wrap(fn)}});
    window.open=()=>{b.openCalls++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardCalls++;throw Error("No clipboard")},async writeText(){b.clipboardCalls++;throw Error("No clipboard")},
      async read(){b.clipboardCalls++;throw Error("No clipboard")},async write(){b.clipboardCalls++;throw Error("No clipboard")}
    }});
    for(const n of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,n,{configurable:true,value:async()=>{b.fileCalls++;throw Error("No picker")}});
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.fileCalls++;return}return nativeClick.apply(this,args)};
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.fileCalls++;return}return nativePicker.apply(this,args);
    };
    const stop=e=>{e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const target=e.target instanceof Element?e.target:null;if(!target)return;
      if(target.closest("input[type=file]")){b.fileCalls++;stop(e);return}
      const button=target.closest("button,a,[role=button],[role=menuitem]");if(!button)return;
      const label=(button.getAttribute("aria-label")||button.textContent||"").trim();
      if(label==="测试"){
        const row=button.closest("[data-cursor-model-focus]");
        if(!e.isTrusted||!b.ready||!b.armed||b.testClicks!==0||row?.getAttribute("data-cursor-model-focus")!==b.modelHash){
          b.forbidden.push("unexpected-test");stop(e);return;
        }
        b.testClicks++;return;
      }
      if(/^(取消测试|保存|保存并测试|处理中…|全部测试|一键测试|取消全部测试|获取模型|已发现模型|添加模型|批量添加|删除|复制|目录测速|全部目录测速|导入|导出|开户|开启接管Cursor|关闭接管Cursor|安装本地 CA|打开终端|确认|确定)/.test(label)){
        b.forbidden.push("forbidden-control");stop(e);
      }
    },true);
    document.addEventListener("submit",e=>{b.forbidden.push("submit");stop(e)},true);
    document.addEventListener("keydown",e=>{
      if((e.key==="Enter"||e.key===" ")&&(e.target instanceof Element)&&
        e.target.closest("[data-cursor-model-focus],[role=dialog],[role=alertdialog]")){
        b.forbidden.push("keyboard-activation");stop(e);
      }
    },true);
  });
  const stable=v=>Array.isArray(v)?v.map(stable):v!==null&&typeof v==="object"?
    Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
  const equal=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const boundarySafe=()=>[actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(v=>v.length===0);
  try{
    for(const test of modes){
      const entry=new URL("/__byok-api__/tests/browser/model-json-drafts.html",origin);
      entry.searchParams.set("locale","zh-CN");entry.searchParams.set("modelTestAuthority",test.tag);entry.hash="/model-groups";
      await page.setViewportSize({width:1280,height:900});await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
      const nav=page.getByRole("navigation").getByRole("link",{name:/^Cursor/});await nav.waitFor();
      await page.evaluate(async({NAME,MID,test})=>{
        const f=window.modelJsonDraftFixture,b=window.modelTestAuthorityBoundary;
        if(!f||!b||"__TAURI_INTERNALS__" in window)throw Error("Synthetic Web only");
        const prior=window.fetch,prefix="/__byok-api__/api";
        const a={model_hash:"",sort_order:1,display_name:NAME,group_name:null,type:"openai",
          base_url:"http://127.0.0.1:9",use_full_url:false,api_key:"unused-fictional-test-authority-marker",tooltip_data:"Fictional note A",model_id:MID,
          reasoning_effort:"medium",openai_endpoint:"/v1/responses",openai_extra_params_enabled:false,openai_extra_params:{},
          custom_headers_enabled:false,strip_images:false,custom_headers:{},anthropic_extra_params_enabled:false,anthropic_extra_params:{},
          context_window_tokens:4096,max_completion_tokens:32,anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,
          system_prompt_enabled:false,system_prompt:"",system_prompt_position:"after",created_at_ms:100,updated_at_ms:100};
        const hash=async m=>{
          const data=[m.base_url+m.openai_endpoint,m.model_id,m.api_key,m.display_name,m.openai_endpoint].join("\n");
          const h=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(data));
          return [...new Uint8Array(h).slice(0,8)].map(x=>x.toString(16).padStart(2,"0")).join("");
        };
        a.model_hash=await hash(a);
        const m={...a,tooltip_data:"Fictional note metadata M",updated_at_ms:200};
        const changed={...a,max_completion_tokens:1024,updated_at_ms:200};
        if(await hash(m)!==a.model_hash||await hash(changed)!==a.model_hash)throw Error("Fixture same-hash authority invalid");
        const p=window.modelTestAuthorityProbe={a,m,changed,server:structuredClone(a),phase:"initial",failRead:false,
          reads:[],tests:[],blocked:[],release:null,oldFixture:structuredClone(f.model),oldWrites:f.writes};
        b.modelHash=a.model_hash;b.testPrefix=prefix+"/models/"+encodeURIComponent(a.model_hash)+"/test/";b.ready=true;
        const read=(response,rec)=>{
          rec.status=response.status;
          for(const kind of ["json","text"]){
            const parse=response[kind].bind(response);response[kind]=async(...args)=>{const v=await parse(...args);rec.parsed=kind;return v};
          }
          return response;
        };
        window.fetch=async(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href),
            method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(method==="POST"&&u.origin===location.origin&&b.isExactTestPath(u)&&init?.body==null){
            const state=p.snapshot(),server=p.server,expected=test.fresh?p.changed:p.a;
            if(!b.ready||!b.armed||b.testClicks!==1||p.tests.length!==0||p.release||!(init?.signal instanceof AbortSignal)||
              location.hash!=="#/harness/cursor"||state.models.length!==1||state.models[0].model_hash!==a.model_hash||
              state.models[0].created_at_ms!==expected.created_at_ms||state.models[0].max_completion_tokens!==expected.max_completion_tokens||
              server.max_completion_tokens!==expected.max_completion_tokens){
              p.blocked.push({kind:"invalid-synthetic-test-prerequisite"});return Response.json({message:"Synthetic guard refused test"},{status:403});
            }
            const fresh=test.fresh;
            const result={duration_ms:fresh?101:201,first_valid_response_ms:25,output_tokens:fresh?120:20,
              tokens_per_second:fresh?222.2:111.1,tokens_estimated:false,output:fresh?"Fictional current result B":"Fictional old result A"};
            const rec={phase:p.phase,route:location.hash,method,targetOriginal:u.pathname.startsWith(b.testPrefix),
              sameGeneration:state.models[0].created_at_ms===a.created_at_ms,acceptedAtRequest:structuredClone(state.models[0]),serverAtRequest:structuredClone(server),
              signalPresent:true,status:null,parsed:null,releasePhase:null,resultLabel:fresh?"B":"A"};
            p.tests.push(rec);
            if(test.held)return new Promise(resolve=>{
              p.release=()=>{
                if(p.phase!=="after-changed")throw Error("Old fake test must only be released after accepted B");
                p.release=null;rec.releasePhase=p.phase;resolve(read(Response.json(result,{status:200}),rec));
              };
            });
            rec.releasePhase=p.phase;return read(Response.json(result,{status:200}),rec);
          }
          if(u.origin!==location.origin||method!=="GET"){
            p.blocked.push({kind:"other-operation",method});return Response.json({message:"Synthetic guard blocks other operations"},{status:403});
          }
          if(u.pathname===prefix+"/models"||u.pathname===prefix+"/channels"){
            const models=u.pathname===prefix+"/models",rec={phase:p.phase,route:location.hash,endpoint:models?"models":"channels",
              server:models?structuredClone(p.server):null,status:null,parsed:null};
            p.reads.push(rec);
            return read(models&&p.failRead?Response.json({message:"Synthetic model directory unavailable"},{status:503}):
              Response.json(models?[p.server]:{selection:{mode:"all"},channels:[]}),rec);
          }
          return prior(input,init);
        };
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        p.snapshot=()=>{
          const s=appStore.getSnapshot();return {models:structuredClone(s.models),channels:structuredClone(s.modelChannels),busy:s.busy,cursorBusy:s.cursorBusy};
        };
        p.publish=async mode=>{
          p.phase="publication-"+mode;p.failRead=mode==="failed";
          p.server=structuredClone(mode==="changed"||mode==="failed"?p.changed:mode==="metadata"?p.m:p.a);
          await appStore.refresh();p.phase="after-"+mode;
          // On failure, hold fake503 until end; later refresh cannot accept B.
          return p.snapshot();
        };
        p.audit=()=>({a:p.a,m:p.m,changed:p.changed,server:structuredClone(p.server),snapshot:p.snapshot(),phase:p.phase,failRead:p.failRead,
          reads:structuredClone(p.reads),tests:structuredClone(p.tests),blocked:structuredClone(p.blocked),held:typeof p.release==="function",
          oldFixtureUnchanged:JSON.stringify(f.model)===JSON.stringify(p.oldFixture)&&f.writes===p.oldWrites,
          fixtureWrites:f.writes,fixtureOriginalWrites:p.oldWrites,guard:{testClicks:b.testClicks,deny:b.deny.slice(),forbidden:b.forbidden.slice(),
            openCalls:b.openCalls,clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls,armed:b.armed}});
        await appStore.refresh();
      },{NAME,MID,test});
      const audit=()=>page.evaluate(()=>window.modelTestAuthorityProbe.audit());
      const initial=await audit(),a=initial.a;
      const safe=q=>!q.blocked.length&&!q.guard.deny.length&&!q.guard.forbidden.length&&!q.guard.openCalls&&!q.guard.clipboardCalls&&!q.guard.fileCalls&&
        q.oldFixtureUnchanged&&q.fixtureWrites===0&&q.fixtureOriginalWrites===0&&boundarySafe();
      const accepted=(state,m)=>state.models.length===1&&equal(state.models[0],m)&&state.channels.channels.length===0&&
        state.channels.selection.mode==="all"&&!state.busy&&!state.cursorBusy;
      check(safe(initial)&&accepted(initial.snapshot,a)&&equal(initial.server,a)&&a.model_hash===initial.m.model_hash&&a.model_hash===initial.changed.model_hash&&
        a.created_at_ms===initial.changed.created_at_ms&&a.max_completion_tokens===32&&initial.changed.max_completion_tokens===1024&&
        initial.reads.some(r=>r.phase==="initial"&&r.endpoint==="models"&&r.status===200&&r.parsed==="json"&&equal(r.server,a))&&
        initial.reads.some(r=>r.phase==="initial"&&r.endpoint==="channels"&&r.status===200&&r.parsed==="json")&&!initial.tests.length,
        "Actual normalized initial model authority not accepted");
      await nav.click();await page.waitForURL(u=>u.hash==="#/harness/cursor");await frames();
      const row=page.locator("[data-cursor-model-focus="+JSON.stringify(a.model_hash)+"]:visible");
      await row.waitFor();check(await row.count()===1&&await row.getByText(NAME,{exact:true}).count()===1,"Exact synthetic model row identity missing");
      const start=row.getByRole("button",{name:"测试",exact:true});
      const pending=row.getByText("测试中…",{exact:true});
      const oldBadge=row.getByText(oldLabel,{exact:true}),newBadge=row.getByText(newLabel,{exact:true});
      const observe=async()=>{
        await frames();
        return {route:new URL(page.url()).hash,row:await row.isVisible(),old:await oldBadge.isVisible(),fresh:await newBadge.isVisible(),
          testing:await pending.isVisible(),testAvailable:await start.isVisible()&&await start.isEnabled()};
      };
      const empty=await observe();check(empty.row&&!empty.old&&!empty.fresh&&!empty.testing&&empty.testAvailable,"Initial row not clean and test-ready");
      let publication=null,priorResult=null,whileHeld=null;
      const publish=async()=>{
        await page.evaluate(mode=>window.modelTestAuthorityProbe.publish(mode),test.publication);
        await page.waitForFunction(mode=>{
          const p=window.modelTestAuthorityProbe,phase="publication-"+mode,failed=mode==="failed";
          return p.reads.some(r=>r.phase===phase&&r.route==="#/harness/cursor"&&r.endpoint==="models"&&
            r.status===(failed?503:200)&&r.parsed===(failed?"text":"json"))&&
            p.reads.some(r=>r.phase===phase&&r.route==="#/harness/cursor"&&r.endpoint==="channels"&&r.status===200&&r.parsed==="json");
        },test.publication,{timeout:6000});
        const q=await audit(),expected=test.publication==="changed"?initial.changed:test.publication==="metadata"?initial.m:a;
        const proposed=test.publication==="changed"||test.publication==="failed"?initial.changed:test.publication==="metadata"?initial.m:a;
        check(safe(q)&&accepted(q.snapshot,expected)&&q.failRead===(test.publication==="failed")&&equal(q.server,proposed)&&
          q.reads.some(r=>r.phase==="publication-"+test.publication&&r.endpoint==="models"&&r.route==="#/harness/cursor"&&
            r.parsed===(test.publication==="failed"?"text":"json")&&equal(r.server,proposed)),
          "Exact actual accepted changed/retained catalogue or consumed response missing");
        await frames();await page.waitForTimeout(500);await frames();return q;
      };
      if(test.fresh)publication=await publish();
      await page.evaluate(()=>{const b=window.modelTestAuthorityBoundary,p=window.modelTestAuthorityProbe;b.armed=true;p.phase="test-request";});
      await start.click();
      if(test.held){
        await page.waitForFunction(()=>typeof window.modelTestAuthorityProbe.release==="function",null,{timeout:6000});
        const q=await audit();whileHeld=await observe();
        check(safe(q)&&q.tests.length===1&&q.held&&q.tests[0].resultLabel==="A"&&equal(q.tests[0].serverAtRequest,a)&&
          equal(q.tests[0].acceptedAtRequest,a)&&whileHeld.row&&whileHeld.testing,"Old exact in-memory A test not actually held and rendered");
        publication=await publish();
        check(publication.held&&publication.tests.length===1&&publication.tests[0].parsed===null,"Old fake result settled before accepted B");
        await page.evaluate(()=>window.modelTestAuthorityProbe.release());
      }
      await page.waitForFunction(()=>{
        const p=window.modelTestAuthorityProbe;
        return p.tests.length===1&&p.tests[0].status===200&&p.tests[0].parsed==="json"&&!p.release;
      },null,{timeout:6000});
      await frames();await page.waitForTimeout(150);await frames();
      const receipt=await audit(),expectedRequest=test.fresh?initial.changed:a;
      check(safe(receipt)&&receipt.tests.length===1&&receipt.tests[0].targetOriginal&&receipt.tests[0].sameGeneration&&
        receipt.tests[0].signalPresent&&equal(receipt.tests[0].acceptedAtRequest,expectedRequest)&&equal(receipt.tests[0].serverAtRequest,expectedRequest)&&
        receipt.tests[0].parsed==="json"&&(!test.held||receipt.tests[0].releasePhase==="after-changed"),
        "Exact fake result identity/consumption missing");
      if(!test.held){
        await (test.fresh?newBadge:oldBadge).waitFor({state:"visible",timeout:4000});
        priorResult=await observe();
        check(priorResult.row&&priorResult.testAvailable&&!priorResult.testing&&priorResult.old===!test.fresh&&priorResult.fresh===!!test.fresh,
          "Actual initial synthetic result not rendered after consumed response");
      }
      if(!test.fresh&&!test.held)publication=await publish();
      await frames();await page.waitForTimeout(300);await frames();
      const final=await observe(),finalAudit=await audit();
      const expected=test.publication==="changed"?initial.changed:test.publication==="metadata"?initial.m:a;
      const proposed=test.publication==="changed"||test.publication==="failed"?initial.changed:test.publication==="metadata"?initial.m:a;
      check(safe(finalAudit)&&accepted(finalAudit.snapshot,expected)&&equal(finalAudit.server,proposed)&&finalAudit.tests.length===1&&
        finalAudit.guard.testClicks===1&&!finalAudit.held&&finalAudit.failRead===(test.publication==="failed")&&
        final.route==="#/harness/cursor"&&final.row,"Final actual authority or one-test boundary invalid");
      if(test.publication==="failed"){
        const i=finalAudit.reads.findIndex(r=>r.phase==="publication-failed"&&r.endpoint==="models"&&r.status===503&&r.parsed==="text");
        check(i>=0&&finalAudit.reads.slice(i).filter(r=>r.endpoint==="models").every(r=>r.status===503),"Failed-read control accepted an unexpected new model");
      }
      await page.evaluate(()=>{window.modelTestAuthorityBoundary.armed=false});
      const correct=test.target?!final.old&&!final.fresh&&!final.testing&&final.testAvailable:
        test.fresh?!final.old&&final.fresh&&!final.testing&&final.testAvailable:
        final.old&&!final.fresh&&!final.testing&&final.testAvailable;
      const stale=!!test.target&&final.old&&!final.fresh&&!final.testing&&final.testAvailable&&
        accepted(finalAudit.snapshot,initial.changed)&&receipt.tests[0].parsed==="json";
      // Output only safe abstract proof, never raw model, credential, URL,
      // header, derived hash, dynamic test session ID or output text.
      const catalogueProof=q=>({rows:q.snapshot.models.length,channels:q.snapshot.channels.channels.length,
        currentMax:q.snapshot.models[0]?.max_completion_tokens??null,createdAt:q.snapshot.models[0]?.created_at_ms??null,
        updatedAt:q.snapshot.models[0]?.updated_at_ms??null,sameHash:q.snapshot.models[0]?.model_hash===a.model_hash,
        proposedMax:q.server.max_completion_tokens,proposedUpdated:q.server.updated_at_ms,failRead:q.failRead,
        reads:q.reads.map(r=>({phase:r.phase,route:r.route,endpoint:r.endpoint,status:r.status,parsed:r.parsed,
          proposedMax:r.server?.max_completion_tokens??null,proposedUpdated:r.server?.updated_at_ms??null}))});
      const testProof={phase:receipt.tests[0].phase,route:receipt.tests[0].route,method:receipt.tests[0].method,
        targetOriginal:receipt.tests[0].targetOriginal,sameGeneration:receipt.tests[0].sameGeneration,acceptedAtRequestMax:receipt.tests[0].acceptedAtRequest.max_completion_tokens,
        serverAtRequestMax:receipt.tests[0].serverAtRequest.max_completion_tokens,status:receipt.tests[0].status,parsed:receipt.tests[0].parsed,
        resultLabel:receipt.tests[0].resultLabel,releasePhase:receipt.tests[0].releasePhase};
      results.push({tag:test.tag,target:!!test.target,control:!!test.control,correct,stale,initial:catalogueProof(initial),empty,priorResult,whileHeld,
        publication:catalogueProof(publication),testProof,final,finalCatalogue:catalogueProof(finalAudit),
        tests:finalAudit.tests.length,testClicks:finalAudit.guard.testClicks,blocked:finalAudit.blocked.length+finalAudit.guard.deny.length+finalAudit.guard.forbidden.length,
        underlyingFixtureUnchanged:finalAudit.oldFixtureUnchanged});
    }
    const controlsHealthy=modes.filter(m=>m.control).every(m=>results.some(r=>r.tag===m.tag&&r.correct));
    const safe=boundarySafe()&&results.every(r=>r.tests===1&&r.testClicks===1&&r.blocked===0&&r.underlyingFixtureUnchanged);
    const qualifiedRed=controlsHealthy&&safe?results.filter(r=>r.stale).map(r=>r.tag):[];
    const summary={passed:results.length===modes.length&&results.every(r=>r.correct)&&safe&&controlsHealthy,tests:results.length,
      accepted:results.filter(r=>r.correct).length,controlsHealthy,boundarySafe:safe,qualifiedRed,results,actualTransport,
      pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors,popups:popups.length,downloads:downloads.length,pickers:pickers.length,
      realModelTests:0,realProviderCalls:0,realWrites:0};
    console.log("SYNTHETIC MODEL TEST RESULT AUTHORITY",JSON.stringify(summary));return summary;
  }finally{
    await page.unroute("**/*",guard);page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
    page.off("pageerror",onError);page.off("console",onConsole);page.off("response",onResponse);
  }
}
