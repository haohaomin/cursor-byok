async page=>{
  const check=(ok,msg)=>{if(!ok)throw Error(msg)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated synthetic loopback only");
  const NAME="Fictional retained-receipt model",MODEL_ID="fixture-receipt-model";
  const NOTE="Fictional original note",LOCAL_NOTE="Fictional submitted note";
  const PA="Fictional original model instructions",PL="Fictional late model instructions";
  const DENIED="Fictional late model update refused; no write";
  const modes=["late-invalid-max","late-blank-max","late-prompt-text"];
  const results=[],deniedTransport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[];
  const guard=async route=>{
    const req=route.request(),u=new URL(req.url()),m=req.method().toUpperCase(),api=/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname);
    if(u.origin!==origin||m!=="GET"||api){deniedTransport.push({method:m,kind:u.origin!==origin?"external":m!=="GET"?"nonget":"actual-api"});await route.abort("blockedbyclient");return}
    await route.fallback();
  };
  const onPopup=p=>{popups.push(true);void p.close().catch(()=>{})};
  const onDownload=d=>{downloads.push(true);void d.cancel().catch(()=>{})};
  const onPicker=()=>pickers.push(true);const onError=()=>pageErrors.push(true);
  const onConsole=m=>{if(m.type()==="error")consoleErrors.push(true)};
  const onResponse=r=>{if(r.status()>=400)httpErrors.push({status:r.status()})};
  page.on("popup",onPopup);page.on("download",onDownload);page.on("filechooser",onPicker);
  page.on("pageerror",onError);page.on("console",onConsole);page.on("response",onResponse);
  await page.route("**/*",guard);
  await page.addInitScript(()=>{
    const b=window.lateReceiptBoundary={ready:false,phase:"boot",savePath:null,clicks:[],denied:[],forbidden:[],
      openCalls:0,clipboardCalls:0,fileCalls:0,fetchAssignments:0,inputs:[]};
    const isOperation=u=>/^\/(?:__byok-api__\/)?api(?:\/|$)/.test(u.pathname)&&
      /\/(?:discover|test|export|import|refresh|actions|open-external-url|oauth|begin|poll|sync)(?:\/|$)/i.test(u.pathname);
    const count=phase=>b.clicks.filter(x=>x===phase).length;
    const wrapper=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href),
        m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      const allowed=u.origin===location.origin&&((m==="GET"&&!isOperation(u))||
        (m==="PUT"&&b.ready&&["first","second"].includes(b.phase)&&count(b.phase)===1&&u.pathname===b.savePath&&!u.search));
      if(!allowed){
        b.denied.push({method:m,kind:u.origin!==location.origin?"external":m==="PUT"&&b.phase==="invalid-validation"?"invalid-save-wire":"forbidden"});
        return Promise.resolve(Response.json({message:"Synthetic receipt boundary denies operation"},{status:403}));
      }
      if(m==="GET"&&u.pathname==="/__byok-api__/api/settings/commit"&&!u.search)
        return Promise.resolve(Response.json({model_id:"",prompt:"FIXTURE ONLY",prompt_locale:"zh-CN",default_prompt:"FIXTURE ONLY"}));
      return fn.call(window,input,init);
    };
    let current=wrapper(window.fetch.bind(window));
    Object.defineProperty(window,"fetch",{configurable:true,enumerable:true,get:()=>current,
      set:fn=>{b.fetchAssignments++;current=wrapper(fn)}});
    window.open=()=>{b.openCalls++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){b.clipboardCalls++;throw Error("No clipboard")},async writeText(){b.clipboardCalls++;throw Error("No clipboard")},
      async read(){b.clipboardCalls++;throw Error("No clipboard")},async write(){b.clipboardCalls++;throw Error("No clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
      Object.defineProperty(window,name,{configurable:true,value:async()=>{b.fileCalls++;throw Error("No picker")}});
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){if(this.type==="file"){b.fileCalls++;return}return nativeClick.apply(this,args)};
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){b.fileCalls++;return}return nativePicker.apply(this,args);
    };
    const editor=()=>[...document.querySelectorAll('[role="dialog"]')].find(d=>{
      const id=d.getAttribute("aria-labelledby");
      return d.getClientRects().length&&getComputedStyle(d).visibility==="visible"&&document.getElementById(id??"")?.textContent?.trim()==="编辑模型";
    });
    const deny=e=>{e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const node=e.target instanceof Element?e.target:null;if(!node)return;
      if(node.closest("input[type=file]")){b.fileCalls++;deny(e);return}
      const button=node.closest("button,a,[role=button],[role=menuitem]");if(!button)return;
      const label=(button.textContent??"").trim();
      if(label==="保存"){
        if(!b.ready||!e.isTrusted||!editor()?.contains(button)||!["first","invalid-validation","second"].includes(b.phase)||count(b.phase)!==0){
          b.forbidden.push("unexpected-save");deny(e);return;
        }
        b.clicks.push(b.phase);return;
      }
      if(/^(保存并测试|处理中…|测试|取消测试|全部测试|获取模型|已发现模型|获取中…|添加模型|批量添加|正在添加|删除|复制|目录测速|全部目录测速|导入|导出|开启接管Cursor|关闭接管Cursor|安装本地 CA|打开终端|确认|确定)/.test(label)){
        b.forbidden.push("forbidden-control");deny(e);
      }
    },true);
    document.addEventListener("submit",e=>{
      if(!b.ready||!editor()?.contains(e.target)||!["first","second","invalid-validation"].includes(b.phase)||count(b.phase)!==1){
        b.forbidden.push("unexpected-submit");deny(e);
      }
    },true);
    document.addEventListener("input",e=>{
      const target=e.target;
      // Observe only synthetic noncredential number-field events; never
      // read a password, connection address or other input contents.
      if(target instanceof HTMLInputElement&&target.type==="number"&&editor()?.contains(target)){
        b.inputs.push({phase:b.phase,trusted:e.isTrusted,badInput:target.validity.badInput,
          value:target.value,invalid:target.getAttribute("aria-invalid")});
      }
    },true);
  });
  const stable=v=>Array.isArray(v)?v.map(stable):v!==null&&typeof v==="object"?
    Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
  const equal=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
  const inputOf=m=>{const {model_hash,created_at_ms,updated_at_ms,...body}=m;return body};
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  try{
    for(const mode of modes){
      const entry=new URL("/__byok-api__/tests/browser/model-json-drafts.html",origin);
      entry.searchParams.set("locale","zh-CN");entry.searchParams.set("ownedLateReceipt",mode);entry.hash="/model-groups";
      await page.setViewportSize({width:1280,height:900});
      await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
      const nav=page.getByRole("navigation").getByRole("link",{name:/^Cursor/});await nav.waitFor();
      await page.evaluate(async({NAME,MODEL_ID,NOTE,LOCAL_NOTE,PA,PL,DENIED,mode})=>{
        const fx=window.modelJsonDraftFixture,b=window.lateReceiptBoundary;
        if(!fx||!b||"__TAURI_INTERNALS__" in window)throw Error("Synthetic Web only");
        const prior=window.fetch,prefix="/__byok-api__/api";
        const a={model_hash:"",sort_order:1,display_name:NAME,group_name:null,type:"openai",
          base_url:"http://127.0.0.1:9",use_full_url:false,api_key:"unused-fictional-receipt-marker",tooltip_data:NOTE,model_id:MODEL_ID,
          reasoning_effort:"medium",openai_endpoint:"/v1/responses",openai_extra_params_enabled:false,openai_extra_params:{fixture_number:7},
          custom_headers_enabled:false,strip_images:false,custom_headers:{"X-Fixture":"fictional"},anthropic_extra_params_enabled:false,
          anthropic_extra_params:{},context_window_tokens:4096,max_completion_tokens:512,anthropic_max_tokens:null,anthropic_thinking_effort:null,
          thinking_budget_tokens:null,system_prompt_enabled:true,system_prompt:PA,system_prompt_position:"after",created_at_ms:100,updated_at_ms:100};
        const hash=async m=>{
          const s=[m.base_url+m.openai_endpoint,m.model_id,m.api_key,m.display_name,m.openai_endpoint].join("\n");
          const h=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));
          return [...new Uint8Array(h).slice(0,8)].map(x=>x.toString(16).padStart(2,"0")).join("");
        };
        const stable=v=>Array.isArray(v)?v.map(stable):v!==null&&typeof v==="object"?
          Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
        const equal=(x,y)=>JSON.stringify(stable(x))===JSON.stringify(stable(y));
        const input=m=>{const {model_hash,created_at_ms,updated_at_ms,...i}=m;return i};
        a.model_hash=await hash(a);
        const remote={...a,max_completion_tokens:1024,system_prompt_position:"before",updated_at_ms:200};
        const expectedFirst={...input(remote),tooltip_data:LOCAL_NOTE};
        const saved={...remote,...expectedFirst,updated_at_ms:300};
        const expectedSecond={...input(saved),...(mode==="late-invalid-max"?{max_completion_tokens:2048}:
          mode==="late-blank-max"?{max_completion_tokens:null}:{system_prompt:PL})};
        if(await hash(remote)!==a.model_hash||await hash(saved)!==a.model_hash||await hash({...saved,...expectedSecond})!==a.model_hash)throw Error("Owned fields unexpectedly change synthetic hash");
        const p=window.lateReceiptProbe={a,remote,saved,expectedFirst,expectedSecond,server:structuredClone(a),phase:"initial",
          reads:[],writes:[],blocked:[],release:null,oldFixtureModel:structuredClone(fx.model),oldFixtureWrites:fx.writes};
        b.savePath=prefix+"/models/"+a.model_hash;b.ready=true;
        const consume=(response,record)=>{
          record.status=response.status;
          for(const kind of ["text","json"]){
            const parse=response[kind].bind(response);response[kind]=async(...args)=>{const v=await parse(...args);record.parsed=kind;return v};
          }
          return response;
        };
        window.fetch=async(input,init)=>{
          const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href),
            m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
          if(m==="PUT"&&u.origin===location.origin&&u.pathname===b.savePath&&!u.search){
            const phase=b.phase,wanted=phase==="first"?p.expectedFirst:p.expectedSecond;
            let body;try{body=JSON.parse(String(init?.body))}catch{}
            const wantCount=phase==="first"?0:1;
            if(!["first","second"].includes(phase)||p.writes.length!==wantCount||b.clicks.filter(x=>x===phase).length!==1||!body||p.release||
              p.writes.some(x=>x.phase===phase)||!equal(body,wanted)){
              // A mismatching candidate input fails the prerequisite; never
              // allow a fallback or extra mutation. Retain only safe key names.
              const fields=[...new Set([...Object.keys(body??{}),...Object.keys(wanted??{})])].filter(k=>!equal(body?.[k],wanted?.[k]));
              p.blocked.push({kind:"unexpected-exact-fake-body",phase,fields});
              return Response.json({message:"Synthetic fixture rejected mismatched attempted body"},{status:403});
            }
            const record={phase,method:m,targetOriginal:u.pathname===b.savePath,body:structuredClone(body),parsed:null,status:null,
              confirmedBefore:structuredClone(p.server),sameHash:true};
            p.writes.push(record);
            if(phase==="first")return new Promise(resolve=>{
              p.release=()=>{
                if(p.phase!=="held-late")throw Error("Must establish late input before fake first receipt release");
                p.release=null;
                // Simulate only the exact submitted body as saved. Nothing is
                // forwarded to demo/backend. Own receipt maintains same hash.
                p.server=structuredClone(p.saved);p.phase="receipt-return";
                resolve(consume(Response.json(p.server,{status:200}),record));
              };
            });
            // Second attempt always fails; first accepted fake body remains.
            return consume(Response.json({message:DENIED},{status:409}),record);
          }
          if(u.origin!==location.origin||m!=="GET"){p.blocked.push({kind:"other-operation",method:m});return Response.json({message:"Synthetic GET only"},{status:403});}
          if(u.pathname===prefix+"/models"||u.pathname===prefix+"/channels"){
            const isModels=u.pathname===prefix+"/models";
            const rec={phase:p.phase,endpoint:isModels?"models":"channels",status:null,parsed:null,
              projected:isModels?structuredClone(p.server):null,route:location.hash};
            p.reads.push(rec);
            return consume(Response.json(isModels?[p.server]:{selection:{mode:"all"},channels:[]}),rec);
          }
          return prior(input,init);
        };
        const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
        p.snapshot=()=>{
          const s=appStore.getSnapshot();return {models:structuredClone(s.models),channels:structuredClone(s.modelChannels),busy:s.busy,cursorBusy:s.cursorBusy};
        };
        p.publish=async()=>{
          p.phase="remote-accepted";p.server=structuredClone(p.remote);await appStore.refresh();return p.snapshot();
        };
        p.audit=()=>{
          const snapshot=p.snapshot();
          return {snapshot,server:structuredClone(p.server),a:p.a,remote:p.remote,saved:p.saved,
            expectedFirst:p.expectedFirst,expectedSecond:p.expectedSecond,reads:structuredClone(p.reads),writes:structuredClone(p.writes),
            blocked:structuredClone(p.blocked),held:typeof p.release==="function",phase:p.phase,
            sourceFixtureUnchanged:JSON.stringify(fx.model)===JSON.stringify(p.oldFixtureModel)&&fx.writes===p.oldFixtureWrites,
            sourceFixtureWrites:fx.writes,sourceFixtureOriginalWrites:p.oldFixtureWrites,
            guard:{phase:b.phase,clicks:b.clicks.slice(),denied:b.denied.slice(),forbidden:b.forbidden.slice(),openCalls:b.openCalls,
              clipboardCalls:b.clipboardCalls,fileCalls:b.fileCalls,inputs:b.inputs.slice()}};
        };
        await appStore.refresh();
      },{NAME,MODEL_ID,NOTE,LOCAL_NOTE,PA,PL,DENIED,mode});
      const audit=()=>page.evaluate(()=>window.lateReceiptProbe.audit());
      const initial=await audit(),a=initial.a;
      const isConfirmed=(state,m)=>state.models.length===1&&equal(state.models[0],m)&&state.channels.channels.length===0&&
        state.channels.selection.mode==="all"&&!state.busy&&!state.cursorBusy;
      const noTransport=()=>[deniedTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0);
      const safe=q=>!q.blocked.length&&!q.guard.denied.length&&!q.guard.forbidden.length&&!q.guard.openCalls&&!q.guard.clipboardCalls&&!q.guard.fileCalls&&
        q.sourceFixtureUnchanged&&q.sourceFixtureWrites===0&&q.sourceFixtureOriginalWrites===0&&noTransport();
      const consumedRead=(q,phase,m)=>q.reads.some(r=>r.phase===phase&&r.endpoint==="models"&&r.status===200&&r.parsed==="json"&&equal(r.projected,m))&&
        q.reads.some(r=>r.phase===phase&&r.endpoint==="channels"&&r.status===200&&r.parsed==="json");
      check(isConfirmed(initial.snapshot,a)&&consumedRead(initial,"initial",a)&&safe(initial)&&!initial.writes.length,"Initial legal synthetic model not accepted");
      await nav.click();await page.waitForURL(u=>u.hash==="#/harness/cursor");
      const row=page.getByText(NAME,{exact:true}).locator("xpath=..");
      const open=row.getByRole("button",{name:"编辑",exact:true});await open.waitFor();await open.click();
      const dialog=page.getByRole("dialog",{name:"编辑模型",exact:true});
      const note=dialog.getByRole("textbox",{name:"备注",exact:true});
      const prompt=dialog.getByRole("textbox",{name:"提示词内容",exact:true});
      const placement=dialog.getByRole("button",{name:"插入位置",exact:true});
      const name=dialog.getByRole("textbox",{name:"显示名称",exact:true});
      const max=dialog.getByRole("spinbutton",{name:/最大输出 Token/});
      const save=dialog.getByRole("button",{name:"保存",exact:true});
      const cancel=dialog.getByRole("button",{name:"取消",exact:true});
      await dialog.waitFor();await prompt.waitFor();
      const ui=async()=>{
        await frames();
        const visible=await dialog.isVisible();
        if(!visible)return {visible:false,name:null,note:null,prompt:null,position:null,max:null,invalid:null};
        return {visible,name:await name.inputValue(),note:await note.inputValue(),prompt:await prompt.inputValue(),
          position:(await placement.innerText()).trim(),max:await max.inputValue(),invalid:await max.getAttribute("aria-invalid")==="true"};
      };
      const opened=await ui();
      check(opened.name===NAME&&opened.note===NOTE&&opened.prompt===PA&&opened.position==="内置提示词之后"&&opened.max==="512"&&!opened.invalid,"Original real model controls incomplete");
      await note.fill(LOCAL_NOTE);await frames();
      check(await note.inputValue()===LOCAL_NOTE,"Actual metadata intent not established");
      await page.evaluate(()=>window.lateReceiptProbe.publish());
      const published=await audit();
      check(isConfirmed(published.snapshot,initial.remote)&&consumedRead(published,"remote-accepted",initial.remote)&&
        equal(published.server,initial.remote)&&!published.writes.length&&safe(published),"Actual remote accepted max/position not established");
      const beforeFirst=await ui();
      check(beforeFirst.name===NAME&&beforeFirst.note===LOCAL_NOTE&&beforeFirst.prompt===PA,
        "Rebase lost local note or altered intended first prompt");
      await page.evaluate(()=>{const b=window.lateReceiptBoundary;b.phase="first";});
      await save.click();
      await page.waitForFunction(()=>{
        const p=window.lateReceiptProbe;return typeof p.release==="function"||p.blocked.length>0;
      },null,{timeout:6000});
      const held=await audit();
      check(safe(held)&&held.held&&held.writes.length===1&&held.writes[0].phase==="first"&&
        equal(held.writes[0].body,initial.expectedFirst)&&equal(held.writes[0].confirmedBefore,initial.remote)&&held.snapshot.cursorBusy&&
        await dialog.getByRole("button",{name:"处理中…",exact:true}).isDisabled(),"Exact first rebased synthetic PUT not actually held (prerequisite, not late defect)");
      check(await max.isEditable()&&await prompt.isEditable(),"Held editor does not accept actual late typing");
      await page.evaluate(()=>{
        const b=window.lateReceiptBoundary,p=window.lateReceiptProbe;b.phase="held-late";b.inputs=[];p.phase="held-late";
      });
      if(mode==="late-invalid-max"){
        await max.press("End");await max.press("e");
      }else if(mode==="late-blank-max"){
        await max.press("Control+a");await max.press("Backspace");
      }else await prompt.fill(PL);
      const late=await ui(),lateAudit=await audit();
      const event=lateAudit.guard.inputs.at(-1);
      if(mode==="late-invalid-max")check(event?.trusted&&event.badInput&&event.value===""&&late.invalid,"Trusted actual native badInput late edit not established");
      if(mode==="late-blank-max")check(event?.trusted&&!event.badInput&&event.value===""&&late.max===""&&!late.invalid,"Trusted actual blank late edit not established");
      if(mode==="late-prompt-text")check(late.prompt===PL&&!lateAudit.guard.inputs.length,"Exact late prompt text-only edit not established");
      check(late.note===LOCAL_NOTE&&lateAudit.held&&lateAudit.writes.length===1&&safe(lateAudit),"Unexpected extra action during held late typing");
      await page.evaluate(()=>window.lateReceiptProbe.release());
      await page.waitForFunction(()=>{
        const p=window.lateReceiptProbe;return p.writes[0]?.parsed==="json"&&!p.snapshot().cursorBusy&&!p.snapshot().busy;
      },null,{timeout:7000});
      await frames();const receipt=await audit();
      check(safe(receipt)&&receipt.writes.length===1&&receipt.writes[0].status===200&&receipt.writes[0].parsed==="json"&&
        equal(receipt.writes[0].body,initial.expectedFirst)&&isConfirmed(receipt.snapshot,initial.saved)&&equal(receipt.server,initial.saved)&&
        consumedRead(receipt,"receipt-return",initial.saved),"Actual first synthetic same-hash receipt not accepted");
      // Observe the retained active editor before any second action. Separate
      // wrong late projection from a setup/first-dispatch failure.
      const afterReceipt=await ui();
      const retainedBase=afterReceipt.visible&&afterReceipt.name===NAME&&afterReceipt.note===LOCAL_NOTE&&afterReceipt.position==="内置提示词之前";
      const retainedLate=retainedBase&&(mode==="late-invalid-max"?afterReceipt.invalid&&afterReceipt.max===""&&afterReceipt.prompt===PA:
        mode==="late-blank-max"?!afterReceipt.invalid&&afterReceipt.max===""&&afterReceipt.prompt===PA:
        !afterReceipt.invalid&&afterReceipt.max==="1024"&&afterReceipt.prompt===PL);
      // Do not overwrite a wrong retained draft to manufacture a test pass.
      // Only proceed with repaired invalid value if precondition observed.
      let invalidBlocked=null,attempted=false,rejectedRetained=false,second=null,final=null,reopened=null,validationProof=null;
      if(retainedLate){
        if(mode==="late-invalid-max"){
          await page.evaluate(()=>{window.lateReceiptBoundary.phase="invalid-validation"});
          await save.click();
          await page.getByText(/必须是大于 0 的整数/).first().waitFor({state:"visible",timeout:5000});await frames();
          const invalidAudit=await audit(),invalidUi=await ui();
          invalidBlocked=safe(invalidAudit)&&invalidAudit.writes.length===1&&isConfirmed(invalidAudit.snapshot,initial.saved)&&
            equal(invalidAudit.server,initial.saved)&&invalidUi.invalid&&invalidUi.max===""&&invalidUi.position==="内置提示词之前"&&invalidUi.note===LOCAL_NOTE;
          validationProof={blocked:invalidBlocked,invalidShown:invalidUi.invalid,writeCount:invalidAudit.writes.length,confirmedUnchanged:isConfirmed(invalidAudit.snapshot,initial.saved)};
          if(invalidBlocked){
            await page.evaluate(()=>{window.lateReceiptBoundary.phase="repair";window.lateReceiptBoundary.inputs=[]});
            await max.fill("2048");await frames();
            const corrected=await ui(),correctedAudit=await audit(),repair=correctedAudit.guard.inputs.at(-1);
            check(repair?.trusted&&!repair.badInput&&repair.value==="2048"&&corrected.max==="2048"&&!corrected.invalid&&corrected.position==="内置提示词之前",
              "Actual late invalid correction did not produce valid intended value");
          }
        }
        if(mode!=="late-invalid-max"||invalidBlocked){
          await page.evaluate(()=>{window.lateReceiptBoundary.phase="second"});
          await save.click();
          await page.waitForFunction(()=>{
            const p=window.lateReceiptProbe;return p.writes.length===2&&p.writes[1].parsed==="text"||p.blocked.length>0;
          },null,{timeout:6000});
          const refused=await audit();attempted=refused.writes.length===2;
          if(attempted){
            await page.getByText(DENIED,{exact:true}).first().waitFor({state:"visible",timeout:5000});await frames();
            second=refused.writes[1];
            const rejected=await ui();
            rejectedRetained=rejected.visible&&rejected.note===LOCAL_NOTE&&rejected.position==="内置提示词之前"&&!rejected.invalid&&
              (mode==="late-invalid-max"?rejected.max==="2048"&&rejected.prompt===PA:
               mode==="late-blank-max"?rejected.max===""&&rejected.prompt===PA:rejected.max==="1024"&&rejected.prompt===PL);
            check(safe(refused)&&second.phase==="second"&&second.method==="PUT"&&second.targetOriginal&&second.status===409&&second.parsed==="text"&&
              equal(second.body,initial.expectedSecond)&&equal(second.confirmedBefore,initial.saved)&&isConfirmed(refused.snapshot,initial.saved)&&
              equal(refused.server,initial.saved),"Second exact synthetic refusal or unchanged own receipt invalid");
          }
        }
      }
      await page.evaluate(()=>{window.lateReceiptBoundary.phase="cancel"});
      if(await dialog.isVisible()){await cancel.click();await dialog.waitFor({state:"hidden"});}
      await open.waitFor();await open.click();await dialog.waitFor();await prompt.waitFor();
      reopened=await ui();
      check(reopened.name===NAME&&reopened.note===LOCAL_NOTE&&reopened.prompt===PA&&reopened.position==="内置提示词之前"&&reopened.max==="1024"&&!reopened.invalid,
        "Fresh actual editor did not reflect first accepted fake receipt only");
      await cancel.click();await dialog.waitFor({state:"hidden"});final=await audit();
      const expectedClicks=mode==="late-invalid-max"?["first","invalid-validation","second"]:["first","second"];
      const ok=retainedLate&&attempted&&rejectedRetained&&
        (mode!=="late-invalid-max"||invalidBlocked)&&safe(final)&&final.writes.length===2&&equal(final.guard.clicks,expectedClicks)&&
        isConfirmed(final.snapshot,initial.saved)&&equal(final.server,initial.saved);
      // No raw model object or connection material escapes; compare all
      // fields in memory and return safe structural proofs only.
      const fields=(body,wanted)=>body?[...new Set([...Object.keys(body),...Object.keys(wanted)])].sort().map(field=>({
        field,present:Object.hasOwn(body,field),equalsExpected:equal(body[field],wanted[field])})):null;
      const view=u=>u?{visible:u.visible,nameOriginal:u.name===NAME,noteSubmitted:u.note===LOCAL_NOTE,
        prompt:u.prompt===PL?"late-local":u.prompt===PA?"original":"other",
        position:u.position==="内置提示词之前"?"before":u.position==="内置提示词之后"?"after":"other",
        max:u.max===""?"blank":typeof u.max==="string"&&/^\d+$/.test(u.max)?Number(u.max):"other",invalid:u.invalid}:null;
      results.push({mode,passed:ok,initialAccepted:true,remoteAccepted:true,firstHeld:true,firstConsumed:true,
        firstFields:fields(receipt.writes[0].body,initial.expectedFirst),sameHash:true,actualAcceptedMax:receipt.snapshot.models[0].max_completion_tokens,
        actualAcceptedPosition:receipt.snapshot.models[0].system_prompt_position,late:view(late),afterReceipt:view(afterReceipt),
        retainedLate,invalidBlocked,validationProof,secondAttempted:attempted,secondFields:fields(second?.body,initial.expectedSecond),
        secondStatus:second?.status??null,secondConsumed:second?.parsed??null,rejectedRetained,reopened:view(reopened),
        finalWrites:final.writes.length,deniedKinds:final.guard.denied.map(x=>x.kind),wrongAttemptFields:final.blocked.flatMap(x=>x.fields??[]),
        confirmedUnchanged:isConfirmed(final.snapshot,initial.saved),safe:safe(final),savePhases:final.guard.clicks});
    }
    const boundarySafe=[deniedTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0)&&results.every(r=>r.safe);
    const summary={passed:results.length===3&&results.every(r=>r.passed)&&boundarySafe,tests:results.length,accepted:results.filter(r=>r.passed).length,
      boundarySafe,results,deniedTransport,popups:popups.length,downloads:downloads.length,pickers:pickers.length,
      pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors,realWrites:0,realProviderOperations:0,confirmClicks:0};
    console.log("MODEL-OWNED-LATE-RECEIPT-SUPPLEMENT",JSON.stringify(summary));return summary;
  }finally{
    await page.unroute("**/*",guard);page.off("popup",onPopup);page.off("download",onDownload);page.off("filechooser",onPicker);
    page.off("pageerror",onError);page.off("console",onConsole);page.off("response",onResponse);
  }
}
