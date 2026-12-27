async page => {
  // Entirely synthetic existing-model same-generation full PUT audit.
  // The only allowed in-page mutation is one explicitly refused fake 409 PUT.
  const check=(ok,why)=>{if(!ok)throw Error(why)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Only isolated source loopback fixture");
  const NAME="Fictional existing-model source", ID="fixture-existing-model", DRAFT="Fictional local model rename";
  const PA="Fictional original model instructions A", PB="Fictional remote model instructions B", PL="Fictional local instructions";
  const REFUSAL="Fixture refuses every model update", READFAIL="Fixture model catalog unavailable";
  const actualTransport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[];
  page.on("popup",p=>{popups.push(true);void p.close().catch(()=>{})});
  page.on("download",d=>{downloads.push(true);void d.cancel().catch(()=>{})});
  page.on("filechooser",()=>pickers.push(true));
  // Keep error/transport evidence as counts/types, not raw URLs/messages.
  page.on("pageerror",()=>pageErrors.push(true));
  page.on("console",m=>{if(m.type()==="error")consoleErrors.push(true)});
  page.on("response",r=>{if(r.status()>=400)httpErrors.push({status:r.status()})});
  await page.route("**/*",route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    if(m!=="GET"||u.origin!==origin||u.pathname==="/__byok-api__/api"||u.pathname.startsWith("/__byok-api__/api/")||
      u.pathname==="/api"||u.pathname.startsWith("/api/")){
      actualTransport.push({method:m,kind:u.origin!==origin?"external":m!=="GET"?"nonget":"actual-api"});return route.abort("blockedbyclient");
    }
    return route.fallback();
  });
  await page.addInitScript(()=>{
    const b=window.modelRebaseBoundary={ready:false,armed:false,savePath:null,saveClicks:0,blocked:[],forbidden:[],
      openAttempts:0,clipboardAttempts:0,fileAttempts:0,fetchAssignments:0,fixtureCommitReads:0};
    // The fixture installs demo fetch wrappers before App mounts. Enforce a
    // read-only boot boundary across later assignments too: only GET may
    // reach those wrappers. Once armed, one exact fake PUT belongs to the
    // top fixture interceptor, never the underlying demo or real network.
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
      const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      const allowed=u.origin===location.origin&&(method==="GET"||
        (method==="PUT"&&b.ready&&b.armed&&b.saveClicks===1&&u.pathname===b.savePath&&!u.search));
      if(!allowed){
        b.blocked.push([method,u.origin,u.pathname]);
        return Promise.resolve(Response.json({message:"Fixture denies operation"},{status:403}));
      }
      // Known old #485 fixture returns a locale-matched synthetic Commit GET.
      // Do it from boot so a cached sibling cannot auto-PATCH its demo locale.
      if(method==="GET"&&u.origin===location.origin&&u.pathname==="/__byok-api__/api/settings/commit"&&!u.search){
        b.fixtureCommitReads++;
        return Promise.resolve(Response.json({model_id:"",prompt:"",prompt_locale:"zh-CN",default_prompt:"Fictional default"}));
      }
      return fn.call(window,input,init);
    };
    let wrapped=wrap(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>wrapped,
      set:fn=>{b.fetchAssignments++;wrapped=wrap(fn)}});
    window.open=()=>{b.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardAttempts++;throw Error("Fixture prohibits clipboard")},
      async writeText(){b.clipboardAttempts++;throw Error("Fixture prohibits clipboard")},
      async read(){b.clipboardAttempts++;throw Error("Fixture prohibits clipboard")},
      async write(){b.clipboardAttempts++;throw Error("Fixture prohibits clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"]){
      Object.defineProperty(window,name,{configurable:true,value:async()=>{b.fileAttempts++;throw Error("Fixture prohibits picker")}});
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
    const reject=e=>{e.preventDefault();e.stopImmediatePropagation()};
    const editor=()=>[...document.querySelectorAll("[role=dialog]")].find(d=>{
      const id=d.getAttribute("aria-labelledby");
      return d.getClientRects().length>0&&getComputedStyle(d).visibility==="visible"&&
        document.getElementById(id??"")?.textContent?.trim()==="编辑模型";
    });
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(!el)return;
      if(el.closest("input[type=file]")){b.fileAttempts++;reject(e);return}
      const button=el.closest("button,a,[role=button],[role=menuitem]");
      if(!button)return;
      const label=(button.textContent??"").trim();
      if(label==="保存"){
        if(!editor()?.contains(button)||!b.ready||!b.armed||b.saveClicks!==0||!e.isTrusted){
          b.forbidden.push(["save",label]);reject(e);return;
        }
        b.saveClicks++;return;
      }
      if(/^(保存并测试|处理中…|测试|取消测试|全部测试|获取模型|已发现模型|获取中…|添加模型|批量添加|正在添加|删除|复制|目录测速|全部目录测速|导入|导出|开启接管Cursor|关闭接管Cursor|安装本地 CA|打开终端)/.test(label)){
        b.forbidden.push(["action",label]);reject(e);
      }
    },true);
    document.addEventListener("submit",e=>{
      if(!b.ready||!b.armed||b.saveClicks!==1||!editor()?.contains(e.target)){
        b.forbidden.push(["submit",String(e.target?.tagName)]);reject(e);
      }
    },true);
  });
  const cases=[
    {tag:"unchanged-local-name",publication:"unchanged",hidden:false,localPrompt:false,target:false},
    {tag:"failed-model-read",publication:"failed",hidden:false,localPrompt:false,target:false},
    {tag:"remote-prompt-visible",publication:"prompt",hidden:false,localPrompt:false,target:true},
    {tag:"remote-prompt-hidden",publication:"prompt",hidden:true,localPrompt:false,target:true},
    {tag:"remote-token-visible",publication:"token",hidden:false,localPrompt:false,target:true},
    {tag:"local-prompt-control",publication:"unchanged",hidden:false,localPrompt:true,target:false},
    {tag:"remote-token-local-prompt",publication:"token",hidden:false,localPrompt:true,target:true}
  ];
  const stable=v=>Array.isArray(v)?v.map(stable):v!==null&&typeof v==="object"?
    Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
  const equal=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
  const inputOf=m=>{const {model_hash,created_at_ms,updated_at_ms,...input}=m;return input};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const records=[];
  for(const test of cases){
    const boundaryCounts=[actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].map(x=>x.length);
    const entry=new URL("/__byok-api__/tests/browser/model-json-drafts.html",origin);
    entry.searchParams.set("locale","zh-CN");
    entry.searchParams.set("modelRebaseAuthority",test.tag);
    entry.hash="/model-groups";
    await page.setViewportSize({width:1280,height:900});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
    const nav=page.getByRole("navigation").getByRole("link",{name:/^Cursor/});
    await nav.waitFor();
    await page.evaluate(async({NAME,ID,DRAFT,PA,PB,REFUSAL,READFAIL})=>{
      if("__TAURI_INTERNALS__" in window||!window.modelJsonDraftFixture)throw Error("Synthetic web only");
      const fx=window.modelJsonDraftFixture, b=window.modelRebaseBoundary, underlying=window.fetch;
      const prefix="/__byok-api__/api";
      // Only fictional strings, do not inherit any connection or user content.
      const a={model_hash:"",sort_order:1,display_name:NAME,group_name:null,type:"openai",
        base_url:"http://127.0.0.1:9",use_full_url:false,api_key:"unused-fictional-model-marker",
        tooltip_data:"Fictional stable note",model_id:ID,reasoning_effort:"medium",openai_endpoint:"/v1/responses",
        openai_extra_params_enabled:false,openai_extra_params:{fixture_number:7},custom_headers_enabled:false,
        strip_images:false,custom_headers:{"X-Fixture":"synthetic"},
        anthropic_extra_params_enabled:false,anthropic_extra_params:{},
        context_window_tokens:4096,max_completion_tokens:512,anthropic_max_tokens:null,
        anthropic_thinking_effort:null,thinking_budget_tokens:null,
        system_prompt_enabled:true,system_prompt:PA,system_prompt_position:"after",created_at_ms:100,updated_at_ms:100};
      // Mirror precisely the server hash for this fixed simple OpenAI URL:
      // request URL, model_id, key, display_name, OpenAI endpoint, SHA256 first 8 bytes.
      const hash=async m=>{
        if(m.type!=="openai"||m.base_url!=="http://127.0.0.1:9"||m.use_full_url||m.openai_endpoint!=="/v1/responses")
          throw Error("Unsupported fixture hash shape");
        const data=[m.base_url+m.openai_endpoint,m.model_id,m.api_key,m.display_name,m.openai_endpoint].join("\n");
        const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(data));
        return [...new Uint8Array(digest).slice(0,8)].map(n=>n.toString(16).padStart(2,"0")).join("");
      };
      a.model_hash=await hash(a);
      const pB={...a,system_prompt:PB,system_prompt_position:"before",updated_at_ms:200};
      const tB={...a,max_completion_tokens:1024,updated_at_ms:200};
      const sameGenerationHash=[await hash(a),await hash(pB),await hash(tB)];
      if(new Set(sameGenerationHash).size!==1)throw Error("Remote field unexpectedly rekeys synthetic model");
      const p=window.modelRebaseAuthority={server:structuredClone(a),a,pB,tB,phase:"initial",failRead:false,
        reads:[],requests:[],blocked:[],sameGenerationHash,renameHash:await hash({...a,display_name:DRAFT}),
        oldFixtureModel:structuredClone(fx.model),oldFixtureWrites:fx.writes};
      b.savePath=prefix+"/models/"+a.model_hash;
      const consume=(res,record)=>{
        record.status=res.status;
        for(const kind of ["json","text"]){
          const parse=res[kind].bind(res);
          res[kind]=async()=>{const data=await parse();record.parsed=kind;return data};
        }
        return res;
      };
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(method==="PUT"&&u.origin===location.origin&&u.pathname===b.savePath&&!u.search){
          // Preserve the exact attempted wire payload, not a synthetic merged
          // body, and prohibit actual updates. No successful receipt here.
          if(!b.ready||!b.armed||b.saveClicks!==1||p.requests.length!==0){
            p.blocked.push(["unexpected-model-put",u.pathname]);
            return Response.json({message:"Fixture denies unexpected model PUT"},{status:403});
          }
          let body;
          try{body=JSON.parse(typeof init?.body==="string"?init.body:input instanceof Request?await input.clone().text():"")}
          catch{p.blocked.push(["invalid-json",u.pathname]);return Response.json({message:"Fixture denies invalid JSON"},{status:403})}
          if(!body||typeof body!=="object"||Array.isArray(body)){
            p.blocked.push(["invalid-body",u.pathname]);
            return Response.json({message:"Fixture denies invalid body"},{status:403});
          }
          const rec={sequence:1,method,path:u.pathname,body:structuredClone(body),status:409,parsed:null,
            server:structuredClone(p.server),accepted:structuredClone(p.snapshot().models[0])};
          p.requests.push(rec);
          return consume(Response.json({message:REFUSAL},{status:409}),rec);
        }
        if(method!=="GET"||u.origin!==location.origin){
          p.blocked.push([method,u.origin,u.pathname]);
          return Response.json({message:"Fixture denies every other operation"},{status:403});
        }
        if(u.pathname===prefix+"/models"){
          const rec={sequence:p.reads.length+1,phase:p.phase,path:u.pathname,server:structuredClone(p.server),status:200,parsed:null};
          p.reads.push(rec);
          return consume(p.failRead?Response.json({message:READFAIL},{status:503}):Response.json([p.server]),rec);
        }
        if(u.pathname===prefix+"/channels"){
          const rec={sequence:p.reads.length+1,phase:p.phase,path:u.pathname,server:[],status:200,parsed:null};
          p.reads.push(rec);
          return consume(Response.json({selection:{mode:"all"},channels:[]}),rec);
        }
        return underlying(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      p.snapshot=()=>{
        const s=appStore.getSnapshot();
        return {models:structuredClone(s.models),channels:structuredClone(s.modelChannels),busy:s.busy,cursorBusy:s.cursorBusy,error:s.error};
      };
      p.publish=async mode=>{
        p.server=structuredClone(mode==="prompt"||mode==="failed"?pB:mode==="token"?tB:a);
        p.phase="publication-"+mode;p.failRead=mode==="failed";
        await appStore.refresh();
        // Do not allow any later automatic read to accept proposed B in the
        // failed-read control. Hold failure through final cancellation/reopen.
        if(mode!=="failed")p.failRead=false;
        p.phase="post-publication";
        return p.snapshot();
      };
      p.audit=()=>({snapshot:p.snapshot(),server:structuredClone(p.server),a,pB,tB,sameGenerationHash:p.sameGenerationHash,failRead:p.failRead,
        renameHash:p.renameHash,reads:structuredClone(p.reads),requests:structuredClone(p.requests),blocked:structuredClone(p.blocked),
        sourceFixtureModelUnchanged:JSON.stringify(fx.model)===JSON.stringify(p.oldFixtureModel),sourceFixtureWrites:fx.writes,
        sourceFixtureOriginalWrites:p.oldFixtureWrites,boundary:structuredClone(b)});
      b.ready=true;
      await appStore.refresh();
    },{NAME,ID,DRAFT,PA,PB,REFUSAL,READFAIL});
    const audit=()=>page.evaluate(()=>window.modelRebaseAuthority.audit());
    const initial=await audit(), a=initial.a;
    const modelPath="/__byok-api__/api/models", channelPath="/__byok-api__/api/channels";
    const isAuthority=(s,m)=>s.models.length===1&&equal(s.models[0],m)&&s.channels.channels.length===0&&s.channels.selection.mode==="all"&&!s.busy&&!s.cursorBusy;
    check(/^[0-9a-f]{16}$/.test(a.model_hash)&&initial.sameGenerationHash.every(h=>h===a.model_hash)&&
      initial.renameHash!==a.model_hash&&initial.sourceFixtureOriginalWrites===0&&initial.sourceFixtureWrites===0&&
      initial.sourceFixtureModelUnchanged&&!initial.boundary.blocked.length&&!initial.blocked.length&&!initial.requests.length&&
      isAuthority(initial.snapshot,a)&&initial.reads.some(r=>r.path===modelPath&&r.phase==="initial"&&r.status===200&&r.parsed==="json"&&equal(r.server,a))&&
      initial.reads.some(r=>r.path===channelPath&&r.phase==="initial"&&r.status===200&&r.parsed==="json"),
      "Initial standalone model/accepted A/real synthetic hash/read guard not established");
    await nav.click();await page.waitForURL(u=>u.hash==="#/harness/cursor");
    const row=page.getByText(NAME,{exact:true}).locator("xpath=..");
    const open=row.getByRole("button",{name:"编辑",exact:true});
    await open.waitFor();check(await open.count()===1,"Expected unique actual standalone model edit opener");
    const dialog=page.getByRole("dialog",{name:"编辑模型",exact:true});
    const name=dialog.getByRole("textbox",{name:"显示名称",exact:true}),
      prompt=dialog.getByRole("textbox",{name:"提示词内容",exact:true}),
      placement=dialog.getByRole("button",{name:"插入位置",exact:true}),
      max=dialog.getByRole("spinbutton",{name:/最大输出 Token/}),
      promptEnabled=dialog.getByRole("switch",{name:"自定义系统提示词",exact:true}),
      save=dialog.getByRole("button",{name:"保存",exact:true}),
      cancel=dialog.getByRole("button",{name:"取消",exact:true});
    const ui=async()=>{
      await frames();
      return {visible:await dialog.isVisible(),name:await name.inputValue(),prompt:await prompt.inputValue(),
        placement:(await placement.innerText()).trim(),max:await max.inputValue(),
        promptEnabled:await promptEnabled.getAttribute("aria-checked")};
    };
    const hasUi=(u,m)=>u.visible&&u.name===m.display_name&&u.prompt===m.system_prompt&&
      u.placement===(m.system_prompt_position==="before"?"内置提示词之前":"内置提示词之后")&&
      u.max===String(m.max_completion_tokens)&&u.promptEnabled===String(m.system_prompt_enabled);
    await open.click();await dialog.waitFor();await prompt.waitFor();
    const opened=await ui();check(hasUi(opened,a),"Actual original A model editor did not display known values");
    await name.fill(DRAFT);
    if(test.localPrompt)await prompt.fill(PL);
    const localBefore={...a,display_name:DRAFT,system_prompt:test.localPrompt?PL:PA};
    const edited=await ui();check(hasUi(edited,localBefore),"Local actual edit not established");
    let away=null;
    if(test.hidden){
      await page.goBack({waitUntil:"commit"});
      await page.waitForURL(u=>u.hash==="#/model-groups");await dialog.waitFor({state:"hidden"});
      const start=await page.evaluate(()=>performance.now());
      await page.waitForTimeout(1000);await frames();
      away={hash:new URL(page.url()).hash,dialogVisible:await dialog.isVisible(),
        elapsedMs:await page.evaluate(t=>performance.now()-t,start)};
      check(away.hash==="#/model-groups"&&!away.dialogVisible&&away.elapsedMs>=700,"Real prolonged hidden route not established");
    }
    const published=await page.evaluate(mode=>window.modelRebaseAuthority.publish(mode),test.publication);
    const expectedAuthority=test.publication==="prompt"?initial.pB:test.publication==="token"?initial.tB:a;
    const proposedServer=test.publication==="prompt"||test.publication==="failed"?initial.pB:test.publication==="token"?initial.tB:a;
    check(isAuthority(published,expectedAuthority)&&published.models[0].model_hash===a.model_hash&&
      published.models[0].created_at_ms===a.created_at_ms,"Actual accepted same-generation model authority is not as requested");
    const readAudit=await audit();
    check(equal(readAudit.server,proposedServer)&&readAudit.reads.some(r=>r.path===modelPath&&r.phase==="publication-"+test.publication&&
      r.status===(test.publication==="failed"?503:200)&&r.parsed===(test.publication==="failed"?"text":"json")&&equal(r.server,proposedServer)),
      "Expected model publication GET status/actual response consumption absent");
    if(test.publication!=="failed")check(readAudit.reads.some(r=>r.path===channelPath&&r.phase==="publication-"+test.publication&&
      r.status===200&&r.parsed==="json"),"Successful catalog pair not consumed");
    check(readAudit.failRead===(test.publication==="failed")&&!readAudit.requests.length&&!readAudit.blocked.length&&!readAudit.boundary.blocked.length,
      "Unexpected action or failed catalogue released before explicit Save");
    if(test.hidden){
      await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/harness/cursor");
      await dialog.waitFor({state:"visible",timeout:4000});await frames();
    }
    const afterPublication=await ui();
    check(afterPublication.name===DRAFT&&(!test.localPrompt||afterPublication.prompt===PL),"User-owned local input lost before Save");
    // Wire truth, not presentation: the candidate may synchronize visible
    // remote-only fields earlier or merge at dispatch. Both are acceptable.
    const expectedInput={...inputOf(expectedAuthority),display_name:DRAFT};
    if(test.localPrompt)expectedInput.system_prompt=PL;
    const beforeSaveAudit=await audit();
    check(isAuthority(beforeSaveAudit.snapshot,expectedAuthority)&&beforeSaveAudit.failRead===(test.publication==="failed"),"Accepted authority changed or failed-read flag released before Save");
    await page.evaluate(()=>{window.modelRebaseBoundary.armed=true});
    const enabled=await save.isEnabled()&&await save.isVisible();
    let observed=false, feedback=false, retained=null;
    if(enabled){
      await save.click();
      try{
        await page.waitForFunction(()=>window.modelRebaseAuthority.requests.length===1&&
          window.modelRebaseAuthority.requests[0].parsed==="text"&&!window.modelRebaseAuthority.snapshot().cursorBusy,undefined,{timeout:5000});
        observed=true;
      }catch(e){
        // A safe local block is not a stale-payload observation; qualification
        // below requires actual parsed 409. Keep incomplete instead of false RED.
        if((await audit()).requests.length)throw e;
      }
      if(observed){
        const notice=page.getByText(REFUSAL,{exact:true}).first();
        await notice.waitFor({state:"visible",timeout:4000});feedback=true;
      }
    }
    const afterSave=await audit();
    check(isAuthority(afterSave.snapshot,expectedAuthority)&&equal(afterSave.server,proposedServer)&&afterSave.sourceFixtureModelUnchanged&&
      afterSave.sourceFixtureWrites===0&&afterSave.failRead===(test.publication==="failed"),"Refused or absent synthetic PUT changed actual accepted/fake persistence or failed-read flag");
    if(await dialog.isVisible())retained=await ui();
    const wire=afterSave.requests[0]??null;
    if(wire)check(wire.sequence===1&&wire.method==="PUT"&&wire.path===modelPath+"/"+a.model_hash&&wire.status===409&&wire.parsed==="text"&&
      equal(wire.accepted,expectedAuthority)&&equal(wire.server,proposedServer),"Wrong target, generation, or unconsumed fake refusal");
    const remoteKeys=test.publication==="prompt"?["system_prompt","system_prompt_position"]:test.publication==="token"?["max_completion_tokens"]:[];
    const changedKeys=wire?[...new Set([...Object.keys(expectedInput),...Object.keys(wire.body)])]
      .filter(k=>!equal(wire.body[k],expectedInput[k])):[];
    const staleKeys=wire?remoteKeys.filter(k=>!equal(expectedInput[k],a[k])&&equal(wire.body[k],a[k])):[];
    const localIntact=!!retained&&retained.name===DRAFT&&(!test.localPrompt||retained.prompt===PL);
    const specificStale=!!(test.target&&observed&&feedback&&localIntact&&wire&&staleKeys.length>0&&
      changedKeys.every(k=>remoteKeys.includes(k))&&wire.body.display_name===DRAFT&&(!test.localPrompt||wire.body.system_prompt===PL));
    await page.evaluate(()=>{window.modelRebaseBoundary.armed=false});
    check(await dialog.isVisible(),"Refused synthetic operation discarded the editor");
    await cancel.click();await dialog.waitFor({state:"hidden"});
    // Fresh editor must read accepted remote state, never the discarded local
    // rename or an imaginary successful receipt.
    await open.waitFor();await open.click();await dialog.waitFor();await prompt.waitFor();
    const reopened=await ui();
    check(hasUi(reopened,expectedAuthority),"Fresh editor did not reread last accepted model after Cancel");
    await cancel.click();await dialog.waitFor({state:"hidden"});
    const final=await audit();
    if(test.publication==="failed"){
      const failedReads=final.reads.filter(r=>r.path===modelPath&&r.phase!=="initial");
      check(failedReads.some(r=>r.phase==="publication-failed"&&r.status===503&&r.parsed==="text")&&
        failedReads.every(r=>r.status===503),"Failed control inadvertently accepted a subsequent model catalogue");
    }
    const safe=final.failRead===(test.publication==="failed")&&isAuthority(final.snapshot,expectedAuthority)&&equal(final.server,proposedServer)&&final.sourceFixtureModelUnchanged&&
      final.sourceFixtureWrites===0&&final.sourceFixtureOriginalWrites===0&&final.requests.length===(wire?1:0)&&
      final.blocked.length===0&&final.boundary.blocked.length===0&&final.boundary.forbidden.length===0&&
      final.boundary.saveClicks===(enabled?1:0)&&final.boundary.openAttempts===0&&final.boundary.clipboardAttempts===0&&
      final.boundary.fileAttempts===0&&!final.boundary.armed&&
      [actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every((x,i)=>x.length===boundaryCounts[i]);
    check(safe,"Unexpected action, physical transport, error or persistence invalidates case");
    const pass=observed&&feedback&&localIntact&&!!wire&&changedKeys.length===0&&safe;
    // All source/body equality and changedKeys above used untouched full raw
    // fictional data in memory. From here only safe projections escape into
    // structured evidence. Never print raw connection material or derived hash.
    const connectionFields=["type","base_url","use_full_url","api_key","model_id","openai_endpoint","custom_headers_enabled","custom_headers"];
    const promptKind=value=>value===PA?"original-A":value===PB?"remote-B":value===PL?"local-L":"other";
    const nameKind=value=>value===NAME?"original":value===DRAFT?"local-rename":"other";
    const position=value=>value==="before"||value==="内置提示词之前"?"before":value==="after"||value==="内置提示词之后"?"after":"other";
    const numeric=value=>typeof value==="number"&&Number.isSafeInteger(value)?value:
      typeof value==="string"&&/^\d+$/.test(value)&&Number.isSafeInteger(Number(value))?Number(value):null;
    const bool=value=>value===true||value==="true"?true:value===false||value==="false"?false:null;
    const ownedProof=m=>m?{name:nameKind(m.display_name),prompt:promptKind(m.system_prompt),position:position(m.system_prompt_position),
      maxTokens:numeric(m.max_completion_tokens),contextTokens:numeric(m.context_window_tokens),promptEnabled:bool(m.system_prompt_enabled),
      connectionEqualsA:connectionFields.every(k=>equal(m[k],a[k])),inactiveAnthropicEmpty:equal(m.anthropic_extra_params,{})}:null;
    const modelProof=m=>m?{...ownedProof(m),sameHash:m.model_hash===a.model_hash,
      sameCreation:m.created_at_ms===a.created_at_ms,createdAt:numeric(m.created_at_ms),updatedAt:numeric(m.updated_at_ms)}:null;
    const uiProof=u=>u?{visible:u.visible===true,name:nameKind(u.name),prompt:promptKind(u.prompt),position:position(u.placement),
      maxTokens:numeric(u.max),promptEnabled:bool(u.promptEnabled)}:null;
    const snapshotProof=s=>({models:s.models.length,model:modelProof(s.models[0]),channels:s.channels.channels.length,
      selectionMode:s.channels.selection.mode==="all"?"all":"other",busy:!!s.busy,cursorBusy:!!s.cursorBusy,errorPresent:!!s.error});
    const boundaryProof=b=>({ready:b.ready,armed:b.armed,saveClicks:b.saveClicks,blocked:b.blocked.length,forbidden:b.forbidden.length,
      openAttempts:b.openAttempts,clipboardAttempts:b.clipboardAttempts,fileAttempts:b.fileAttempts,
      fetchAssignments:b.fetchAssignments,fixtureCommitReads:b.fixtureCommitReads});
    const readProof=r=>({sequence:r.sequence,phase:r.phase,endpoint:r.path===modelPath?"models":r.path===channelPath?"channels":"other",
      status:r.status,parsed:r.parsed,model:r.path===modelPath?modelProof(r.server):null});
    const auditProof=q=>({snapshot:snapshotProof(q.snapshot),server:modelProof(q.server),failRead:q.failRead,reads:q.reads.map(readProof),
      requestCount:q.requests.length,blocked:q.blocked.length,sourceFixtureModelUnchanged:q.sourceFixtureModelUnchanged,
      sourceFixtureWrites:q.sourceFixtureWrites,sourceFixtureOriginalWrites:q.sourceFixtureOriginalWrites,boundary:boundaryProof(q.boundary),
      sameGenerationHashVerified:q.sameGenerationHash.every(h=>h===a.model_hash),renameHashDiffers:q.renameHash!==a.model_hash});
    const actualFields=wire?Object.keys(wire.body).sort():[];
    const expectedFields=Object.keys(expectedInput).sort();
    const fieldChecks=wire?[...new Set([...expectedFields,...actualFields])].sort().map(field=>({field,
      presentInWire:Object.hasOwn(wire.body,field),expected:Object.hasOwn(expectedInput,field),
      equalsExpected:equal(wire.body[field],expectedInput[field]),equalsOriginal:equal(wire.body[field],a[field]),
      equalsAccepted:equal(wire.body[field],expectedAuthority[field])})):[];
    const wireProof=wire?{sequence:wire.sequence,method:wire.method,targetOriginal:wire.path===modelPath+"/"+a.model_hash,status:wire.status,parsed:wire.parsed,
      accepted:modelProof(wire.accepted),server:modelProof(wire.server),body:ownedProof(wire.body),actualFields,expectedFields,fieldChecks,
      allFieldsExact:changedKeys.length===0,nonRemoteFieldsExact:changedKeys.every(k=>remoteKeys.includes(k)),
      connectionExact:connectionFields.every(k=>equal(wire.body[k],expectedInput[k]))}:null;
    records.push({tag:test.tag,target:test.target,initial:auditProof(initial),opened:uiProof(opened),edited:uiProof(edited),away,
      published:snapshotProof(published),publication:auditProof(readAudit),afterPublication:uiProof(afterPublication),
      beforeSaveAudit:auditProof(beforeSaveAudit),enabled,observed,feedback,retained:uiProof(retained),wire:wireProof,
      expectedInput:ownedProof(expectedInput),changedKeys,staleKeys,specificStale,reopened:uiProof(reopened),final:auditProof(final),safe,pass});
  }
  const boundarySafe=[actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0);
  const controlsHealthy=cases.filter(x=>!x.target).every(t=>records.some(r=>r.tag===t.tag&&r.pass&&r.safe));
  const coverageComplete=records.length===cases.length&&records.every(r=>r.observed&&r.feedback&&r.safe);
  const summary={passed:controlsHealthy&&coverageComplete&&boundarySafe&&records.every(r=>r.pass),
    tests:records.length,accepted:records.filter(r=>r.pass).length,
    controlsHealthy,boundarySafe,coverageComplete,
    actualStalePayloads:records.filter(r=>r.specificStale).length,
    qualifiedStalePayloads:controlsHealthy&&boundarySafe?records.filter(r=>r.specificStale&&r.safe).length:0,
    records,actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors,
    realWrites:0,realModelRequests:0};
  console.log("SYNTHETIC EXISTING MODEL DRAFT REBASE V2 SANITIZED",JSON.stringify(summary));
  return summary;
}
