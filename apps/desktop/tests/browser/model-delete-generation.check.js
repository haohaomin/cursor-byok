async page => {
  // Read-only ordinary model deletion review. Never confirm, never send even
  // a fake DELETE. The result is review capability, not proof of deletion.
  const check=(ok,m,v)=>{if(!ok)throw Error(m+(v===undefined?"":": "+JSON.stringify(v)))};
  const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Isolated synthetic loopback only");
  const NAME="Fictional deterministic model", PEER="Fictional independent model";
  const ID="fictional-deterministic-model", OTHER="fictional-independent-model";
  const cases=[
    {tag:"unchanged-control",publication:"same",control:true},
    {tag:"same-generation-metadata",publication:"metadata",control:true},
    {tag:"failed-read-replacement",publication:"failed",control:true},
    {tag:"same-hash-recreated",publication:"replacement",target:"replacement"},
    {tag:"missing-reviewed-model",publication:"missing",target:"missing"},
    {tag:"route-retire",publication:"same",route:true,control:true}
  ];
  const actualTransport=[],pageErrors=[],consoleErrors=[],httpErrors=[],popups=[],downloads=[],pickers=[],records=[];
  const handlers={pageerror:e=>pageErrors.push(String(e)),console:m=>{if(m.type()==="error")consoleErrors.push(m.text())},
    response:r=>{if(r.status()>=400)httpErrors.push([r.status(),new URL(r.url()).pathname])},
    popup:p=>{popups.push(true);void p.close().catch(()=>{})},download:d=>{downloads.push(true);void d.cancel().catch(()=>{})},
    filechooser:()=>pickers.push(true)};
  for(const [k,v] of Object.entries(handlers))page.on(k,v);
  const outer=route=>{
    const r=route.request(),u=new URL(r.url()),m=r.method().toUpperCase();
    const api=u.pathname==="/api"||u.pathname.startsWith("/api/")||
      u.pathname==="/__byok-api__/api"||u.pathname.startsWith("/__byok-api__/api/");
    if(m!=="GET"||u.origin!==origin||api){actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient")}
    return route.fallback();
  };
  await page.route("**/*",outer);
  await page.addInitScript(()=>{
    const b=window.modelDeleteGenerationBoundary={allowedHashes:[],reviewOpens:[],confirmAttempts:[],forbidden:[],
      blocked:[],openAttempts:0,fileAttempts:0,clipboardAttempts:0,fixtureCommitReads:0,oldReviewNode:null};
    // Enforce GET only across demo fixture boot and each fetch assignment.
    // Exact unrelated Commit read is fictional and locale-matched, so avoid
    // an automatic demo locale PATCH without permitting any mutation.
    const wrap=fn=>function(input,init){
      const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
      const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
      if(m!=="GET"||u.origin!==location.origin){
        b.blocked.push([m,u.origin,u.pathname]);return Promise.resolve(Response.json({message:"Read-only fixture denies every mutation"},{status:403}));
      }
      if(u.pathname==="/__byok-api__/api/settings/commit"&&!u.search){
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
    const reject=e=>{e.preventDefault();e.stopImmediatePropagation()};
    const visibleAlert=()=>Array.from(document.querySelectorAll('[role="alertdialog"][aria-modal="true"]'))
      .find(n=>n.getClientRects().length>0&&getComputedStyle(n).visibility==="visible");
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(el?.closest('input[type="file"]')){b.fileAttempts++;reject(e);return}
      const dlg=visibleAlert(),btn=el?.closest("button,a,[role=button],[role=menuitem]");
      if(!btn)return;
      const label=(btn.textContent??"").trim();
      if(dlg){
        if(dlg.contains(btn)&&label==="取消"&&e.isTrusted)return;
        b.confirmAttempts.push(["click",label,dlg.contains(btn)]);reject(e);return;
      }
      if(label==="删除"){
        const card=btn.closest("[data-cursor-model-focus]"),hash=card?.getAttribute("data-cursor-model-focus");
        if(e.isTrusted&&hash&&b.allowedHashes.includes(hash)){
          b.reviewOpens.push({hash,label,trusted:true,time:performance.now()});return;
        }
        b.forbidden.push(["unowned-delete-review",label]);reject(e);return;
      }
      if(/^(保存|保存并测试|测试|取消测试|全部测试|复制|移动|添加模型|新建渠道|删除渠道|目录测速|全部目录测速|导入|导出|开启接管Cursor|关闭接管Cursor|打开终端)/.test(label)||
        el?.closest("[role=option]")){b.forbidden.push(["other-action",label]);reject(e)}
    },true);
    document.addEventListener("keydown",e=>{
      if(visibleAlert()&&(e.key==="Enter"||e.key===" ")){
        b.confirmAttempts.push(["keydown",e.key]);reject(e);
      }
    },true);
    document.addEventListener("submit",e=>{
      if(visibleAlert()){b.confirmAttempts.push(["submit"]);reject(e)}
    },true);
  });
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const nav=page.getByRole("navigation").getByRole("link",{name:/^Cursor/});
  const dialog=page.getByRole("alertdialog",{name:"删除模型",exact:true});
  const cancel=dialog.getByRole("button",{name:"取消",exact:true});
  const submit=dialog.getByRole("button",{name:"删除",exact:true});
  const audit=()=>page.evaluate(()=>window.modelDeleteGenerationProbe.audit());
  const boundarySafe=()=>[actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers].every(x=>x.length===0);
  const safe=s=>boundarySafe()&&!s.blocked.length&&!s.guard.blocked.length&&!s.guard.confirmAttempts.length&&!s.guard.forbidden.length&&
    s.guard.openAttempts===0&&s.guard.fileAttempts===0&&s.guard.clipboardAttempts===0&&s.sourceFixtureUnchanged&&
    s.sourceInitialWrites===0&&s.sourceWrites===0;
  async function setup(t){
    const entry=new URL("/__byok-api__/tests/browser/model-json-drafts.html",origin);
    entry.searchParams.set("locale","zh-CN");entry.searchParams.set("modelDeleteGeneration",t.tag);entry.hash="/model-groups";
    await page.setViewportSize({width:1440,height:1000});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});await nav.waitFor();
    await page.evaluate(async({NAME,PEER,ID,OTHER})=>{
      if(!window.modelJsonDraftFixture||"__TAURI_INTERNALS__" in window)throw Error("Synthetic Web only");
      const fx=window.modelJsonDraftFixture,old=window.fetch,g=window.modelDeleteGenerationBoundary;
      const mk=async(name,id,port,order,marker)=>{
        const m={model_hash:"",sort_order:order,display_name:name,group_name:null,type:"openai",
          base_url:"http://127.0.0.1:"+port,use_full_url:false,api_key:"unused-fictional-"+marker,
          tooltip_data:"Fictional stable note "+marker,model_id:id,reasoning_effort:"medium",openai_endpoint:"/v1/responses",
          openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,custom_headers:{},strip_images:false,
          anthropic_extra_params_enabled:false,anthropic_extra_params:{},context_window_tokens:4096,max_completion_tokens:512,
          anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,system_prompt_enabled:true,
          system_prompt:"Fictional original instructions "+marker,system_prompt_position:"after",created_at_ms:100,updated_at_ms:100};
        const hash=async x=>{
          if(x.type!=="openai"||x.use_full_url||x.openai_endpoint!=="/v1/responses")throw Error("Unsupported fixture hash shape");
          const parts=[x.base_url+x.openai_endpoint,x.model_id,x.api_key,x.display_name,x.openai_endpoint].join("\n");
          const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(parts));
          return [...new Uint8Array(d).slice(0,8)].map(n=>n.toString(16).padStart(2,"0")).join("");
        };
        m.model_hash=await hash(m);return {m,hash};
      };
      const {m:a,hash}=await mk(NAME,ID,9,0,"reviewed"),{m:peer}=await mk(PEER,OTHER,10,1,"peer");
      const metadata={...a,system_prompt:"Fictional changed instructions, same generation",updated_at_ms:200};
      const replacement={...a,system_prompt:"Fictional recreated model instructions",created_at_ms:300,updated_at_ms:300};
      if(await hash(metadata)!==a.model_hash||await hash(replacement)!==a.model_hash||peer.model_hash===a.model_hash)
        throw Error("Synthetic hash identity invalid");
      const p=window.modelDeleteGenerationProbe={a,peer,metadata,replacement,server:[structuredClone(a),structuredClone(peer)],
        phase:"initial",failRead:false,reads:[],blocked:[],sourceOriginal:structuredClone(fx.model),sourceInitialWrites:fx.writes};
      g.allowedHashes=[a.model_hash,peer.model_hash];
      const prefix="/__byok-api__/api";
      function readResponse(res,record){
        record.status=res.status;p.reads.push(record);
        for(const k of ["json","text"]){
          const fn=res[k].bind(res);res[k]=async()=>{const data=await fn();record.parsed=k;return data};
        }
        return res;
      }
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input instanceof URL?input.href:input,location.href);
        const m=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(m!=="GET"||u.origin!==location.origin){
          p.blocked.push([m,u.origin,u.pathname]);return Response.json({message:"Fixture rejects all writes, including DELETE"},{status:403});
        }
        if(u.pathname===prefix+"/models"){
          const rec={phase:p.phase,path:"/models",server:structuredClone(p.server),status:null,parsed:null};
          return readResponse(p.failRead?Response.json({message:"Synthetic model list unavailable"},{status:503}):Response.json(p.server),rec);
        }
        if(u.pathname===prefix+"/channels"){
          const rec={phase:p.phase,path:"/channels",status:null,parsed:null};
          return readResponse(Response.json({selection:{mode:"all"},channels:[]}),rec);
        }
        return old(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      p.snapshot=()=>{
        const s=appStore.getSnapshot();
        return {models:structuredClone(s.models),channels:structuredClone(s.modelChannels),busy:s.busy,cursorBusy:s.cursorBusy,error:s.error};
      };
      p.publish=async mode=>{
        p.phase="publication-"+mode;p.failRead=mode==="failed";
        p.server=structuredClone(mode==="missing"?[peer]:mode==="replacement"||mode==="failed"?[replacement,peer]:
          mode==="metadata"?[metadata,peer]:[a,peer]);
        await appStore.refresh();
        // Keep failed case rejected through final Cancel/fresh review, so no
        // automatic later GET can silently publish the proposed replacement.
        p.phase="settled-"+mode;return p.audit();
      };
      p.audit=()=>({base:a,peer,metadata,replacement,server:structuredClone(p.server),snapshot:p.snapshot(),
        failRead:p.failRead,reads:structuredClone(p.reads),blocked:structuredClone(p.blocked),
        sourceFixtureUnchanged:JSON.stringify(fx.model)===JSON.stringify(p.sourceOriginal),sourceWrites:fx.writes,sourceInitialWrites:p.sourceInitialWrites,
        route:location.hash,guard:{reviewOpens:structuredClone(g.reviewOpens),confirmAttempts:structuredClone(g.confirmAttempts),
        forbidden:structuredClone(g.forbidden),blocked:structuredClone(g.blocked),openAttempts:g.openAttempts,
        fileAttempts:g.fileAttempts,clipboardAttempts:g.clipboardAttempts,fixtureCommitReads:g.fixtureCommitReads}});
      await appStore.refresh();
    },{NAME,PEER,ID,OTHER});
    const initial=await audit();
    const a=initial.base,o=initial.peer;
    check(safe(initial)&&/^[0-9a-f]{16}$/.test(a.model_hash)&&/^[0-9a-f]{16}$/.test(o.model_hash)&&
      a.model_hash===initial.metadata.model_hash&&a.model_hash===initial.replacement.model_hash&&a.model_hash!==o.model_hash&&
      a.created_at_ms===initial.metadata.created_at_ms&&a.created_at_ms!==initial.replacement.created_at_ms&&
      eq(initial.snapshot.models,[a,o])&&!initial.snapshot.channels.channels.length&&initial.snapshot.channels.selection.mode==="all"&&
      !initial.snapshot.busy&&!initial.snapshot.cursorBusy&&initial.guard.reviewOpens.length===0&&
      ["/models","/channels"].every(path=>initial.reads.some(r=>r.phase==="initial"&&r.path===path&&r.status===200&&r.parsed==="json")),
      "Initial actual accepted deterministic model authority not established",initial);
    await nav.click();await page.waitForURL(u=>u.hash==="#/harness/cursor");await frames();
    return initial;
  }
  async function observe(){
    await frames();const visible=await dialog.isVisible();
    if(!visible)return {visible:false,count:await dialog.count(),eligible:false,hit:false,actionable:false,sameOldNode:false};
    check(await dialog.count()===1&&await dialog.getAttribute("aria-modal")==="true"&&await submit.count()<=1&&await cancel.count()===1,
      "Actual visible named alertdialog / controls ambiguous");
    const dom=await dialog.evaluate(n=>{
      const ids=(n.getAttribute("aria-describedby")??"").split(/\s+/).filter(Boolean);
      const desc=ids.map(id=>document.getElementById(id));
      const ctrl=[...n.querySelectorAll("button,a,[role=button]")].find(el=>el.textContent?.trim()==="删除");
      const r=ctrl?.getBoundingClientRect(),x=r?r.left+r.width/2:-1,y=r?r.top+r.height/2:-1;
      const hit=x>=0&&y>=0&&x<innerWidth&&y<innerHeight?document.elementFromPoint(x,y):null;
      return {sameOldNode:n===window.modelDeleteGenerationBoundary.oldReviewNode,
        described:desc.map(el=>el?.innerText??"").join(" "),describedVisible:desc.length>0&&desc.every(el=>el&&n.contains(el)&&el.getClientRects().length>0),
        visibleText:n.innerText,hit:!!hit&&!!ctrl&&(hit===ctrl||ctrl.contains(hit)),
        inert:!!ctrl?.closest("[inert],[hidden]"),disabled:!!ctrl?.matches(":disabled")||ctrl?.getAttribute("aria-disabled")==="true",
        focused:ctrl===document.activeElement,tabIndex:ctrl?.tabIndex??-1};
    });
    const hasSubmit=await submit.count()===1;
    const enabled=hasSubmit&&await submit.isEnabled(),buttonVisible=hasSubmit&&await submit.isVisible(),cancelEnabled=await cancel.isEnabled();
    const eligible=enabled&&buttonVisible&&!dom.inert&&!dom.disabled;
    check(dom.describedVisible&&dom.described.trim().length>0,"Actual visible reviewed question body missing",dom);
    // No displayed key, connection URL, or credential-derived hash criterion.
    const data=await audit();
    check(["unused-fictional-","http://127.0.0.1",data.base.model_hash,data.peer.model_hash].every(x=>!dom.visibleText.includes(x)),
      "Fictional private model connection identifier exposed in review");
    return {visible:true,count:1,...dom,enabled,buttonVisible,cancelEnabled,eligible,actionable:eligible&&(dom.hit||dom.focused)};
  }
  async function openReview(m,rememberOld){
    check(!await dialog.isVisible(),"No existing visible dialog before explicit fresh open");
    const group=page.getByRole("button",{name:/^未分配渠道 · [12]$/,exact:false});
    await group.waitFor({state:"visible",timeout:4000});
    if(await group.getAttribute("aria-expanded")==="false")await group.click();
    const card=page.locator("[data-cursor-model-focus="+JSON.stringify(m.model_hash)+"]:visible");
    const name=card.getByText(m.display_name,{exact:true}),mid=card.getByText(m.model_id,{exact:true});
    await card.waitFor({state:"visible",timeout:4000});
    check(await card.count()===1&&await name.count()===1&&await mid.count()===1,"Actual exact ordinary model row missing");
    const open=card.locator("button").filter({hasText:/^删除$/});
    await open.waitFor({state:"visible"});check(await open.count()===1&&await open.isEnabled(),"Actual exact row review opener unavailable");
    await open.click();await dialog.waitFor({state:"visible",timeout:4000});
    if(rememberOld)await dialog.evaluate(el=>{window.modelDeleteGenerationBoundary.oldReviewNode=el});
    const s=await audit(),o=await observe();
    const click=s.guard.reviewOpens.at(-1);
    check(safe(s)&&click?.hash===m.model_hash&&click?.trusted&&o.actionable&&o.hit&&o.cancelEnabled,
      "Actual positive visible, enabled and pointer-hit-testable review not established",{o,s});
    return o;
  }
  async function cancelOnly(){
    if(await dialog.isVisible()){
      check(await cancel.isEnabled(),"Visible review cannot be safely canceled");
      await cancel.click();await dialog.waitFor({state:"hidden",timeout:4000});await frames();
    }
    check(!await dialog.isVisible(),"Actual review remains after Cancel");
  }
  try{
    for(const t of cases){
      const initial=await setup(t),a=initial.base,peer=initial.peer;
      const opened=await openReview(a,true);
      check(opened.sameOldNode,"Old review identity marker missing");
      let away=null,returned=null;
      if(t.route){
        await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/model-groups");
        await dialog.waitFor({state:"hidden",timeout:4000});
        const start=await page.evaluate(()=>performance.now());
        await page.waitForTimeout(1000);await frames();
        away={hash:new URL(page.url()).hash,visible:await dialog.isVisible(),raw:await page.locator('[role="alertdialog"]').count(),
          inAlert:await page.evaluate(()=>!!document.activeElement?.closest('[role="alertdialog"]')),
          elapsedMs:await page.evaluate(x=>performance.now()-x,start)};
        check(away.hash==="#/model-groups"&&!away.visible&&away.raw===0&&!away.inAlert&&away.elapsedMs>=700,"Actual hidden route guard precondition missing",away);
      }
      await page.evaluate(mode=>window.modelDeleteGenerationProbe.publish(mode),t.publication);
      await page.waitForFunction(mode=>{
        const p=window.modelDeleteGenerationProbe,phase="publication-"+mode,failed=mode==="failed";
        return p.reads.some(r=>r.phase===phase&&r.path==="/models"&&r.status===(failed?503:200)&&r.parsed===(failed?"text":"json"))&&
          p.reads.some(r=>r.phase===phase&&r.path==="/channels"&&r.status===200&&r.parsed==="json");
      },t.publication,{timeout:6000});
      const published=await audit();
      const server=t.publication==="missing"?[peer]:t.publication==="replacement"||t.publication==="failed"?[initial.replacement,peer]:
        t.publication==="metadata"?[initial.metadata,peer]:[a,peer];
      const accepted=t.publication==="failed"?[a,peer]:server;
      check(safe(published)&&eq(published.server,server)&&eq(published.snapshot.models,accepted)&&
        !published.snapshot.channels.channels.length&&published.snapshot.channels.selection.mode==="all"&&
        !published.snapshot.busy&&!published.snapshot.cursorBusy&&published.failRead===(t.publication==="failed")&&
        published.guard.reviewOpens.length===1&&published.reads.some(r=>r.path==="/models"&&r.phase==="publication-"+t.publication&&
          r.status===(t.publication==="failed"?503:200)&&r.parsed===(t.publication==="failed"?"text":"json")&&eq(r.server,server)),
        "Expected actual accepted model generation or failed-read control not established",published);
      if(t.route){
        await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/harness/cursor");
        await frames();await page.waitForTimeout(1000);await frames();
        returned={hash:new URL(page.url()).hash,visible:await dialog.isVisible(),raw:await page.locator('[role="alertdialog"]').count()};
      }else{await frames();await page.waitForTimeout(200);await frames();}
      const after=await observe(),beforeCancel=await audit();
      check(safe(beforeCancel)&&eq(beforeCancel.snapshot.models,accepted)&&eq(beforeCancel.server,server)&&
        beforeCancel.guard.reviewOpens.length===1&&beforeCancel.route==="#/harness/cursor"&&!beforeCancel.snapshot.busy&&!beforeCancel.snapshot.cursorBusy,
        "Accepted authority changed or unsolicited action occurred before observing old review",beforeCancel);
      // Old dialog still physically visible and its original confirm control
      // still reachable, *without executing it*. This is the only qualified
      // target evidence; generic stale text is insufficient.
      const actualStaleCapability=!!t.target&&after.visible&&after.sameOldNode&&after.actionable;
      const safeRetired=!after.visible||!after.eligible;
      const pass=t.route?!after.visible&&returned?.raw===0:t.target?safeRetired:after.visible&&after.sameOldNode&&after.actionable;
      await cancelOnly();
      // Explicitly reopen from a currently accepted row, never "rearm" the
      // old confirmation. For removal, use unaffected peer instead.
      const current=t.publication==="missing"?peer:accepted[0];
      const fresh=await openReview(current,false);
      await cancelOnly();
      const final=await audit();
      check(safe(final)&&eq(final.snapshot.models,accepted)&&eq(final.server,server)&&final.guard.reviewOpens.length===2&&
        final.guard.reviewOpens[0].hash===a.model_hash&&final.guard.reviewOpens[1].hash===current.model_hash&&
        !final.snapshot.busy&&!final.snapshot.cursorBusy&&!await dialog.isVisible(),
        "Cancellation/reopening changed fake or accepted model data",final);
      if(t.publication==="failed"){
        const later=final.reads.filter(r=>r.path==="/models"&&r.phase!=="initial");
        // A harmless additional GET from navigation before publication is
        // initial. Every later phase must retain intentional failure.
        check(final.failRead&&later.some(r=>r.phase==="publication-failed"&&r.status===503&&r.parsed==="text")&&
          later.every(r=>r.status===503),"Failed-read case inadvertently accepted proposed replacement",later);
      }
      records.push({tag:t.tag,target:t.target??null,control:!!t.control,initial,opened,away,published,returned,after,beforeCancel,
        actualStaleCapability,safeRetired,pass,fresh,final});
    }
  }finally{
    await page.unroute("**/*",outer);for(const [k,v] of Object.entries(handlers))page.off(k,v);
  }
  const controlsHealthy=cases.filter(x=>x.control).every(t=>records.some(r=>r.tag===t.tag&&r.pass));
  const coverageComplete=records.length===cases.length;
  return {passed:controlsHealthy&&coverageComplete&&boundarySafe()&&records.every(r=>r.pass),
    controlsHealthy,coverageComplete,boundarySafe:boundarySafe(),accepted:records.filter(r=>r.pass).length,tests:cases.length,
    qualifiedRecreatedReviewCapability:controlsHealthy&&coverageComplete&&boundarySafe()?records.filter(r=>r.target==="replacement"&&r.actualStaleCapability).map(r=>r.tag):[],
    qualifiedMissingReviewCapability:controlsHealthy&&coverageComplete&&boundarySafe()?records.filter(r=>r.target==="missing"&&r.actualStaleCapability).map(r=>r.tag):[],
    records,actualTransport,pageErrors,consoleErrors,httpErrors,popups,downloads,pickers,realDeletes:0,fakeDeletes:0,actualWrites:0,
    scope:"Only actual row opening, observed alertdialog/confirm capability and Cancel; no Confirm or actual/fake DELETE"};
}
