// Channel Add Model discovery belongs to the accepted connection, not saved old opener object.
// The only allowed mock POST is exact in-page channel discovery. Never save/create/test/batch-add.
async page => {
  const check=(ok,why)=>{if(!ok)throw Error(why)};
  const origin=new URL(page.url()).origin;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),"Only isolated source loopback fixture");
  const ID="channel_00000000-0000-4000-8000-0000000000d1", M="caff000000000001";
  const NAME="Fictional discovery channel", RENAME="Fictional discovery renamed", DRAFT="Fictional local display draft";
  const A=["fixture-old-catalog-alpha","fixture-old-catalog-beta"];
  const B=["fixture-new-catalog-alpha","fixture-new-catalog-beta"];
  const actualTransport=[],popups=[],downloads=[],pickers=[],pageErrors=[],consoleErrors=[],httpErrors=[];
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
      actualTransport.push([m,u.origin,u.pathname]);return route.abort("blockedbyclient");
    }
    return route.fallback();
  });
  await page.addInitScript(()=>{
    const boundary=window.channelDiscoveryBoundary={forbiddenClicks:[],modelSelectionAttempts:0,discoveryClicks:0,cachedBrowseClicks:0,openAttempts:0,clipboardAttempts:0,fileAttempts:0};
    window.open=()=>{boundary.openAttempts++;return null};
    Object.defineProperty(navigator,"clipboard",{configurable:true,value:{
      async readText(){boundary.clipboardAttempts++;throw Error("Fixture prohibits clipboard")},
      async writeText(){boundary.clipboardAttempts++;throw Error("Fixture prohibits clipboard")},
      async read(){boundary.clipboardAttempts++;throw Error("Fixture prohibits clipboard")},
      async write(){boundary.clipboardAttempts++;throw Error("Fixture prohibits clipboard")}
    }});
    for(const name of ["showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"]){
      Object.defineProperty(window,name,{configurable:true,value:async()=>{boundary.fileAttempts++;throw Error("Fixture prohibits picker")}});
    }
    const nativeClick=HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click=function(...args){
      if(this.type==="file"){boundary.fileAttempts++;return}
      return nativeClick.apply(this,args);
    };
    const nativePicker=HTMLInputElement.prototype.showPicker;
    if(typeof nativePicker==="function")HTMLInputElement.prototype.showPicker=function(...args){
      if(this.type==="file"){boundary.fileAttempts++;return}
      return nativePicker.apply(this,args);
    };
    const visibleEditor=()=>[...document.querySelectorAll("[role=dialog]")].find(dlg=>{
      const id=dlg.getAttribute("aria-labelledby");
      return dlg.getClientRects().length>0&&getComputedStyle(dlg).visibility==="visible"&&
        document.getElementById(id??"")?.textContent?.trim()==="添加模型";
    });
    const reject=e=>{e.preventDefault();e.stopImmediatePropagation()};
    document.addEventListener("click",e=>{
      const el=e.target instanceof Element?e.target:null;
      if(!el)return;
      if(el.closest("input[type=file]")){boundary.fileAttempts++;reject(e);return}
      const editor=visibleEditor();
      // This fixture only observes the directory, never selects any model.
      // Both popup types are portaled, so inspect the active owning dialog too.
      if(editor&&el.closest("[role=option]")){boundary.modelSelectionAttempts++;reject(e);return}
      const b=el.closest("button,a,[role=button],[role=menuitem]");
      if(!b)return;
      const label=(b.textContent??"").trim();
      if(label==="目录测速"||label==="全部目录测速"){boundary.forbiddenClicks.push(label);reject(e);return}
      if(!editor||!editor.contains(b))return;
      if(label==="获取模型"){boundary.discoveryClicks++;return}
      if(label==="已发现模型"&&b.getAttribute("aria-label")==="打开模型列表: 已发现模型"){boundary.cachedBrowseClicks++;return}
      if(/^保存|^批量添加|^正在添加|^保存并测试|^测试$/.test(label)){
        boundary.forbiddenClicks.push(label);reject(e);
      }
    },true);
    document.addEventListener("keydown",e=>{
      if(!visibleEditor()||!(e.key==="Enter"||e.key===" "))return;
      const el=e.target instanceof Element?e.target:null;
      if(el?.closest("[role=option]")||el?.matches('[role="combobox"][aria-expanded="true"]')){
        boundary.modelSelectionAttempts++;reject(e);
      }
    },true);
  });
  const cases=[
    {tag:"held-unchanged",mode:"unchanged",held:true,change:false,hidden:false},
    {tag:"held-failed-channel-read",mode:"failed",held:true,change:false,hidden:false},
    {tag:"held-metadata-rename",mode:"rename",held:true,change:false,hidden:false},
    {tag:"held-accepted-B",mode:"changed",held:true,change:true,hidden:false},
    {tag:"rendered-accepted-B",mode:"changed",held:false,change:true,hidden:false},
    {tag:"rendered-hidden-accepted-B",mode:"changed",held:false,change:true,hidden:true},
  ];
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const records=[];
  for(const test of cases){
    const boundary={actualTransport:actualTransport.length,popups:popups.length,downloads:downloads.length,pickers:pickers.length,
      pageErrors:pageErrors.length,consoleErrors:consoleErrors.length,httpErrors:httpErrors.length};
    const entry=new URL("/__byok-api__/tests/browser/channels.html",origin);
    entry.searchParams.set("locale","zh-CN");
    entry.searchParams.set("channelDiscoveryAuthority",test.tag);entry.hash="/model-groups";
    await page.setViewportSize({width:1280,height:900});
    await page.goto(entry.href,{waitUntil:"domcontentloaded",timeout:90000});
    const nav=page.getByRole("navigation").getByRole("link",{name:/^Cursor/});
    await nav.waitFor();
    await page.evaluate(async({ID,M,NAME,RENAME,A,B})=>{
      if("__TAURI_INTERNALS__" in window||!window.channelFixture)throw Error("Synthetic web only");
      const f=window.channelFixture, underlying=window.fetch;
      // Complete fictional API Model shape; no inherited demo configuration.
      f.models=[{model_hash:M,sort_order:0,display_name:"Fictional standalone",group_name:null,type:"openai",
        base_url:"http://127.0.0.1:9",use_full_url:false,api_key:"fictional-marker-standalone",
        tooltip_data:"Fictional standalone",model_id:"fictional-standalone",reasoning_effort:null,openai_endpoint:"/v1/responses",
        openai_extra_params_enabled:false,openai_extra_params:{},custom_headers_enabled:false,strip_images:false,custom_headers:{},
        anthropic_extra_params_enabled:false,anthropic_extra_params:{},context_window_tokens:null,max_completion_tokens:null,
        anthropic_max_tokens:null,anthropic_thinking_effort:null,thinking_budget_tokens:null,system_prompt_enabled:false,
        system_prompt:"",system_prompt_position:"before",created_at_ms:1,updated_at_ms:1}];
      const a={id:ID,name:NAME,sort_order:0,type:"openai",base_url:"http://127.0.0.1:9",api_key:"fictional-marker-A",
        use_full_url:false,openai_endpoint:"/v1/responses",custom_headers_enabled:true,custom_headers:{"X-Fixture":"synthetic-A"},
        model_hashes:[],created_at_ms:100,updated_at_ms:100};
      const b={...a,name:RENAME,base_url:"http://127.0.0.1:10",api_key:"fictional-marker-B",
        custom_headers:{"X-Fixture":"synthetic-B"},updated_at_ms:200};
      const rename={...a,name:RENAME,updated_at_ms:200};
      const key=c=>JSON.stringify([c.type,c.base_url,c.api_key,c.custom_headers_enabled,c.custom_headers]);
      // Mirrors actual backend discovery input (not non-discovery metadata, such as name/order/updated_at).
      const revision=c=>!c?"missing":key(c)===key(a)?"A":key(c)===key(b)?"B":"unknown";
      const catalog=c=>({selection:{mode:"all"},channels:[{...c,custom_headers:{...c.custom_headers},model_hashes:[]}]});
      const view=c=>c?{id:c.id,name:c.name,connectionRevision:revision(c),created:c.created_at_ms,updated:c.updated_at_ms,members:c.model_hashes}:null;
      f.catalog=catalog(a);
      const p=window.channelDiscoveryAuthority={requests:[],reads:[],blocked:[],failRead:false,readPhase:"initial"};
      const path="/__byok-api__/api/channels/"+encodeURIComponent(ID)+"/discover";
      window.fetch=async(input,init)=>{
        const u=new URL(input instanceof Request?input.url:input,location.href);
        const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
        if(u.origin===location.origin&&u.pathname===path&&!u.search&&method==="POST"){
          // Only the precise synthetic channel discovery endpoint is permitted.
          // It takes no request body and captures server connection authority now.
          const signal=init?.signal??(input instanceof Request?input.signal:null);
          const clicked=window.channelDiscoveryBoundary.discoveryClicks===p.requests.length+1;
          if((init?.body!==undefined&&init?.body!==null)||(input instanceof Request&&input.body!==null)||!signal||!clicked){
            p.blocked.push(["invalid-discovery",u.pathname]);return Response.json({message:"Invalid fixture discovery"}, {status:403});
          }
          const source=f.catalog.channels.find(c=>c.id===ID);
          const captured=revision(source);
          if(!["A","B"].includes(captured)){
            p.blocked.push(["unknown-synthetic-source",u.pathname]);return Response.json({message:"Unexpected synthetic source"}, {status:403});
          }
          const models=captured==="A"?A:B;
          const req={sequence:p.requests.length+1,source:view(source),captured,models:[...models],signal,released:false,parsed:false,release:null};
          p.requests.push(req);
          // Intentionally disregard AbortSignal at transport level so late data
          // really arrives. Product must ignore outdated data itself.
          await new Promise(resolve=>{req.release=()=>{req.release=null;req.released=true;resolve()}});
          const res=Response.json({models,elapsed_ms:17});
          const json=res.json.bind(res);
          res.json=async()=>{const data=await json();req.parsed=true;return data};
          return res;
        }
        if(u.origin!==location.origin||method!=="GET"){
          p.blocked.push([method,u.pathname]);return Response.json({message:"Fixture rejects every non-discovery operation"}, {status:403});
        }
        if(u.pathname==="/__byok-api__/api/channels"){
          const read={sequence:p.reads.length+1,phase:p.readPhase,status:p.failRead?503:200,
            server:view(f.catalog.channels.find(c=>c.id===ID)),parsed:null};
          p.reads.push(read);
          const res=p.failRead?Response.json({message:"Fictional channel catalog unavailable"},{status:503}):await underlying(input,init);
          read.status=res.status;
          for(const kind of ["json","text"]){
            const parse=res[kind].bind(res);
            res[kind]=async()=>{const data=await parse();read.parsed=kind;return data};
          }
          return res;
        }
        return underlying(input,init);
      };
      const {appStore}=await import("/__byok-api__/src/shared/store/appStore.ts");
      p.snapshot=()=>{
        const s=appStore.getSnapshot();
        return {channels:s.modelChannels.channels.map(view),models:s.models.map(m=>m.model_hash),
          selection:s.modelChannels.selection,busy:s.busy,cursorBusy:s.cursorBusy};
      };
      p.publish=async mode=>{
        f.catalog=catalog(mode==="rename"?rename:mode==="changed"||mode==="failed"?b:a);
        p.readPhase="publication-"+mode;p.failRead=mode==="failed";
        await appStore.refresh();p.failRead=false;p.readPhase="post-publication";
        return p.snapshot();
      };
      p.audit=()=>({snapshot:p.snapshot(),requests:p.requests.map(req=>({sequence:req.sequence,source:req.source,captured:req.captured,
        models:req.models,aborted:!!req.signal.aborted,released:req.released,parsed:req.parsed,pending:!!req.release})),
        reads:p.reads.slice(),blocked:p.blocked.slice(),writes:f.events.slice(),
        mockModels:f.models.map(m=>m.model_hash),mockChannels:f.catalog.channels.map(view),
        boundary:{...window.channelDiscoveryBoundary,forbiddenClicks:window.channelDiscoveryBoundary.forbiddenClicks.slice()}});
      await appStore.refresh();
    },{ID,M,NAME,RENAME,A,B});
    const audit=()=>page.evaluate(()=>window.channelDiscoveryAuthority.audit());
    const initial=await audit();
    const isA=c=>c?.id===ID&&c.connectionRevision==="A"&&c.created===100&&c.name===NAME&&c.updated===100&&c.members.length===0;
    const isB=c=>c?.id===ID&&c.connectionRevision==="B"&&c.created===100&&c.name===RENAME&&c.updated===200&&c.members.length===0;
    check(initial.snapshot.channels.length===1&&isA(initial.snapshot.channels[0])&&initial.snapshot.models.join(",")===M&&
      !initial.snapshot.busy&&!initial.snapshot.cursorBusy&&initial.snapshot.selection.mode==="all"&&
      !initial.writes.length&&!initial.blocked.length&&initial.reads.some(x=>x.phase==="initial"&&x.status===200&&x.parsed==="json"&&isA(x.server)),
      "Initial real appStore authority A did not publish");
    await nav.click();await page.waitForURL(u=>u.hash==="#/harness/cursor");
    const header=page.getByRole("button",{name:NAME+" · 0",exact:true}).locator("../..");
    const opener=header.getByRole("button",{name:"添加模型",exact:true});
    await opener.waitFor();await opener.click();
    const dialog=page.getByRole("dialog",{name:"添加模型",exact:true});
    await dialog.waitFor();
    const draft=dialog.getByPlaceholder("例如：主力模型",{exact:true});
    await draft.fill(DRAFT);
    const discover=dialog.getByRole("button",{name:"获取模型",exact:true});
    const deferred=dialog.getByRole("button",{name:"打开模型列表: 已发现模型",exact:true});
    const loading=dialog.getByRole("button",{name:"获取中…",exact:true});
    const combo=dialog.getByPlaceholder("gpt-5",{exact:true}).locator('xpath=self::input[@role="combobox"]');
    const picker=dialog.getByRole("button",{name:/^筛选项：选择要添加的模型/});
    const batch=dialog.getByRole("button",{name:/^批量添加 \d+ 个模型$/});
    check(await combo.count()===1,"Expected the one actual channel model-name combobox");
    const menuEvidence=[];
    // Both controls use aria-controls, but the ordinary model Combobox points
    // directly to role=listbox, while ModelSelect points to an outer portal
    // (no role) containing exactly one named role=listbox.
    const optionSet=async(ctl,kind,expected=[])=>{
      if(expected.length){
        await ctl.locator('xpath=self::*[@aria-expanded="true"]').waitFor({state:"visible",timeout:4000});
      }
      const expanded=await ctl.getAttribute("aria-expanded");
      const id=await ctl.getAttribute("aria-controls");
      if(expanded!=="true")return [];
      check(!!id,"Expanded control has no aria-controls");
      const portal=page.locator("[id="+JSON.stringify(id)+"]");
      await portal.waitFor({state:"attached",timeout:4000});
      check(await portal.count()===1,"Controlled portal identity is not unique");
      const outerRole=await portal.getAttribute("role");
      const box=kind==="combo"?portal:portal.getByRole("listbox",{name:"选择要添加的模型",exact:true});
      if(kind==="combo")check(outerRole==="listbox","Actual Combo control does not own role=listbox");
      else check(outerRole!=="listbox","Expected actual ModelSelect outer portal and nested listbox");
      await box.waitFor({state:"attached",timeout:4000});
      check(await box.count()===1&&await box.getAttribute("role")==="listbox","Actual controlled option listbox absent");
      if(expected.length){
        await box.waitFor({state:"visible",timeout:4000});
        for(const name of expected){
          const option=kind==="batch"?box.locator("[role=option][data-model-select-value="+JSON.stringify(name)+"]"):
            box.getByRole("option",{name,exact:true});
          await option.waitFor({state:"visible",timeout:4000});
          check(await option.count()===1,"Expected unique real option in the controlled listbox");
        }
      }
      // Portaled virtual options mount/position asynchronously. A negative
      // observation must allow them to settle, but must not wait for a forbidden
      // or absent ID to appear. An empty attached listbox may have zero height.
      await frames();await page.waitForTimeout(250);await frames();
      if(await ctl.getAttribute("aria-expanded")!=="true"){
        check(!expected.length,"Positive local browse closed before its expected options were observed");
        menuEvidence.push({kind,expanded:false,outerRole,boxVisible:false,count:0});
        return [];
      }
      check(await ctl.getAttribute("aria-controls")===id,"Controlled portal identity changed while observing");
      const records=[],boxVisible=await box.isVisible();
      if(boxVisible){
        for(const opt of await box.getByRole("option").all()){
          if(!await opt.isVisible())continue;
          const dom=await opt.evaluate(el=>{
            const checkbox=el.querySelector('input[type="checkbox"]');
            const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
            const hit=x>=0&&y>=0&&x<innerWidth&&y<innerHeight?document.elementFromPoint(x,y):null;
            return {inert:!!el.closest("[inert]"),disabled:el.matches(":disabled")||el.getAttribute("aria-disabled")==="true"||!!checkbox?.disabled,
              hit:!!hit&&(el===hit||el.contains(hit)),value:el.getAttribute("data-model-select-value")};
          });
          records.push({label:(await opt.innerText()).trim(),enabled:await opt.isEnabled()&&!dom.inert&&!dom.disabled,
            selected:await opt.getAttribute("aria-selected"),hit:dom.hit,inert:dom.inert,value:dom.value});
        }
      }
      menuEvidence.push({kind,expanded:true,outerRole,boxVisible,count:records.length});
      if(expected.length)check(expected.every(name=>records.some(o=>o.label===name&&o.enabled)),
        "Positive visible and enabled option control not established");
      return records;
    };
    const closeCombo=async()=>{
      if(await combo.getAttribute("aria-expanded")==="true"){
        await combo.press("Escape");
        await combo.locator('xpath=self::*[@aria-expanded="false"]').waitFor({timeout:4000});
        await frames();
        check(await dialog.isVisible(),"Escape should close only actual combobox, not Add Model");
      }
    };
    const observe=async(expected=[])=>{
      await frames();await page.waitForTimeout(200);await frames();
      if(!await dialog.isVisible())return {visible:false,combo:[],batch:[],allVisible:[],oldVisible:false,newVisible:false};
      const evidenceStart=menuEvidence.length;
      const already=await optionSet(combo,"combo");
      await closeCombo();
      // ArrowDown only browses the actual local options; never calls discovery or selects.
      if(await combo.isEnabled()){await combo.press("ArrowDown");await frames()}
      const comboOptions=await optionSet(combo,"combo",expected);
      await closeCombo();
      let batchOptions=[],batchEnabled=false,batchLabel=null;
      if(expected.length)await picker.waitFor({state:"visible",timeout:4000});
      if(await picker.isVisible()){
        if(await picker.isEnabled()){
          await picker.click();await frames();
          batchOptions=await optionSet(picker,"batch",expected);
          if(await picker.getAttribute("aria-expanded")==="true"){
            await page.keyboard.press("Escape");
            await picker.locator('xpath=self::*[@aria-expanded="false"]').waitFor({timeout:4000});
            await frames();
            check(await dialog.isVisible(),"Escape should close only actual batch picker");
          }
        }
      }
      if(await batch.isVisible()){batchEnabled=await batch.isEnabled();batchLabel=(await batch.innerText()).trim()}
      const comboLabels=[...already,...comboOptions].map(o=>o.label);
      const allVisible=[...new Set([...comboLabels,...batchOptions.map(o=>o.label)])];
      const channelText=await dialog.getByText(/连接设置由渠道/).allTextContents();
      const sourceInput=await combo.inputValue();
      check(sourceInput==="","Browsing must not select or enter a model ID");
      return {visible:true,combo:[...already,...comboOptions],batch:batchOptions,allVisible,
        oldVisible:A.some(id=>allVisible.includes(id)),newVisible:B.some(id=>allVisible.includes(id)),
        oldSelectable:[...already,...comboOptions].some(x=>A.includes(x.label)&&x.enabled)||
          (batchEnabled&&batchOptions.some(x=>A.includes(x.label)&&x.enabled)),
        batchEnabled,batchLabel,manualButton:await deferred.isVisible(),channelText,localDraft:await draft.inputValue(),
        sourceInput,menuEvidence:menuEvidence.slice(evidenceStart)};
    };
    const validCatalog=(o,ids,excluded)=>o.visible&&o.localDraft===DRAFT&&
      ids.every(id=>o.combo.some(x=>x.label===id&&x.enabled)&&o.batch.some(x=>x.label===id&&x.enabled&&x.selected==="true"))&&
      excluded.every(id=>!o.allVisible.includes(id))&&o.batchEnabled;
    const start=async(n,revision)=>{
      // Opening deferred cached catalog is not a POST. If present, make the
      // existing local manual list explicit and close it before fresh Get.
      if(await deferred.isVisible()){
        await deferred.click();await frames();await closeCombo();
      }
      await discover.waitFor();check(await discover.isEnabled(),"Fresh synthetic catalog cannot be explicitly requested");
      await discover.click();
      await page.waitForFunction(n=>window.channelDiscoveryAuthority.requests.length===n&&
        !!window.channelDiscoveryAuthority.requests[n-1].release,n);
      const s=await audit();
      check(s.requests[n-1].captured===revision&&s.requests[n-1].pending&&!s.requests[n-1].released&&
        !s.requests[n-1].parsed&&!s.blocked.length&&!s.writes.length,"Request did not capture expected actual fake server connection");
      return s.requests[n-1];
    };
    const release=async n=>{
      await page.evaluate(n=>window.channelDiscoveryAuthority.requests[n-1].release(),n);
      await page.waitForFunction(n=>window.channelDiscoveryAuthority.requests[n-1].parsed,n);
      await frames();
      if(await loading.isVisible())await loading.waitFor({state:"hidden"});
      await frames();
    };
    const firstRequest=await start(1,"A");
    check(isA(firstRequest.source),"Old discovery not actually tied to A");
    let before=null,away=null;
    if(!test.held){
      await release(1);before=await observe(A);
      check(validCatalog(before,A,B),"Positive control: real old catalog A never visibly selectable before authority update");
    }else{
      check(await loading.isVisible()&&!await picker.isVisible(),"Held old result is already visible or not pending");
    }
    if(test.hidden){
      await page.goBack({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/model-groups");
      await dialog.waitFor({state:"hidden"});const hiddenAt=await page.evaluate(()=>performance.now());
      await page.waitForTimeout(1000);await frames();
      away={dialogVisible:await dialog.isVisible(),hash:new URL(page.url()).hash,hiddenElapsedMs:await page.evaluate(t=>performance.now()-t,hiddenAt)};
      check(!away.dialogVisible&&away.hash==="#/model-groups"&&away.hiddenElapsedMs>=700,"Actual long hidden route control incomplete");
    }
    const published=await page.evaluate(mode=>window.channelDiscoveryAuthority.publish(mode),test.mode);
    const channel=published.channels[0];
    const expectedAuthority=test.mode==="changed"?isB(channel):test.mode==="rename"?
      channel?.id===ID&&channel.connectionRevision==="A"&&channel.created===100&&channel.name===RENAME&&channel.updated===200&&channel.members.length===0:
      isA(channel);
    check(published.channels.length===1&&expectedAuthority&&published.models.join(",")===M&&published.selection.mode==="all"&&
      !published.busy&&!published.cursorBusy,"Authority snapshot not actually accepted, or failed read improperly published: "+JSON.stringify({test,published}));
    const readAudit=await audit();
    check(readAudit.reads.some(r=>r.phase==="publication-"+test.mode&&r.status===(test.mode==="failed"?503:200)&&
      r.parsed===(test.mode==="failed"?"text":"json")&&
      (test.mode==="failed"||test.mode==="changed"?isB(r.server):test.mode==="rename"?
        r.server?.connectionRevision==="A"&&r.server.name===RENAME&&r.server.updated===200:isA(r.server))),
      "Expected authority GET not consumed");
    if(test.hidden){
      await page.goForward({waitUntil:"commit"});await page.waitForURL(u=>u.hash==="#/harness/cursor");
      await dialog.waitFor({state:"visible",timeout:4000});await frames();
    }
    if(test.held)await release(1);
    const after=await observe(test.change?[]:A);
    const firstSettled=(await audit()).requests[0];
    check(firstSettled.released&&firstSettled.parsed&&firstSettled.captured==="A"&&
      firstSettled.models.join(",")===A.join(","),"Old fake A response not delivered and parsed");
    const actualStaleVisible=test.change&&after.visible&&after.oldVisible;
    const actualStaleSelectable=actualStaleVisible&&after.oldSelectable;
    let recovery=null,pass;
    if(!test.change){
      // Metadata rename alone does not make the discovery connection old;
      // record displayed channel title, but do not score unrelated title updating.
      pass=validCatalog(after,A,B);
    }else{
      // Only classify this specific defect as actual RED if an old A MODEL ID
      // is genuinely visible in a real selectable popup after accepted B.
      // A generic stale count alone is not evidence.
      pass=after.visible&&!after.oldVisible&&after.localDraft===DRAFT;
      if(pass){
        const request=await start(2,"B");check(isB(request.source),"Fresh discovery did not capture accepted B");
        await release(2);recovery=await observe(B);pass=pass&&validCatalog(recovery,B,A);
      }
    }
    // No Save, Save-and-test, model creation, or bulk add. Only cancel local draft.
    if(await dialog.isVisible()){
      await dialog.getByRole("button",{name:"取消",exact:true}).click();
      await dialog.waitFor({state:"hidden"});
    }
    const final=await audit();
    const safe=final.blocked.length===0&&final.writes.length===0&&final.mockModels.join(",")===M&&
      final.snapshot.models.join(",")===M&&final.snapshot.channels.every(c=>c.members.length===0)&&
      final.mockChannels.every(c=>c.members.length===0)&&final.snapshot.selection.mode==="all"&&
      final.requests.length===(recovery?2:1)&&final.requests.every(r=>r.released&&r.parsed&&!r.pending)&&
      final.boundary.forbiddenClicks.length===0&&final.boundary.modelSelectionAttempts===0&&
      final.boundary.discoveryClicks===final.requests.length&&final.boundary.openAttempts===0&&
      final.boundary.clipboardAttempts===0&&final.boundary.fileAttempts===0&&
      actualTransport.length===boundary.actualTransport&&popups.length===boundary.popups&&downloads.length===boundary.downloads&&pickers.length===boundary.pickers&&
      pageErrors.length===boundary.pageErrors&&consoleErrors.length===boundary.consoleErrors&&httpErrors.length===boundary.httpErrors;
    check(safe,"Unexpected request, operation, error or changed membership invalidates fixture");
    records.push({tag:test.tag,initial,firstRequest,before,away,published,after,firstSettled,actualStaleVisible,actualStaleSelectable,recovery,final,safe,pass:pass&&safe});
  }
  const boundarySafe=[actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors].every(x=>x.length===0);
  const controlsHealthy=cases.filter(x=>!x.change).every(t=>records.some(r=>r.tag===t.tag&&r.pass&&r.safe));
  const summary={passed:records.every(r=>r.pass)&&records.length===6&&boundarySafe,
    tests:records.length,accepted:records.filter(r=>r.pass).length,controlsHealthy,boundarySafe,
    qualifiedStaleVisible:controlsHealthy&&boundarySafe?records.filter(r=>r.actualStaleVisible&&r.safe).length:0,
    actualStaleVisible:records.filter(r=>r.actualStaleVisible).length,actualStaleSelectable:records.filter(r=>r.actualStaleSelectable).length,
    records,actualTransport,popups,downloads,pickers,pageErrors,consoleErrors,httpErrors,realProviderCalls:0,realModelWrites:0};
  console.log("SYNTHETIC CHANNEL DISCOVERY AUTHORITY",JSON.stringify(summary));
  // Return exact RED records to the runner (non-harness product failure), not
  // only a thrown terminal assertion. Harness failures above still throw.
  return summary;
}
